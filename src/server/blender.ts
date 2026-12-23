import {spawn,execFile} from "node:child_process";
import {createHash} from "node:crypto";
import {access,constants,mkdir,readFile,readdir,rename,rm,stat,writeFile} from "node:fs/promises";
import {readFileSync} from "node:fs";
import {cpus} from "node:os";
import {createInterface} from "node:readline";
import {join,resolve} from "node:path";
import {promisify} from "node:util";
import {type Project,type Provider,totalFrames} from "../schemas/project";
import {reflow} from "../schemas/timeline";
import {atomicJSON,projectDir} from "./store";
import {runBuildAgent} from "./blender-agent";

const exec=promisify(execFile);
export const blenderRoot=resolve("blender");
const castScript=join(blenderRoot,"cast","cast.mjs");
const workerScript=join(blenderRoot,"worker.py");
const previewScript=join(blenderRoot,"preview_cpu.py");
export const blenderDir=(id:string)=>join(projectDir(id),"blender");
const LEAD=JSON.parse(readFileSync(join(blenderRoot,"cast","lead.json"),"utf8")) as {id:string;name:string;description:string;outfit:Record<string,unknown>};
const PIP={id:"pip",name:"Pip",description:"Golden mango with two green leaves, rosy freckles, a teal scarf and a star pin.",version:1};
const leadFor=(project:Project)=>project.config.blenderLead==="pip"?PIP:LEAD;
const frameName=(frame:number)=>`${String(frame).padStart(6,"0")}.png`;

async function executable(path?:string){
  if(!path)return undefined;
  try{await access(path,constants.X_OK);return path;}catch{return undefined;}
}
async function onPath(name:string){
  for(const dir of (process.env.PATH??"").split(":").filter(Boolean)){
    const found=await executable(join(dir,name));
    if(found)return found;
  }
  return undefined;
}
export async function blenderTools(){
  const blender=await executable(process.env.STUDIO_BLENDER)??await onPath("blender")??
    await executable("/Applications/Blender.app/Contents/MacOS/Blender");
  let version="";
  if(blender){
    try{version=(await exec(blender,["--version"],{timeout:20000})).stdout.split("\n")[0]?.trim()??"";}catch{}
  }
  return {blender,version,ffmpeg:await onPath("ffmpeg"),ffprobe:await onPath("ffprobe")};
}

// A Blender build matches the storyboard and canvas it was made from. Captions are overlaid by the studio,
// so caption edits keep the build; timing, staging and canvas changes ask for a rebuild.
export function blenderFingerprint(project:Project){
  const {width,height,fps,topic,instructions}=project.config;
  return createHash("sha256").update(JSON.stringify({version:1,width,height,fps,topic,instructions,sourceScript:project.config.sourceScript,lead:leadFor(project),
    scenes:reflow(project.scenes).map(({id,title,script,visualDescription,objects,animation,camera,startFrame,durationInFrames,assets,background})=>
      ({id,title,script,visualDescription,objects,animation,camera,startFrame,durationInFrames,assets,background})),
  })).digest("hex");
}
export const blenderBuildCurrent=(project:Project)=>project.blender?.fingerprint===blenderFingerprint(project);

export type Shot={id:number;sceneId:string;title:string;startFrame:number;endFrame:number;seconds:number;
  script:string;visualDescription:string;animation:string;objects:string[];camera:Project["scenes"][number]["camera"]};
export function shotPlan(project:Project):Shot[]{
  return reflow(project.scenes).map((scene,index)=>({id:index+1,sceneId:scene.id,title:scene.title,
    startFrame:scene.startFrame+1,endFrame:scene.startFrame+scene.durationInFrames,
    seconds:scene.durationInFrames/project.config.fps,script:scene.script,visualDescription:scene.visualDescription,
    animation:scene.animation,objects:scene.objects,camera:scene.camera}));
}
const requiredPreviews=(shots:Shot[])=>[...new Set(shots.flatMap(s=>[s.startFrame,Math.floor((s.startFrame+s.endFrame)/2),s.endFrame]))].sort((a,b)=>a-b);

// Per-workspace render statistics the monitor reads. Frames themselves are the checkpoint.
type RenderState={averageFrameSeconds?:number;timedFrames:number;renderSeconds:number;lastFrame?:number;
  stage?:string;message?:string;events:{time:string;message:string}[];updated:string};
