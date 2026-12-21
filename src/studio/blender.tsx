import {filmCaptions} from "../schemas/recordings";
import {useEffect,useMemo,useRef,useState} from "react";
import {ArrowDownToLine,Box,FileText,Film,Pause,Play,RotateCcw,Sparkles} from "lucide-react";
import {Player} from "@remotion/player";
import {Video} from "../remotion/composition";
import {totalFrames,type Project,type Task} from "../schemas/project";
import {visibleExports} from "../schemas/exports";
import {profileUrl} from "./profile";

export type BlenderStatus={
  tools:{blender:boolean;version:string;ffmpeg:boolean};lead:{name:string;description:string};
  canExportFilm?:boolean;built:boolean;current:boolean;hasScene:boolean;active:boolean;stage:string;
  totalFrames:number;completedFrames:number;nextFrame:number;lastFrame?:number;currentShot:number;
  averageFrameSeconds:number|null;etaSeconds:number|null;renderSeconds:number;previewSeconds:number;
  previews:number[];video:boolean;events:{time:string;message:string}[];
  shots:{id:number;title:string;startFrame:number;endFrame:number;seconds:number}[];
};
type Run=(task:Task,options?:{prompt?:string;reuseFilm?:boolean})=>Promise<void>;
const fmt=(n:number)=>Math.round(n).toLocaleString("en-IN");
export function timeLabel(seconds:number|null|undefined){
  if(seconds==null||!Number.isFinite(seconds)||seconds<0)return "—";
  const s=Math.round(seconds),h=Math.floor(s/3600),m=Math.floor(s%3600/60),sec=s%60;
  return h?`${h}h ${String(m).padStart(2,"0")}m`:m?`${m}m ${String(sec).padStart(2,"0")}s`:`${sec}s`;
}
const blenderUrl=(project:Project,path="")=>profileUrl(`/api/projects/${project.id}/blender${path}`);

// The studio panel and the timeline poll the same status; requests within a second share one fetch.
const recent=new Map<string,{at:number;request:Promise<BlenderStatus>}>();
function fetchStatus(url:string){
  const cached=recent.get(url);
  if(cached&&Date.now()-cached.at<1000)return cached.request;
  const request=fetch(url).then(async response=>{
    const body=await response.json();
    if(!response.ok)throw new Error(body?.error??`Request failed (${response.status})`);
    return body as BlenderStatus;
  });
  recent.set(url,{at:Date.now(),request});
  return request;
}

export function useBlenderStatus(project:Project|undefined){
  const [status,setStatus]=useState<BlenderStatus>();
  const [error,setError]=useState("");
  const running=project?.job?.state==="running";
  useEffect(()=>{
    if(!project)return;
    let stopped=false;
    const load=async()=>{
      try{
        const body=await fetchStatus(blenderUrl(project));
        if(!stopped){setStatus(body);setError("");}
      }catch(reason){if(!stopped)setError(reason instanceof Error?reason.message:String(reason));}
    };
    void load();
    const timer=setInterval(()=>void load(),running?1500:6000);
    return ()=>{stopped=true;clearInterval(timer);};
  },[project?.id,project?.updatedAt,running]);
  return {status:project?status:undefined,error};
}

/** First frame of a shot for the timeline: the build's review still, which exists before rendering. */
export function shotThumbnail(project:Project,status:BlenderStatus|undefined,index:number){
  const shot=status?.shots[index];
  if(!shot||!status.previews.includes(shot.startFrame))return undefined;
  return blenderUrl(project,`/shot/${shot.startFrame}?v=${encodeURIComponent(project.blender?.builtAt??String(status.previews.length))}`);
}

/** Render state of one shot for the timeline: share of its frames rendered and whether Blender is on it now. */
export function shotRender(status:BlenderStatus|undefined,index:number){
  const shot=status?.shots[index];
  if(!status||!shot)return undefined;
  const length=shot.endFrame-shot.startFrame+1;
  const finished=status.totalFrames>0&&status.completedFrames>=status.totalFrames;
  const done=finished?1:Math.min(1,Math.max(0,(status.nextFrame-shot.startFrame)/length));
  return {done,current:!finished&&status.completedFrames>0&&shot.id===status.currentShot,
    label:`Shot ${shot.id} · frames ${fmt(shot.startFrame)}–${fmt(shot.endFrame)} · ${done>=1?"rendered":done>0?`${Math.round(done*100)}% rendered`:"not rendered"}`};
}

