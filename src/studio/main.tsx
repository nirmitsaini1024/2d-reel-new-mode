import {assignVoices,speakerKey} from "../schemas/bean-voices";
import {activeProfile,profileUrl,projectKey} from "../studio/profile";
import {styles,styleNames,styleImages} from "../motion/schema";
import {MotionThumbnail} from "../motion/thumbnail";
import {recordings} from "../schemas/recordings";
import {visibleExports} from "../schemas/exports";
import {AllVideosPage,IntegrationsPage,PublishingPage} from "./publishing";
import {BlenderStudio,shotRender,shotThumbnail,useBlenderStatus} from "./blender";
import {hasForegroundArtwork} from "../schemas/illustration";
import {durationPresets,scriptPacing} from "../schemas/script-timing";
import React,{useCallback,useEffect,useEffectEvent,useRef,useState,useSyncExternalStore} from "react";
import {createRoot} from "react-dom/client";
import {Player,type PlayerRef} from "@remotion/player";
import {Activity, ArrowDownToLine, ArrowLeft, ArrowRight, ArrowUpRight, BookOpen, CalendarClock, Captions, Check, ChevronDown, ChevronLeft, ChevronRight, Clapperboard, Copy, Crosshair, Film, FolderOpen, Gauge, Grid2X2, Layers3, ListVideo, LoaderCircle, Maximize, Minimize, Minus, Moon, Sun, PanelRight, Pause, Pencil, Play, Plus, RotateCcw, Scissors, Search, Settings2, SkipBack, SkipForward, Sparkles, Square, Terminal, Text, Trash2, Volume2, VolumeX, X} from "lucide-react";
import {type Caption,type Config,type Project,type Scene,type Task,canResumeRender,configSchema,exportDefaults,maxDurationSeconds,defaultVoiceSettings,projectNameSchema,isProjectPublished,presets,providerNames,providers,totalFrames,type Provider} from "../schemas/project";
import {withDuration} from "../schemas/timeline";
import {applyProjectPoll,knownArtwork,type ProjectPoll} from "../schemas/project-poll";
import {MetroArt} from "../remotion/metro";
import {VectorDesign,Video} from "../remotion/composition";
import {webglAvailable} from "../remotion/three";
import "./studio.css";

const homeStages=[
  {name:"All videos",icon:Film,key:"videos"},
  {name:"Scheduled",icon:CalendarClock,key:"scheduled"},
  {name:"Integrations",icon:Settings2,key:"integrations"},
] as const;
const projectStages=[
  {name:"Project settings",icon:Settings2,key:"settings"},
  {name:"Research",icon:BookOpen,key:"research"},
  {name:"Script",icon:Text,key:"script"},
  {name:"Storyboard",icon:Grid2X2,key:"storyboard"},
  {name:"Scenes",icon:Layers3,key:"scenes"},
  {name:"Assets",icon:FolderOpen,key:"assets"},
  {name:"Captions",icon:Captions,key:"captions"},
  {name:"Render settings",icon:Gauge,key:"render"},
  {name:"Publishing",icon:ArrowUpRight,key:"publishing"},
] as const;
type ProjectPage=typeof projectStages[number]["key"];
type Page=ProjectPage|typeof homeStages[number]["key"];
type Route={page:Page;projectId?:string;sceneId?:string};
const isProjectPage=(page:Page):page is ProjectPage=>projectStages.some(({key})=>key===page);

if(activeProfile==="main"&&!localStorage.getItem(projectKey)){
  const legacy=localStorage.getItem("framecraft-project");
  if(legacy){localStorage.setItem(projectKey,legacy);localStorage.removeItem("framecraft-project");}
}


function readRoute():Route {
  const {pathname,search}=window.location;
  const params=new URLSearchParams(search);
  const pathPage=[...homeStages,...projectStages].find(({key})=>pathname===`/${key}`||pathname===`/${key}/`)?.key;
  const legacyPage=pathname==="/"
    ?(["integrations","script"] as const).find(key=>params.has(key)):undefined;
  const page=pathPage??legacyPage??"videos";
  const projectId=isProjectPage(page)?params.get("project")??undefined:undefined;
  const sceneId=page==="assets"?params.get("scene")??undefined:undefined;
  return {page,projectId,sceneId};
}

type Summary={id:string;config:Config;count:number;updatedAt:string;published:boolean;scheduled:boolean;latestExport?:string;job?:string;renderProgress?:number;reels?:{id:string;episode:number}[]};
type ProviderStatus={available:boolean;authenticated:boolean;supported:boolean;version:string;research:boolean};
type Status={providers:Record<Provider,ProviderStatus>;workers?:boolean;readOnly?:boolean;projectTrash?:boolean};
type RunOptions={onlyStage?:boolean;regenerateAudio?:boolean;sceneId?:string;scriptIndex?:number;prompt?:string;draft?:boolean;concurrency?:number;quality?:number;autoRender?:boolean;reuseFilm?:boolean;resumeRender?:boolean};
type Edit=(value:Record<string,unknown>)=>Promise<boolean>;
type Run=(task:Task,options?:RunOptions)=>Promise<void>;
type RendererPreference=Config["preferredRenderer"];
type SwitchRenderer=(options:{renderer:RendererPreference;sceneId?:string;stopCurrent?:boolean;autoRender?:boolean;prompt?:string})=>Promise<void>;
const rendererOptions:RendererPreference[]=["auto","2d","3d","hybrid"];
const humorOptions=["Straight","A little humor","Playful","Running joke","Absurd comedy"];

async function api<T>(endpoint:string,method="GET",body?:unknown,version?:string):Promise<T> {
  const response=await fetch(profileUrl(`/api${endpoint}`),{method,headers:{...(body===undefined?{}:{"Content-Type":"application/json"}),...(version?{"If-Match":JSON.stringify(version)}:{})},body:body===undefined?undefined:JSON.stringify(body)});
  if(!response.ok){
    const error=await response.json().catch(()=>null);
    throw new Error(error?.error??`Request failed (${response.status})`);
  }
  return response.status===202&&response.headers.get("content-length")==="8"?undefined as T:response.json();
}
const format=(frame:number,fps:number)=>{
  const seconds=Math.floor(frame/fps);
  return `${String(Math.floor(seconds/60)).padStart(2,"0")}:${String(seconds%60).padStart(2,"0")}`;
};
const frameTime=(frame:number,fps:number)=>`${format(frame,fps)}:${String(frame%fps).padStart(2,"0")}`;
function createPlaybackPosition(){
  let frame=0;
  const listeners=new Set<()=>void>();
  return {
    getFrame:()=>frame,
    setFrame:(next:number)=>{
      if(frame===next)return;
      frame=next;
      listeners.forEach(listener=>listener());
    },
    subscribe:(listener:()=>void)=>{
      listeners.add(listener);
      return ()=>{listeners.delete(listener);};
    },
  };
}
type PlaybackPosition=ReturnType<typeof createPlaybackPosition>;
const rendererName={ "2d":"2D motion", "3d":"3D scene", hybrid:"Hybrid" };
const swatches=["var(--violet)","var(--teal)","var(--amber)","var(--blue)","var(--rose)"];

function IconButton({label,children,onClick,active=false,disabled=false}:{label:string;children:React.ReactNode;onClick?:()=>void;active?:boolean;disabled?:boolean}) {
  return <button type="button" className={`icon-button ${active?"active":""}`} aria-label={label} title={label} onClick={onClick} disabled={disabled}>{children}</button>;
}
function Field({title,children}:{title:string;children:React.ReactNode}) {
  return <label className="field"><span>{title}</span>{children}</label>;
}
function Empty({title,text,action}:{title:string;text:string;action?:React.ReactNode}) {
  return <div className="empty"><Clapperboard size={30}/><h2>{title}</h2><p>{text}</p>{action}</div>;
}

function PlaybackTime({position,fps,frames}:{position:PlaybackPosition;fps:number;frames:number}){
  const frame=useSyncExternalStore(position.subscribe,position.getFrame);
  return <div className="time-display"><strong>{frameTime(frame,fps)}</strong><span> / {format(frames,fps)}</span></div>;
}

const themeKey="framecraft-studio-theme";
type Theme="light"|"dark";

function ThemeSwitcher(){
  const [theme,setTheme]=useState<Theme>(()=>document.documentElement.dataset.theme==="dark"?"dark":"light");
  function apply(next:Theme){
    const root=document.documentElement;
    root.dataset.theme=next;
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content",getComputedStyle(root).getPropertyValue("--panel").trim());
    setTheme(next);
  }
  useEffect(()=>{
    function sync(event:StorageEvent){
      if(event.key===themeKey||event.key===null)apply(event.newValue==="dark"?"dark":"light");
    }
    window.addEventListener("storage",sync);
    return ()=>window.removeEventListener("storage",sync);
  },[]);
  return <div className="theme-switch" role="group" aria-label="Appearance">
    {(["light","dark"] as const).map(mode=>{
      const Icon=mode==="light"?Sun:Moon;
      const label=mode==="light"?"Light":"Dark";
      return <button type="button" key={mode} aria-pressed={theme===mode} aria-label={label+" mode"}
        onClick={()=>{
          apply(mode);
          try{localStorage.setItem(themeKey,mode);}catch{/* Storage may be blocked. */}
        }}>
        <Icon size={16} aria-hidden="true"/>
      </button>;
    })}
  </div>;
}

