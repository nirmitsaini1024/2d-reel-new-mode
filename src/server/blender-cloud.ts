// Azure copies of a Blender workspace so any studio can continue a project: the scene and its review stills after a
// build, rendered frames as near-lossless 5-second chunks while rendering, and the silent film when it is encoded.
// A build marker (build.json) ties the local workspace to the project's build, so a studio never renders a stale scene.
import {execFile} from "node:child_process";
import {randomBytes} from "node:crypto";
import {access,mkdir,mkdtemp,readFile,readdir,rename,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {promisify} from "node:util";
import type {BlobRef} from "../schemas/blob";
import {type Project,totalFrames} from "../schemas/project";
import {downloadBlob,uploadBlob} from "./blob";
import {blenderBusy,blenderDir,blenderTools} from "./blender";
import {atomicJSON} from "./store";

const exec=promisify(execFile);
type Build=NonNullable<Project["blender"]>;
export type Chunk=NonNullable<Build["chunks"]>[number];
export type CloudStorage={
  upload:(location:Pick<BlobRef,"container"|"path">,file:string,contentType:string)=>Promise<BlobRef>;
  download:(ref:BlobRef,file:string)=>Promise<void>;
};
export const azureStorage:CloudStorage={upload:uploadBlob,download:downloadBlob};

const frameName=(frame:number)=>`${String(frame).padStart(6,"0")}.png`;
const exists=(path:string)=>access(path).then(()=>true,()=>false);
const chunkFrames=(fps:number)=>Math.max(1,Math.round(fps*5));
const buildKey=(build:Build)=>build.builtAt.replace(/\D/g,"");
const location=(project:Project,build:Build,name:string)=>({container:"scenes" as const,path:`${project.id}/blender/${buildKey(build)}/${name}`});

async function localBuild(dir:string){
  try{return (JSON.parse(await readFile(join(dir,"build.json"),"utf8")) as {builtAt?:string}).builtAt;}catch{return undefined;}
}
export async function markBuild(dir:string,builtAt:string){
  await mkdir(dir,{recursive:true});
  await atomicJSON(join(dir,"build.json"),{builtAt});
}

async function localFrames(dir:string){
  return new Set((await readdir(join(dir,"frames")).catch(()=>[] as string[]))
    .filter(name=>/^\d{6}\.png$/.test(name)).map(name=>Number(name.slice(0,6))));
}
export async function localFrameCount(project:Project){
  const total=totalFrames(project.scenes);
  return [...await localFrames(blenderDir(project.id))].filter(frame=>frame<=total).length;
}

const pending=new Map<string,Promise<unknown>>();
function once<T>(key:string,fn:()=>Promise<T>):Promise<T>{
  const running=pending.get(key) as Promise<T>|undefined;
  if(running)return running;
  const started=fn().finally(()=>pending.delete(key));
  pending.set(key,started);
  return started;
}

/**
 * Makes the local workspace belong to the project's current build. A workspace from an older build (another studio
 * rebuilt the scene) is cleared so its scene, stills and frames are never reused. Only the job itself aligns during a job.
 */
export async function alignWorkspace(project:Project,fromJob=false){
  const dir=blenderDir(project.id);
  const build=project.blender;
  if(!build||blenderBusy(project.id)||!fromJob&&project.job?.state==="running")return dir;
  const local=await localBuild(dir);
  if(local===build.builtAt)return dir;
  if(local===undefined&&!build.scene){
    // Built before Azure copies existed: the local scene is the only copy and belongs to this build.
    if(await exists(join(dir,"scene.blend")))await markBuild(dir,build.builtAt);
    return dir;
  }
  if(local===undefined&&!await exists(join(dir,"scene.blend"))){await markBuild(dir,build.builtAt);return dir;}
  await once(`${project.id}:align`,async()=>{
    await Promise.all(["scene.blend","previews","frames","preview-source","output.mp4","output.part.mp4","state.json"]
      .map(name=>rm(join(dir,name),{recursive:true,force:true})));
    await markBuild(dir,build.builtAt);
  });
  return dir;
}

async function scratch(){return mkdtemp(join(tmpdir(),"framecraft-blender-cloud-"));}

/** Uploads the built scene and its review stills. */
export async function uploadBuild(project:Project,build:Build,storage=azureStorage){
  const dir=blenderDir(project.id);
  const temp=await scratch();
  try{
    const scene=await storage.upload(location(project,build,"scene.blend"),join(dir,"scene.blend"),"application/octet-stream");
    const archive=join(temp,"previews.tar");
    await exec("tar",["-cf",archive,"-C",dir,"previews"]);
    const previews=await storage.upload(location(project,build,"previews.tar"),archive,"application/x-tar");
    return {scene,previews};
  }finally{await rm(temp,{recursive:true,force:true});}
}

async function downloadTo(storage:CloudStorage,ref:BlobRef,target:string){
  const part=`${target}.download`;
  await storage.download(ref,part);
  await rename(part,target);
}

export function restoreScene(project:Project,storage=azureStorage){
  const build=project.blender;
  return once(`${project.id}:scene`,async()=>{
    const dir=await alignWorkspace(project);
    if(!build?.scene||await exists(join(dir,"scene.blend")))return;
    await mkdir(dir,{recursive:true});
    await downloadTo(storage,build.scene,join(dir,"scene.blend"));
  });
}

export function restorePreviews(project:Project,storage=azureStorage){
  const build=project.blender;
  return once(`${project.id}:previews`,async()=>{
    const dir=await alignWorkspace(project);
    if(!build?.previews||(await readdir(join(dir,"previews")).catch(()=>[])).length)return;
    const temp=await scratch();
    try{
      await downloadTo(storage,build.previews,join(temp,"previews.tar"));
      await exec("tar",["-xf",join(temp,"previews.tar"),"-C",temp]);
      await rm(join(dir,"previews"),{recursive:true,force:true});
      await mkdir(dir,{recursive:true});
      await rename(join(temp,"previews"),join(dir,"previews"));
    }finally{await rm(temp,{recursive:true,force:true});}
  });
}

export function restoreFilm(project:Project,storage=azureStorage){
  const build=project.blender;
  return once(`${project.id}:film`,async()=>{
    const dir=await alignWorkspace(project);
    const target=join(dir,"output.mp4");
    if(build?.film&&!await exists(target)){
      await mkdir(dir,{recursive:true});
      await downloadTo(storage,build.film,target);
    }
    return await exists(target)?target:undefined;
  });
}

/** Turns uploaded chunks back into frames this studio is missing, so a render resumes where another studio stopped. */
export async function restoreFrames(project:Project,signal:AbortSignal,log:(line:string)=>void,storage=azureStorage){
  const build=project.blender;
  const dir=blenderDir(project.id);
  const chunks=build?.chunks??[];
  if(!chunks.length)return 0;
  const {ffmpeg}=await blenderTools();
  if(!ffmpeg)throw new Error("FFmpeg is required on the studio host.");
  const have=await localFrames(dir);
  const needed=chunks.filter(chunk=>{for(let f=chunk.start;f<=chunk.end;f++)if(!have.has(f))return true;return false;});
  if(!needed.length)return 0;
  log(`Restoring ${needed.reduce((sum,chunk)=>sum+chunk.end-chunk.start+1,0)} rendered frames saved by another studio.`);
  await mkdir(join(dir,"frames"),{recursive:true});
  let restored=0;
  for(const chunk of needed){
    signal.throwIfAborted();
    const temp=await scratch();
    try{
      await downloadTo(storage,chunk.blob,join(temp,"chunk.mp4"));
      await exec(ffmpeg,["-nostdin","-v","error","-y","-i",join(temp,"chunk.mp4"),"-start_number",String(chunk.start),
        "-pix_fmt","rgb24",join(temp,"%06d.png")],{signal,maxBuffer:1<<24});
      for(let frame=chunk.start;frame<=chunk.end;frame++){
        const source=join(temp,frameName(frame));
        if(!await exists(source))throw new Error(`A saved render chunk is missing frame ${frame}. Render again to replace it.`);
        if(!have.has(frame)){await rename(source,join(dir,"frames",frameName(frame)));restored++;}
      }
    }finally{await rm(temp,{recursive:true,force:true});}
  }
  return restored;
}

/**
 * Watches frames as Blender saves them and uploads each completed 5-second window as one near-lossless chunk.
 * Upload failures never stop the render; they only mean the frames stay on this studio.
 */
export async function chunkUploader(project:Project,options:{onChunk:(chunk:Chunk)=>Promise<void>;log:(line:string)=>void;storage?:CloudStorage}){
  const build=project.blender!;
  const storage=options.storage??azureStorage;
  const dir=blenderDir(project.id);
  const total=totalFrames(project.scenes);
  const size=chunkFrames(project.config.fps);
  const {ffmpeg}=await blenderTools();
  const done=await localFrames(dir);
  const saved=new Set((build.chunks??[]).map(chunk=>chunk.start));
  let queue=Promise.resolve();
  let warned=false;
  const windowOf=(frame:number)=>{const start=Math.floor((frame-1)/size)*size+1;return {start,end:Math.min(total,start+size-1)};};
  const upload=(start:number,end:number)=>{
    saved.add(start);
    queue=queue.then(async()=>{
      const temp=await scratch();
      try{
        const file=join(temp,"chunk.mp4");
        await exec(ffmpeg!,["-nostdin","-v","error","-y","-framerate",String(project.config.fps),"-start_number",String(start),
          "-i",join(dir,"frames","%06d.png"),"-frames:v",String(end-start+1),"-an","-c:v","libx264","-preset","veryfast","-crf","10",
          "-pix_fmt","yuv444p",file],{maxBuffer:1<<24});
        const blob=await storage.upload(location(project,build,`chunk-${String(start).padStart(6,"0")}-${String(end).padStart(6,"0")}-${randomBytes(4).toString("hex")}.mp4`),file,"video/mp4");
        await options.onChunk({start,end,blob});
      }catch(error){
        saved.delete(start);
        if(!warned){warned=true;options.log(`Could not save rendered frames to Azure (${error instanceof Error?error.message:String(error)}). They stay on this studio.`);}
      }finally{await rm(temp,{recursive:true,force:true});}
    });
  };
  const check=(frame:number)=>{
    const {start,end}=windowOf(frame);
    if(saved.has(start))return;
    for(let f=start;f<=end;f++)if(!done.has(f))return;
    upload(start,end);
  };
  if(ffmpeg)for(let start=1;start<=total;start+=size)check(start);
  return {
    frame(frame:number){if(!ffmpeg)return;done.add(frame);check(frame);},
    flush:()=>queue,
  };
}

export async function uploadFilm(project:Project,file:string,storage=azureStorage){
  return storage.upload(location(project,project.blender!,`film-${randomBytes(4).toString("hex")}.mp4`),file,"video/mp4");
}

/** Frames covered by uploaded chunks, for the render monitor on a studio that does not hold them locally. */
export function cloudFrames(project:Project){
  const frames=new Set<number>();
  for(const chunk of project.blender?.chunks??[])for(let f=chunk.start;f<=chunk.end;f++)frames.add(f);
  return frames;
}
