import {activeProfile,profileUrl} from "../studio/profile";
import {ArrowRight,Play,Youtube as YouTubeIcon} from "lucide-react";
import {visibleExports} from "../schemas/exports";
import {useEffect,useRef,useState} from "react";
import {isProjectPublished,providerNames,type Project} from "../schemas/project";
import {defaultYouTubeVisibility,isGenerated,isScheduledPublication,isScheduledPublicationState,platforms,
  type Platform,type Publishing,type YouTubeUploadOptions} from "../schemas/publishing";
import type {readVideoGallery} from "../server/store";

const names={youtube:"YouTube"};
type MetadataLanguage=Project["config"]["language"];
const metadataLanguages={hinglish:"Hinglish",hindi:"Hindi",english:"English"} satisfies Record<MetadataLanguage,string>;
const dateLabel=(date:string)=>new Date(date).toLocaleString("en-IN",{timeZone:"Asia/Kolkata"})+" IST";
type PublicAccount={id:string;name:string;picture?:string;expires?:number;expired?:boolean;permissions?:string[]};
type YouTubeAccount=PublicAccount&{authorization:"authorized"|"reconnect_required";accessTokenState:"valid"|"expiring"|"expired"|"refreshing"|"unknown"};
type Integrations={locked?:boolean;youtube?:YouTubeAccount;
  dryDefault:boolean;youtubeConfigured:boolean};
type Model={publishing:Publishing;accounts:Integrations;serial?:number;youtubeLiveEnabled:boolean;markedPublishedAt?:string;updatedAt:string};
type GalleryVideo=Awaited<ReturnType<typeof readVideoGallery>>[number];
type GalleryModel={videos:GalleryVideo[];accounts:Integrations;worker:boolean;enabled:Record<Platform,boolean>};
async function api<T>(url:string,data?:unknown,method="POST"):Promise<T>{
  const response=await fetch(profileUrl(url),data===undefined?undefined:{method,headers:{"Content-Type":"application/json"},body:JSON.stringify(data)});
  const body=await response.json();
  if(!response.ok)throw new Error(body.error??"The request failed.");
  return body;
}
function Field({name,children}:{name:string;children:React.ReactNode}){return <label className="field"><span>{name}</span>{children}</label>;}
const message=(error:unknown)=>error instanceof Error?error.message:String(error);
const buttonClass="button secondary";
const tokenStatus:Record<YouTubeAccount["accessTokenState"],string>={
  valid:"Access token active",
  expiring:"Access token expires soon · Renews automatically",
  expired:"Access token expired · Renews on the next YouTube request",
  refreshing:"Renewing access token…",
  unknown:"Access token expiry unavailable · Renews on the next YouTube request",
};

function ExportShare({base,file}:{base:string;file:string}){
  const [links,setLinks]=useState<{url:string;expiresAt:string}[]>([]);
  const [selectedUrl,setSelectedUrl]=useState("");
  const [busy,setBusy]=useState(false);
  const [status,setStatus]=useState("");
  const [error,setError]=useState("");
  const [manualLink,setManualLink]=useState("");
  const selected=links.find(link=>link.url===selectedUrl);
  const expired=selected?Date.parse(selected.expiresAt)<=Date.now():false;
  const shareUrl=`${base}/share-link/${encodeURIComponent(file)}`;

  const run=async(copy:boolean)=>{
    setBusy(true);setStatus("");setError("");setManualLink("");
    try{
      let link=copy?selected:undefined;
      if(!link){
        let {url}=await api<{url:string}>(shareUrl);
        // Azure signs expirations to the second, so two requests can return the same URL.
        if(links.some(issued=>issued.url===url)){
          await new Promise(resolve=>window.setTimeout(resolve,1000));
          ({url}=await api<{url:string}>(shareUrl));
        }
        if(links.some(issued=>issued.url===url))throw new Error("Could not create a fresh link. Try again.");
        const expiresAt=new URL(url).searchParams.get("se");
        if(!expiresAt||!Number.isFinite(Date.parse(expiresAt)))throw new Error("The share link is missing its expiration time.");
        const issued={url,expiresAt};
        setLinks(previous=>[issued,...previous]);
        setSelectedUrl(url);
        link=issued;
      }
      if(!copy){
        setStatus("New link generated. Earlier links keep their original expiry.");
        return;
      }
      if(Date.parse(link.expiresAt)<=Date.now())throw new Error("This link has expired. Generate a new link to share the video.");
      try{
        await navigator.clipboard.writeText(link.url);
        setStatus("Video link copied.");
      }catch{
        setManualLink(link.url);
        setStatus("Copy the link below.");
      }
    }catch(error){setError(message(error));}
    finally{setBusy(false);}
  };
  return <>
    <div className="button-row">
      <button className={buttonClass} disabled={busy||expired} onClick={()=>void run(true)}>
        Copy video link
      </button>
      <button className={buttonClass} disabled={busy} onClick={()=>void run(false)}>
        Generate new link
      </button>
      <span className="dim">{busy?"Working…":"New links expire after 24 hours"}</span>
    </div>
    {links.length>1?<Field name="Video link to copy">
      <select value={selectedUrl} disabled={busy} onChange={event=>{
        setSelectedUrl(event.currentTarget.value);setStatus("");setError("");setManualLink("");
      }}>
        {links.map(({url,expiresAt},index)=><option key={url} value={url}>
          {index===0?"Newest link":"Earlier link"} · {Date.parse(expiresAt)<=Date.now()?"Expired":"Expires"} {dateLabel(expiresAt)}
        </option>)}
      </select>
    </Field>:selected&&<p className="dim">{expired?"Expired":"Expires"} {dateLabel(selected.expiresAt)}</p>}
    {status&&<p role="status">{status}</p>}
    {error&&<p role="alert" className="error-text">{error}</p>}
    {manualLink&&<Field name="Video share link">
      <input type="url" readOnly value={manualLink} onFocus={event=>event.currentTarget.select()}/>
    </Field>}
  </>;
}