async function readState(dir:string):Promise<RenderState>{
  try{return JSON.parse(await readFile(join(dir,"state.json"),"utf8"));}
  catch{return {timedFrames:0,renderSeconds:0,events:[],updated:new Date().toISOString()};}
}
async function writeState(dir:string,change:Partial<RenderState>&{event?:string}){
  const {event,...rest}=change;
  const state={...await readState(dir),...rest,updated:new Date().toISOString()};
  if(event)state.events=[{time:new Date().toISOString(),message:event.slice(0,600)},...state.events].slice(0,60);
  await atomicJSON(join(dir,"state.json"),state);
  return state;
}

// Only one Blender process runs on a studio host at a time; renders and builds are CPU and GPU bound.
let activeProject:string|undefined;
export const blenderBusy=(id:string)=>activeProject===id;
async function exclusive<T>(id:string,fn:()=>Promise<T>){
  if(activeProject&&activeProject!==id)throw Object.assign(new Error("Another project is using Blender on this studio. Wait for it to finish or cancel it."),{status:409});
  activeProject=id;
  try{return await fn();}finally{if(activeProject===id)activeProject=undefined;}
}

function runProcess(bin:string,args:string[],options:{cwd:string;signal:AbortSignal;logFile:string;onLine?:(line:string)=>void}){
  const {cwd,signal,logFile,onLine}=options;
  signal.throwIfAborted();
  return new Promise<void>((done,fail)=>{
    const child=spawn(bin,args,{cwd,detached:true,stdio:["ignore","pipe","pipe"]});
    const tail:string[]=[];
    let log=Promise.resolve();
    const write=(line:string)=>{
      tail.push(line);if(tail.length>40)tail.shift();
      log=log.then(()=>writeFile(logFile,line+"\n",{flag:"a"})).catch(()=>{});
    };
    const abort=()=>{try{if(child.pid)process.kill(-child.pid,"SIGKILL");}catch{}};
    signal.addEventListener("abort",abort,{once:true});
    for(const stream of [child.stdout,child.stderr])createInterface({input:stream}).on("line",line=>{write(line);onLine?.(line);});
    child.once("error",error=>{signal.removeEventListener("abort",abort);fail(error);});
    child.once("close",code=>{
      signal.removeEventListener("abort",abort);
      void log.then(()=>{
        if(signal.aborted)fail(signal.reason);
        else if(code)fail(new Error(`${args.includes("--validate")?"Blender validation":"Blender"} exited with code ${code}. ${tail.filter(line=>/error|exception|expected|requires|missing|pack/i.test(line)).slice(-4).join(" ").slice(0,600)}`.trim()));
        else done();
      });
    });
  });
}

async function writeInputs(project:Project,dir:string){
  const lead=leadFor(project);
  const shots=shotPlan(project);
  const {width,height,fps,name,topic,instructions,language}=project.config;
  await atomicJSON(join(dir,"job.json"),{title:name,topic,instructions,sourceScript:project.config.sourceScript,language,width,height,fps,
    totalFrames:totalFrames(project.scenes),durationSeconds:totalFrames(project.scenes)/fps,engine:"BLENDER_EEVEE_NEXT",
    lead:{id:lead.id,name:lead.name,description:lead.description,cards:"cast/lead/manifest.json"},
    captionBand:{fromTop:.74,note:"The studio overlays captions here. Keep faces and key action above it."}});
  await atomicJSON(join(dir,"plan.json"),{durationSeconds:totalFrames(project.scenes)/fps,fps,
    refinedScript:project.script?.sections.map(section=>section.text).join("\n\n")??"",scenes:shots});
  return shots;
}

export type BuildOptions={provider:Provider;signal:AbortSignal;log:(line:string)=>void;
  progress:(value:number,label:string)=>void;feedback?:string;maxRepairs?:number;
  /** Replaces the AI provider, for tests. */
  agent?:typeof runBuildAgent};

