import {exportDefaults} from "../schemas/project";
import {filmCaptions} from "../schemas/recordings";
import {access,mkdir,mkdtemp,readdir,readFile,rename,rm,stat,writeFile} from "node:fs/promises";
import {execFile} from "node:child_process";
import {createReadStream} from "node:fs";
import {createServer,type Server} from "node:http";
import type {AddressInfo} from "node:net";
import {createHash} from "node:crypto";
import {promisify} from "node:util";
import {blobBytes,downloadBlob,fileDigest} from "./blob";
import {projectDir} from "./store";
import {basename,dirname,join,resolve} from "node:path";
import {bundle} from "@remotion/bundler";
import {makeCancelSignal, renderMedia, renderStill, selectComposition} from "@remotion/renderer";
import {draftResolution,totalFrames,type Project} from "../schemas/project";
import {reflow} from "../schemas/timeline";

const exec=promisify(execFile);

let site:Promise<{serveUrl:string;sha256:string}>|undefined;
const bundleSite=()=>site??=(async()=>{
  const serveUrl=await bundle({entryPoint:resolve("src/remotion/root.tsx"),onProgress:()=>{}});
  const {sha256}=await fileDigest(join(serveUrl,"bundle.js"));
  return {serveUrl,sha256};
})().catch(error=>{site=undefined;throw error;});
export const browserExecutable=async()=>{
  if(process.env.STUDIO_CHROME) return process.env.STUDIO_CHROME;
  for (const file of ["/Applications/Brave Browser.app/Contents/MacOS/Brave Browser","/usr/bin/google-chrome","/usr/bin/chromium","/usr/bin/chromium-browser"]) {
    try {await access(file);return file;} catch {}
  }
  return undefined;
};
type Checkpoints={directory:string;resume?:boolean;onResume?:(savedScenes:number)=>void};
export type RenderOptions={draft?:boolean;sceneId?:string;quality?:number;concurrency?:number;force2d?:boolean;checkpoints?:Checkpoints;
  /** A verified silent Blender film. The composition draws only captions over it. */
  blenderVideo?:string;fitFilm?:boolean};

// Remotion reads video sources over HTTP, so a finished Blender film is served from loopback during the render.
async function serveFile(file:string){
  const size=(await stat(file)).size;
  const server:Server=createServer((req,res)=>{
    const range=/^bytes=(\d*)-(\d*)$/.exec(req.headers.range??"");
    let start=0,end=size-1;
    if(range){
      start=range[1]?Number(range[1]):Math.max(0,size-Number(range[2]));
      end=range[1]&&range[2]?Math.min(end,Number(range[2])):end;
      if(start>end||start>=size){res.writeHead(416,{"Content-Range":`bytes */${size}`}).end();return;}
    }
    res.writeHead(range?206:200,{"Content-Type":"video/mp4","Accept-Ranges":"bytes","Content-Length":end-start+1,
      ...(range?{"Content-Range":`bytes ${start}-${end}/${size}`}:{})});
    if(req.method==="HEAD"){res.end();return;}
    createReadStream(file,{start,end}).pipe(res);
  });
  await new Promise<void>(done=>server.listen(0,"127.0.0.1",done));
  return {url:`http://127.0.0.1:${(server.address() as AddressInfo).port}/blender.mp4`,close:()=>new Promise<void>(done=>server.close(()=>done()))};
}
type RenderProgress=(value:number,eta?:number,renderedFrames?:number,totalRenderFrames?:number)=>void;

const missing=(error:NodeJS.ErrnoException)=>{if(error.code!=="ENOENT")throw error;};
const ticksPerFrame=512;