// Streams rendered seconds as WebM segments through Media Source and loops at the live edge.
const previewMime='video/webm; codecs="vp8"';
function LiveStream({project,seconds,onFail}:{project:Project;seconds:number;onFail:()=>void}){
  const video=useRef<HTMLVideoElement>(null);
  const session=useRef<{target:number;append:()=>void}>(undefined);
  useEffect(()=>{
    const element=video.current!;
    const source=new MediaSource();
    const url=URL.createObjectURL(source);
    const controller=new AbortController();
    let buffer:SourceBuffer|undefined,loaded=0,loading=false;
    const state={target:seconds,append:()=>{
      if(!buffer||loading||loaded>=state.target||controller.signal.aborted)return;
      loading=true;
      void fetch(blenderUrl(project,`/preview/${loaded}`),{signal:controller.signal}).then(async response=>{
        if(!response.ok)throw new Error("Preview unavailable");
        const bytes=await response.arrayBuffer();
        if(controller.signal.aborted)return;
        buffer!.timestampOffset=loaded;
        buffer!.appendBuffer(bytes);
      }).catch(()=>{if(!controller.signal.aborted)onFail();});
    }};
    session.current=state;
    source.addEventListener("sourceopen",()=>{
      try{
        buffer=source.addSourceBuffer(previewMime);
        buffer.addEventListener("updateend",()=>{
          loaded++;loading=false;source.duration=loaded;
          if(loaded===1)void element.play().catch(()=>{});
          state.append();
        });
        buffer.addEventListener("error",onFail);
        state.append();
      }catch{onFail();}
    },{signal:controller.signal});
    // An open MediaSource waits for more bytes instead of ending, so loop at the rendered edge.
    const loop=()=>{if(!element.paused&&loaded&&element.currentTime>=loaded-.08)element.currentTime=0;};
    element.addEventListener("timeupdate",loop,{signal:controller.signal});
    element.addEventListener("waiting",loop,{signal:controller.signal});
    element.src=url;
    return ()=>{controller.abort();URL.revokeObjectURL(url);element.removeAttribute("src");element.load();};
  },[project.id]);
  useEffect(()=>{if(session.current){session.current.target=seconds;session.current.append();}},[seconds]);
  return <video ref={video} muted playsInline loop/>;
}

type View="final"|"film"|"live"|"frame"|"previews";
const viewNames:Record<View,string>={final:"Final render",film:"Blender film",live:"Live preview",frame:"Latest frame",previews:"Shot previews"};
// The available views and the chosen one; the viewer shows it and the side column holds the buttons.
function useViews(project:Project,status:BlenderStatus|undefined){
  const final=visibleExports(project).find(item=>item.label==="Final MP4");
  const streaming=typeof MediaSource!=="undefined"&&MediaSource.isTypeSupported(previewMime);
  const [streamFailed,setStreamFailed]=useState(false);
  const views:View[]=!status?[]:[...(final?["final" as const]:[]),...(status.video?["film" as const]:[]),
    ...(status.previewSeconds>0&&streaming&&!streamFailed&&!status.video?["live" as const]:[]),
    ...(status.lastFrame?["frame" as const]:[]),...(status.previews.length?["previews" as const]:[])];
  const [chosen,setChosen]=useState<View>();
  // A new final render (captions and narration) replaces whatever view was picked before it existed.
  useEffect(()=>{if(final?.file)setChosen("final");else if(project.config.audioEnabled&&project.narration)setChosen("film");},[final?.file,project.narration?.file,project.config.audioEnabled]);
  const view=chosen&&views.includes(chosen)?chosen:views[0];
  return {final,views,view,setChosen,streamFailed:()=>setStreamFailed(true)};
}

function NarratedFilm({project,src,audio}:{project:Project;src:string;audio:string}){
  const [seconds,setSeconds]=useState<number>();
  const [failed,setFailed]=useState(false);
  const {width,height,fps}=project.config;
  const scenes=useMemo(()=>filmCaptions(project),[project]);
  const frames=totalFrames(scenes);
  if(failed)return <p role="alert">Could not load the Blender film. Refresh to retry.</p>;
  if(!seconds)return <video muted preload="metadata" src={src} onError={()=>setFailed(true)}
    onLoadedMetadata={event=>setSeconds(event.currentTarget.duration)}/>;
  return <Player component={Video} controls style={{width:"100%",height:"100%"}}
    compositionWidth={width} compositionHeight={height} fps={fps} durationInFrames={frames}
    inputProps={{project:{...project,scenes},background:src,filmRate:seconds*fps/frames,narrationUrl:audio}}/>;
}