export async function buildBlenderScene(project:Project,options:BuildOptions){
  const {provider,signal,log,progress}=options;
  if(!project.scenes.length)throw new Error("Generate and approve the storyboard first.");
  const tools=await blenderTools();
  if(!tools.blender)throw new Error("Blender is not installed. Install Blender 4.2 or newer, or set STUDIO_BLENDER.");
  return exclusive(project.id,async()=>{
    const dir=blenderDir(project.id);
    await mkdir(dir,{recursive:true});
    const shots=await writeInputs(project,dir);
    const lead=leadFor(project);
    await rm(join(dir,"cast","lead"),{recursive:true,force:true});
    await exec(process.execPath,[castScript,lead.id,join(dir,"cast","lead")],{signal});
    log(`Prepared the locked lead (${lead.name}) into the build workspace.`);
    await writeState(dir,{stage:"Building",event:"Building the Blender scene."});
    const maxRepairs=options.maxRepairs??Math.max(0,Math.min(4,Number(process.env.STUDIO_BLENDER_REPAIRS??2)||0));
    let failure=options.feedback?`Requested change: ${options.feedback}`:"";
    for(let attempt=0;;attempt++){
      signal.throwIfAborted();
      try{
        await rm(join(dir,"scene.blend"),{force:true});
        await rm(join(dir,"previews"),{recursive:true,force:true});
        if(failure)await writeFile(join(dir,"repair.md"),`# Fix this before anything else\n\n${failure}\n`);
        else await rm(join(dir,"repair.md"),{force:true});
        progress(.1+.6*attempt/(maxRepairs+1),attempt?"Repairing Blender scene":"Building Blender scene");
        log(attempt?`Repair ${attempt}: Codex is correcting the Blender scene.`:`Codex is building the Blender sets, staging and camera.`);
        await (options.agent??runBuildAgent)({provider,cwd:dir,signal,log,prompt:buildPrompt(tools.blender!,shots.length,Boolean(failure)),blenderRoot});
        await access(join(dir,"scene.blend")).catch(()=>{throw new Error("Codex did not save scene.blend.");});
        const missing=[];
        for(const frame of requiredPreviews(shots))
          if(!await stat(join(dir,"previews",frameName(frame))).catch(()=>undefined))missing.push(frame);
        if(missing.length)throw new Error(`Missing review previews for frames ${missing.join(", ")}.`);
        progress(.8,"Validating Blender scene");
        log("Validating cameras, frame range, render engine, packed images and lead cards.");
        await runProcess(tools.blender!,["-b",join(dir,"scene.blend"),"--python-exit-code","1","-P",workerScript,"--",dir,"--validate"],
          {cwd:dir,signal,logFile:join(dir,"worker.log")});
        break;
      }catch(error){
        signal.throwIfAborted();
        const message=error instanceof Error?error.message:String(error);
        log(message);
        await writeState(dir,{event:message});
        if(attempt>=maxRepairs)throw error;
        failure=message;
      }
    }
    // A new scene invalidates every rendered frame and preview segment.
    await Promise.all(["frames","preview-source","output.mp4","repair.md"].map(name=>rm(join(dir,name),{recursive:true,force:true})));
    await writeState(dir,{stage:"Ready",averageFrameSeconds:undefined,timedFrames:0,renderSeconds:0,lastFrame:undefined,
      event:"Scene validated. Ready to render."});
    log("Blender scene validated.");
    return {fingerprint:blenderFingerprint(project),builtAt:new Date().toISOString(),provider};
  });
}
function buildPrompt(blender:string,shots:number,repair:boolean){
  return `Build the Blender film for this reel in the current directory (the build workspace).
Read ${join(blenderRoot,"QUALITY.md")} first and follow it exactly. In that file:
KIT = ${join(blenderRoot,"kit")}
CAST_SCRIPT = ${castScript}
PREVIEW_SCRIPT = ${previewScript}
BLENDER = ${blender}
Use job.json sourceScript when present for scene detail and instructions for creative direction. Follow plan.json for final narration and timing.
Inputs: job.json and plan.json (${shots} shots) in this directory, the locked lead cards in cast/lead/.${repair?" repair.md describes the previous failure; fix it first.":""}
Write Blender Python and any supporting-cast cards inside this directory, save a packed, self-contained scene.blend here, and render the required previews into previews/.
Do not launch the final render and do not modify anything outside this directory.`;
}

export type FrameUpdate={completed:number;total:number;lastFrame:number;averageFrameSeconds:number;eta:number};
async function validFrames(dir:string,total:number){
  const names=new Set(await readdir(join(dir,"frames")).catch(()=>[] as string[]));
  const done:number[]=[];
  for(let frame=1;frame<=total;frame++)if(names.has(frameName(frame)))done.push(frame);
  return done;
}