function MetadataLanguageField({name,value,disabled,onChange}:{name:string;value:MetadataLanguage;disabled:boolean;onChange:(language:MetadataLanguage)=>void}){
  return <Field name={name}><select value={value} disabled={disabled} onChange={event=>onChange(event.target.value as MetadataLanguage)}>
    {Object.entries(metadataLanguages).map(([key,label])=><option key={key} value={key}>{label}</option>)}
  </select></Field>;
}

export function PublishingPage({project,markingDisabled,markPublished,refreshProjects}:{project:Project;
  markingDisabled:boolean;markPublished:(published:boolean)=>Promise<boolean>;refreshProjects:()=>void}){
  const base=`/api/projects/${project.id}/publishing`;
  const [model,setModel]=useState<Model>();
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const [busy,setBusy]=useState(false);
  const [youtubeLanguage,setYoutubeLanguage]=useState(project.config.language);
  const [privacy,setPrivacy]=useState<YouTubeUploadOptions["privacy"]>(defaultYouTubeVisibility);
  const [schedulingOnYouTube,setSchedulingOnYouTube]=useState(false);
  const [youtubePublishAt,setYouTubePublishAt]=useState("");
  const [madeForKids,setMadeForKids]=useState(false);
  const [containsSyntheticMedia,setContainsSyntheticMedia]=useState(true);
  const [mediaId,setMediaId]=useState("");
  const {publishing,markedPublishedAt}=model&&model.updatedAt>=project.updatedAt?model:project;
  const published=isProjectPublished({markedPublishedAt,publishing});
  const file=visibleExports(project).find(item=>item.label==="Final MP4")?.file;
  const scheduled=publishing?.records.filter(record=>!published&&isScheduledPublication(record,file))
    .toSorted((a,b)=>Date.parse(a.youtubePublishAt??a.notBefore)-Date.parse(b.youtubePublishAt??b.notBefore))??[];
  const youtube=publishing?.youtube;
  const metadata=youtube&&isGenerated(youtube)&&youtube.render===file?youtube:undefined;
  const generating=publishing?.metadataState==="generating";
  const metadataDisabled=markingDisabled||busy||generating;
  const channel=model?.accounts.youtube;
  const needsReconnect=channel?.authorization==="reconnect_required";
  const records=publishing?.records.filter(record=>record.platform==="youtube"&&record.mode==="live")??[];
  const publication=records.find(record=>!record.supersededBy&&record.render===file&&record.accountId===channel?.id&&
    (record.state!=="cancelled"||record.mediaId||record.checkpoint));
  const history=records.filter(record=>!published||!isScheduledPublicationState(record.state));

  useEffect(()=>{
    let active=true;
    const fetchModel=()=>void api<Model>(base).then(value=>{if(active)setModel(value);}).catch(error=>{if(active)setError(message(error));});
    fetchModel();
    const timer=window.setInterval(fetchModel,2300);
    return ()=>{active=false;clearInterval(timer);};
  },[base]);
  useEffect(()=>{
    if(published)refreshProjects();
  },[published,refreshProjects]);

  const action=async(fn:()=>Promise<unknown>,ack?:string)=>{
    setBusy(true);setError("");setNotice("");
    try{await fn();setModel(await api<Model>(base));setNotice(ack??"");}
    catch(error){setError(message(error));}
    finally{setBusy(false);}
  };
  const post=(route:string,data:unknown,ack?:string)=>void action(()=>api(base+route,data),ack);
  const sendShort=(publishAt?:string)=>post("/youtube",{render:file,metadataVersion:metadata?.version,accountId:channel?.id,
    privacy,madeForKids,containsSyntheticMedia,publishAt},publishAt?"Upload queued. YouTube will confirm the schedule after upload.":"YouTube upload queued.");

  return <div className="content-stack publishing-stack">
    <h2>{model?.serial?`#${model.serial} · `:""}Publishing</h2>
    <div className="button-row">
      {published&&<span className="published-badge">Published</span>}
      {(!published||markedPublishedAt)&&<button className={buttonClass} disabled={markingDisabled}
        onClick={()=>{void markPublished(!markedPublishedAt).then(saved=>{if(saved)setNotice("");});}}>
        {markedPublishedAt?"Clear published mark":"Mark as published"}
      </button>}
    </div>
    {error&&<p role="alert" className="error-text">{error}</p>}
    {notice&&<p role="status">{notice}</p>}
    {scheduled.length>0&&<section className="board-item publish-card">
      <h3>Scheduled to publish</h3>
      {scheduled.map(record=><div className="publication-row" key={record.id}>
        <strong>{record.state==="scheduled_on_youtube"?"Scheduled on YouTube":names[record.platform]} · {record.accountName}</strong>
        <p><time dateTime={record.youtubePublishAt??record.notBefore}>{dateLabel(record.youtubePublishAt??record.notBefore)}</time></p>
      </div>)}
    </section>}
    <h3>YouTube Shorts</h3>
    {channel&&<p>{channel.name} · {needsReconnect?"Reconnection required":"Authorized"}</p>}
    {(!channel||needsReconnect)&&<>
      <button className={buttonClass} disabled={busy||!model?.accounts.youtubeConfigured} onClick={()=>void action(async()=>{
        const {url}=await api<{url:string}>("/api/integrations/youtube/connect",{});
        window.location.assign(url);
      })}>{needsReconnect?"Reconnect YouTube":"Connect YouTube"}</button>
      {model&&!model.accounts.youtubeConfigured&&<p>Set YT_CLIENT_ID and YT_CLIENT_SECRET in the studio’s .env file.</p>}
    </>}
    {!file?<p>Render a final MP4 to generate publishing metadata.</p>:<>
      <video key={file} className="publish-video" controls preload="metadata" playsInline src={profileUrl(`/api/projects/${project.id}/video/${file}`)}/>
      <ExportShare key={`${base}/${file}`} base={base} file={file}/>
      {publishing?.video?.file===file&&<p className="dim">
        {publishing.video.width} × {publishing.video.height} · {publishing.video.duration.toFixed(1)} seconds ·{" "}
        {publishing.video.width<=publishing.video.height&&publishing.video.duration<=180?"Meets YouTube Shorts format":"Shorts require a square or vertical export up to 3 minutes"}
      </p>}
      <MetadataLanguageField name="YouTube metadata language" value={youtubeLanguage} disabled={metadataDisabled||Boolean(publication)} onChange={setYoutubeLanguage}/>
      <button className={buttonClass} disabled={metadataDisabled||Boolean(publication)}
        onClick={()=>post("/generate",{platform:"youtube",language:youtubeLanguage})}>
        Generate metadata for YouTube
      </button>
      {generating&&<p role="status">{providerNames[project.config.provider]} is generating metadata…</p>}
      {publishing?.metadataState==="failed"&&publishing.error&&<p role="alert" className="error-text">{publishing.error}</p>}
      {metadata&&<section className="board-item publish-card">
        <h3>{metadata.value.title}</h3>
        <p className="preserve-lines">{metadata.value.description}</p>
        <p>{metadata.value.hashtags.join(" ")}</p>
      </section>}
      {metadata&&channel&&!needsReconnect&&!publication&&<>
        <div className="field-row">
          <Field name="Visibility"><select value={schedulingOnYouTube?"private":privacy} disabled={schedulingOnYouTube} onChange={e=>setPrivacy(e.target.value as YouTubeUploadOptions["privacy"])}>
            <option value="public">Public</option><option value="unlisted">Unlisted</option><option value="private">Private</option>
          </select></Field>
          <label className="checkbox"><input type="checkbox" checked={madeForKids} onChange={e=>setMadeForKids(e.target.checked)}/> Made for kids</label>
        </div>
        <label className="checkbox"><input type="checkbox" checked={containsSyntheticMedia}
          onChange={e=>setContainsSyntheticMedia(e.target.checked)}/> Disclose AI-generated or altered content</label>
        {schedulingOnYouTube?<form className="settings-form" onSubmit={event=>{
          event.preventDefault();
          if(youtubePublishAt&&!metadataDisabled&&model?.youtubeLiveEnabled)sendShort(youtubePublishAt);
        }}>
          <Field name="Publish date and time (IST)"><input type="datetime-local" required value={youtubePublishAt} disabled={metadataDisabled}
            onChange={event=>setYouTubePublishAt(event.currentTarget.value)}/></Field>
          <p className="dim">Studio uploads the Short as private now. YouTube makes it public at the selected time.</p>
          <div className="button-row">
            <button type="submit" className="button primary" disabled={metadataDisabled||!youtubePublishAt||!model?.youtubeLiveEnabled}>Upload and schedule on YouTube</button>
            <button type="button" className={buttonClass} disabled={busy} onClick={()=>setSchedulingOnYouTube(false)}>Cancel</button>
          </div>
        </form>:<div className="button-row">
          <button className="button primary" disabled={metadataDisabled||!model?.youtubeLiveEnabled} onClick={()=>sendShort()}>Publish to YouTube Shorts</button>
          <button className={buttonClass} disabled={metadataDisabled||!model?.youtubeLiveEnabled} onClick={()=>setSchedulingOnYouTube(true)}>Schedule on YouTube</button>
        </div>}
        <p className="dim">By uploading, you certify that your video complies with the <a href="https://www.youtube.com/t/terms" target="_blank" rel="noreferrer">YouTube Terms of Service</a>.</p>
      </>}
    </>}
    {history.length>0&&<section className="board-item publish-card">
      <h3>YouTube publication history</h3>
      {history.toReversed().map(record=><div className="publication-row" key={record.id}>
        <strong>{record.state==="processing"&&record.mediaId?"Processing on YouTube":
          record.state==="scheduled_on_youtube"?"Scheduled on YouTube":
          record.state==="published"&&record.visibility&&record.visibility!=="public"?"Uploaded":record.state} · {record.accountName}</strong>
        <p>{dateLabel(record.updatedAt)}{record.visibility?` · ${record.visibility}`:""}</p>
        {!published&&record.youtubePublishAt&&<p>Publish time <time dateTime={record.youtubePublishAt}>{dateLabel(record.youtubePublishAt)}</time></p>}
        {!published&&record.mediaId&&record.youtubePublishAt?<a href={`https://studio.youtube.com/video/${encodeURIComponent(record.mediaId)}/edit`} target="_blank" rel="noreferrer">Manage in YouTube Studio</a>:
          record.url&&<a href={record.url} target="_blank" rel="noreferrer">Open YouTube Short</a>}
        {record.error&&<p className="error-text">{record.error}</p>}
        {(record.state==="failed"||record.state==="uncertain"&&record.checkpoint)&&record.id===publication?.id&&
          <button className={buttonClass} disabled={busy||needsReconnect} onClick={()=>post("/job",{action:"retry",id:record.id})}>
            {record.checkpoint?"Resume existing upload":record.mediaId?"Retry status check":"Retry upload"}
          </button>}
        {["failed","uncertain"].includes(record.state)&&record.id===publication?.id&&<div className="field-row">
          {(record.checkpoint||record.mediaId)&&<button className={buttonClass} disabled={busy||needsReconnect}
            onClick={()=>post("/reconcile",{id:record.id})}>Check existing upload</button>}
          {!record.mediaId&&<>
            <Field name="Existing YouTube link or video ID"><input value={mediaId} onChange={e=>setMediaId(e.target.value)}/></Field>
            <button className={buttonClass} disabled={busy||needsReconnect||!mediaId.trim()}
              onClick={()=>post("/reconcile",{id:record.id,mediaId:mediaId.trim()})}>Verify and link</button>
          </>}
        </div>}
      </div>)}
    </section>}
  </div>;
}