function Viewer({project,status,final,view,setStreamFailed}:{project:Project;status:BlenderStatus;final:ReturnType<typeof useViews>["final"];view?:View;setStreamFailed:()=>void}){
  const [shot,setShot]=useState<number>();
  const preview=shot&&status.previews.includes(shot)?shot:status.previews[0];
  const names=viewNames;
  const film=blenderUrl(project,`/video?v=${project.blender?.builtAt??status.completedFrames}`);
  const audio=project.config.audioEnabled&&project.narration
    ?profileUrl(`/api/projects/${project.id}/narration?file=${encodeURIComponent(project.narration.file)}`):undefined;
  return <div className={`blender-viewer${view==="previews"?" with-thumbs":""}`}>
    <div className="blender-viewport" style={{aspectRatio:`${project.config.width} / ${project.config.height}`}}>
      {!view&&<div className="blender-empty"><Box size={28}/><strong>No frames yet</strong><small>Build the Blender scene, then render. Frames appear here as Blender saves them.</small></div>}
      {view==="final"&&final&&<video key={final.file} controls playsInline src={profileUrl(`/api/projects/${project.id}/video/${final.file}`)}/>}
      {view==="film"&&(audio?<NarratedFilm key={film+audio} project={project} src={film} audio={audio}/>:
        <video key={film} controls playsInline muted src={film}/>)}
      {view==="live"&&<LiveStream project={project} seconds={status.previewSeconds} onFail={setStreamFailed}/>}
      {view==="frame"&&status.lastFrame&&<img alt={`Frame ${status.lastFrame}`} src={blenderUrl(project,`/frame/${status.lastFrame}`)}/>}
      {view==="previews"&&preview&&<img alt={`Preview of frame ${preview}`} src={blenderUrl(project,`/shot/${preview}?v=${status.previews.length}`)}/>}
      {view&&<span className="blender-tag">{names[view].toUpperCase()}</span>}
    </div>
    {view==="previews"&&<div className="blender-thumbs">{status.previews.map(frame=><button key={frame} type="button" aria-pressed={frame===preview} onClick={()=>setShot(frame)}>
      <img alt="" loading="lazy" src={blenderUrl(project,`/shot/${frame}?v=${status.previews.length}`)}/><span>{fmt(frame)}</span></button>)}</div>}
    <p className="dim">{view==="live"?`${status.previewSeconds}s of ${fmt(status.totalFrames/project.config.fps)}s rendered · ${project.config.fps} fps · full resolution`:
      view==="frame"?`Frame ${fmt(status.lastFrame??0)} of ${fmt(status.totalFrames)}`:
      view==="previews"?"CPU review stills from the build: first, middle and last frame of every shot.":
      view==="film"?(audio?"Selected voiceover · current captions":"Silent Blender film."):view==="final"?`${final?.hasAudio?"Narration included":"Silent"} · captions embedded`:""}</p>
  </div>;
}