function Studio() {
  const [snapshot,setProject]=useState<Project>();
  const [projects,setProjects]=useState<Summary[]>([]);
  const [status,setStatus]=useState<Status>();
  const [route,setRoute]=useState(readRoute);
  const page=route.page;
  const home=!isProjectPage(page);
  const project=!home&&(!route.projectId||snapshot?.id===route.projectId)?snapshot:undefined;
  const [selection,setSelection]=useState("");
  const [timelineSceneId,setTimelineSceneId]=useState<string>();
  const [modal,setModal]=useState<"new"|"export"|"rename"|null>(null);
  const [projectMenu,setProjectMenu]=useState(false);
  const [deleteTarget,setDeleteTarget]=useState<Summary|null>(null);
  const [deleteError,setDeleteError]=useState("");
  const [loaded,setLoaded]=useState(false);
  const [tab,setTab]=useState<"properties"|"generation">("properties");
  const [notice,setNotice]=useState("");
  const [working,setWorking]=useState(false);
  const [position]=useState(createPlaybackPosition);
  const [scrubbing,setScrubbing]=useState(false);
  const [playing,setPlaying]=useState(false);
  const [fullscreen,setFullscreen]=useState<"native"|"expanded"|null>(null);
  const [rate,setRate]=useState(1);
  const [volume,setVolume]=useState(1);
  const [uploading,setUploading]=useState<string|null>(null);
  const restoreVolume=useRef(1);
  const [safe,setSafe]=useState(false);
  const [zoom,setZoom]=useState(1);
  const [space,setSpace]=useState({width:800,height:490});
  const [inspector,setInspector]=useState(()=>!window.matchMedia("(max-width:620px)").matches);
  const [webgl,setWebgl]=useState(true);
  const player=useRef<PlayerRef>(null);
  const preview=useRef<HTMLDivElement>(null);
  const previewPanel=useRef<HTMLElement>(null);
  const projectDropdown=useRef<HTMLDivElement>(null);
  const projectSelector=useRef<HTMLButtonElement>(null);
  const lastFetch=useRef(0);
  const report=(error:unknown)=>setNotice(error instanceof Error?error.message:String(error));
  const refresh=useCallback(()=>api<Summary[]>("/projects").then(setProjects).catch(report),[]);
  const setPage=useCallback((page:Page,{sceneId,projectId,replace=false}:{sceneId?:string;projectId?:string;replace?:boolean}={})=>{
    const url=new URL(window.location.href);
    const id=projectId??readRoute().projectId;
    url.pathname=page==="videos"?"/":`/${page}`;
    for(const key of ["scene","project","integrations","script"])url.searchParams.delete(key);
    if(isProjectPage(page)&&id)url.searchParams.set("project",id);
    if(page==="assets"&&sceneId)url.searchParams.set("scene",sceneId);
    if(url.href!==window.location.href){
      if(replace)window.history.replaceState(null,"",url);
      else window.history.pushState(null,"",url);
    }
    setRoute(readRoute());
  },[]);
  const goHome=()=>{
    ++lastFetch.current;
    setProject(undefined);setProjectMenu(false);setPlaying(false);setFullscreen(null);
    setPage("videos");
  };
  useEffect(()=>{
    const restore=()=>{
      const next=readRoute();
      ++lastFetch.current;
      if(!isProjectPage(next.page)){
        setProject(undefined);setPlaying(false);setFullscreen(null);
      }
      setProjectMenu(false);
      setRoute(next);
    };
    window.addEventListener("popstate",restore);
    return ()=>window.removeEventListener("popstate",restore);
  },[]);
  const selectProject=useCallback(async (id:string,options?:{page:ProjectPage;sceneId?:string;replace?:boolean})=>{
    const version=++lastFetch.current;
    const p=await api<Project>(`/projects/${encodeURIComponent(id)}`);
    if(version!==lastFetch.current) return;
    const initial=p.id==="metro"?92:0;
    setProject(p);setSelection(p.scenes[0]?.id??"");setTimelineSceneId(undefined);position.setFrame(initial);setPlaying(false);
    setPage(options?.page??(p.scenes.length?"scenes":"research"),{projectId:p.id,sceneId:options?.sceneId,replace:options?.replace});
    setProjectMenu(false);
    localStorage.setItem(projectKey,p.config.story?.rootId??id);
  },[position,setPage]);
  useEffect(()=>{
    void refresh().finally(()=>setLoaded(true));
    api<Status>("/status").then(setStatus).catch(report);
    setWebgl(webglAvailable());
  },[refresh]);
  const previousProjectId=!home&&!route.projectId&&loaded?localStorage.getItem(projectKey):null;
  const routeProjectId=route.projectId??(previousProjectId&&projects.some(item=>item.id===previousProjectId)?previousProjectId:
    (projects.find(item=>item.id==="metro")??projects[0])?.id);
  useEffect(()=>{
    if(!isProjectPage(page)||!loaded)return;
    if(!routeProjectId){setPage("videos",{replace:true});return;}
    if(project?.id===routeProjectId)return;
    const opening=selectProject(routeProjectId,{page,sceneId:route.sceneId,replace:true});
    const version=lastFetch.current;
    void opening.catch(error=>{
      if(version!==lastFetch.current)return;
      report(error);
      setPage("videos",{replace:true});
    });
  },[loaded,page,project?.id,route.sceneId,routeProjectId,selectProject,setPage]);
  useEffect(()=>{
    if(!status||status.workers)return;
    const timer=window.setInterval(()=>{
      api<{readOnly:boolean;workers:boolean}>("/access").then(access=>{
        if(access.workers!==status.workers||access.readOnly!==status.readOnly){
          setStatus(current=>current&&{...current,...access,projectTrash:!access.readOnly});
          void refresh();
        }
      }).catch(report);
    },10000);
    return ()=>clearInterval(timer);
  },[status?.readOnly,status?.workers,refresh]);
  useEffect(()=>{
    if(!projectMenu)return;
    void refresh();
    const timer=window.setInterval(()=>void refresh(),2000);
    const closeOutside=(event:PointerEvent)=>{
      if(event.target instanceof Node&&!projectDropdown.current?.contains(event.target))
        setProjectMenu(false);
    };
    const closeOnEscape=(event:KeyboardEvent)=>{
      if(event.key!=="Escape")return;
      setProjectMenu(false);
      if(projectDropdown.current?.contains(document.activeElement))projectSelector.current?.focus();
    };
    document.addEventListener("pointerdown",closeOutside,true);
    document.addEventListener("keydown",closeOnEscape);
    return ()=>{
      window.clearInterval(timer);
      document.removeEventListener("pointerdown",closeOutside,true);
      document.removeEventListener("keydown",closeOnEscape);
    };
  },[projectMenu,refresh]);
  const poll=useEffectEvent(async(isActive:()=>boolean)=>{
    if(!project)return;
    const version=lastFetch.current;
    const isCurrent=()=>isActive()&&lastFetch.current===version&&readRoute().projectId===project.id;
    try{
      const delta=await api<ProjectPoll>(`/projects/${project.id}/poll`,"POST",await knownArtwork(project));
      if(!isCurrent()||delta.snapshot.updatedAt<=project.updatedAt)return;
      const updated=applyProjectPoll(project,delta);
      setProject(current=>current?.id!==updated.id||current.updatedAt>=updated.updatedAt?current:updated);
      if(updated.job?.state!=="running"){
        void refresh();
        if(updated.config.autoProgress&&updated.job?.state==="completed"&&(updated.job.task==="scenes"||updated.job.task==="render")){
          if(readRoute().page==="research")setPage("scenes");
          setSelection(current=>current||updated.scenes[0]?.id||"");
        }
      }
    }catch(error){if(isCurrent())report(error);}
  });
  useEffect(()=>{
    if(!project||(project.job?.state!=="running"&&!project.sceneQueue?.length)) return;
    let active=true;
    let pending=false;
    const timer=window.setInterval(()=>{
      if(pending)return;
      pending=true;
      void poll(()=>active).finally(()=>{pending=false;});
    },700);
    return ()=>{active=false;clearInterval(timer);};
  },[project?.id,project?.job?.state,project?.sceneQueue?.length]);
  useEffect(()=>{
    const el=preview.current;
    if(!el)return;
    const resize=new ResizeObserver(([entry])=>setSpace({width:entry.contentRect.width,height:entry.contentRect.height}));
    resize.observe(el);return()=>resize.disconnect();
  },[page,project?.id]);
  useEffect(()=>{
    const instance=player.current;
    if(!instance)return;
    const onFrame=(event:{detail:{frame:number}})=>position.setFrame(event.detail.frame);
    const onPlay=()=>setPlaying(true),onPause=()=>setPlaying(false);
    instance.addEventListener("frameupdate",onFrame);
    instance.addEventListener("play",onPlay);instance.addEventListener("pause",onPause);instance.addEventListener("ended",onPause);
    return ()=>{
      instance.removeEventListener("frameupdate",onFrame);instance.removeEventListener("play",onPlay);
      instance.removeEventListener("pause",onPause);instance.removeEventListener("ended",onPause);
    };
  },[project?.id,project?.scenes.length,page,position]);
  useEffect(()=>{player.current?.setVolume(volume);},[volume,project?.id,project?.scenes.length,page]);
  const toggleVolume=()=>{
    if(volume>0){restoreVolume.current=volume;setVolume(0);}
    else setVolume(restoreVolume.current);
  };
  const assetScene=page==="assets"?project?.scenes.find(scene=>scene.id===route?.sceneId):undefined;
  const active=page==="assets"?assetScene:project?.scenes.find(s=>s.id===selection)??project?.scenes[0];
  const showTimeline=page==="scenes"&&!!project;
  const timelineHasNarration=showTimeline&&project?.narration&&project.config.audioEnabled;
  const showAssets=Boolean(assetScene||timelineSceneId&&active?.id===timelineSceneId);
  useEffect(()=>{
    if(page!=="assets"||!project)return;
    if(!assetScene){setPage("scenes",{replace:true});return;}
    setSelection(assetScene.id);
    setTimelineSceneId(assetScene.id);
  },[page,project?.id,assetScene?.id,setPage]);
  const fps=project?.config.fps??30;
  const frames=project?Math.max(1,totalFrames(project.scenes)):1;
  const seek=(value:number)=>{
    const next=Math.min(frames-1,Math.max(0,Math.round(value)));
    position.setFrame(next);player.current?.seekTo(next);
  };
  const choose=(scene:Scene,changePage=false,fromTimeline=false)=>{
    setSelection(scene.id);
    setTimelineSceneId(fromTimeline?scene.id:undefined);
    seek(scene.startFrame);
    if(changePage){
      setPage("scenes");
      setTab("properties");
    }
  };
  const toggle=()=>player.current?.toggle();
  const toggleFullscreen=async()=>{
    if(fullscreen==="expanded"){setFullscreen(null);return;}
    if(document.fullscreenElement===previewPanel.current&&document.fullscreenElement){
      await document.exitFullscreen();return;
    }
    try{
      if(!previewPanel.current?.requestFullscreen){setFullscreen("expanded");return;}
      await previewPanel.current.requestFullscreen();
    }catch{setFullscreen("expanded");}
  };
  useEffect(()=>{
    const onFullscreen=()=>setFullscreen(document.fullscreenElement===previewPanel.current&&document.fullscreenElement?"native":null);
    document.addEventListener("fullscreenchange",onFullscreen);
    return ()=>document.removeEventListener("fullscreenchange",onFullscreen);
  },[]);
  useEffect(()=>{
    if(fullscreen!=="expanded")return;
    const escape=(event:KeyboardEvent)=>{if(event.key==="Escape")setFullscreen(null);};
    window.addEventListener("keydown",escape);
    return ()=>window.removeEventListener("keydown",escape);
  },[fullscreen]);
  useEffect(()=>{
    const key=(event:KeyboardEvent)=>{
      if(event.code!=="Space"||event.target instanceof HTMLElement&&event.target.closest("input,textarea,select,button,[contenteditable]")||modal||page!=="scenes") return;
      event.preventDefault();player.current?.toggle();
    };
    window.addEventListener("keydown",key);return()=>window.removeEventListener("keydown",key);
  },[page,modal]);
  const edit=async (value:Record<string,unknown>,onError=report)=>{
    if(!project)return false;
    const version=lastFetch.current;
    setWorking(true);setNotice("");
    try{
      const path=`/projects/${project.id}`;
      const saved=value.op==="markPublished"
        ?await api<Project>(`${path}/published-mark`,"PUT",{published:value.published})
        // A running job changes the project every second, so a settings save that restarts it skips the version check.
        :value.op==="settings"?await api<Project>(`${path}/settings`,"PUT",{config:value.config,regenerate:value.regenerate},
          project.job?.state==="running"?undefined:project.updatedAt)
        :await api<Project>(path,"PATCH",value,project.updatedAt);
      if(version===lastFetch.current)setProject(current=>current&&current.updatedAt>saved.updatedAt?current:saved);
      void refresh();
      return true;
    }catch(error){onError(error);return false;}finally{setWorking(false);}
  };
  const run:Run=async(task,options={})=>{
    if(!project)return;
    const version=lastFetch.current;
    const backgroundAudio=task==="audio"&&project.job?.state==="running"&&project.job.task==="scenes";
    setWorking(true);setNotice("");
    try{
      const next=await api<Project>(`/projects/${project.id}/jobs`,"POST",{
        ...(project.config.story&&task==="research"?{autoRender:true}:{}),...options,task,
      },project.job?.state==="running"?undefined:project.updatedAt);
      if(version===lastFetch.current){
        setProject(current=>current?.id===next.id&&current.updatedAt>=next.updatedAt?current:next);
        if(!backgroundAudio&&(!options.sceneId||task!=="scenes"))setTab("generation");
      }
    }catch(error){report(error);}finally{setWorking(false);}
  };
  const changeRenderer:SwitchRenderer=async options=>{
    if(!project)return;
    const version=lastFetch.current;
    setWorking(true);setNotice("");
    try {
      const next=await api<Project>(`/projects/${project.id}/renderer`,"POST",options,project.job?.state==="running"?undefined:project.updatedAt);
      if(version===lastFetch.current){
        setProject(next);
        if(!options.sceneId){setPage("scenes");setTab("generation");setInspector(true);}
      }
    }catch(error){report(error);}finally{setWorking(false);}
  };
  const cancel=async()=>{
    if(!project)return;
    try {await api(`/projects/${project.id}/cancel`,"POST");}
    catch(error){report(error);}
  };
  const importModel=async(sceneId:string,file:File)=>{
    if(!project)return;
    const version=lastFetch.current;
    setWorking(true);setNotice("");
    try{
      const response=await fetch(profileUrl(`/api/projects/${project.id}/models/${sceneId}?name=${encodeURIComponent(file.name)}`),{
        method:"POST",headers:{"Content-Type":"application/octet-stream",...(project.job?.state==="running"?{}:{"If-Match":JSON.stringify(project.updatedAt)})},body:file,
      });
      const data=await response.json();
      if(!response.ok)throw new Error(data.error??"Could not import the model.");
      if(version===lastFetch.current)setProject(data);
    }catch(error){report(error);}finally{setWorking(false);}
  };
  const uploadNarration=async(file:File)=>{
    if(!project)return;
    const version=lastFetch.current;
    setUploading(project.id);setNotice("");
    try{
      const response=await fetch(profileUrl(`/api/projects/${project.id}/narration?name=${encodeURIComponent(file.name)}`),{
        method:"POST",headers:{"Content-Type":"application/octet-stream",...(project.job?.state==="running"?{}:{"If-Match":JSON.stringify(project.updatedAt)})},body:file,
      });
      const data=await response.json();
      if(!response.ok)throw new Error(data.error??"Could not attach narration.");
      if(version===lastFetch.current) setProject(current=>current&&current.updatedAt>data.updatedAt?current:data);
      void refresh();
    }catch(error){report(error);}finally{setUploading(null);}
  };
  const create=async(config:Config)=>{
    setWorking(true);
    try{
      const endpoint="/projects";
      const p=await api<Project>(endpoint,"POST",config);
      const {provider,voiceSettings,beanVoices,language,durationSeconds,captionStyle,fps,humor}=config;
      localStorage.setItem(defaultsKey,JSON.stringify({provider,voiceSettings,beanVoices,language,durationSeconds,captionStyle,fps,humor}));
      await selectProject(p.id);
      if(p.config.autoProgress){setTab("generation");setInspector(true);}
      setModal(null);void refresh();
    }finally{setWorking(false);}
  };
  const advanceStory=async(file:string)=>{
    if(!project)return;
    const version=lastFetch.current;
    setWorking(true);setNotice("");
    try{
      const next=await api<Project>(`/projects/${project.id}/story/advance`,"POST",{file},project.updatedAt);
      if(version===lastFetch.current){
        await selectProject(next.id);
        setTab("generation");setInspector(true);
      }
      void refresh();
    }catch(error){report(error);}finally{setWorking(false);}
  };
  const deleteProject=async()=>{
    if(!deleteTarget)return;
    setWorking(true);setDeleteError("");
    try{
      await api(`/projects/${deleteTarget.id}`,"DELETE",{confirm:true},deleteTarget.updatedAt);
      setDeleteTarget(null);
      const remaining=projects.filter(item=>item.id!==deleteTarget.id);
      setProjects(remaining);
      if(project?.id===deleteTarget.id){
        localStorage.removeItem(projectKey);
        if(readRoute().projectId===deleteTarget.id)goHome();
      }
      void refresh();
    }catch(error){setDeleteError(error instanceof Error?error.message:String(error));}
    finally{setWorking(false);}
  };
  const busy=!!project&&uploading===project.id||!!status?.readOnly||working||project?.job?.state==="running";
  const provider=project?.config.provider??"codex";
  const cli=status?.providers[provider];
  const finished=(key:Page)=>key==="research"?!!project?.research:key==="script"?!!project?.scriptApproved:key==="storyboard"?!!project?.scenes.length&&project.scenes.every(s=>s.approved):key==="scenes"?project?.config.generationMode==="blender"?Boolean(project.blender):project?.scenes.length&&project.scenes.every(s=>s.demo||project.designs[s.id]):false;
  const story=project?.config.story;
  const storyRoot=story?.rootId??project?.id;
  const storySummary=story?projects.find(item=>item.id===storyRoot):undefined;
  const reelIds=new Map<number,string>([
    ...(storyRoot?[[1,storyRoot] as const]:[]),
    ...(storySummary?.reels??[]).map(reel=>[reel.episode,reel.id] as const),
    ...(story&&project?[[story.episode,project.id] as const]:[]),
  ]);
  const storyFinal=story&&project?visibleExports(project).find(item=>item.label==="Final MP4"&&item.storyRevision):undefined;
  const fit=Math.min(space.height-29,(space.width-60)*(project?.config.height??1920)/(project?.config.width??1080));
  const fittedHeight=Math.max(160,fit);
  const aspect=project?project.config.width/project.config.height:9/16;
  return <div className={story&&!home?"app story-workspace":"app"}>
    <header className="topbar">
      <button className="brand" onClick={goHome} title="Framecraft home" aria-label="Framecraft home"><span className="brand-mark"><Film size={19}/></span><span>Framecraft<span className="brand-secondary"> Studio</span></span></button>
      <div className="top-division"/>
      <div ref={projectDropdown} className="project-dropdown">
        <button ref={projectSelector} className="project-selector" onClick={()=>setProjectMenu(open=>!open)} aria-expanded={projectMenu}><span>{storySummary?.config.name??project?.config.name??"Projects"}</span><ChevronDown size={14}/></button>
        {projectMenu&&<div className="dropdown" aria-label="Project history">
          <button disabled={status?.readOnly} onClick={()=>{setModal("new");setProjectMenu(false);}}><Plus size={16}/> New project</button>
          <div className="dropdown-heading">Projects</div>
          {projects.filter(item=>!item.published).map(item=>{
            const name=item.config.name==="Untitled explainer"?item.config.topic:item.config.name;
            const watch=item.latestExport?profileUrl(`/api/projects/${item.id}/video/${item.latestExport}`):item.id==="metro"?"/demo/metro-explainer.mp4":undefined;
            const rendering=item.renderProgress!==undefined?`Rendering ${Math.round(item.renderProgress*100)}%`:item.job==="Rendering"?"Rendering":null;
            const current=(storyRoot??project?.id)===item.id;
            return <div className={`project-menu-row${current?" current-project":""}`} key={item.id}>
              <button title={name} aria-current={current?true:undefined} onClick={()=>void selectProject(item.id).catch(report)}>
                <Film size={15}/><span>{name}</span>
                {rendering&&<small className="project-rendering"><LoaderCircle size={13} aria-hidden="true"/> {rendering}</small>}
              </button>
              {activeProfile==="main"&&item.scheduled&&<button type="button" className="project-scheduled" aria-label={`Scheduled to publish · ${name}`}
                title="View publishing schedule" onClick={()=>void selectProject(item.id,{page:"publishing"}).catch(report)}>Scheduled</button>}
              {watch&&<a href={watch} aria-label={`Watch ${name}`} title="Watch export" target="_blank" rel="noreferrer"><Play size={14}/></a>}
              {status?.projectTrash&&<button className="project-trash" aria-label={`Delete project: ${name}`} title="Delete project" onClick={()=>{
                setDeleteTarget(item);setDeleteError("");setProjectMenu(false);
              }}><Trash2 size={14}/></button>}
            </div>;
          })}
        </div>}
      </div>
      {project&&<IconButton label="Rename project" disabled={busy} onClick={()=>{setProjectMenu(false);setModal("rename");}}><Pencil size={15}/></IconButton>}
      {status?.readOnly?<span className="published-badge" role="status" title="An older server or migration is active. You can browse projects and download exports here.">Read only</span>:project&&(activeProfile==="main"&&isProjectPublished(project)?<span className="published-badge current-published">Published</span>:
        <div className="saved"><Check size={13}/><span>Saved</span></div>)}
      <div className="top-actions">
        {status?.workers===false&&!status.readOnly&&<span className="saved" title="Create and edit projects here. The other studio runs scheduled publishing.">Workers on another studio</span>}
        {!home&&<button className="cli-status" onClick={()=>{setTab("generation");setInspector(true);}} title={cli?.version}><span className={cli?.authenticated?"online":""}/><Terminal size={14}/> {providerNames[provider]} {cli?.authenticated?"connected":cli?"offline":"checking"}</button>}
        <ThemeSwitcher/>
        <button className={home?"button primary new-top":"button secondary new-top"} disabled={status?.readOnly} onClick={()=>setModal("new")}><Plus size={16}/> New project</button>
        {!home&&<button className="button primary" disabled={!project?.scenes.length||uploading===project?.id} onClick={()=>setModal("export")}><ArrowUpRight size={16}/> Export video</button>}
      </div>
    </header>
    {story&&!home&&<div className="story-toolbar">
        <label className="story-reel-selector">
          <span>Story Mode</span>
          <select aria-label="Story reel" value={story.episode} onChange={event=>{
            const id=reelIds.get(Number(event.target.value));
            if(id)void selectProject(id).catch(report);
          }}>
            {Array.from({length:story.total},(_,index)=>index+1).map(episode=><option key={episode} value={episode} disabled={!reelIds.has(episode)}>
              Reel {episode} of {story.total}{reelIds.has(episode)?"":" · Locked"}
            </option>)}
          </select>
        </label>
        {storyFinal&&project&&<a className="button secondary" target="_blank" rel="noreferrer"
          href={profileUrl(`/api/projects/${project.id}/video/${storyFinal.file}`)}>Watch reel</a>}
        {story&&project&&story.episode<story.total&&(project.storyApproval
          ?<button className="button secondary" onClick={()=>void advanceStory(project.storyApproval!.file)} disabled={busy}>Open next reel</button>
          :storyFinal&&<button className="button primary" onClick={()=>void advanceStory(storyFinal.file)} disabled={busy}>Approve &amp; start reel {story.episode+1}</button>)}

        {project?.scriptApproved&&project.scenes.some(scene=>scene.storyLeadVisible===undefined)&&<button className="button secondary"
          disabled={busy} onClick={()=>void run("storyboard",{autoRender:true})}>Regenerate with Story Scene</button>}
        {!storyFinal&&story.episode<story.total&&<span className="dim">Export and approve this reel to unlock the next.</span>}
    </div>}
    <div className="workbench">
      <aside className="sidebar">
        {!home&&<button className="nav-link back-home" aria-label="Back to home" title="Back to home" onClick={goHome}>
          <ArrowLeft size={17}/><span>Back to home</span>
        </button>}
        <div className="sidebar-heading"><span>{home?"HOME":"PROJECT"}</span>{home&&<button disabled={status?.readOnly} onClick={()=>setModal("new")} aria-label="Create project" title="Create project"><Plus size={15}/></button>}</div>
        <nav aria-label={home?"Home":"Project workspace"}>
          {(home?homeStages:projectStages).filter(({key})=>key!=="assets"||showAssets).map(({key,name,icon:Icon})=><button key={key} className={`nav-link ${page===key?"selected":""}`} aria-label={name} aria-current={page===key?"page":undefined} title={name} onClick={()=>setPage(key,{sceneId:key==="assets"?active?.id:undefined})}>
            <Icon size={17}/><span>{story&&key==="research"?"Story plan":name}</span>{key==="scenes"&&project?.scenes.length?<span className="nav-count">{project.scenes.length}</span>:finished(key)?<Check className="nav-check" size={14}/>:null}
          </button>)}
        </nav>
        {!home&&<button className="logs-link" onClick={()=>{setInspector(true);setTab(tab==="generation"?"properties":"generation");}}><Activity size={16}/> Generation activity {project?.job?.state==="running"&&<span className="online"/>}</button>}
      </aside>
      <main className={`main-workspace${showTimeline?" with-timeline":""}${timelineHasNarration?" with-narration":""}${page==="videos"||page==="scheduled"?" gallery-workspace":""}`}>
        {page==="videos"||page==="scheduled"?<AllVideosPage projects={loaded?projects:undefined} key={page} scheduledOnly={page==="scheduled"} openProject={id=>void selectProject(id).catch(report)} refreshProjects={refresh} readOnly={status?.readOnly}/>:page==="integrations"?<div className="workspace-page">
          <div className="panel-top"><div className="panel-title"><Settings2 size={18}/> Integrations</div></div>
          <div className="page-scroll"><IntegrationsPage/></div>
        </div>:<>
        <div className={`upper ${inspector?"":"no-inspector"}`}>
          <section ref={previewPanel} className={`center ${fullscreen?"preview-fullscreen":""} ${fullscreen==="expanded"?"preview-expanded":""}`}>
            {page==="scenes"&&project?.config.generationMode==="blender"?<>
              <div className="panel-top"><div className="panel-title"><Clapperboard size={18}/> Blender studio</div><div className="panel-tools">
                <span className="format-label">{project.config.width} × {project.config.height} · {project.config.fps} fps</span><span className="divider"/>
                <IconButton label="Toggle inspector" active={!inspector} onClick={()=>setInspector(v=>!v)}><PanelRight size={17}/></IconButton>
              </div></div>
              {project.scenes.length?<BlenderStudio key={project.id} project={project} run={run} cancel={cancel} busy={busy} readOnly={status?.readOnly}/>:
                <Empty title="Your Blender film starts here" text="Create and approve a storyboard. Its shots become the Blender shot plan." action={<button className="button primary" onClick={()=>setPage(project.script?"storyboard":"research")}>Open {project.script?"storyboard":"research"} <ArrowRight size={15}/></button>}/>}
            </>:page==="scenes"?<>
              <div className="panel-top"><div className="panel-title"><Clapperboard size={18}/> Preview</div><div className="panel-tools">
                <span className="format-label">{project?.config.aspectRatio??"9:16"}</span><span className="divider"/>
                <IconButton label="Toggle safe zones" active={safe} onClick={()=>setSafe(v=>!v)}><Crosshair size={17}/></IconButton>
                <IconButton label="Toggle inspector" active={!inspector} onClick={()=>setInspector(v=>!v)}><PanelRight size={17}/></IconButton>
              </div></div>
              <div className="viewport" ref={preview}>
                <div className="preview-meta"><span className="preview-dot"/>{project?.config.width??1080} × {project?.config.height??1920}</div>
                {project&&project.scenes.length>0?<div className="video-shell" style={{height:fittedHeight,width:fittedHeight*aspect}}>
                  <Player key={project.id} ref={player} component={Video}
                    inputProps={{project,safe,scrubbing,force2d:!webgl,narrationUrl:project.narration?profileUrl(`/api/projects/${project.id}/narration?file=${project.narration.file}`):undefined}} durationInFrames={frames} initialFrame={Math.min(position.getFrame(),frames-1)}
                    compositionWidth={project.config.width} compositionHeight={project.config.height} fps={fps} style={{width:"100%",height:"100%"}}
                    playbackRate={rate} loop acknowledgeRemotionLicense clickToPlay spaceKeyToPlayOrPause={false}
                    errorFallback={({error})=><Empty title="Preview unavailable" text={error.message}/>}/>
                </div>:<Empty title={project?"Your preview starts here":"Opening project"} text={project?"Create and approve a storyboard to see your scenes here.":"Loading the project workspace."} action={project&&<button className="button primary" onClick={()=>setPage(project.script?"storyboard":"research")}>Open {project.script?"storyboard":"research"} <ArrowRight size={15}/></button>}/>}
                {!webgl&&project?.scenes.some(s=>s.renderer!=="2d")&&<span className="fallback-label">2D preview fallback</span>}
              </div>
              <div className="playback">
                <PlaybackTime position={position} fps={fps} frames={frames}/>
                <div className="transport">
                  <IconButton label="First frame" onClick={()=>seek(0)}><SkipBack size={16}/></IconButton>
                  <IconButton label="Previous frame" onClick={()=>seek(position.getFrame()-1)}><ChevronLeft size={17}/></IconButton>
                  <button className="play-button" aria-label={playing?"Pause":"Play"} title="Play / pause (Space)" onClick={toggle} disabled={!project?.scenes.length}>{playing?<Pause size={15} fill="currentColor"/>:<Play size={15} fill="currentColor"/>}</button>
                  <IconButton label="Next frame" onClick={()=>seek(position.getFrame()+1)}><ChevronRight size={17}/></IconButton>
                  <IconButton label="Last frame" onClick={()=>seek(frames-1)}><SkipForward size={16}/></IconButton>
                </div>
                <div className="view-actions">{project?.narration&&<div className="audio-volume">
                    <IconButton label={volume===0?"Unmute narration":"Mute narration"} onClick={toggleVolume}>{volume===0?<VolumeX size={16}/>:<Volume2 size={16}/>}</IconButton>
                    <input aria-label="Narration volume" type="range" min={0} max={1} step={.01} value={volume} onChange={e=>setVolume(Number(e.target.value))}/>
                  </div>}<select aria-label="Playback speed" value={rate} onChange={e=>setRate(Number(e.target.value))}>{[.5,1,1.5,2].map(speed=><option key={speed} value={speed}>{speed}×</option>)}</select>
                  <IconButton label={fullscreen?"Exit fullscreen":"Fullscreen preview"} disabled={!project?.scenes.length} onClick={()=>void toggleFullscreen().catch(report)}>{fullscreen?<Minimize size={16}/>:<Maximize size={16}/>}</IconButton></div>
              </div>
            </>:project?<WorkspacePage key={page+project.id} page={page} project={project} active={active} busy={busy} canStartParallelAudio={!working&&!status?.readOnly} edit={edit} run={run} changeRenderer={changeRenderer} working={working} refreshProjects={refresh} choose={choose} importModel={importModel} uploadNarration={uploadNarration} uploading={uploading===project.id} setPage={setPage} showExport={()=>setModal("export")}/>:
              <Empty title="Opening project" text="Loading the project workspace."/>}
          </section>
          {inspector&&<aside className="inspector">
            <div className="inspector-tabs"><button className={tab==="properties"?"current":""} onClick={()=>setTab("properties")}><Settings2 size={15}/> Properties</button>
              <button className={tab==="generation"?"current":""} onClick={()=>setTab("generation")}><Sparkles size={15}/> Generation</button></div>
            {tab==="generation"?<Generation project={project} status={status} cancel={cancel} run={run} working={working} rendererSettings={()=>setPage("render")}/>:active&&project?
              <Properties key={JSON.stringify(active)+project.config.fps} scene={active} project={project} edit={edit} run={run} changeRenderer={changeRenderer} busy={busy} working={working} unqueue={async sceneId=>{
                const version=lastFetch.current;
                try{
                  const next=await api<Project>(`/projects/${project.id}/scene-queue/${sceneId}`,"DELETE");
                  if(version===lastFetch.current)setProject(next);
                }catch(error){report(error);}
              }}/>:
              <div className="inspector-empty"><Layers3 size={23}/><p>Scene properties appear here.</p></div>}
          </aside>}
        </div>
        {showTimeline&&<Timeline project={project} position={position} active={active?.id} zoom={zoom} setZoom={setZoom} seek={seek} setScrubbing={setScrubbing} select={(scene,changePage)=>choose(scene,changePage,true)} edit={edit} busy={busy}/>}
        </>}
      </main>
    </div>
    {notice&&<div className="toast" role="alert"><span>{notice}</span><IconButton label="Dismiss message" onClick={()=>setNotice("")}><X size={17}/></IconButton></div>}
    {modal==="new"&&<Modal title="New project" close={()=>{if(!working)setModal(null);}}>
      <SettingsForm onSave={create} disabled={working}/>
    </Modal>}
    {modal==="rename"&&project&&<RenameProject key={project.id} name={project.config.name} busy={busy} working={working}
      close={()=>setModal(null)} save={(name,onError)=>edit({op:"rename",name},onError)}/>}
    {deleteTarget&&<Modal title="Delete project?" close={()=>{if(!working)setDeleteTarget(null);}}>
      <div className="settings-form">
        <p>Move <strong>{deleteTarget.config.name==="Untitled explainer"?deleteTarget.config.topic:deleteTarget.config.name}</strong> and its local files to trash?</p>
        {deleteError&&<p className="error-text" role="alert">{deleteError}</p>}
        <div className="button-row">
          <button className="button secondary" disabled={working} onClick={()=>setDeleteTarget(null)}>Cancel</button>
          <button className="button danger" disabled={working} onClick={()=>void deleteProject()}>Delete project</button>
        </div>
      </div>
    </Modal>}
    {modal==="export"&&project&&<Modal title="Export video" close={()=>setModal(null)}><ExportForm project={project} active={active} busy={busy} run={run} cancel={cancel}/></Modal>}
  </div>;
}