const platformIcons={youtube:YouTubeIcon};
const galleryKey=(video:GalleryVideo)=>`${video.id}/${video.file}`;
const isUnpublishedVideo=(video:GalleryVideo)=>!video.published&&
  !video.publications.some(record=>isScheduledPublicationState(record.state));
type GalleryFilter="unpublished"|"published"|"all"|"unrendered";
type GalleryProject={id:string;needsAudioExport?:boolean;config:{name:string;topic:string;story?:unknown};reels?:{id:string;episode:number}[]};

function UnrenderedProjects({projects,videos,openProject}:{
  projects:GalleryProject[];videos:GalleryVideo[];openProject:(id:string)=>void;
}){
  const rendered=new Set(videos.map(video=>video.id));
  const pending=projects.flatMap(({id,config,reels,needsAudioExport})=>{
    const title=config.name==="Untitled explainer"?config.topic:config.name;
    return [{id,episode:1},...(reels??[])].filter(item=>!rendered.has(item.id))
      .map(item=>({id:item.id,needsAudioExport:item.id===id&&needsAudioExport,title:config.story?title+" · Reel "+item.episode:title}));
  });
  if(!pending.length)return <p className="dim">All projects have a final MP4.</p>;
  return <div className="content-stack" aria-label="Unrendered projects">
    {pending.map(({id,title,needsAudioExport})=><article className="board-item unrendered-project" key={id}>
      <h3>{title}</h3>
      {needsAudioExport&&<><small>The previous MP4 uses different audio.</small>
        <a className={buttonClass} href={"/scenes?project="+encodeURIComponent(id)}>Preview and export</a></>}
      <a className={buttonClass} href={"/script?project="+encodeURIComponent(id)} onClick={event=>{
        if(event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
        event.preventDefault();
        openProject(id);
      }}>Open project <ArrowRight size={14}/></a>
    </article>)}
  </div>;
}
type GalleryDestination={platform:Platform;accountId:string};
const destinationKey=({platform,accountId}:GalleryDestination)=>`${platform}/${accountId}`;

function galleryDestinations(video:GalleryVideo,model:GalleryModel){
  return platforms.map(platform=>{
    const account=model.accounts[platform];
    const record=video.publications.find(item=>item.platform===platform&&item.accountId===account?.id);
    const name=names[platform];
    const reason=!account?`${name} is not connected. Connect it in Integrations.`:
      account.authorization!=="authorized"?
        `Reconnect ${name} in Integrations.`:
      !model.enabled[platform]?`${name} live publishing is disabled.`:
      record?(video.published&&isScheduledPublicationState(record.state)?`${name} publication already exists.`:`${name} · ${record.state}`):
      !model.worker?"Publish from the studio running the publishing workers.":
      video.busy?"This video is being prepared.":undefined;
    return {platform,accountId:account?.id??"",record,reason};
  });
}

function ScheduledVideos({videos,error,openProject}:{videos?:GalleryVideo[];error:string;
  openProject:(id:string)=>void;readOnly?:boolean}){
  const now=Date.now();
  const upcoming=videos?.flatMap(video=>{
    const schedules=video.publications.flatMap(record=>{
      const date=record.youtubePublishAt??record.notBefore;
      return isScheduledPublicationState(record.state)&&Date.parse(date)>now?[{record,date}]:[];
    }).sort((a,b)=>Date.parse(a.date)-Date.parse(b.date));
    return schedules.length?[{video,schedules,next:Date.parse(schedules[0].date)}]:[];
  }).sort((a,b)=>a.next-b.next);

  return <div className="workspace-page">
    <div className="panel-top"><div className="panel-title">Scheduled</div></div>
    <div className="page-scroll">
      {error&&<p className="error-text" role="alert">{error}</p>}
      {!upcoming&&!error&&<p role="status">Loading scheduled videos…</p>}
      {upcoming?.length===0&&<p className="dim">No upcoming scheduled videos.</p>}
      <div className="video-gallery">
        {upcoming?.map(({video,schedules})=>{
          const base=`/api/projects/${video.id}/publishing`;
          return <article className="board-item gallery-video" key={galleryKey(video)}>
            <video controls playsInline preload="metadata" aria-label={video.title}
              src={profileUrl(`/api/projects/${video.id}/video/${video.file}#t=0.1`)}/>
            <div className="gallery-video-body">
              <h3 title={video.title}>{video.title}</h3>
              {schedules.map(({record,date})=><div className="dim" key={record.id}>
                {names[record.platform]} · <time dateTime={date}>{dateLabel(date)}</time>
              </div>)}
              <div className="button-row">
                <button type="button" className={buttonClass} onClick={()=>openProject(video.id)}>Open project <ArrowRight size={14}/></button>
              </div>
              <ExportShare base={base} file={video.file}/>
            </div>
          </article>;
        })}
      </div>
    </div>
  </div>;
}

export function AllVideosPage({projects,createStory,openProject,refreshProjects,readOnly,scheduledOnly=false}:{openProject:(id:string)=>void;
  projects?:GalleryProject[];createStory?:()=>void;refreshProjects:()=>void;readOnly?:boolean;scheduledOnly?:boolean}){
  const [model,setModel]=useState<GalleryModel>();
  const [filter,setFilter]=useState<GalleryFilter>("unpublished");
  const [error,setError]=useState("");
  const [selections,setSelections]=useState<Record<string,string[]>>({});
  const [failures,setFailures]=useState<Record<string,string>>({});
  const [notice,setNotice]=useState("");
  const [busy,setBusy]=useState(false);
  const [marking,setMarking]=useState(false);
  const galleryRevision=useRef(0);
  const [scheduling,setScheduling]=useState(false);
  const [when,setWhen]=useState("");
  useEffect(()=>{
    let active=true;
    const load=async()=>{
      const revision=galleryRevision.current;
      try{
        const value=await api<GalleryModel>("/api/videos");
        if(active&&revision===galleryRevision.current){setModel(value);setError("");}
      }catch(error){if(active&&revision===galleryRevision.current)setError(message(error));}
    };
    void load();
    const timer=window.setInterval(()=>void load(),3000);
    return ()=>{active=false;clearInterval(timer);};
  },[]);

  if(scheduledOnly)return <ScheduledVideos videos={model?.videos} error={error} openProject={openProject}/>;

  const cards=filter==="unrendered"?[]:model?.videos.filter(video=>filter==="all"||
    (filter==="published"?video.published:isUnpublishedVideo(video))).map(video=>{
    const key=galleryKey(video);
    const destinations=galleryDestinations(video,model);
    const targets=destinations.filter(destination=>!destination.reason&&selections[key]?.includes(destinationKey(destination)))
      .map(({platform,accountId})=>({platform,accountId}));
    return {key,video,destinations,targets};
  })??[];
  const selected=cards.filter(card=>card.targets.length);
  const totalVideos=model?.videos.length??0;
  const publishedVideos=model?.videos.filter(video=>video.published).length??0;
  const unpublishedVideos=model?.videos.filter(isUnpublishedVideo).length??0;
  const markPublished=async(video:GalleryVideo)=>{
    const key=galleryKey(video);
    setMarking(true);setNotice("");setFailures(current=>({...current,[key]:""}));
    try{
      const saved=await api<Project>(`/api/projects/${video.id}/published-mark`,{published:true},"PUT");
      galleryRevision.current++;
      setModel(current=>current&&{...current,videos:current.videos.map(item=>item.id===video.id?
        {...item,published:isProjectPublished(saved)}:item)});
      refreshProjects();
    }catch(error){setFailures(current=>({...current,[key]:message(error)}));}
    finally{setMarking(false);}
  };
  const publish=async(when?:string)=>{
    setBusy(true);setNotice("");setFailures({});

    let queued=0;
    try{
      for(const {key,video,targets} of selected){
        try{
          await api(`/api/projects/${video.id}/publishing/video`,{render:video.file,targets,when,
            youtube:{privacy:defaultYouTubeVisibility,madeForKids:false,containsSyntheticMedia:true}});

          const submitted=new Set(targets.map(destinationKey));
          setSelections(current=>({...current,[key]:current[key]?.filter(target=>!submitted.has(target))??[]}));
          queued++;
        }catch(error){setFailures(current=>({...current,[key]:message(error)}));}
      }
      setNotice(when?`${queued} of ${selected.length} YouTube uploads queued for scheduling.`:
        `${queued} of ${selected.length} selected videos queued for publishing.`);
      if(queued===selected.length){setScheduling(false);setWhen("");}
    }finally{setBusy(false);}
  };
  const manage=async(video:GalleryVideo,id:string,action:"retry"|"republish"|"cancel")=>{
    const key=galleryKey(video);
    setBusy(true);setNotice("");setFailures(current=>({...current,[key]:""}));
    try{
      const base=`/api/projects/${video.id}/publishing`;
      if(action==="republish"){
        const {queued}=await api<{queued:boolean}>(base+"/republish",{id});
        setNotice(queued?"Replacement upload queued.":"YouTube found the existing upload.");
      }else{
        await api(base+"/job",{id,action});
        setNotice(action==="cancel"?"Scheduled upload cancelled.":"Retry queued.");
      }
    }catch(error){setFailures(current=>({...current,[key]:message(error)}));}
    finally{setBusy(false);}
  };

  return <div className="workspace-page">
    <div className="panel-top gallery-counts" role="status" aria-atomic="true">
      {model&&<>
        {activeProfile==="main"&&<span><strong>{publishedVideos}</strong> Published</span>}
        <span><strong>{totalVideos}</strong> Total videos</span>
        {activeProfile==="main"&&<span><strong>{unpublishedVideos}</strong> Unpublished</span>}
      </>}
    </div>
    <div className="page-scroll">
      {activeProfile==="main"&&<label className="gallery-filter">
        Publication status
        <select value={filter} disabled={busy} onChange={event=>{
          if(event.currentTarget.value==="unrendered")refreshProjects();
          setFilter(event.currentTarget.value as GalleryFilter);
          setScheduling(false);
        }}>
          <option value="unpublished">Unpublished</option>
          <option value="published">Published</option>
          <option value="all">All videos</option>
          <option value="unrendered">Unrendered</option>
        </select>
      </label>}
      {error&&<p role="alert" className="error-text">{error}</p>}
      {!model&&!error&&<p role="status">Loading videos…</p>}
      {busy&&<p role="status">Submitting publications…</p>}
      {notice&&<p role="status">{notice}</p>}
      {(selected.length>0||scheduling)&&<div className="button-row gallery-actions">
        <button type="button" className={buttonClass} disabled={busy||!selected.length}
          aria-expanded={scheduling} onClick={()=>setScheduling(open=>!open)}>Schedule on YouTube</button>
        <button type="button" className="button primary" disabled={busy||!selected.length} onClick={()=>void publish()}>
          {busy?"Submitting…":selected.length?`Publish (${selected.length})`:"Publish"}
        </button>
      </div>}
      {scheduling&&<form className="board-item publish-card gallery-schedule" onSubmit={event=>{
        event.preventDefault();
        if(!busy&&when&&selected.length)void publish(when);
      }}>
        <Field name="Publish date and time (IST)"><input type="datetime-local" required value={when} disabled={busy}
          onChange={event=>setWhen(event.currentTarget.value)}/></Field>
        <p className="dim">Studio uploads your selections now. YouTube publishes them at the scheduled time.</p>
        <div className="button-row">
          <button type="submit" className="button primary" disabled={busy||!when||!selected.length}>
            Schedule {selected.length} on YouTube
          </button>
          <button type="button" className={buttonClass} disabled={busy} onClick={()=>setScheduling(false)}>Cancel</button>
        </div>
      </form>}
      {filter==="unrendered"&&model&&(projects?
        <UnrenderedProjects projects={projects} videos={model.videos} openProject={openProject}/>:
        <p role="status">Loading projects…</p>)}
      {filter!=="unrendered"&&model?.videos.length===0&&(createStory?<div className="content-stack"><p>Create your first story series</p><div><button className="button primary" disabled={readOnly} onClick={createStory}>Create Story</button></div></div>:<div className="empty gallery-empty">
        <div className="empty-reels" aria-hidden="true"><span><Play size={23} fill="currentColor"/></span></div>
        <h2>No videos yet</h2>
        <p>Render a final MP4 to see it here.</p>
        {!!projects?.length&&<button className="button secondary" onClick={()=>{refreshProjects();setFilter("unrendered");}}>
          View unrendered projects <ArrowRight size={15}/>
        </button>}
      </div>)}
      {filter!=="unrendered"&&totalVideos>0&&cards.length===0&&<p className="dim">No {filter} videos.</p>}
      {model&&<div className="video-gallery">
        {cards.map(({key,video,destinations,targets})=><article className={`board-item gallery-video ${targets.length?"selected":""}`} key={key}>
          <video controls playsInline preload="metadata" aria-label={video.title}
            src={profileUrl(`/api/projects/${video.id}/video/${video.file}#t=0.1`)}/>
          <div className="gallery-video-body">
            <h3 title={video.title}>{video.title}</h3>
            <div className="button-row">
              <button type="button" className={buttonClass} onClick={()=>openProject(video.id)}>Open project <ArrowRight size={14}/></button>
              {activeProfile==="main"&&(video.published?<span className="published-badge">Published</span>:<button type="button" className={buttonClass}
                disabled={readOnly||busy||marking} onClick={()=>void markPublished(video)}>
                Mark as published
              </button>)}
            </div>
            {activeProfile==="main"&&<><div className="gallery-platforms" role="group" aria-label={`Publish ${video.title} to`}>
              {destinations.map(destination=>{
                const {platform,reason}=destination;
                const Icon=platformIcons[platform];
                const target=destinationKey(destination);
                const name=names[platform];
                return <label key={platform} className="gallery-platform" title={reason?undefined:name} tabIndex={reason?0:undefined}
                  aria-label={reason??name}>
                  <span className={`gallery-platform-icon ${platform}`} aria-hidden="true"><Icon size={17}/></span>
                  <input type="checkbox" disabled={busy||!!reason} aria-label={reason??name}
                    checked={targets.some(item=>destinationKey(item)===target)} onChange={event=>{
                      const checked=event.currentTarget.checked;
                      setSelections(current=>{
                        const previous=current[key]??[];
                        return {...current,[key]:checked?[...previous,target]:previous.filter(item=>item!==target)};
                      });
                    }}/>
                  {reason&&<span className="gallery-platform-hint" aria-hidden="true">{reason}</span>}
                </label>;
              })}
            </div>
            {video.publications.filter(record=>isScheduledPublicationState(record.state)?!video.published:destinations.some(item=>item.record?.id===record.id))
              .map(record=>{
                const {platform}=record;
                return <div className="gallery-publish-result" key={record.id}>
                  <span className="dim">{record.state==="scheduled_on_youtube"?"Scheduled on YouTube":`${names[platform]} · ${record.state}`}</span>
                  {record.state==="scheduled_on_youtube"&&record.youtubePublishAt&&<time dateTime={record.youtubePublishAt}>{dateLabel(record.youtubePublishAt)}</time>}
                  {record.state==="scheduled"&&<>
                    <time dateTime={record.notBefore}>{dateLabel(record.notBefore)}</time>
                    <button type="button" className={buttonClass} disabled={busy||!model.worker}
                      onClick={()=>void manage(video,record.id,"cancel")}>Cancel schedule</button>
                  </>}
                  {record.url&&<a href={record.url} target="_blank" rel="noreferrer">Open on {names[platform]}</a>}
                  {record.error&&<p className="error-text">{record.error}</p>}
                  {record.canRepublish?<button type="button" className={buttonClass} disabled={busy||!model.worker||video.busy}
                    onClick={()=>void manage(video,record.id,"republish")}>Publish again</button>:
                  (record.state==="failed"||record.state==="uncertain"&&platform==="youtube"&&record.resumable)&&
                    <button type="button" className={buttonClass} disabled={busy||!model.worker||video.busy}
                      onClick={()=>void manage(video,record.id,"retry")}>Retry {names[platform]}</button>}
                </div>;
              })}
            </>}
            {failures[key]&&<p role="alert" className="error-text">{failures[key]}</p>}
          </div>
        </article>)}
      </div>}
    </div>
  </div>;
}

export function IntegrationsPage(){
  const [model,setModel]=useState<Integrations>();
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const [busy,setBusy]=useState(false);
  const root="/api/integrations";
  useEffect(()=>{
    let mounted=true;
    const load=()=>api<Integrations>(root).then(value=>{if(mounted)setModel(value);});
    void load().catch(error=>{if(mounted)setError(message(error));});
    const timer=window.setInterval(()=>void load().catch(()=>{}),5000);
    return ()=>{mounted=false;clearInterval(timer);};
  },[]);
  const action=async<T,>(fn:()=>Promise<T>,info:string|((result:T)=>string))=>{
    setBusy(true);setError("");setNotice("");
    try{
      const result=await fn();
      setModel(await api(root));
      setNotice(typeof info==="function"?info(result):info);
    }
    catch(error){
      setError(message(error));
      await api<Integrations>(root).then(setModel).catch(()=>{});
    }
    finally{setBusy(false);}
  };
  const post=(url:string,data:unknown,info:string,method?:string)=>void action(()=>api(root+url,data,method),info);
  const youtube=model?.youtube;
  const needsReconnect=youtube?.authorization==="reconnect_required";
  return <div className="content-stack integrations-grid">
    <h2>Integrations</h2>
    {model?.locked&&<p className="error-text">Restore the integration encryption key and restart the studio.</p>}
    {error&&<p role="alert" className="error-text">{error}</p>}{notice&&<p role="status">{notice}</p>}
    <section className="board-item publish-card integration-wide">
      <h3>YouTube</h3>
      {youtube?.picture?.startsWith("https://")&&<img className="profile-image" src={youtube?.picture} alt="" referrerPolicy="no-referrer"/>}
      <p>{youtube?.name??"Disconnected"} {youtube?.id&&`· ${youtube.id}`}</p>
      {youtube&&<>
        <p>{needsReconnect?"Reconnection required":"Account authorized"}</p>
        <p>{needsReconnect?youtube.expired?"Access token expired":"Access token expiry":tokenStatus[youtube.accessTokenState]}
          {youtube.expires?` · ${dateLabel(new Date(youtube.expires).toISOString())}`:""}</p>
      </>}
      {youtube?.permissions&&<p>{youtube?.permissions?.join(", ")}</p>}
      {(!youtube||needsReconnect)&&<button className="button primary" disabled={busy||!model?.youtubeConfigured||model?.locked} onClick={()=>void action(async()=>{
        const data=await api<{url:string}>(root+"/youtube/connect",{});window.location.assign(data.url);
      },"Opening Google authorization.")}>{needsReconnect?"Reconnect Google account":"Connect Google account"}</button>}
      <div className="button-row"><button className={buttonClass} disabled={busy||!youtube||needsReconnect} onClick={()=>post("/youtube/test",{},"Connection verified.")}>Test connection</button>
        <button className={buttonClass} disabled={busy||!youtube} onClick={()=>{if(window.confirm("Disconnect YouTube?"))post("/youtube",{},"Account disconnected.","DELETE");}}>Disconnect</button></div>
    </section>
    <StorageSettings/>
  </div>;
}


type StorageStatus={mongo:{configured:boolean;connected:boolean};azure:{configured:boolean;state:"checking"|"connected"|"unavailable"}};
export function StorageSettings(){
  const [status,setStatus]=useState<StorageStatus>();
  const [busy,setBusy]=useState(false);
  const [messageText,setMessage]=useState("");
  const [failed,setFailed]=useState(false);
  const root="/api/integrations";
  const refresh=()=>api<StorageStatus>(root+"/storage").then(setStatus);
  useEffect(()=>{
    void refresh().catch(error=>{setFailed(true);setMessage(message(error));});
  },[]);
  useEffect(()=>{
    if(!status?.azure.configured||status.azure.state!=="checking")return;
    const timer=setTimeout(()=>void refresh().catch(error=>{setFailed(true);setMessage(message(error));}),1500);
    return ()=>clearTimeout(timer);
  },[status]);
  const test=async(target:"mongodb"|"storage",label:string)=>{
    setBusy(true);setFailed(false);setMessage("");
    try{
      await api(root+`/${target}/test`,{});
      setMessage(`${label} connection verified.`);
    }catch(error){setFailed(true);setMessage(message(error));}
    finally{
      await refresh().catch(()=>{});
      setBusy(false);
    }
  };
  return <div className="content-stack publishing-stack storage-settings">
    <section className="board-item publish-card">
      <h3>MongoDB</h3>
      <p>{!status?"Checking connection":!status.mongo.configured?"Needs configuration":status.mongo.connected?"Connected":"Unavailable"}</p>
      <button className={buttonClass} disabled={busy} onClick={()=>void test("mongodb","MongoDB")}>Test MongoDB connection</button>
    </section>
    <section className="board-item publish-card">
      <h3>Azure Blob Storage</h3>
      <p>{!status||status.azure.configured&&status.azure.state==="checking"?"Checking connection":
        !status.azure.configured?"Needs configuration":status.azure.state==="connected"?"Connected":"Unavailable"}</p>
      <button className={buttonClass} disabled={busy} onClick={()=>void test("storage","Azure Blob Storage")}>Test Azure connection</button>
    </section>
    {messageText&&<p role={failed?"alert":"status"} className={failed?"error-text":undefined}>{messageText}</p>}
  </div>;
}