export function BlenderStudio({project,run,cancel,busy,readOnly}:{project:Project;run:Run;cancel:()=>Promise<void>;busy:boolean;readOnly?:boolean}){
  const {status,error}=useBlenderStatus(project);
  const job=project.job;
  const running=job?.state==="running";
  const rendering=running&&job?.task==="render";
  const building=running&&job?.task==="scenes";
  const views=useViews(project,status);
  if(!status)return <div className="blender-studio"><p className="dim">{error||"Loading the Blender workspace…"}</p></div>;
  const finished=status.video&&!status.current;
  const percent=finished?100:status.totalFrames?100*status.completedFrames/status.totalFrames:0;
  const shot=status.shots.find(item=>item.id===status.currentShot);
  const approved=project.scriptApproved&&project.scenes.length>0&&project.scenes.every(scene=>scene.approved);
  const canRender=status.built&&status.current&&status.hasScene;
  const stage=running?job!.label:status.stage;
  const elapsed=status.renderSeconds;
  const missing=[!status.tools.blender&&"Blender",!status.tools.ffmpeg&&"FFmpeg/FFprobe"].filter(Boolean);
  return <div className="blender-studio">
    <Viewer project={project} status={status} final={views.final} view={views.view} setStreamFailed={views.streamFailed}/>
    <div className="blender-side">
      <section className="blender-panel">
        <div className="blender-panel-head"><h3>Render monitor</h3><span className={`run-status ${running?"live":job?.state==="failed"?"failed":""}`}><i/> {stage}</span></div>
        <div className="progress-summary"><div><span>{percent.toFixed(2)}</span><small>%</small></div>
          <div><strong>{finished?"Film ready":`${fmt(status.completedFrames)} / ${fmt(status.totalFrames)} frames`}</strong>
            <small>{finished?`${fmt(status.totalFrames)} frames after retiming`:status.shots.length?`Shot ${status.currentShot} / ${status.shots.length}${shot?` · ${shot.title}`:""}`:"Waiting for the storyboard"}</small></div></div>
        <div className="blender-bar" role="progressbar" aria-label="Render progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Number(percent.toFixed(2))}><div style={{width:`${percent}%`}}/></div>
        <div className="metric-grid">
          <div><span>Completed</span><strong>{fmt(status.completedFrames)}</strong></div>
          <div><span>Remaining</span><strong>{finished?"0":fmt(status.totalFrames-status.completedFrames)}</strong></div>
          <div><span>Avg / frame</span><strong>{status.averageFrameSeconds==null?"—":`${status.averageFrameSeconds.toFixed(2)}s`}</strong></div>
          <div><span>Elapsed</span><strong>{timeLabel(elapsed)}</strong></div>
          <div><span>ETA</span><strong>{rendering&&job?.eta!=null?timeLabel(job.eta):timeLabel(status.etaSeconds)}</strong></div>
          <div><span>Duration</span><strong>{timeLabel(status.totalFrames/project.config.fps)}</strong></div>
        </div>
        <div className="frame-check"><span className={status.completedFrames?"online":"pending"}/><div>
          <strong>{status.video?"Blender film verified":status.completedFrames?`Saved frames: ${fmt(status.completedFrames)}`:canRender?"Scene validated":"No rendered frames yet"}</strong>
          <small>{status.events[0]?.message??"Each completed frame is validated and saved separately, so a paused render resumes where it stopped."}</small></div></div>
        {missing.length>0&&<p className="error-text">Install {missing.join(" and ")} on the studio host to use Blender mode.</p>}
        {status.built&&!status.current&&<p className="error-text">{status.video?"Use the existing film for the new timing, or rebuild to change the visuals.":"The storyboard or canvas changed. Rebuild the scene before rendering."}</p>}
        {status.built&&status.current&&!status.hasScene&&<p className="error-text">This studio has no copy of the Blender scene. Rebuild it here to render.</p>}
        {!readOnly&&<div className="button-row">
          {running?<button className="button secondary" onClick={()=>void cancel()}><Pause size={15}/> {rendering?"Pause":"Stop"}</button>:<>
            <button className={canRender?"button secondary":"button primary"} disabled={busy||!approved||missing.length>0}
              title={approved?undefined:"Approve the script and every storyboard scene first."}
              onClick={()=>void run("scenes")}><Sparkles size={15}/> {status.built?"Rebuild scene":"Build scene"}</button>
            {status.video&&project.config.audioEnabled&&project.narration&&(status.canExportFilm?
              <button className="button primary" disabled={busy} onClick={()=>void run("render",{reuseFilm:true})}>Export with selected audio</button>:
              <small>Restart the studio server once to enable Export with selected audio.</small>)}
            <button className={canRender?"button primary":"button secondary"} disabled={busy||!canRender||missing.length>0}
              onClick={()=>void run("render")}>{status.completedFrames&&!status.video?<><RotateCcw size={15}/> Resume render</>:<><Play size={15}/> Render</>}</button>
          </>}
        </div>}
        {building&&<p className="dim">The build runs Codex, CPU previews and Blender validation. It can take several minutes.</p>}
        <div className="blender-links">
          {status.hasScene&&<a href={blenderUrl(project,"/scene.blend")}><ArrowDownToLine size={14}/> Blender project</a>}
          {status.video&&<a href={blenderUrl(project,"/video")} download><Film size={14}/> Silent film</a>}
          <a href={blenderUrl(project,"/log")} target="_blank" rel="noreferrer"><FileText size={14}/> Worker log</a>
        </div>
      </section>
      {views.views.length>1&&<section className="blender-panel">
        <div className="blender-panel-head"><h3>Preview</h3></div>
        <div className="blender-views" role="group" aria-label="Preview source">{views.views.map(item=>
          <button key={item} type="button" aria-pressed={item===views.view} onClick={()=>views.setChosen(item)}>{viewNames[item]}</button>)}</div>
      </section>}
      <section className="blender-panel blender-lead">
        <img src="/blender/lead-sheet.png" alt={`${status.lead.name} reference poses`}/>
        <div><strong>Locked lead · {status.lead.name}</strong><small>{status.lead.description} Every Blender reel stages this character; supporting cast uses the same stick style.</small></div>
      </section>
    </div>
  </div>;
}