function RendererRebuild({project,changeRenderer,working}:{project:Project;changeRenderer:SwitchRenderer;working:boolean}) {
  const [renderer,setRenderer]=useState<RendererPreference>(project.config.preferredRenderer);
  const [renderFinal,setRenderFinal]=useState(project.exports.some(exported=>exported.label==="Final MP4"));
  const [confirmation,setConfirmation]=useState(false);
  if(!project.scenes.length)return null;
  const active=project.job?.state==="running";
  const canStop=active&&project.job?.task==="scenes";
  const approved=project.scriptApproved&&project.scenes.every(scene=>scene.approved);
  return <div className="board-item publish-card">
    <h3>Rebuild all scene visuals</h3>
    <p>Use the approved script, storyboard, captions, and existing narration to regenerate the artwork.</p>
    {!project.config.story&&project.config.generationMode==="normal"&&<Field title="Renderer for all scenes"><select value={renderer} onChange={e=>{setRenderer(e.target.value as RendererPreference);setConfirmation(false);}}>
      {rendererOptions.map(value=><option key={value} value={value}>{value==="auto"?"Auto · Storyboard preference":rendererName[value]}</option>)}
    </select></Field>}
    <label className="checkbox"><input type="checkbox" checked={renderFinal} onChange={e=>setRenderFinal(e.target.checked)}/> Render a new final MP4 after rebuilding</label>
    {!approved&&<p className="dim">Approve the script and all storyboard scenes first.</p>}
    {active&&!canStop&&<p className="dim">Wait for this stage to finish before rebuilding the scenes.</p>}
    {confirmation&&canStop&&<p role="status">Stop the active scene pass and rebuild all {project.scenes.length} scenes with the selected renderer?</p>}
    <div className="button-row"><button className="button secondary" disabled={working||!approved||Boolean(active&&!canStop)} onClick={()=>{
      if(canStop&&!confirmation){setConfirmation(true);return;}
      setConfirmation(false);void changeRenderer({renderer,stopCurrent:Boolean(canStop),autoRender:renderFinal});
    }}>{canStop?confirmation?"Confirm stop and rebuild":"Stop and rebuild all scenes":"Rebuild all scenes"}</button>
    {confirmation&&<button className="button secondary" onClick={()=>setConfirmation(false)}>Back</button>}</div>
  </div>;
}