async function renderSceneSegments({directory,resume,onResume}:Checkpoints,key:string,scenes:Project["scenes"],fps:number,
  output:string,signal:AbortSignal,renderScene:(path:string,scene:Project["scenes"][number])=>Promise<void>,onSaved:(frames:number)=>void) {
  const manifest=join(directory,"fingerprint");
  if(!resume||await readFile(manifest,"utf8").catch(missing)!==key){
    await rm(directory,{recursive:true,force:true});
    await mkdir(directory,{recursive:true,mode:0o700});
    await writeFile(manifest,key);
  }
  for(const entry of await readdir(directory)){
    if(entry.startsWith("attempt-"))await rm(join(directory,entry),{recursive:true,force:true});
  }

  const segments=await Promise.all(scenes.map(async(scene,index)=>{
    const name=`scene-${index}.mp4`;
    const path=join(directory,name);
    const file=await stat(path).catch(missing);
    return {scene,name,path,saved:Boolean(file?.isFile()&&file.size>0)};
  }));
  const saved=segments.filter(segment=>segment.saved);
  let frames=saved.reduce((sum,{scene})=>sum+scene.durationInFrames,0);
  if(resume)onResume?.(saved.length);
  onSaved(frames);

  const attempt=await mkdtemp(join(directory,"attempt-"));
  const list=join(directory,`${basename(attempt)}.ffconcat`);
  try{
    for(const {scene,name,path,saved} of segments){
      signal.throwIfAborted();
      if(saved)continue;
      const partial=join(attempt,name);
      await renderScene(partial,scene);
      await rename(partial,path);
      frames+=scene.durationInFrames;
      onSaved(frames);
    }
    signal.throwIfAborted();
    await writeFile(list,segments.map(({name})=>`file ${name}\n`).join(""));
    // The concat demuxer offsets MP4 segments by their rounded container durations.
    // These segments have no B-frames, so packet order gives the exact frame timestamps.
    await exec("ffmpeg",["-nostdin","-v","error","-y","-f","concat","-safe","1","-i",list,
      "-map","0:v:0","-c:v","copy","-bsf:v",`setts=pts=N*${ticksPerFrame}:dts=N*${ticksPerFrame}:duration=${ticksPerFrame}`,
      "-video_track_timescale",String(fps*ticksPerFrame),"-movflags","+faststart",output],{signal});
  }finally{
    await Promise.all([rm(attempt,{recursive:true,force:true}),rm(list,{force:true})]);
  }
}

