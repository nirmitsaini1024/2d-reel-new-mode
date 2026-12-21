import assert from "node:assert/strict";
import {test} from "node:test";
import {execFile} from "node:child_process";
import {copyFile,mkdir,mkdtemp,readdir,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {promisify} from "node:util";
import {demoProject} from "../src/schemas/demo";
import type {Project} from "../src/schemas/project";
import type {BlobRef} from "../src/schemas/blob";

const exec=promisify(execFile);
const directory=await mkdtemp(join(tmpdir(),"framecraft-blender-cloud-"));
process.env.STUDIO_PROJECTS_DIR=join(directory,"projects");
const {blenderDir,blenderTools}=await import("../src/server/blender");
const cloud=await import("../src/server/blender-cloud");

// A folder stands in for Azure, so two "studios" share it the way they share a storage account.
const bucket=join(directory,"azure");
const storage:import("../src/server/blender-cloud").CloudStorage={
  async upload(location,file){
    const target=join(bucket,location.container,location.path);
    await mkdir(join(target,".."),{recursive:true});
    await copyFile(file,target);
    return {...location,size:1,sha256:"0".repeat(64)} as BlobRef;
  },
  async download(ref,file){await copyFile(join(bucket,ref.container,ref.path),file);},
};

function project():Project{
  const base=demoProject();
  const fps=12,frames=30;
  const scenes=base.scenes.slice(0,2).map((scene,index)=>({...scene,startFrame:index*frames,durationInFrames:frames,approved:true,
    transition:{type:"cut" as const,durationInFrames:0}}));
  return {...base,scriptApproved:true,scenes,designs:{},job:null,
    blender:{fingerprint:"a".repeat(64),builtAt:"2026-12-21T12:00:00.000Z",provider:"codex"},
    config:{...base.config,generationMode:"blender",aspectRatio:"9:16",width:180,height:320,fps,durationSeconds:5,audioEnabled:false}};
}
const listFrames=async(dir:string)=>(await readdir(join(dir,"frames")).catch(()=>[] as string[])).filter(name=>name.endsWith(".png")).sort();

test("a second studio restores the scene, stills, frames and film another studio saved",async t=>{
  const {ffmpeg}=await blenderTools();
  if(!ffmpeg){t.skip("FFmpeg is not installed");return;}
  t.after(()=>rm(directory,{recursive:true,force:true}));
  let current=project();
  const dir=blenderDir(current.id);

  // Studio A: a built scene with review stills, then 36 of 60 frames rendered before a pause.
  await mkdir(join(dir,"previews"),{recursive:true});
  await writeFile(join(dir,"scene.blend"),"BLENDER-scene");
  await exec(ffmpeg,["-v","error","-f","lavfi","-i","testsrc2=size=180x320:rate=12","-frames:v","3","-start_number","1",join(dir,"previews","%06d.png")]);
  await cloud.markBuild(dir,current.blender!.builtAt);
  current={...current,blender:{...current.blender!,...await cloud.uploadBuild(current,current.blender!,storage)}};
  await mkdir(join(dir,"frames"),{recursive:true});
  await exec(ffmpeg,["-v","error","-f","lavfi","-i","testsrc2=size=180x320:rate=12","-frames:v","36","-start_number","1",join(dir,"frames","%06d.png")]);
  const chunks:import("../src/server/blender-cloud").Chunk[]=[];
  const uploader=await cloud.chunkUploader(current,{storage,log:()=>{},onChunk:async chunk=>{chunks.push(chunk);}});
  await uploader.flush();
  // 12 fps makes 60-frame windows; frames 1-36 only fill part of the first, so nothing is uploaded yet.
  assert.equal(chunks.length,0);
  await exec(ffmpeg,["-v","error","-f","lavfi","-i","testsrc2=size=180x320:rate=12","-frames:v","24","-start_number","37",join(dir,"frames","%06d.png")]);
  for(let frame=37;frame<=60;frame++)uploader.frame(frame);
  await uploader.flush();
  assert.deepEqual(chunks.map(chunk=>[chunk.start,chunk.end]),[[1,60]]);
  current={...current,blender:{...current.blender!,chunks}};

  // Studio B: nothing local. Everything comes back from storage.
  await rm(dir,{recursive:true,force:true});
  await cloud.restoreScene(current,storage);
  await cloud.restorePreviews(current,storage);
  assert.equal((await readdir(join(dir,"previews"))).length,3);
  const restored=await cloud.restoreFrames(current,new AbortController().signal,()=>{},storage);
  assert.equal(restored,60);
  const frames=await listFrames(dir);
  assert.equal(frames.length,60);
  assert.equal(frames[0],"000001.png");
  const probe=(await exec("ffprobe",["-v","error","-show_entries","stream=width,height","-of","csv=p=0",join(dir,"frames","000060.png")])).stdout.trim();
  assert.equal(probe,"180,320");
  assert.equal(await cloud.localFrameCount(current),60);

  // The film another studio encoded is reused as is.
  await writeFile(join(directory,"film.mp4"),"film");
  current={...current,blender:{...current.blender!,film:await cloud.uploadFilm(current,join(directory,"film.mp4"),storage)}};
  await rm(join(dir,"output.mp4"),{force:true});
  assert.equal(await cloud.restoreFilm(current,storage),join(dir,"output.mp4"));

  // A rebuild elsewhere makes this workspace stale: it is cleared instead of rendering the old scene.
  const rebuilt={...current,blender:{...current.blender!,builtAt:"2026-12-21T13:00:00.000Z",chunks:[],film:undefined}};
  await cloud.alignWorkspace(rebuilt);
  assert.equal((await listFrames(dir)).length,0);
  await cloud.restoreScene(rebuilt,storage);
  assert.equal((await readdir(dir)).includes("scene.blend"),true);
});