export async function renderBlenderFrames(project:Project,signal:AbortSignal,log:(line:string)=>void,onFrame:(update:FrameUpdate)=>void){
  if(!blenderBuildCurrent(project))throw new Error("The storyboard changed since the Blender scene was built. Generate scenes to rebuild it.");
  const tools=await blenderTools();
  if(!tools.blender||!tools.ffmpeg||!tools.ffprobe)throw new Error("Blender, FFmpeg and FFprobe are required on the studio host.");
  const dir=blenderDir(project.id);
  await access(join(dir,"scene.blend")).catch(()=>{throw new Error("This studio has no Blender scene for the project. Generate scenes to build it.");});
  const total=totalFrames(project.scenes);
  return exclusive(project.id,async()=>{
    await writeInputs(project,dir);
    await mkdir(join(dir,"frames"),{recursive:true});
    await rm(join(dir,"frames",".current.part.png"),{force:true});
    const done=new Set(await validFrames(dir,total));
    let state=await writeState(dir,{stage:"Rendering",event:done.size?`Resuming. ${done.size} saved frames are validated before reuse.`:"Rendering frames."});
    log(done.size?`Resuming from ${done.size} saved frames. Blender rechecks each one.`:`Rendering ${total} frames with Blender EEVEE.`);
    const started=Date.now();
    let timed=state.timedFrames, average=state.averageFrameSeconds??0, renderSeconds=state.renderSeconds;
    let pending=Promise.resolve();
    await runProcess(tools.blender!,["-b",join(dir,"scene.blend"),"-t",String(Math.max(2,Math.min(8,cpus().length-1))),
      "--python-exit-code","1","-P",workerScript,"--",dir],{cwd:dir,signal,logFile:join(dir,"worker.log"),onLine:line=>{
      if(!line.startsWith("FRAMECRAFT_FRAME "))return;
      const {frame,seconds}=JSON.parse(line.slice(17)) as {frame:number;seconds:number};
      done.add(frame);timed++;average=average+(seconds-average)/timed;
      const update={completed:done.size,total,lastFrame:frame,averageFrameSeconds:average,eta:(total-done.size)*average};
      onFrame(update);
      pending=pending.then(async()=>{state=await writeState(dir,{timedFrames:timed,averageFrameSeconds:average,lastFrame:frame,
        renderSeconds:renderSeconds+(Date.now()-started)/1000,message:`Frame ${frame} saved.`});}).catch(()=>{});
    }}).finally(async()=>{
      await pending;
      await writeState(dir,{renderSeconds:renderSeconds+(Date.now()-started)/1000,
        stage:signal.aborted?"Paused":undefined,event:signal.aborted?"Paused. Resume rechecks saved frames and renders the rest.":undefined});
    });
    const saved=await validFrames(dir,total);
    if(saved.length!==total)throw new Error("Some frame files are missing. Resume the render to finish them.");
    await writeState(dir,{stage:"Encoding",event:"Encoding verified frames."});
    log("Encoding the Blender frames.");
    const part=join(dir,"output.part.mp4");
    await exec(tools.ffmpeg!,["-nostdin","-v","error","-y","-framerate",String(project.config.fps),"-start_number","1","-i",join(dir,"frames","%06d.png"),
      "-frames:v",String(total),"-an","-c:v","libx264","-crf","16","-pix_fmt","yuv420p","-movflags","+faststart",part],{signal,maxBuffer:1<<24});
    const probe=JSON.parse((await exec(tools.ffprobe!,["-v","error","-select_streams","v:0","-count_frames","-show_entries",
      "stream=width,height,nb_read_frames","-of","json",part],{signal})).stdout).streams[0];
    if(probe.width!==project.config.width||probe.height!==project.config.height||Number(probe.nb_read_frames)!==total)
      throw new Error("The encoded Blender video failed frame-count verification.");
    await rename(part,join(dir,"output.mp4"));
    await writeState(dir,{stage:"Composited",event:"Blender video verified."});
    return join(dir,"output.mp4");
  });
}