function Properties({scene,project,edit,run,changeRenderer,busy,working,unqueue}:{scene:Scene;project:Project;edit:Edit;run:Run;changeRenderer:SwitchRenderer;busy:boolean;working:boolean;unqueue:(sceneId:string)=>Promise<void>}) {
  const [draft,setDraft]=useState(scene);
  const [prompt,setPrompt]=useState("");
  const [alternate,setAlternate]=useState<RendererPreference|"current">("current");
  const index=project.scenes.findIndex(item=>item.id===scene.id);
  const changed=JSON.stringify(draft)!==JSON.stringify(scene);
  const field=<K extends keyof Scene>(key:K,value:Scene[K])=>setDraft(previous=>({...previous,[key]:value}));
  const saveScene=()=>edit({op:"scene",scene:draft});
  const queued=project.sceneQueue?.some(entry=>entry.sceneId===scene.id);
  const running=project.job?.state==="running";
  const ready=project.scriptApproved&&scene.approved;
  const design=project.designs[scene.id];
  const blank=design&&!hasForegroundArtwork(design,scene.background);
  const help=!project.scriptApproved?"Approve the script before generating scenes.":!scene.approved?"Approve this scene to generate its illustration.":
    running&&changed?"The current job must finish before unsaved scene settings can be applied.":queued?"Queued. The request will start after the current job.":
    running?"A project job is running. You can queue this scene.":blank?"The saved design has no visible foreground illustration. Regenerate it.":undefined;
  return <div className="property-body">
    <div className="scene-intro">
      <span className="scene-number" style={{"--scene":swatches[index%5]} as React.CSSProperties}><Layers3 size={14}/> Scene {String(index+1).padStart(2,"0")}</span>
      <h2>{scene.title}</h2>
      <div className="scene-status"><span className={scene.approved?"online":"pending"}/>{scene.approved?"Approved":"Awaiting approval"}<span>·</span>{format(scene.startFrame,project.config.fps)}–{format(scene.startFrame+scene.durationInFrames,project.config.fps)}</div>
    </div>
    <div className="property-group">
      <h3>Scene settings</h3>
      <div className="field-row">
        <Field title="Duration"><div className="suffix-input"><input aria-label="Scene duration" type="number" min={1/project.config.fps} max={maxDurationSeconds} step=".1"
          value={Number((draft.durationInFrames/project.config.fps).toFixed(2))} onChange={e=>{
            const duration=Math.round(Number(e.target.value)*project.config.fps);
            if(duration>0&&duration<=maxDurationSeconds*project.config.fps){try{setDraft(withDuration(draft,duration));}catch{}}
          }}/><span>sec</span></div></Field>
        {!project.config.story&&project.config.generationMode==="normal"&&<Field title="Renderer"><select value={draft.renderer} onChange={e=>field("renderer",e.target.value as Scene["renderer"])}>{Object.entries(rendererName).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></Field>}
      </div>
      <Field title="Background"><div className="color-input"><input aria-label="Background color" type="color" value={draft.background} onChange={e=>field("background",e.target.value)}/><span>{draft.background.toUpperCase()}</span></div></Field>
      <Field title="Visual direction"><textarea rows={3} value={draft.visualDescription} onChange={e=>field("visualDescription",e.target.value)}/></Field>
    </div>
    <div className="property-group properties-caption">
      <h3>Captions</h3>
      <div className="field-row">
        <Field title="Position"><select value={draft.captionPosition} onChange={e=>field("captionPosition",e.target.value as Scene["captionPosition"])}><option>bottom</option><option>middle</option><option>top</option></select></Field>
        <Field title="Preset"><select value={draft.captionStyle??""} onChange={e=>field("captionStyle",(e.target.value||null) as Scene["captionStyle"])}><option value="">Project default</option>{presets.map(name=><option key={name}>{name}</option>)}</select></Field>
      </div>
      <details><summary>Camera, motion and transition</summary>
        <div className="field-row">
          <Field title="Projection"><select value={draft.camera.type} onChange={e=>field("camera",{...draft.camera,type:e.target.value as Scene["camera"]["type"]})}><option>orthographic</option><option>perspective</option></select></Field>
          <Field title="Movement"><select value={draft.camera.movement} onChange={e=>field("camera",{...draft.camera,movement:e.target.value as Scene["camera"]["movement"]})}>{["static","pan","zoom","follow","orbit"].map(item=><option key={item}>{item}</option>)}</select></Field>
        </div>
        <Field title="Animation instructions"><textarea rows={3} value={draft.animation} onChange={e=>field("animation",e.target.value)}/></Field>
        <div className="field-row">
          <Field title="Transition"><select value={draft.transition.type} onChange={e=>field("transition",{type:e.target.value as Scene["transition"]["type"],durationInFrames:e.target.value==="cut"?0:Math.min(8,Math.floor(draft.durationInFrames/2))})}>{["cut","fade","wipe"].map(item=><option key={item}>{item}</option>)}</select></Field>
          <Field title="Frames"><input type="number" min={0} max={Math.floor(draft.durationInFrames/2)} value={draft.transition.durationInFrames} onChange={e=>field("transition",{...draft.transition,durationInFrames:Number(e.target.value)})}/></Field>
        </div>
      </details>
    </div>
    {changed&&<div className="save-strip"><button disabled={busy} className="button primary" onClick={()=>void saveScene()}><Check size={15}/> Save changes</button><button className="button secondary" onClick={()=>setDraft(scene)}>Reset</button></div>}
    <div className="property-group generator">
      <h3><Sparkles size={15}/> Scene generation</h3>
      <Field title="Regeneration instructions"><textarea placeholder="Describe what should change…" rows={2} value={prompt} onChange={e=>setPrompt(e.target.value)}/></Field>
      {!project.config.story&&project.config.generationMode==="normal"&&<Field title="Renderer for this regeneration"><select value={alternate} onChange={e=>setAlternate(e.target.value as RendererPreference|"current")}>
        <option value="current">Current · {rendererName[scene.renderer]}</option>
        {rendererOptions.map(value=><option key={value} value={value}>{value==="auto"?"Storyboard preference":rendererName[value]}</option>)}
      </select></Field>}
      {help&&<p className="dim" role="status">{help}</p>}
      <button className="button secondary wide" disabled={working||!ready||(running&&changed)} onClick={async()=>{
        if(changed&&!await saveScene())return;
        if(alternate==="current")void run("scenes",{sceneId:scene.id,prompt});
        else void changeRenderer({sceneId:scene.id,renderer:alternate,prompt});
      }}>
        <Sparkles size={15}/> {queued?"Update queued request":running?"Queue regeneration":scene.demo||design?"Regenerate scene":"Generate scene"}
      </button>
      {queued&&<button className="button secondary wide" onClick={()=>void unqueue(scene.id)}>Remove from queue</button>}
      {!scene.approved&&<button className="button secondary wide" disabled={busy||!project.scriptApproved} onClick={()=>void edit({op:"scene",scene:{...draft,approved:true}})}><Check size={15}/> Approve scene</button>}
    </div>
  </div>;
}

function elapsedLabel(ms:number) {
  const seconds=Math.max(0,Math.floor(ms/1000));
  return seconds<60?`${seconds}s`:`${Math.floor(seconds/60)}m ${String(seconds%60).padStart(2,"0")}s`;
}

function ProjectTimes({project}:{project:Project}) {
  const [now,setNow]=useState(Date.now());
  const live=project.timings?.some(entry=>entry.state==="running");
  useEffect(()=>{
    if(!live)return;
    const timer=window.setInterval(()=>setNow(Date.now()),1000);
    return ()=>clearInterval(timer);
  },[live]);
  const timings=project.timings??[];
  const stages=timings.filter(entry=>entry.kind!=="scene");
  const scenes=timings.filter(entry=>entry.kind==="scene");
  const end=(entry:typeof timings[number])=>entry.end?Date.parse(entry.end):now;
  const total=stages.reduce((sum,entry)=>sum+Math.max(0,end(entry)-Date.parse(entry.start)),0);
  const final=visibleExports(project).filter(item=>item.label==="Final MP4").at(0);
  const timeline=totalFrames(project.scenes)/project.config.fps||project.config.durationSeconds;
  const names={research:"Research",script:"Script",audio:"Voiceover",storyboard:"Storyboard",scenes:"Scene generation",scene:"Scene",render:"Export"};
  const row=(entry:typeof timings[number])=><div className="timing-row" key={entry.id}><span title={entry.title}>{entry.kind==="scene"?entry.title:names[entry.kind]}{entry.state==="failed"?" (failed)":entry.state==="cancelled"?" (cancelled)":""}</span><strong>{elapsedLabel(end(entry)-Date.parse(entry.start))}{entry.state==="running"?" · active":""}</strong></div>;
  return <section className="project-times"><h3>Production timing</h3>
    <div className="timing-row"><span>Video runtime</span><strong>{Number(timeline.toFixed(1))}s</strong></div>
    {final&&<div className="timing-row"><span>Project creation to export</span><strong>{elapsedLabel(Date.parse(final.date)-Date.parse(project.createdAt))}</strong></div>}
    {stages.length>0&&<div className="timing-row"><span>Recorded processing time</span><strong>{elapsedLabel(total)}</strong></div>}
    {stages.map(row)}
    {scenes.length>0&&<details open><summary>Individual scene timings</summary>{scenes.map(row)}</details>}
    {stages.length===0&&<p className="dim">Stage timings will be recorded on the next run.</p>}
  </section>;
}

function GenerationUsage({project}:{project:Project}) {
  const number=new Intl.NumberFormat();
  return <section className="generation-usage" aria-label="Video generation usage">
    <h3>Video generation usage</h3>
    {providers.filter(provider=>provider===project.config.provider||project.videoGenerationUsage?.[provider]).map(provider=>{
      const tokens=project.videoGenerationUsage?.[provider];
      return <div className="provider-usage" key={provider}>
        <strong>{providerNames[provider]}</strong>
        {tokens?<><span>{number.format(tokens.input+tokens.output)} tokens used</span>
          <small>{number.format(tokens.input)} input · {number.format(tokens.output)} output</small>
          {tokens.cachedInput>0&&<small>{number.format(tokens.cachedInput)} cached input</small>}
          {tokens.cacheWrite>0&&<small>{number.format(tokens.cacheWrite)} cache write</small>}
        </>:<small>No video generation tokens recorded yet.</small>}
      </div>;
    })}
    <small>Video generation’s share of the plan allowance is unavailable.</small>
  </section>;
}

function Generation({project,status,cancel,run,working,rendererSettings}:{project?:Project;status?:Status;cancel:()=>Promise<void>;run:Run;working:boolean;rendererSettings:()=>void}) {
  const job=project?.job;
  const provider=project?.config.provider??"codex";
  const cli=status?.providers[provider];
  return <div className="generation-panel">
    <div className="gen-status"><Terminal size={20}/><div><strong>{providerNames[provider]} CLI</strong><small>{cli?cli.version||"Not installed":"Checking local install"}</small></div></div>
    {cli&&!cli.authenticated&&<p className="dim">Sign in on the studio host with <code>codex login</code>.</p>}
    {cli?.authenticated&&!cli.supported&&<p className="dim">Update {providerNames[provider]} CLI for structured generation.</p>}
    {project&&<GenerationUsage project={project}/>}
    {job?.state==="running"&&<p className="dim">Provider changes apply to the next generation request.</p>}
    {job?<><div className="job-heading"><span className={job.state==="failed"?"pending":"online"}/><strong>{job.label}</strong><span>{Math.round(job.progress*100)}%</span></div>
      <progress max={1} value={job.progress}/>
      <div className="log" role="log">{job.logs.map((line,index)=><div key={index}>{line}</div>)}</div>
      {job.error&&<p className="error-text">{job.error}</p>}
      {!status?.readOnly&&job.state==="running"&&<button className="button secondary" onClick={()=>void cancel()}><Square size={14}/> Cancel job</button>}
      {!status?.readOnly&&(job.state==="failed"||job.state==="cancelled")&&(canResumeRender(job)?
        <button className="button secondary" disabled={working} onClick={()=>void run("render",{resumeRender:true})}><RotateCcw size={15}/> Resume render</button>:
        <button className="button secondary" disabled={working} onClick={()=>void run(job.task,{...job.options,sceneId:job.sceneId,scriptIndex:job.scriptIndex})}><RotateCcw size={15}/> Retry {job.task}</button>)}
    </>:<p className="dim">Research, generation and render activity will appear here.</p>}
    {!!project?.scenes.length&&project.config.generationMode!=="blender"&&<button className="button secondary" onClick={rendererSettings}>Renderer rebuild options</button>}
    {project&&<ProjectTimes project={project}/>}
  </div>;
}

function SplitAtPlayhead({position,scene,edit,busy}:{position:PlaybackPosition;scene?:Scene;edit:Edit;busy:boolean}){
  const frame=useSyncExternalStore(position.subscribe,position.getFrame);
  return <IconButton label="Split at playhead" onClick={()=>scene&&void edit({op:"split",sceneId:scene.id,frame:position.getFrame()-scene.startFrame})}
    disabled={!scene||busy||frame<=scene.startFrame||frame>=scene.startFrame+scene.durationInFrames}><Scissors size={16}/></IconButton>;
}

function TimelinePlayhead({position,length}:{position:PlaybackPosition;length:number}){
  const frame=useSyncExternalStore(position.subscribe,position.getFrame);
  return <div className="playhead" style={{left:`${Math.min(99.8,frame/length*100)}%`}}><i/></div>;
}

function Timeline({project,position,active,zoom,setZoom,seek,setScrubbing,select,edit,busy}:{project?:Project;position:PlaybackPosition;active?:string;zoom:number;setZoom:(value:number)=>void;seek:(frame:number)=>void;setScrubbing:(value:boolean)=>void;select:(scene:Scene,changePage?:boolean)=>void;edit:Edit;busy:boolean}) {
  const [dragging,setDragging]=useState("");
  const canvas=useRef<HTMLDivElement>(null);
  // Blender shots are the storyboard scenes, so their render progress is shown on the scene clips.
  const {status:blender}=useBlenderStatus(project?.config.generationMode==="blender"?project:undefined);
  const pendingSeek=useRef(0);
  const stopScrubbing=useCallback(()=>{
    cancelAnimationFrame(pendingSeek.current);
    setScrubbing(false);
  },[setScrubbing]);
  useEffect(()=>stopScrubbing,[project?.id,stopScrubbing]);
  const scenes=project?.scenes??[];
  const fps=project?.config.fps??30;
  const length=Math.max(1,totalFrames(scenes));
  const count=length/fps;
  const step=count>80?15:count>45?10:5;
  const tickCount=Math.floor(count/step)+1;
  const seekPointer=(clientX:number)=>{
    if(!canvas.current)return;
    const box=canvas.current.getBoundingClientRect();
    seek((clientX-box.left)/box.width*length);
  };
  const selected=scenes.find(s=>s.id===active);
  const narration=project?.config.audioEnabled?project.narration:undefined;
  return <section className="timeline">
    <div className="timeline-header">
      <div className="panel-title"><ListVideo size={17}/> Timeline <span className="timeline-count">{scenes.length} {scenes.length===1?"scene":"scenes"}</span></div>
      <div className="timeline-tools">
        <SplitAtPlayhead position={position} scene={selected} edit={edit} busy={busy}/>
        <IconButton label="Duplicate scene" onClick={()=>active&&void edit({op:"duplicate",sceneId:active})} disabled={!active||busy}><Copy size={15}/></IconButton>
        <span className="divider"/>
        <IconButton label="Zoom out timeline" onClick={()=>setZoom(Math.max(1,zoom-.25))}><Minus size={15}/></IconButton>
        <input aria-label="Timeline zoom" type="range" min={1} max={3} step=".25" value={zoom} onChange={e=>setZoom(Number(e.target.value))}/>
        <IconButton label="Zoom in timeline" onClick={()=>setZoom(Math.min(3,zoom+.25))}><Plus size={15}/></IconButton>
        <span className="zoom-value">{Math.round(zoom*100)}%</span>
      </div>
    </div>
    <div className="timeline-body">
      <div className="track-titles"><div/><span><Film size={14}/> Scenes</span><span><Captions size={14}/> Captions</span>{narration&&<span><Volume2 size={14}/> Narration</span>}</div>
      <div className="timeline-scroll">
      <div className="track-canvas" ref={canvas} style={{width:`${zoom*100}%`}}>
        <div className="ruler" onPointerDown={e=>{
            if(!e.isPrimary||e.button!==0)return;
            e.preventDefault();
            e.currentTarget.setPointerCapture(e.pointerId);
            setScrubbing(true);
            seekPointer(e.clientX);
          }}
          onPointerMove={e=>{
            if(!e.currentTarget.hasPointerCapture(e.pointerId))return;
            const clientX=e.clientX;
            cancelAnimationFrame(pendingSeek.current);
            pendingSeek.current=requestAnimationFrame(()=>seekPointer(clientX));
          }}
          onPointerUp={e=>{if(e.currentTarget.hasPointerCapture(e.pointerId)){stopScrubbing();seekPointer(e.clientX);}}}
          onLostPointerCapture={stopScrubbing}>
          {Array.from({length:tickCount},(_,index)=><span className="ruler-tick" key={index} style={{left:`${Math.min(98,index*step*fps/length*100)}%`}}>{format(index*step*fps,fps)}</span>)}
        </div>
        <div className="scene-track">
          {scenes.map((scene,index)=><div key={scene.id} className="scene-slot" style={{width:`${scene.durationInFrames/length*100}%`,"--scene":swatches[index%5]} as React.CSSProperties}
            onDragOver={e=>{if(!busy)e.preventDefault();}} onDrop={e=>{e.preventDefault();if(!busy&&dragging&&dragging!==scene.id)void edit({op:"move",sceneId:dragging,to:index});setDragging("");}}>
            <button draggable={!busy} onDragStart={()=>setDragging(scene.id)} onDragEnd={()=>setDragging("")} onClick={()=>select(scene,true)}
              className={`scene-clip ${active===scene.id?"chosen":""}`} aria-label={`Select scene ${index+1}: ${scene.title}`} title={shotRender(blender,index)?.label}>
              <span className="thumb" style={{background:scene.background}}>{project&&shotThumbnail(project,blender,index)?<img className="shot-thumb" alt="" loading="lazy" src={shotThumbnail(project,blender,index)}/>:scene.demo?<MetroArt kind={scene.demo} progress={.74}/>:project?.designs[scene.id]?.motion?<MotionThumbnail design={project.designs[scene.id].motion!} blank={scene.background} fallback={<Layers3 size={17}/>}/>:project?.designs[scene.id]?<VectorDesign design={project.designs[scene.id]} scene={scene} progress={.7}/>:<Layers3 size={17}/>}</span>
              <span className="clip-copy"><span>{String(index+1).padStart(2,"0")} <b>{scene.title}</b></span><small>{Number((scene.durationInFrames/fps).toFixed(1))}s</small></span>
              {scene.transition.type!=="cut"&&index>0&&<span className="transition" title={scene.transition.type}/>}
              {(()=>{const shot=shotRender(blender,index);return shot&&<span className={`shot-render${shot.current?" current":""}`} aria-hidden="true"><i style={{width:`${shot.done*100}%`}}/></span>;})()}
            </button>
          </div>)}
        </div>
        <div className="caption-track">
          {scenes.flatMap((scene,index)=>scene.captions.map((cue,ci)=><button className="caption-chip" key={`${scene.id}-${ci}`}
            title={cue.text} onClick={()=>{select(scene);seek(scene.startFrame+cue.startFrame);}} style={{left:`${(scene.startFrame+cue.startFrame)/length*100}%`,
              width:`calc(${(cue.endFrame-cue.startFrame)/length*100}% - 2px)`,"--scene":swatches[index%5]} as React.CSSProperties}>{cue.text}</button>))}
        </div>
        {narration&&<div className="narration-track">
          <button className="narration-clip" aria-label="Seek on narration track" title={narration.name}
            style={{width:`${Math.min(100,narration.durationSeconds*fps/length*100)}%`}}
            onClick={event=>event.detail?seekPointer(event.clientX):seek(0)}>
            <svg viewBox="0 0 320 24" preserveAspectRatio="none" aria-hidden="true">
              {narration.peaks.map((peak,i)=>{
                const height=2+20*Math.sqrt(peak);
                return <rect key={i} x={i*2} y={(24-height)/2} width={1.2} height={height} rx={.4}/>;
              })}
            </svg>
            <span>Narration</span>
          </button>
        </div>}
        {scenes.length>0&&<TimelinePlayhead position={position} length={length}/>}
      </div></div>
    </div>
  </section>;
}

function Modal({title,children,close}:{title:string;children:React.ReactNode;close:()=>void}) {
  const dialog=useRef<HTMLDialogElement>(null);
  useEffect(()=>{dialog.current?.showModal();},[]);
  return <dialog ref={dialog} className="modal" onCancel={e=>{e.preventDefault();close();}} onClick={e=>{if(e.target===dialog.current)close();}}>
    <div className="modal-content"><header><h2>{title}</h2><IconButton label="Close dialog" onClick={close}><X size={20}/></IconButton></header>{children}</div>
  </dialog>;
}

function RenameProject({name,busy,working,close,save}:{name:string;busy:boolean;working:boolean;close:()=>void;save:(name:string,onError:(error:unknown)=>void)=>Promise<boolean>}) {
  const [draft,setDraft]=useState(name);
  const [error,setError]=useState("");
  const cancel=()=>{if(!working)close();};
  return <Modal title="Rename project" close={cancel}>
    <form className="settings-form" onSubmit={async event=>{
      event.preventDefault();
      if(busy)return;
      const parsed=projectNameSchema.safeParse(draft);
      if(!parsed.success||parsed.data===name)return;
      setError("");
      if(await save(parsed.data,error=>setError(error instanceof Error?error.message:String(error))))close();
    }}>
      <Field title="Project name"><input required maxLength={projectNameSchema.maxLength??undefined} autoFocus
        disabled={working} value={draft} onChange={event=>setDraft(event.target.value)}/></Field>
      {error&&<p className="error-text" role="alert">{error}</p>}
      <div className="button-row">
        <button type="button" className="button secondary" disabled={working} onClick={cancel}>Cancel</button>
        <button className="button primary" disabled={busy||!draft.trim()||draft.trim()===name}>Save name</button>
      </div>
    </form>
  </Modal>;
}

const voiceControls=[
  ["stability","Stability"],["similarityBoost","Similarity"],["cloneStrength","Clone strength"],
] as const;
function VoiceSettings({value=defaultVoiceSettings,onChange}:{
  value:Config["voiceSettings"];onChange:(settings:Config["voiceSettings"])=>void;
}){
  return <details className="voice-settings">
    <summary>Eleven v4 voice settings</summary>
    {voiceControls.map(([key,label])=>{
      const percent=Math.round(value[key]*100);
      return <label key={key} className="field">
        <span>{label} · {percent}%</span>
        <input type="range" min={0} max={100} step={1} value={percent} aria-label={label} aria-valuetext={percent+"%"}
          onChange={event=>onChange({...value,[key]:event.target.valueAsNumber/100})}/>
      </label>;
    })}
    <small>Clone strength applies to professional voice clones. Changes apply the next time you generate audio. Saved recordings stay unchanged.</small>
    <button className="button secondary" type="button" onClick={()=>onChange(defaultVoiceSettings)}>Reset voice settings</button>
  </details>;
}

const defaultsKey="framecraft-"+activeProfile+"-defaults";
function creationDefaults(){
  try{
    const stored=JSON.parse(localStorage.getItem(defaultsKey)??"{}");
    const {provider,voiceSettings,beanVoices,language,durationSeconds,captionStyle,fps,humor}=
      configSchema.parse({...stored,name:"Defaults",topic:"Defaults"});
    return {provider,voiceSettings,beanVoices,language,durationSeconds,captionStyle,fps,humor};
  }catch{return {};}
}

function StoryVoices({draft,save}:{draft:Config;save:(value:NonNullable<Config["beanVoices"]>)=>void}){
  const voices=draft.beanVoices??{defaultId:"",speakers:[]};
  const {speakers,defaultId}=voices;
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState("");
  const player=useRef<HTMLAudioElement>(null);
  const update=(index:number,patch:Partial<typeof speakers[number]>)=>
    save({...voices,speakers:speakers.map((row,i)=>i===index?{...row,...patch}:row)});
  async function preview(voiceId:string){
    setLoading(true);setError("");
    try{
      const {audio}=await api<{audio:string}>("/voices/preview","POST",{voiceId:voiceId||defaultId,language:draft.language,voiceSettings:draft.voiceSettings});
      if(player.current){
        player.current.src="data:audio/mpeg;base64,"+audio;
        await player.current.play();
      }
    }catch(e){setError(e instanceof Error?e.message:String(e));}
    finally{setLoading(false);}
  }
  const listen=(id:string)=><button type="button" className="button secondary" disabled={loading} onClick={()=>void preview(id)}>Preview</button>;
  return <section className="content-stack">
    <h3>Character voices</h3>
    <Field title="Default ElevenLabs voice ID"><input value={defaultId} placeholder="Use server default (.env)" onChange={e=>save({...voices,defaultId:e.target.value})}/></Field>
    <div className="button-row">{listen(defaultId)}
      <button type="button" className="button secondary" disabled={!defaultId} onClick={()=>save({...voices,defaultId:""})}>Reset to .env</button>
    </div>
    <small>Matching names get priority. Other characters take unused voices from the top down. Blank IDs use the default above. Previews use ElevenLabs credits.</small>
    {speakers.map(({name,voiceId},i)=><div className="board-item" key={i}>
      <Field title={`Speaker ${i+1}`}><input required maxLength={60} placeholder="Character name" value={name} onChange={e=>update(i,{name:e.target.value})}/></Field>
      <Field title="Voice ID"><input placeholder="Use default voice" value={voiceId} onChange={e=>update(i,{voiceId:e.target.value})}/></Field>
      <div className="button-row">{listen(voiceId)}
        <button type="button" className="button secondary" onClick={()=>save({...voices,speakers:speakers.filter((_,j)=>j!==i)})}>Remove</button>
      </div>
    </div>)}
    <button type="button" className="button secondary" disabled={speakers.length>=24} onClick={()=>save({...voices,speakers:[...speakers,{name:"",voiceId:""}]})}><Plus size={14}/> Add speaker</button>
    <small>Saved voices are reused for new stories in this browser. After changes, check speakers in Script and regenerate audio.</small>
    <audio ref={player} controls style={{width:"100%"}}/>
    {error&&<p role="alert">{error}</p>}
  </section>;
}

const resolutions = [
  {width:720,height:1280,aspectRatio:"9:16"},
  {width:1080,height:1920,aspectRatio:"9:16"},
  {width:1280,height:720,aspectRatio:"16:9"},
  {width:1920,height:1080,aspectRatio:"16:9"},
  {width:1080,height:1080,aspectRatio:"1:1"},
  {width:1080,height:1350,aspectRatio:"4:5"},
] as const;

function SettingsForm({config,onSave,disabled,running=false}:{
  config?:Config;onSave:(value:Config,regenerate?:boolean)=>Promise<unknown>;disabled:boolean;running?:boolean;
}) {
  const [draft,setDraft]=useState<Config>(()=>config??configSchema.parse({
    name:"Untitled explainer",topic:"New explainer",autoProgress:true,...creationDefaults(),preferredRenderer:"auto",
  }));
  const storyDraft=useRef<Config | undefined>(undefined);
  const regularDraft=useRef<Config | undefined>(undefined);
  const [formError,setFormError]=useState("");
  const set=<K extends keyof Config>(key:K,value:Config[K])=>setDraft(p=>({...p,[key]:value}));
  const motion=draft.generationMode==="motion";
  // Motion and Blender fix the canvas and look; only Normal projects choose them freely.
  const fixedLook=draft.generationMode!=="normal";
  const resolutionPresets=resolutions.filter(size=>!fixedLook||size.aspectRatio==="9:16");
  const resolution=draft.width+"x"+draft.height;
  const normalSettings=useRef(draft);
  const [durationEmpty,setDurationEmpty]=useState(false);
  const captionField=<Field title="Caption preset"><select value={draft.captionStyle} onChange={e=>set("captionStyle",e.target.value as Config["captionStyle"])}>{presets.map(item=><option key={item}>{item}</option>)}</select></Field>;
  const targetDuration=durationEmpty?"":draft.targetDurationSeconds??draft.durationSeconds;
  const setDuration=(seconds:number|"")=>{
    if(seconds!==""&&seconds>maxDurationSeconds)return;
    setDurationEmpty(seconds==="");
    if(seconds!=="")setDraft(p=>({...p,durationSeconds:seconds,targetDurationSeconds:seconds}));
  };
  const regenerate=useRef(false);
  return <form className="settings-form" onSubmit={e=>{
    e.preventDefault();
    const again=regenerate.current;regenerate.current=false;
    if(again&&!confirm("Save these settings and regenerate everything? The research, script, storyboard and scenes are replaced"+(running?" and the current generation stops":"")+". Narration is regenerated if Eleven v4 narration is on."))return;
    const parsed=configSchema.safeParse(draft.story&&!config?
      {...draft,topic:draft.name,autoProgress:true,autoRender:true}:{...draft,sourceScript:draft.generationMode==="blender"?draft.sourceScript:undefined});
    if(!parsed.success){setFormError(parsed.error.issues.map(issue=>issue.message).join(" · "));return;}
    setFormError("");
    void (config?onSave(parsed.data,again):onSave(parsed.data)).then(()=>{
      if(draft.story&&config&&parsed.data.beanVoices)
        localStorage.setItem(defaultsKey,JSON.stringify({...creationDefaults(),beanVoices:parsed.data.beanVoices}));
    }).catch(error=>setFormError(error instanceof Error?error.message:String(error)));
  }}>
    <Field title="Project name"><input required value={draft.name} onChange={e=>set("name",e.target.value)}/></Field>
    {!config&&<div className="field"><span>Generation mode</span><div role="group" aria-label="Generation mode" className="button-row">
      {(["normal","motion","blender","story"] as const).map(mode=><button type="button" key={mode} aria-pressed={(draft.story?"story":draft.generationMode)===mode}
        className={"button "+((draft.story?"story":draft.generationMode)===mode?"primary":"secondary")} onClick={()=>{
          if(mode===(draft.story?"story":draft.generationMode))return;
          setFormError("");
          if(mode==="story"){
            regularDraft.current=draft;
            setDraft(storyDraft.current??{...draft,
              name:draft.name==="Untitled explainer"?"Untitled series":draft.name,
              generationMode:"motion",motionStyle:"story-scene",videoCategory:"general",
              aspectRatio:"9:16",width:1080,height:1920,preferredRenderer:"2d",visualStyle:"Story Scene",
              story:{episode:1,total:2,description:"",durations:[],previous:[]},
              instructions:draft.instructions,researchRequirements:"",sourceScript:undefined,
              autoProgress:true,autoRender:true,autoNarrate:true,
            });
            return;
          }
          if(draft.story)storyDraft.current=draft;
          const base=draft.story?regularDraft.current??normalSettings.current:draft;
          if(base.generationMode==="normal")normalSettings.current=base;
          const {aspectRatio,width,height,preferredRenderer,visualStyle}=normalSettings.current;
          setDraft({...base,story:undefined,blenderLead:undefined,generationMode:mode,autoNarrate:normalSettings.current.autoNarrate,...(mode==="normal"?
            {aspectRatio,width,height,preferredRenderer,visualStyle}:
            {aspectRatio:"9:16" as const,width:mode==="blender"?720:1080,height:mode==="blender"?1280:1920,preferredRenderer:"2d" as const,
              visualStyle:mode==="motion"?styleNames[base.motionStyle]:"Blender 3D sets with stick characters"})});
        }}>{{normal:"Normal",motion:"Motion",blender:"Blender",story:"Story"}[mode]}</button>)}
    </div></div>}
    {draft.generationMode==="blender"&&<section className="blender-mode">
      <strong>Blender 3D reel</strong>
      <Field title="Lead character"><select value={draft.blenderLead??"kabir"} onChange={e=>{
        const pip=e.target.value==="pip";
        setDraft({...draft,blenderLead:pip?"pip":"kabir",visualStyle:pip?
          "Playful 3D sets for kids with Pip, a golden mango with green leaves, a teal scarf and a star pin":"Blender 3D sets with stick characters"});
      }}>
        <option value="kabir">Kabir · Stick character</option>
        <option value="pip">Pip · Mango for kids’ reels</option>
      </select></Field>
      <img src={draft.blenderLead==="pip"?"/blender/pip-sheet.png":"/blender/lead-sheet.png"} alt="Selected lead in several poses"/>
      <small>The selected character stays consistent across shots. {config&&"Rebuild scenes after changing the lead. "}
        Vertical 9:16 · uses your research, script, narration, storyboard and captions · needs Blender 4.2 or newer and FFmpeg on the studio host.</small>
    </section>}
    {motion&&!draft.story&&<section>
      <strong>Motion visual style</strong>
      <div className="motion-styles">{styles.map(style=><button type="button" key={style} aria-pressed={draft.motionStyle===style}
        onClick={()=>setDraft({...draft,motionStyle:style,visualStyle:styleNames[style]})}>
        <img src={`/motion/${styleImages[style]}.jpg`} alt=""/>{styleNames[style]}
      </button>)}</div>
      <small>Vertical 9:16 · {config?"Rebuild scenes to apply a new style to existing artwork.":"Uses your storyboard, audio and captions."}</small>
    </section>}
    {draft.story?config?<Field title="Series description"><textarea readOnly rows={4} value={draft.story.description}/></Field>:<>
      <Field title="Series description"><textarea required minLength={1} maxLength={20000} rows={7}
        placeholder="Describe the whole story, including any events or endings you want in specific reels."
        value={draft.story.description} onChange={event=>set("story",{...draft.story!,description:event.target.value})}/></Field>
      <Field title="Number of reels"><select value={draft.story.total}
        onChange={event=>set("story",{...draft.story!,total:Number(event.target.value)})}>
        {Array.from({length:9},(_,index)=>index+2).map(total=><option key={total}>{total}</option>)}
      </select></Field>
      <p className="dim">Story Scene generates a lead from your description and reuses the character across reels. Approve the finished reel to start the next one.</p>
    </>:<Field title="Video topic"><input required placeholder="What should your video explain?" value={draft.topic} onChange={e=>set("topic",e.target.value)}/></Field>}
    {draft.generationMode==="blender"&&<Field title="Script"><textarea rows={6} placeholder="Paste your script here (optional)" value={draft.sourceScript??""} onChange={e=>set("sourceScript",e.target.value)}/></Field>}
    <Field title="Additional instructions"><textarea value={draft.instructions} onChange={e=>set("instructions",e.target.value)} rows={2}/></Field>
    <div className="timing-fields">
      <div className="field">
        <Field title={draft.story&&!config?"Default duration per reel (seconds)":"Target duration (seconds)"}><input type="number" min={5} max={maxDurationSeconds} step="1" required value={targetDuration} onChange={e=>setDuration(e.target.value===""?"":e.target.valueAsNumber)}/></Field>
        <div className="button-row" role="group" aria-label="Duration presets">
          {durationPresets.map(seconds=><button key={seconds} type="button" className={`button ${targetDuration===seconds?"primary":"secondary"}`}
            aria-pressed={targetDuration===seconds} onClick={()=>setDuration(seconds)}>{seconds}s</button>)}
        </div>
      </div>
      <Field title="Frame rate"><input type="number" min={12} max={60} value={draft.fps} onChange={e=>set("fps",Number(e.target.value))}/></Field>
      <Field title="Aspect ratio"><select disabled={fixedLook} value={draft.aspectRatio} onChange={e=>{
        const ratio=e.target.value as Config["aspectRatio"];
        const size={"9:16":[1080,1920],"16:9":[1920,1080],"1:1":[1080,1080],"4:5":[1080,1350]}[ratio];
        setDraft(p=>({...p,aspectRatio:ratio,width:size[0],height:size[1]}));
      }}>{["9:16","16:9","1:1","4:5"].map(ratio=><option key={ratio}>{ratio}</option>)}</select></Field>
    </div>
    {draft.story&&!config&&<details>
      <summary>Set durations for individual reels</summary>
      <div className="field-row">
        {Array.from({length:draft.story.total},(_,index)=><Field key={index} title={`Reel ${index+1} (seconds)`}>
          <input type="number" min={5} max={maxDurationSeconds} step="1" placeholder={String(targetDuration)}
            value={draft.story!.durations[index]??""} onChange={event=>{
              if(event.target.valueAsNumber>maxDurationSeconds)return;
              const durations=Array.from({length:draft.story!.total},(_,reel)=>draft.story!.durations[reel]??null);
              durations[index]=event.target.value===""?null:Number(event.target.value);
              set("story",{...draft.story!,durations});
            }}/>
        </Field>)}
      </div>
    </details>}
    <div className={config?"field-row":"format-fields"}>
      {config?<>
      <Field title="Width"><input type="number" value={draft.width} min={128} max={3840} step={2} onChange={e=>set("width",Number(e.target.value))}/></Field>
      <Field title="Height"><input type="number" value={draft.height} min={128} max={3840} step={2} onChange={e=>set("height",Number(e.target.value))}/></Field>
      </>:<Field title="Resolution"><select value={resolution} onChange={event=>{
        const preset=resolutionPresets.find(size=>size.width+"x"+size.height===event.target.value);
        if(preset)setDraft(current=>({...current,...preset}));
      }}>
        {!resolutionPresets.some(size=>size.width===draft.width&&size.height===draft.height)&&
          <option value={resolution}>{draft.width} × {draft.height}</option>}
        {resolutionPresets.map(({width,height})=><option key={width+"x"+height} value={width+"x"+height}>{width} × {height}</option>)}
      </select></Field>}
      <Field title="Language"><select value={draft.language} onChange={e=>set("language",e.target.value as Config["language"])}>{Object.entries(languageNames).map(([key,name])=><option key={key} value={key}>{name}</option>)}</select></Field>
      {!config&&captionField}
    </div>
    {(config||!fixedLook)&&<div className="field-row">
      {!fixedLook&&<Field title="Visual style"><input value={draft.visualStyle} onChange={e=>set("visualStyle",e.target.value)}/></Field>}
      {!fixedLook&&!draft.story&&<Field title="Preferred renderer"><select value={draft.preferredRenderer} onChange={e=>set("preferredRenderer",e.target.value as Config["preferredRenderer"])}>{rendererOptions.map(item=><option key={item}>{item}</option>)}</select></Field>}
      {config&&captionField}
    </div>}
    {draft.story&&<StoryVoices draft={draft} save={voices=>set("beanVoices",voices)}/>}
    <VoiceSettings value={draft.voiceSettings} onChange={settings=>set("voiceSettings",settings)}/>
    <Field title="Humor (1–5)"><select value={draft.humor} onChange={e=>set("humor",Number(e.target.value))}>
      {humorOptions.map((label,index)=><option key={label} value={index+1}>{index+1} · {label}</option>)}
    </select></Field>
    {!draft.story&&<div className="field research-toggle">
      <button type="button" role="switch" aria-checked={draft.webResearch} className="switch" onClick={()=>set("webResearch",!draft.webResearch)}>
        <span className="switch-track"><span className="switch-thumb"/></span>
        <span><strong>Web research</strong><small>{draft.webResearch?"Research the topic with live sources before writing the script.":"Off · the script is written from the topic and instructions, without sources."}</small></span>
      </button>
      {draft.webResearch&&<Field title="Research requirements"><textarea rows={2} value={draft.researchRequirements} placeholder="Sources to prefer or avoid, regions, time period, claims to verify…" onChange={e=>set("researchRequirements",e.target.value)}/></Field>}
    </div>}
    {(!draft.story||config)&&<label className="checkbox"><input type="checkbox" checked={draft.autoProgress} onChange={e=>set("autoProgress",e.target.checked)}/> Automatically {draft.story?"plan the story":"run research"}, approve the script and storyboard, and generate all scenes</label>}
    {(draft.story||draft.autoProgress)&&<label className="checkbox"><input type="checkbox" checked={draft.autoNarrate} onChange={e=>set("autoNarrate",e.target.checked)}/> Generate narration with Eleven v4 when no audio is selected (uses credits)</label>}
    {draft.autoProgress&&(!draft.story||config)&&<label className="checkbox"><input type="checkbox" checked={draft.autoRender} onChange={e=>set("autoRender",e.target.checked)}/> Render the final MP4 automatically</label>}
    {formError&&<p className="error-text" role="alert">{formError}</p>}
    {config&&running&&<p className="settings-note">A generation is running. Saving stops it and restarts the current step with these settings.</p>}
    <div className="button-row">
      <button className="button primary" disabled={disabled} type="submit">{config?<Check size={16}/>:<Plus size={16}/>} {config?running?"Save and restart step":"Save settings":draft.story?"Create and generate reel 1":draft.autoProgress?"Create and generate":"Create project"}</button>
      {config&&<button className="button secondary" disabled={disabled} type="submit" onClick={()=>{regenerate.current=true;}}
        title="Save the settings, then regenerate research, script, narration, storyboard and scenes from the start"><RotateCcw size={16}/> Update and regenerate</button>}
    </div>
  </form>;
}

function Direction({title,example,value,set}:{title:string;example:string;value:string;set:(s:string)=>void}){
  return <Field title={title+" (optional)"}><textarea rows={2} maxLength={2000}
    value={value} placeholder={example} onChange={e=>set(e.target.value)}/></Field>;
}

function RegenerationInput({sceneId,index,run,disabled,audio}:{audio?:boolean;sceneId?:string;index:number;run:Run;disabled:boolean}){
  const [instructions,setInstructions]=useState("");
  const prompt=instructions.trim()||undefined;
  const label=sceneId?"scene":"section";
  return <div className="regeneration-input">
    <Field title="AI instructions (optional)">
      <textarea rows={2} maxLength={2000} value={instructions} onChange={event=>setInstructions(event.target.value)}
        aria-label={`AI instructions for ${label} ${index+1}`}
        placeholder={sceneId?"Try a close-up of the bell reflected in the water.":"Make this line shorter and more playful."}/>
    </Field>
    <div className="button-row">
    <button type="button" className="button secondary" disabled={disabled} onClick={()=>void (sceneId?
      run("storyboard",{sceneId,prompt}):run("script",{scriptIndex:index,prompt}))}>
      <RotateCcw size={14}/> {sceneId?"Regenerate plan":"Regenerate section"}
    </button>
    {audio&&<button type="button" className="button secondary" disabled={disabled||!prompt}
      title="Apply the instructions to this line’s delivery and rebuild the voiceover. Uses ElevenLabs credits."
      onClick={()=>void run("audio",{scriptIndex:index,prompt,onlyStage:true,regenerateAudio:true})}>
      <Volume2 size={15}/> Apply to audio
    </button>}
    </div>
    {audio&&<small>Audio keeps the words and adjusts this line’s delivery. Rebuilding the voiceover uses credits.</small>}
  </div>;
}

function WorkspacePage({page,project,active,busy,canStartParallelAudio,edit,run,changeRenderer,working,refreshProjects,choose,importModel,uploadNarration,uploading,setPage,showExport}:{page:ProjectPage;project:Project;active?:Scene;busy:boolean;canStartParallelAudio:boolean;edit:Edit;run:Run;changeRenderer:SwitchRenderer;working:boolean;refreshProjects:()=>void;choose:(scene:Scene,changePage?:boolean)=>void;importModel:(sceneId:string,file:File)=>Promise<void>;uploadNarration:(file:File)=>Promise<void>;uploading:boolean;setPage:(page:ProjectPage)=>void;showExport:()=>void}) {
  const [direction,setDirection]=useState("");
  const descriptor=projectStages.find(item=>item.key===page)!;
  const {config,research,script,scenes}=project;
  const Icon=descriptor.icon;
  return <div className="workspace-page">
    <div className="panel-top"><div className="panel-title"><Icon size={18}/> {config.story&&page==="research"?"Story plan":descriptor.name}</div><IconButton label="Back to preview" onClick={()=>setPage("scenes")}><ArrowLeft size={17}/></IconButton></div>
    <div className="page-scroll">
      {activeProfile==="main"&&page==="publishing"&&<PublishingPage project={project} refreshProjects={refreshProjects} markingDisabled={busy||uploading} markPublished={published=>edit({op:"markPublished",published})}/>}
      {page==="settings"&&<>
        <SettingsForm key={JSON.stringify(config)} config={config} disabled={working||uploading} running={project.job?.state==="running"}
          onSave={(config,regenerate)=>edit({op:"settings",config,...(regenerate?{regenerate:true}:{})})}/>
      </>}
      {page==="research"&&(!research?<Empty title={config.story?"Plan the series":config.webResearch?"Research the topic":"Prepare the brief"} text={config.story?config.story.description:config.webResearch?config.topic:`${config.topic} · Web research is off, so the script uses the topic and instructions.`} action={<button className="button primary" disabled={busy} onClick={()=>void run("research")}><Sparkles size={16}/> {config.story?"Plan story":config.webResearch?"Start research":"Use topic as brief"}</button>}/>:
        <div className="content-stack"><h2>{config.story?"Series outline":config.webResearch?"Research brief":"Topic brief"}</h2><p>{research.summary}</p>{research.facts.length>0&&<h3>Verified facts</h3>}
          <ul>{research.facts.map((fact,index)=><li key={index}>{fact.claim}{fact.sourceUrls.map(url=><a key={url} href={url} target="_blank" rel="noreferrer" title={url}> <ArrowUpRight size={14}/></a>)}</li>)}</ul>
          {research.sources.length>0&&<h3>Sources</h3>}{research.sources.map(source=><a key={source.url} className="source" href={source.url} target="_blank" rel="noreferrer"><BookOpen size={17}/><span><strong>{source.title}</strong><small>{source.note}</small></span><ArrowUpRight size={16}/></a>)}
          {research.caveats.length>0&&<><h3>Fact-check notes</h3><ul>{research.caveats.map(item=><li key={item}>{item}</li>)}</ul></>}
          {config.story&&<Direction title="Series outline instructions" value={direction} set={setDirection}
            example="Keep the first mystery, but give the final reel a surprising ending."/>}
          <div className="button-row"><button className="button secondary" disabled={busy} onClick={()=>void run("research",config.story?{prompt:direction.trim()||undefined}:undefined)}><RotateCcw size={15}/> {config.story?"Replan story":config.webResearch?"Research again":"Refresh brief"}</button>
            <button className="button primary" disabled={busy} onClick={()=>{setPage("script");if(!script)void run("script");}}>{script?"Review script":"Generate script"} <ArrowRight size={16}/></button></div></div>)}
      {page==="script"&&(!script?<><Empty title="Write the script" text={research?config.story?"Write this episode from the series outline.":"Turn the completed research into a short script.":config.story?"Plan the series to start writing the script.":"Complete research to start writing the script."} action={<button className="button primary" disabled={busy} onClick={()=>research?void run("script"):setPage("research")}>{research?"Generate script":config.story?"Open story plan":"Open research"} <ArrowRight size={16}/></button>}/><NarrationUpload canStartParallelAudio={canStartParallelAudio} busy={busy} run={run} edit={edit} project={project} uploadNarration={uploadNarration} uploading={uploading}/></>:
        <ScriptEditor key={JSON.stringify(script)} project={project} busy={busy} canStartParallelAudio={canStartParallelAudio} edit={edit} run={run} uploadNarration={uploadNarration} uploading={uploading} next={()=>setPage("storyboard")}/>)}
      {page==="storyboard"&&(!scenes.length?<Empty title="Build a storyboard" text={project.scriptApproved?"Plan the visual explanation and caption timing for each scene.":"Approve the script to generate storyboards."} action={<button className="button primary" disabled={busy} onClick={()=>project.scriptApproved?void run("storyboard"):setPage("script")}>{project.scriptApproved?"Generate storyboard":"Open script"} <ArrowRight size={16}/></button>}/>:
        <div className="content-stack"><h2>Storyboard</h2>
          {config.generationMode==="blender"?<p className="dim">Each scene is a shot in one Blender film. Shot timing follows the narration; approve every shot, then build the scene.</p>:
            <RendererRebuild project={project} changeRenderer={changeRenderer} working={working}/>}
          {scenes.map((scene,index)=><article className="board-item" key={scene.id}>
            <button className="board-selection" onClick={()=>choose(scene,true)}><span style={{color:swatches[index%5]}}>{String(index+1).padStart(2,"0")}</span><div><strong>{scene.title}</strong><small>{config.generationMode==="blender"?"Blender shot":rendererName[scene.renderer]} · {Number((scene.durationInFrames/config.fps).toFixed(1))} sec</small></div><ArrowUpRight size={15}/></button>
            <p>{scene.visualDescription}</p><div className="button-row">
            <button className="button secondary" disabled={busy||!project.scriptApproved} onClick={()=>void edit({op:"scene",scene:{...scene,approved:!scene.approved}})}><Check size={14}/> {scene.approved?"Approved":"Approve"}</button>
            <IconButton label="Move scene earlier" disabled={busy||index===0} onClick={()=>void edit({op:"move",sceneId:scene.id,to:index-1})}><ChevronLeft size={16}/></IconButton>
            <IconButton label="Move scene later" disabled={busy||index===scenes.length-1} onClick={()=>void edit({op:"move",sceneId:scene.id,to:index+1})}><ChevronRight size={16}/></IconButton>
            </div>
            <RegenerationInput key={project.id+scene.id} sceneId={scene.id} index={index} run={run} disabled={busy||!project.scriptApproved}/>
          </article>)}
          <Direction title="Full storyboard instructions" value={direction} set={setDirection}
            example="Use moonlit colors throughout and finish with a close-up."/>
          <div className="button-row">
            <button className="button secondary" disabled={busy||!project.scriptApproved} onClick={()=>void run("storyboard",{prompt:direction.trim()||undefined})}><RotateCcw size={16}/> Regenerate storyboard</button>
            <button className="button secondary" disabled={busy||!project.scriptApproved} onClick={()=>void edit({op:"approveAll"})}><Check size={16}/> Approve all</button>
            <button className="button primary" disabled={busy||!project.scriptApproved||scenes.some(scene=>!scene.approved)} onClick={()=>{if(config.generationMode==="blender")setPage("scenes");void run("scenes");}}><Sparkles size={16}/> {config.generationMode==="blender"?"Build Blender scene":"Generate scenes"}</button>
          </div>
        </div>)}
      {page==="assets"&&active&&<div className="content-stack"><h2>Scene assets</h2>
        <article className="board-item" key={active.id}><h3>{active.title}</h3>
          <p>{config.generationMode==="blender"?project.blender?"Shot in the Blender film. Download scene.blend from the Blender studio.":"Waiting for the Blender scene build":active.demo?"Built-in procedural illustration":project.designs[active.id]?.motion?`${project.designs[active.id].motion!.layers.length} Motion layers`:project.designs[active.id]?`${project.designs[active.id].shapes.length} vector elements · ${project.designs[active.id].meshes.length} meshes`:"Waiting for scene generation"}</p>
          {active.assets.length>0&&<p>Reference assets: {active.assets.join(", ")}</p>}
          {active.modelAssetId&&<p>3D model · {project.models[active.modelAssetId]?.name??"Missing asset"}</p>}
          {!config.story&&config.generationMode==="normal"&&<Field title="Import a self-contained GLB or glTF model"><input type="file" accept=".glb,.gltf" disabled={busy} onChange={e=>{
            const file=e.target.files?.[0];
            if(file)void importModel(active.id,file);
            e.target.value="";
          }}/></Field>}
          {active.modelAssetId&&<button className="button secondary" disabled={busy} onClick={()=>void edit({op:"scene",scene:{...active,modelAssetId:undefined}})}><X size={14}/> Detach model</button>}
          {[...(project.history[active.id]??[])].reverse().map(item=><div className="version-row" key={item.version}>
            <span>{new Date(item.date).toLocaleString()}</span><a className="button secondary" href={profileUrl(`/api/projects/${project.id}/source/${active.id}-${item.version}.tsx`)}><ArrowDownToLine size={14}/> Source</a>
            <button className="button secondary" disabled={busy} onClick={()=>void edit({op:"rollback",sceneId:active.id,version:item.version})}><RotateCcw size={14}/> Restore</button>
          </div>)}</article></div>}
      {page==="captions"&&(active?<CaptionEditor key={JSON.stringify(active)+config.fps} scene={active} scenes={scenes} choose={choose} edit={edit} fps={config.fps} busy={busy}/>:<Empty title="No caption tracks yet" text="Captions are estimated from the storyboard script and each scene’s duration." />)}
      {page==="render"&&<div className="content-stack"><h2>Local rendering</h2><p>{config.width} × {config.height} · {config.fps} FPS · H.264 MP4</p><p>Embedded captions · {config.audioEnabled&&project.narration?"Narration included":"Silent output"}</p>{config.generationMode==="blender"&&<p>Blender EEVEE frames with checkpoints, then the studio captions and narration</p>}<button className="button primary" disabled={!scenes.length} onClick={showExport}><ArrowUpRight size={16}/> Export video</button>{config.generationMode!=="blender"&&<RendererRebuild project={project} changeRenderer={changeRenderer} working={working}/>}<ProjectTimes project={project}/><ExportList project={project}/></div>}
    </div>
  </div>;
}

const languageNames={hinglish:"Roman Hinglish",hindi:"Hindi",english:"English"};
function NarrationUpload({project,uploadNarration,uploading,busy,canStartParallelAudio,edit,run,changed=false}:{
  project:Project;uploadNarration:(file:File)=>Promise<void>;uploading:boolean;busy:boolean;canStartParallelAudio:boolean;edit:Edit;run:Run;changed?:boolean;
}) {
  const [direction,setDirection]=useState("");
  const library=recordings(project);
  const generated=library.some(track=>track.source==="elevenlabs");
  const approved=project.scriptApproved&&!changed;
  const job=project.job?.task==="audio"?project.job:project.parallelNarration;
  const parallel=canStartParallelAudio&&project.job?.state==="running"&&project.job.task==="scenes"&&job?.state!=="running";
  const players=useRef<HTMLDivElement>(null);
  const allowUpload=project.job?.state==="running"&&project.job.task==="scenes"&&!project.job.options?.autoRender;
  return <div className="script-upload" ref={players}>
    <div className="button-row"><h3>Voiceover</h3><small>Eleven v4</small></div>
    <Direction title="Voiceover instructions" value={direction} set={setDirection}
      example="Make Cat sound more expressive and slow Fox down slightly."/>
    <small>Codex adjusts pace and expression for this recording. Your script stays unchanged.</small>
    <button className="button secondary" disabled={busy&&!parallel||uploading||!approved||job?.state==="running"} onClick={()=>void run("audio",{onlyStage:true,regenerateAudio:true,prompt:direction.trim()||undefined})}>
      {generated&&<RotateCcw size={14}/>}{generated?"Regenerate audio":"Generate audio"}
    </button>
    <small>Adjust Eleven v4 voice settings in Project settings.</small>
    {!approved&&<small>Approve the script to generate a voiceover.</small>}
    {job?.state==="running"&&<div role="status">{job.label} · {Math.round(job.progress*100)}%<progress max={1} value={job.progress}/></div>}
    {job?.state==="failed"&&<p role="alert" className="error-text">{job.error}</p>}
    <Field title={uploading?"Aligning narration…":"Upload narration (MP3, MPEG, M4A or AAC)"}>
      <input type="file" accept=".mp3,.mpeg,.mpg,.mp2,.m4a,.aac,audio/mpeg,audio/mp4,audio/aac,audio/x-m4a" disabled={uploading||busy&&!allowUpload} onChange={e=>{
        const file=e.target.files?.[0];e.currentTarget.value="";if(file)void uploadNarration(file);
      }}/>
    </Field>
    <small>Uploads take priority until you choose another recording. Changing audio retimes captions and scenes.
      {project.config.generationMode==="blender"&&" The Blender film preview uses your selection automatically. Choose Export with selected audio in the render monitor to save a new MP4."}</small>
    {library.map(({narration,source,stems})=>{
      const selected=project.narration?.file===narration.file&&project.config.audioEnabled;
      return <div key={narration.file} className="voice-track" data-selected={selected}>
        <small>{source==="upload"?"Upload · ":""}{narration.name} · {narration.durationSeconds.toFixed(1)}s</small>
        <audio controls preload="none" aria-label={narration.name} src={profileUrl(`/api/projects/${project.id}/narration?file=${encodeURIComponent(narration.file)}`)}
          onPlay={event=>players.current?.querySelectorAll("audio").forEach(player=>{if(player!==event.currentTarget)player.pause();})}/>
        {project.config.story&&stems?.map(({speaker})=><div key={speaker}>
          <small>{speaker}</small>
          <audio controls preload="none" aria-label={speaker} src={profileUrl(`/api/projects/${project.id}/stem?file=${narration.file}&speaker=${encodeURIComponent(speaker)}`)}/>
        </div>)}
        <button className="button secondary" disabled={busy||uploading||selected} onClick={()=>void edit({op:"selectAudio",file:narration.file})}>
          {selected?<><Check size={14}/> Selected for video</>:"Use this audio"}
        </button>
      </div>;
    })}
  </div>;
}

function ScriptEditor({project,busy,canStartParallelAudio,edit,run,next,uploadNarration,uploading}:{project:Project;busy:boolean;canStartParallelAudio:boolean;edit:Edit;run:Run;next:()=>void;uploadNarration:(file:File)=>Promise<void>;uploading:boolean}) {
  const [direction,setDirection]=useState("");
  const [script,setScript]=useState(project.script!);
  const changed=JSON.stringify(script)!==JSON.stringify(project.script);
  const [copied,setCopied]=useState(false);
  const copyField=useRef<HTMLTextAreaElement>(null);
  const fullScript=script.sections.map(section=>section.text.trim()).join("\n\n");
  const library=project.config.story?project.config.beanVoices?.speakers:undefined;
  const assigned=assignVoices(script,library??[]);
  const scriptTiming=scriptPacing(script,project.config.durationSeconds);
  return <div className="content-stack"><h2>{script.title}</h2><p className="muted">{languageNames[project.config.language]} · {Number(project.config.durationSeconds.toFixed(1))} seconds · {scriptTiming.words} words · {scriptTiming.wordsPerMinute} words/min · Humor {project.config.humor}/5</p>
    <div className="script-copy">
      <div className="button-row"><h3>Full script</h3><button className="button secondary" onClick={async()=>{
        try{await navigator.clipboard.writeText(fullScript);setCopied(true);}
        catch {copyField.current?.focus();copyField.current?.select();}
      }}><Copy size={15}/> {copied?"Copied":"Copy full script"}</button></div>
      <textarea ref={copyField} rows={7} aria-label="Full copyable script" readOnly value={fullScript} onFocus={e=>e.currentTarget.select()}/>
    </div>
    <NarrationUpload canStartParallelAudio={canStartParallelAudio} busy={busy} changed={changed} run={run} edit={edit} project={project} uploadNarration={uploadNarration} uploading={uploading}/>
    {script.sections.map((section,index)=><div className="script-row" key={index}>
      {!!library?.length&&<div className="speaker-settings">
        <Field title="Speaking character"><input maxLength={60} placeholder="Default" value={section.speaker??""}
          onChange={e=>setScript({...script,sections:script.sections.map((s,i)=>i===index?{...s,speaker:e.target.value||undefined,voiceOverride:undefined}:s)})}/></Field>
        <Field title="Voice for this character"><select value={assigned[index].override===assigned[index].voice?.name?assigned[index].override??"":""}
          onChange={e=>setScript({...script,sections:script.sections.map(s=>speakerKey(s.speaker)===speakerKey(section.speaker)?{...s,voiceOverride:e.target.value||undefined}:s)})}>
          <option value="">{assigned[index].override?"Automatic":"Automatic · "+(assigned[index].voice?.name??"Default voice")}</option>
          {library.map((s,i)=><option key={s.name} value={s.name}>{i+1} · {s.name}</option>)}
        </select></Field>
        <div className="button-row line-actions">
        <button type="button" className="button secondary" disabled={busy||script.sections.length>=24} onClick={()=>{
          const sections=[...script.sections];
          sections.splice(index+1,0,{role:"explanation",text:""});
          setScript({...script,sections});
        }}><Plus size={15} aria-hidden="true"/> Add line</button>
        <button type="button" className="button secondary" disabled={busy||script.sections.length<=2} onClick={()=>setScript({...script,sections:script.sections.filter((_,i)=>i!==index)})}><Minus size={15} aria-hidden="true"/> Remove line</button>
        </div>
      </div>}
      <Field title={`${section.role} · ${scriptTiming.sections[index].start.toFixed(1)}–${scriptTiming.sections[index].end.toFixed(1)}s planned`}><textarea rows={3} value={section.text} onChange={e=>{setCopied(false);setScript({...script,sections:script.sections.map((s,i)=>i===index?{...s,text:e.target.value}:s)});}}/></Field>
      <RegenerationInput index={index} run={run} disabled={busy||changed} audio={!!library?.length&&project.scriptApproved}/>
    </div>)}
    <Direction title="Full script instructions" value={direction} set={setDirection}
      example="Keep the dialogue short and let the characters take turns."/>
    <div className="button-row"><button className="button secondary" disabled={busy||changed} onClick={()=>void run("script",{prompt:direction.trim()||undefined})}><RotateCcw size={15}/> Regenerate script</button>
      <button className="button secondary" disabled={!changed||busy} onClick={()=>void edit({op:"script",script})}>Save edits</button>
      <button className="button primary" disabled={busy} onClick={async()=>{
        if(changed)await edit({op:"script",script,approve:true});
        else if(!project.scriptApproved)await edit({op:"approveScript",approved:true});
        else next();
      }}><Check size={16}/> {project.scriptApproved&&!changed?"Open storyboard":"Approve script"}</button>
    </div>
  </div>;
}

function CaptionEditor({scene,scenes,choose,edit,busy,fps}:{scene:Scene;scenes:Scene[];choose:(scene:Scene)=>void;edit:Edit;busy:boolean;fps:number}) {
  const [draft,setDraft]=useState(scene);
  const style=draft.captionAppearance;
  const cue=(index:number,changes:Partial<Caption>)=>setDraft(p=>({...p,captions:p.captions.map((c,i)=>i===index?{...c,...changes,wordStarts:undefined}:c)}));
  const appearance=(key:string,value:string|number|boolean)=>setDraft(p=>({...p,captionAppearance:{...(p.captionAppearance??{}),[key]:value} as Scene["captionAppearance"]}));
  return <div className="content-stack"><h2>Captions</h2>
    <Field title="Scene"><select value={scene.id} onChange={e=>choose(scenes.find(s=>s.id===e.target.value)!)}>{scenes.map(s=><option key={s.id} value={s.id}>{s.title}</option>)}</select></Field>
    <p className="muted">Timings are frames from the start of this scene at {fps} FPS. End frames are exclusive.</p>
    {draft.captions.map((item,index)=><div className="caption-editor-row" key={index}>
      <Field title="Text"><input maxLength={110} value={item.text} onChange={e=>cue(index,{text:e.target.value})}/></Field>
      <Field title="Start"><input type="number" value={item.startFrame} onChange={e=>cue(index,{startFrame:Number(e.target.value)})}/></Field>
      <Field title="End"><input type="number" value={item.endFrame} onChange={e=>cue(index,{endFrame:Number(e.target.value)})}/></Field>
      <Field title="Highlights"><input value={item.highlightWords.join(", ")} onChange={e=>cue(index,{highlightWords:e.target.value.split(",").map(s=>s.trim())})}/></Field>
    </div>)}
    <details><summary>Caption appearance</summary>
      <div className="field-row">
        <Field title="Font"><select value={style?.font??"Arial"} onChange={e=>appearance("font",e.target.value)}>{["Arial","Georgia","Trebuchet MS"].map(font=><option key={font}>{font}</option>)}</select></Field>
        <Field title="Size"><input type="number" min={20} max={90} value={style?.fontSize??63} onChange={e=>appearance("fontSize",Number(e.target.value))}/></Field>
        <Field title="Line spacing"><input type="number" min={1} max={1.8} step={.01} value={style?.lineSpacing??1.12} onChange={e=>appearance("lineSpacing",Number(e.target.value))}/></Field>
        <Field title="Max lines"><select value={style?.maxLines??2} onChange={e=>appearance("maxLines",Number(e.target.value))}><option>1</option><option>2</option></select></Field>
      </div>
      <div className="field-row">
        <Field title="Text"><input type="color" value={style?.textColor??"#ffffff"} onChange={e=>appearance("textColor",e.target.value)}/></Field>
        <Field title="Highlights"><input type="color" value={style?.highlightColor??"#ffe36e"} onChange={e=>appearance("highlightColor",e.target.value)}/></Field>
        <Field title="Card background"><input type="color" value={style?.backgroundColor??"#0e1629"} onChange={e=>appearance("backgroundColor",e.target.value)}/></Field>
      </div>
      <label className="checkbox"><input type="checkbox" checked={style?.stroke??false} onChange={e=>appearance("stroke",e.target.checked)}/> Text stroke</label>
      <label className="checkbox"><input type="checkbox" checked={style?.shadow??true} onChange={e=>appearance("shadow",e.target.checked)}/> Text shadow</label>
    </details>
    <div className="button-row"><button className="button secondary" disabled={busy} onClick={()=>void edit({op:"estimate",sceneId:scene.id})}><RotateCcw size={15}/> Re-estimate timings</button>
      <button className="button primary" disabled={busy} onClick={()=>void edit({op:"scene",scene:{...draft,captions:draft.captions.map(c=>({...c,highlightWords:c.highlightWords.filter(Boolean)}))}})}><Check size={16}/> Save captions</button></div>
  </div>;
}

function ExportList({project}:{project:Project}) {
  const exports=visibleExports(project);
  const demo=project.id==="metro"&&!project.narration&&!exports.some(item=>item.label==="Final MP4");
  return exports.length||demo?<div className="export-list"><h3>Exports</h3>
    {demo&&<div className="version-row"><span>Metro demonstration</span><a className="button secondary" href="/demo/metro-explainer.mp4" download><ArrowDownToLine size={15}/> Download</a></div>}
    {exports.map(item=><div className="version-row" key={item.file}><span>{item.label}{item.label==="Final MP4"&&item.hasAudio?" · Narration included":""}</span>
      <a className="button secondary" href={profileUrl(`/api/projects/${project.id}/download/${item.file}`)}><ArrowDownToLine size={15}/> Download</a></div>)}</div>:null;
}

function ExportForm({project,active,busy,run,cancel}:{project:Project;active?:Scene;busy:boolean;run:Run;cancel:()=>Promise<void>}) {
  const [mode,setMode]=useState("final");
  const [concurrency,setConcurrency]=useState(exportDefaults.concurrency);
  const [quality,setQuality]=useState(exportDefaults.quality);
  const running=project.job?.task==="render"&&project.job.state==="running";
  const resumable=canResumeRender(project.job);
  if(project.config.generationMode==="blender")return <div className="settings-form">
    <div className="export-details"><Film size={21}/><div><strong>Blender EEVEE · H.264 MP4</strong><small>{project.config.width} × {project.config.height} · {project.config.fps} FPS · {project.config.audioEnabled&&project.narration?"Narration included":"Silent"} · captions embedded</small></div></div>
    <p className="dim">Blender renders and validates every frame, then the studio adds captions and narration. Pausing keeps saved frames; rendering again resumes from them.</p>
    {running?<div className="render-progress"><progress max={1} value={project.job!.progress}/><p>{project.job!.label} · {Math.round(project.job!.progress*100)}%{project.job!.renderedFrames!=null?` · ${project.job!.renderedFrames} / ${project.job!.totalRenderFrames} frames`:""}{project.job!.eta?` · About ${Math.ceil(project.job!.eta/60)} min left`:""}</p><button className="button secondary" onClick={()=>void cancel()}><Pause size={14}/> Pause render</button></div>:
      <div className="button-row"><button className="button primary" disabled={busy||!project.blender} title={project.blender?undefined:"Build the Blender scene first."} onClick={()=>void run("render")}><Clapperboard size={17}/> {resumable?"Resume render":"Render with Blender"}</button></div>}
    {!project.blender&&<p className="dim">Build the Blender scene from the approved storyboard first.</p>}
    {project.job?.task==="render"&&project.job.error&&<p className="error-text">{project.job.error}</p>}
    <ExportList project={project}/>
  </div>;
  return <div className="settings-form">
    <div className="export-details"><Film size={21}/><div><strong>H.264 MP4</strong><small>{project.config.width} × {project.config.height} · {project.config.fps} FPS · {project.config.audioEnabled&&project.narration?"Narration included":"Silent"}</small></div></div>
    <Field title="Render mode"><select value={mode} onChange={e=>setMode(e.target.value)}><option value="final">Full-resolution video</option><option value="draft">Low-resolution draft</option>{active&&<option value="scene">Selected scene · {active.title}</option>}</select></Field>
    <div className="field-row"><Field title="Concurrent frames"><input type="number" min={1} max={16} value={concurrency} onChange={e=>setConcurrency(Number(e.target.value))}/></Field>
      <Field title="Quality (CRF)"><input type="number" min={12} max={35} value={quality} onChange={e=>setQuality(Number(e.target.value))}/></Field></div>
    {running?<div className="render-progress"><progress max={1} value={project.job!.progress}/><p>{Math.round(project.job!.progress*100)}% {project.job!.eta? `· About ${Math.ceil(project.job!.eta)} sec left`:""}</p><button className="button secondary" onClick={()=>void cancel()}><Square size={14}/> Cancel render</button></div>:
      <div className="button-row">
        {resumable&&<button className="button primary" disabled={busy} onClick={()=>void run("render",{resumeRender:true})}><RotateCcw size={15}/> Resume render</button>}
        <button className={resumable?"button secondary":"button primary"} disabled={busy} onClick={()=>void run("render",{draft:mode==="draft",sceneId:mode==="scene"?active?.id:undefined,concurrency,quality})}><Clapperboard size={17}/> Render MP4</button>
      </div>}
    {project.job?.task==="render"&&project.job.error&&<p className="error-text">{project.job.error}</p>}
    <ExportList project={project}/>
  </div>;
}

createRoot(document.getElementById("root")!).render(<Studio/>);