export async function renderProject(project:Project, output:string, options:RenderOptions, signal:AbortSignal, progress:RenderProgress) {
  signal.throwIfAborted();
  const scenes=options.sceneId?project.scenes.filter(s=>s.id===options.sceneId):project.scenes;
  if(!scenes.length) throw new Error("Create a storyboard before rendering.");
  if(scenes.some(scene=>scene.modelAssetId&&!project.models[scene.modelAssetId])) throw new Error("A scene references a missing 3D model.");
  if(!options.blenderVideo&&scenes.some(s=>!s.demo&&!project.designs[s.id]&&(!s.modelAssetId||s.renderer==="2d"||options.force2d))) {
    throw new Error("Generate the selected scene illustrations before rendering in this mode.");
  }
  const config=project.config;
  const configForRender=options.draft?{...config,...draftResolution(config)}:config;
  const {serveUrl,sha256}=await bundleSite();
  signal.throwIfAborted();
  const modelIds=new Set(scenes.map(scene=>scene.modelAssetId));
  const models=Object.fromEntries(await Promise.all(Object.entries(project.models).filter(([id])=>modelIds.has(id)).map(async([id,model])=>
    [id,model.blob?{...model,data:(await blobBytes(model.blob)).toString("base64")}:model] as const)));
  const timeline=reflow(options.blenderVideo?filmCaptions(project):scenes);
  let filmRate=1;
  if(options.blenderVideo&&options.fitFilm){
    const {stdout}=await exec("ffprobe",["-v","error","-select_streams","v:0","-show_entries","stream=duration","-of","csv=p=0",options.blenderVideo],{signal});
    filmRate=Number(stdout)*config.fps/totalFrames(timeline);
    if(!Number.isFinite(filmRate)||filmRate<=0)throw new Error("Could not read Blender film duration.");
  }
  const film=options.blenderVideo?await serveFile(options.blenderVideo):undefined;
  try{
  const inputProps={project:{...project,recordings:undefined,narrationWords:undefined,models,config:configForRender,scenes:timeline},force2d:options.force2d??false,requireWebGL:!options.force2d&&!film,background:film?.url,filmRate};
  const chrome=await browserExecutable();
  const chromiumOptions={gl:"swangle" as const,disableWebSecurity:false};
  const common={serveUrl,inputProps,browserExecutable:chrome,chromiumOptions,timeoutInMilliseconds:90000};
  const composition=await selectComposition({id:"Explainer",...common});
  signal.throwIfAborted();
  const {cancelSignal,cancel}=makeCancelSignal();
  signal.addEventListener("abort",cancel,{once:true});
  const temp=output.replace(/\.mp4$/, ".partial.mp4");
  const muxed=output.replace(/\.mp4$/, ".muxed.mp4");
  const track=config.audioEnabled?project.narration:undefined;
  const narration=track?.blob?join(dirname(output),`input-${track.file}`):
    track?join(projectDir(project.id),"assets",track.file):undefined;
  try {
    const crf=options.quality??exportDefaults.quality;
    const jpegQuality=options.draft?80:92;
    const renderOptions={...common,composition,codec:"h264" as const,pixelFormat:"yuv420p" as const,muted:true,
      crf,concurrency:options.concurrency??exportDefaults.concurrency,imageFormat:"jpeg" as const,jpegQuality,cancelSignal};
    const total=composition.durationInFrames;
    if(options.checkpoints){
      const {width,height,fps,captionStyle}=configForRender;
      const key=createHash("sha256").update(JSON.stringify([
        1,sha256,width,height,fps,captionStyle,crf,jpegQuality,inputProps.force2d,Boolean(config.story),
        timeline.map(scene=>[scene,project.designs[scene.id],scene.modelAssetId?models[scene.modelAssetId]:undefined]),
      ])).digest("hex");
      let completed=0;
      await renderSceneSegments(options.checkpoints,key,timeline,fps,temp,signal,async(path,scene)=>{
        const started=Date.now();
        const remaining=total-completed-scene.durationInFrames;
        await renderMedia({...renderOptions,outputLocation:path,frameRange:[scene.startFrame,scene.startFrame+scene.durationInFrames-1],
          ffmpegOverride:({args})=>[
            ...args.slice(0,-1),...(args.includes("copy")?[]:["-bf","0"]),
            "-video_track_timescale",String(fps*ticksPerFrame),args.at(-1)!,
          ],
          onProgress:info=>{
            const eta=info.renderedFrames>0
              ?(info.renderEstimatedTime+remaining*(Date.now()-started)/info.renderedFrames)/1000:undefined;
            progress((completed+info.progress*scene.durationInFrames)/total*.98,eta,
              completed+info.renderedFrames,total);
          }});
      },frames=>{completed=frames;progress(frames/total*.98,undefined,frames,total);});
    }else{
      await renderMedia({...renderOptions,outputLocation:temp,
        onProgress:info=>progress(info.progress*(narration?0.98:1),info.renderEstimatedTime/1000,info.renderedFrames,total)});
    }
    signal.throwIfAborted();
    if(narration) {
      if(track?.blob)await downloadBlob(track.blob,narration);
      signal.throwIfAborted();
      const start=(scenes[0].startFrame/config.fps).toFixed(6);
      const duration=(composition.durationInFrames/config.fps).toFixed(6);
      await exec("ffmpeg",["-nostdin","-v","error","-y","-i",temp,"-ss",start,"-i",narration,
        "-map","0:v:0","-map","1:a:0","-c:v","copy","-c:a","aac","-b:a","160k",
        "-af","apad","-t",duration,"-movflags","+faststart",muxed],{signal});
    }
    signal.throwIfAborted();
    await rename(narration?muxed:temp,output);
    progress(1);
  } finally {
    signal.removeEventListener("abort",cancel);
    await Promise.all([rm(temp,{force:true}),rm(muxed,{force:true}),...(narration&&track?.blob?[rm(narration,{force:true})]:[])]);
  }
  }finally{await film?.close();}
}
export async function frameStills(project:Project,dir:string,frames:number[]) {
  await mkdir(dir,{recursive:true});
  const {serveUrl}=await bundleSite();
  const common={serveUrl,inputProps:{project,requireWebGL:true},browserExecutable:await browserExecutable(),chromiumOptions:{gl:"swangle" as const},
    timeoutInMilliseconds:90000};
  const composition=await selectComposition({id:"Explainer",...common});
  for(const [index,frame] of frames.entries()) {
    await renderStill({...common,composition,frame,output:join(dir,`frame-${index}.png`),scale:.5});
  }
}