// What the render monitor shows. Reading frame names is cheap; Blender validates PNG data on resume.
export async function blenderStatus(project:Project){
  const lead=leadFor(project);
  const dir=blenderDir(project.id);
  const total=totalFrames(project.scenes);
  const state=await readState(dir);
  const local=await validFrames(dir,total);
  let contiguous=0;
  while(contiguous<local.length&&local[contiguous]===contiguous+1)contiguous++;
  // Frames another studio saved to Azure count as done here too; they are restored when this studio renders.
  const union=new Set(local);
  for(const chunk of project.blender?.chunks??[])for(let f=chunk.start;f<=Math.min(chunk.end,total);f++)union.add(f);
  const frames=[...union].sort((a,b)=>a-b);
  const exists=(name:string)=>stat(join(dir,name)).then(file=>file.isFile(),()=>false);
  const previews=(await readdir(join(dir,"previews")).catch(()=>[] as string[]))
    .filter(name=>/^\d{6}\.png$/.test(name)).map(name=>Number(name.slice(0,6))).sort((a,b)=>a-b);
  const shots=shotPlan(project);
  const next=frames.length===total?total:(()=>{let f=1;const have=new Set(frames);while(have.has(f))f++;return f;})();
  const tools=await blenderTools();
  return {
    tools:{blender:Boolean(tools.blender),version:tools.version,ffmpeg:Boolean(tools.ffmpeg&&tools.ffprobe)},
    lead:{name:lead.name,description:lead.description},
    canExportFilm:true,built:Boolean(project.blender),current:blenderBuildCurrent(project),hasScene:await exists("scene.blend")||Boolean(project.blender?.scene),
    active:blenderBusy(project.id),stage:state.stage??(project.blender?"Ready":"Not built"),
    totalFrames:total,completedFrames:frames.length,nextFrame:next,lastFrame:state.lastFrame??frames.at(-1),
    currentShot:shots.find(shot=>shot.startFrame<=next&&next<=shot.endFrame)?.id??(shots.length||0),
    averageFrameSeconds:state.averageFrameSeconds??null,
    etaSeconds:state.averageFrameSeconds?Math.max(0,(total-frames.length)*state.averageFrameSeconds):null,
    renderSeconds:state.renderSeconds,previewSeconds:Math.floor(contiguous/project.config.fps),
    previews,video:await exists("output.mp4")||Boolean(project.blender?.film),events:state.events.slice(0,30),
    shots:shots.map(({id,title,startFrame,endFrame,seconds})=>({id,title,startFrame,endFrame,seconds})),
  };
}

export async function blenderFile(id:string,kind:"blend"|"log"|"video"|{frame:number}|{preview:number}){
  const dir=blenderDir(id);
  const path=typeof kind==="object"?"frame" in kind?join(dir,"frames",frameName(kind.frame)):join(dir,"previews",frameName(kind.preview)):
    join(dir,{blend:"scene.blend",log:"worker.log",video:"output.mp4"}[kind]);
  if(!(await stat(path).catch(()=>undefined))?.isFile())throw Object.assign(new Error("Not found."),{status:404});
  return path;
}

// One second of rendered frames as a VP8 WebM segment for the Media Source live preview.
const segmentJobs=new Map<string,Promise<string>>();
export async function previewSegment(project:Project,index:number){
  const dir=blenderDir(project.id);
  const fps=project.config.fps;
  const total=totalFrames(project.scenes);
  const first=index*fps+1;
  if(!Number.isInteger(index)||index<0||first+fps-1>total)throw Object.assign(new Error("Preview frames not ready."),{status:404});
  const frames=Array.from({length:fps},(_,i)=>join(dir,"frames",frameName(first+i)));
  const times=await Promise.all(frames.map(file=>stat(file).then(s=>s.mtimeMs,()=>undefined)));
  if(times.some(time=>time===undefined))throw Object.assign(new Error("Preview frames not ready."),{status:404});
  const out=join(dir,"preview-source",`${index}.webm`);
  const cached=await stat(out).catch(()=>undefined);
  if(cached&&cached.mtimeMs>=Math.max(...times as number[]))return out;
  const key=`${project.id}:${index}`;
  const running=segmentJobs.get(key);
  if(running)return running;
  const job=(async()=>{
    await mkdir(join(dir,"preview-source"),{recursive:true});
    const part=out.replace(/\.webm$/,".part.webm");
    try{
      await exec("ffmpeg",["-nostdin","-v","error","-y","-threads","2","-framerate",String(fps),"-start_number",String(first),
        "-i",join(dir,"frames","%06d.png"),"-frames:v",String(fps),"-an","-c:v","libvpx","-deadline","realtime","-cpu-used","6",
        "-pix_fmt","yuv420p","-b:v","4M",part],{timeout:45000});
      await rename(part,out);
      return out;
    }finally{await rm(part,{force:true});segmentJobs.delete(key);}
  })();
  segmentJobs.set(key,job);
  return job;
}
