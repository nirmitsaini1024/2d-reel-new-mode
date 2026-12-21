import {visibleExports} from "../../schemas/exports";
import type {Jobs} from "../jobs";
import {createReadStream} from "node:fs";
import {createHash} from "node:crypto";
import {execFile} from "node:child_process";
import {stat} from "node:fs/promises";
import {join} from "node:path";
import {promisify} from "node:util";
import {z} from "zod";
import {type Actor,type Platform,type Publication,type Publishing,type YouTubeUploadOptions,defaultYouTubeVisibility,emptyPublishing,indiaTime,
  defaultScheduleInterval,platformSchema,platforms,isActive,isGenerated,scheduleIntervalSchema,
  validateMetadata,videoSchema,youtubeCopySchema} from "../../schemas/publishing";
import type {Config,Project,Provider} from "../../schemas/project";
import {withBlobFile} from "../blob";
import {generateContent} from "../generate";
import type {ZodType} from "zod";
import {Store,newId,projectDir} from "../store";
import {Accounts,RemoteError,youtubeEnvConfigured} from "./accounts";
import {Processing,Uncertain,YouTubeScheduleExpired,YouTubeVideoMissing,publishYoutube,verifyExisting,youtubeUploadStatus,youtubeVideo} from "./providers";

const exec=promisify(execFile);
const system:Actor={source:"system",id:"framecraft"};
const shortsDashboard:Actor={source:"dashboard",id:"youtube-shorts"};
const videoGallery:Actor={source:"dashboard",id:"all-videos"};
const metadataLanguages:Record<Config["language"],string>={
  hinglish:"Natural Hindi and English mixed in Roman script",
  hindi:"Natural Hindi written in Devanagari",
  english:"Natural English",
};
const schedulerSetting="publishing-scheduler.json";
export const youtubeDashboardEnabled=()=>youtubeEnvConfigured()||process.env.STUDIO_LIVE_PUBLISH==="1";
const stamp=()=>new Date().toISOString();
export const renderVersion=(project:Project)=>visibleExports(project).find(item=>item.label==="Final MP4")?.file;
export function withExport<T>(store:Store,project:Project,file:string,use:(path:string)=>Promise<T>){
  const item=project.exports.find(item=>item.file===file);
  if(item?.blob)return withBlobFile(item.blob,file,use);
  if(store.local)return use(join(projectDir(project.id),"renders",file));
  throw Object.assign(new Error("The export has no Azure blob reference. Check the project migration."),{status:404});
}
export const selectionSchema=z.object({
  platforms:z.array(platformSchema).length(1),
  mode:z.enum(["dry","live"]),when:z.string().optional(),
});
type Selection=z.infer<typeof selectionSchema>;
const summarySchema=z.object({
  render:z.string(),mode:z.enum(["dry","live"]),notBefore:z.string().optional(),
  targets:z.array(z.object({platform:platformSchema,metadataVersion:z.string(),accountId:z.string(),accountName:z.string()})).length(1),
});
type Summary=z.infer<typeof summarySchema>;
type GalleryTarget=Pick<Summary["targets"][number],"platform"|"accountId">;
export const confirmationSchema=summarySchema;
const terminal=(p:Publication)=>["scheduled_on_youtube","published","validated","cancelled","uncertain","failed"].includes(p.state);
function publicationState(record:Publication,video:{mediaId:string;visibility?:Publication["visibility"];publishAt?:string}){
  if(!record.youtubePublishAt)return "published";
  const requested=Date.parse(record.youtubePublishAt);
  if(video.visibility==="private"&&Date.parse(video.publishAt??"")===requested)return "scheduled_on_youtube";
  if(video.visibility==="public"&&Date.now()>=requested)return "published";
  throw new Uncertain("YouTube received the upload but did not confirm the requested schedule. Check the video in YouTube Studio.");
}
const due=(p:Publication,scheduledThrough:number)=>
  !terminal(p)&&Date.parse(p.notBefore)<=(p.state==="scheduled"?scheduledThrough:Date.now());
const inflight=(p:Publication)=>["uploading","processing","publishing"].includes(p.state);
const existingPublication=(p:Publication,render:string,mode:Publication["mode"],target:GalleryTarget&{metadataVersion?:string})=>
  !p.supersededBy&&p.platform===target.platform&&p.render===render&&p.accountId===target.accountId&&p.mode===mode&&
  (mode==="live"||p.metadataVersion===target.metadataVersion)&&(p.state!=="cancelled"||p.mediaId||p.checkpoint);

async function hashFile(path:string){
  const hash=createHash("sha256");
  for await(const chunk of createReadStream(path))hash.update(chunk);
  return hash.digest("hex");
}
export async function probeVideo(path:string,file:string){
  const info=await stat(path);
  const {stdout}=await exec("ffprobe",["-v","error","-show_entries","format=duration:stream=codec_type,codec_name,width,height,avg_frame_rate","-of","json",path],{timeout:12000});
  const {format,streams}=JSON.parse(stdout);
  const v=streams.find((row:{codec_type:string})=>row.codec_type==="video");
  const a=streams.find((row:{codec_type:string})=>row.codec_type==="audio");
  const [n,d]=String(v?.avg_frame_rate).split("/").map(Number);
  return videoSchema.parse({file,width:v?.width,height:v?.height,codec:v?.codec_name,audio:a?.codec_name,
    sha256:await hashFile(path),fps:n/d,size:info.size,duration:Number(format.duration)});
}
export function checkMedia(video:NonNullable<Publishing["video"]>,platform:Platform){
  if(video.codec!=="h264"||video.width>video.height||video.duration>180)
    throw new Error("Use a square or vertical H.264 MP4 of at most three minutes.");
}

type Drivers={youtube:typeof publishYoutube};
export class PublishingService{
  private metadata=new Map<string,AbortController>();
  private working=new Set<string>();
  private destinations=new Set<string>();
  private timer?:ReturnType<typeof setInterval>;
  constructor(private store:Store,readonly accounts:Accounts,
    private drivers:Drivers={youtube:publishYoutube},private generateMetadata:typeof generateContent=generateContent){}
  state(id:string){return this.store.get(id).publishing??emptyPublishing();}
  blocksDeletion(id:string){
    return this.metadata.has(id)||this.state(id).records.some(record=>
      this.working.has(record.id)||(isActive(record.state)&&record.state!=="uncertain"));
  }
  private update(id:string,change:(p:Publishing)=>Publishing){
    const project=this.store.get(id);
    return this.store.save({...project,publishing:change(project.publishing??emptyPublishing())});
  }
  private changeRecord(id:string,recordId:string,patch:Partial<Publication>){
    return this.update(id,p=>({...p,records:p.records.map(item=>item.id===recordId?{...item,...patch,updatedAt:stamp(),
      events:patch.state!==undefined&&patch.state!==item.state||patch.error&&patch.error!==item.error
        ?[...(item.events??[]),{state:patch.state??item.state,at:stamp(),error:patch.error}].slice(-75):item.events}:item)}))
      .then(p=>p.publishing!.records.find(item=>item.id===recordId)!);
  }
  private invalidate(p:Publishing,filter:(r:Publication)=>boolean){
    return p.records.map(r=>filter(r)&&(r.state==="scheduled"||r.state==="queued")
      ?{...r,state:"cancelled" as const,error:"The approved version changed.",updatedAt:stamp()}:r);
  }
  private ensureEditable(p:Publishing,platform?:Platform) {
    if(p.records.some(r=>inflight(r)&&(!platform||r.platform===platform)))
      throw new Error("Wait until the active publication has finished.");
  }
  private jobs?:Jobs;
  private scanning=false;
  private scheduleInterval=defaultScheduleInterval;
  private nextScheduleCheck=0;
  private scheduledThrough=0;
  async getScheduleInterval(){
    return scheduleIntervalSchema.parse(await this.store.readSetting(schedulerSetting)??defaultScheduleInterval);
  }
  async setScheduleInterval(value:unknown){
    const minutes=scheduleIntervalSchema.parse(value);
    await this.store.writeSetting(schedulerSetting,minutes);
    this.scheduleInterval=minutes;
    this.nextScheduleCheck=0;
    return minutes;
  }
  async init(jobs?:Jobs){
    this.jobs=jobs;
    try{this.scheduleInterval=await this.getScheduleInterval();}
    catch{console.warn("Could not load the publishing schedule interval. Using the default.");}
    // Export probes can require cloud downloads. Start processing due jobs
    // before inspecting older projects that lack publishing metadata.
    this.timer=setInterval(()=>void this.tick(),3000);
    this.timer.unref();
    void this.tick();
    for(const project of this.store.snapshots()){
      if(this.store.local&&project.publishing?.metadataState==="generating") await this.update(project.id,p=>({...p,metadataState:"pending"}));
      const file=renderVersion(project);
      if(file&&!project.publishing){
        try{
          const video=await withExport(this.store,project,file,path=>probeVideo(path,file));
          await this.store.withProject(project.id,async()=>{
            const latest=this.store.get(project.id);
            if(!latest.publishing&&renderVersion(latest)===file)await this.update(project.id,p=>({...p,video}));
          });
        }catch { /* The dashboard can inspect or regenerate a missing export explicitly. */ }
      }
    }
  }
  stop(){clearInterval(this.timer);for(const c of this.metadata.values())c.abort();}
  async tick(){
    if(this.scanning||(!this.store.local&&!this.jobs))return;
    this.scanning=true;
    try{
      await this.store.refresh();
      const now=Date.now();
      if(now>=this.nextScheduleCheck){
        this.scheduledThrough=now;
        this.nextScheduleCheck=now+this.scheduleInterval*60_000;
      }
      await this.scan(this.scheduledThrough);
    }catch{console.error("Worker refresh failed. Retrying on the next tick.");}
    finally{this.scanning=false;}
  }
  private async scan(scheduledThrough:number){
    for(const project of this.store.snapshots()){
      const id=project.id;
      if(!this.store.local&&!this.store.owns(id)){
        try{
          if(project.job?.state==="running"||project.publishing?.metadataState==="generating"||project.serial===undefined)
            await this.store.recover(id);
          if(project.sceneQueue?.length)
            await this.store.withProject(id,()=>this.jobs!.resumeQueue(id));
        }catch{continue;} // A live project on another machine is not an interrupted job.
      }
      const render=renderVersion(project);
      if(!youtubeEnvConfigured()&&render&&project.publishing?.metadataState==="pending"&&project.job?.state!=="running"&&!this.metadata.has(id))
        void this.store.withProject(id,async()=>{
          const latest=this.store.get(id);
          if(latest.publishing?.metadataState==="pending"&&latest.job?.state!=="running")await this.generate(id);
        }).catch(()=>{});
      for(const record of project.publishing?.records??[]){
        const target=`${record.platform}/${record.accountId}`;
        if(!this.working.has(record.id)&&!this.destinations.has(target)&&due(record,scheduledThrough)){
          this.working.add(record.id);this.destinations.add(target);
          void this.store.withProject(id,async()=>{
            const latest=this.state(id).records.find(item=>item.id===record.id);
            if(latest&&due(latest,scheduledThrough))await this.process(id,latest);
          }).catch(()=>{}).finally(()=>{this.working.delete(record.id);this.destinations.delete(target);});
        }
      }
    }
  }
  checkGeneration(id:string,platform?:Platform) {
    const project=this.store.get(id),file=renderVersion(project);
    if(!file) throw new Error("Render a final MP4 first.");
    if(this.metadata.has(id))throw new Error("Metadata generation is already running.");
    this.ensureEditable(this.state(id),platform);
    if(project.job?.task==="render"&&project.job.state==="running")throw new Error("Wait for the active render.");
    return file;
  }
  async generate(id:string,platform?:Platform,language?:Config["language"]){
    const file=this.checkGeneration(id,platform);
    await this.generateTargets(id,file,platform?[platform]:platforms,undefined,language);
  }
  private async generateTargets(id:string,file:string,targets:readonly Platform[],probed?:NonNullable<Publishing["video"]>,language?:Config["language"]){
    const {provider}=this.store.get(id).config;
    const release=this.store.retain(id);
    this.metadata.set(id,new AbortController());
    const signal=this.metadata.get(id)!.signal;
    try {
      await this.update(id,p=>({...p,error:undefined,metadataState:"generating"}));
      const video=probed??await withExport(this.store,this.store.get(id),file,path=>probeVideo(path,file));
      if(targets.length===1&&targets[0]==="youtube")checkMedia(video,"youtube");
      await this.update(id,p=>p.video?.file!==file?
        {...emptyPublishing(),video,audit:p.audit,records:this.invalidate(p,()=>true),metadataState:"generating"}:
        {...p,error:undefined,metadataState:"generating"});
      for(const target of targets){
        const current=this.store.get(id);
        const outputLanguage=language??current.config.language;
        const prompt=JSON.stringify({platform:target,topic:current.config.topic,language:outputLanguage,
          languageInstruction:metadataLanguages[outputLanguage],
          video,
          research:current.research,script:current.script,storyboard:current.scenes.map(({title,script,visualDescription})=>({title,script,visualDescription}))});
        const generate=<T>(schema:ZodType<T>)=>
          this.generateMetadata({provider,schema,skill:"publishing",prompt,signal,log:()=>{}});
        const copy=await generate(youtubeCopySchema);
        await this.setMetadata(id,target,file,{...copy,tags:[],categoryId:"27",coverMs:0,madeForKids:false,privacy:defaultYouTubeVisibility},system,undefined,provider);
      }
      await this.update(id,p=>({...p,metadataState:"ready",error:undefined}));
    } catch(error) {
      await this.update(id,p=>({...p,metadataState:"failed",error:error instanceof Error?error.message.slice(0,500):"Metadata generation failed."}));
      throw error;
    } finally {this.metadata.delete(id);await release();}
  }
  async setMetadata(id:string,platform:Platform,render:string,value:unknown,actor:Actor,expected?:string,provider?:Provider){
    const current=this.store.get(id),p=this.state(id);
    if(render!==renderVersion(current)||p.video?.file!==render)throw new Error("The rendered version has changed.");
    this.ensureEditable(p,platform);
    if(actor.source!=="system"&&this.metadata.has(id))throw new Error("Wait for metadata generation to finish.");
    if(actor.source!=="system"&&expected!==(p[platform]?.version??""))throw new Error("This metadata version has changed.");
    const metadata=validateMetadata(platform,value,p.video.duration);
    const revision={render,version:newId("meta"),value:metadata,
      ...(provider?{generatedByCodex:true as const}:{})};
    return this.update(id,latest=>({...latest,[platform]:revision,
      audit:[...(latest.audit??[]),{target:platform,action:"metadata saved",by:actor,at:stamp(),version:revision.version}].slice(-250),
      records:this.invalidate(latest,record=>record.platform===platform)}));
  }
  async decide(id:string,what:"video"|Platform,version:string,state:"approved"|"rejected"|"changes requested",actor:Actor,feedback?:string){
    const p=this.state(id),render=renderVersion(this.store.get(id));
    this.ensureEditable(p,what==="video"?undefined:what);
    if(!render||p.video?.file!==render||(what==="video"?version!==render:p[what]?.render!==render||p[what]?.version!==version))
      throw new Error("This approval refers to an outdated version. Open the current review.");
    const decision={version,state,at:stamp(),by:actor,feedback};
    return this.update(id,latest=>({...latest,...(what==="video"?{videoApproval:decision}:{youtube:{...latest.youtube!,approval:decision}}),
      audit:[...(latest.audit??[]),{target:what,action:state,version,at:decision.at,by:actor,feedback}].slice(-250),
      records:state==="approved"?latest.records:this.invalidate(latest,r=>what==="video"||r.platform===what)}));
  }
  private verify(id:string,platform:Platform,render:string,version:string,accountId:string,mode:Publication["mode"],
    actor?:Actor,p=this.state(id)){
    if(this.store.get(id).job?.task==="render"&&this.store.get(id).job?.state==="running")throw new Processing("Waiting for the new render to finish.");
    if(p.video?.file!==render||renderVersion(this.store.get(id))!==render||p.videoApproval?.version!==render||p.videoApproval.state!=="approved")
      throw new Error("Approve the current final video before publishing.");
    const m=p[platform];
    if(!m||m.render!==render||m.version!==version||m.approval?.version!==version||m.approval.state!=="approved")
      throw new Error(`Approve the current ${platform} metadata.`);
    const account=this.accounts.destination(platform,mode==="dry");
    if(account.id!==accountId)throw new Error("The destination account changed.");
    const dashboardUpload=actor?.source==="dashboard"&&[shortsDashboard.id,videoGallery.id].includes(actor.id);
    if(mode==="live"&&!(dashboardUpload?youtubeDashboardEnabled():process.env.STUDIO_LIVE_PUBLISH==="1"))
      throw new Error("Live publishing is disabled on this studio.");
    checkMedia(p.video,platform);validateMetadata(platform,m.value,p.video.duration);
    return {p,m,video:p.video};
  }
  summary(id:string,input:Selection):Summary {
    const p=this.state(id),render=renderVersion(this.store.get(id));
    if(!render)throw new Error("Render a final MP4 first.");
    return {render,mode:input.mode,notBefore:input.when?indiaTime(input.when):undefined,targets:input.platforms.map(platform=>{
      const account=this.accounts.destination(platform,input.mode==="dry"),metadataVersion=p[platform]?.version??"";
      this.verify(id,platform,render,metadataVersion,account.id,input.mode);
      return {platform,metadataVersion,accountId:account.id,accountName:account.name};
    })};
  }
  async publishShort(id:string,render:string,metadataVersion:string,accountId:string,options:YouTubeUploadOptions,publishAt?:string){
    const p=this.state(id);
    const metadata=p.youtube;
    if(renderVersion(this.store.get(id))!==render||p.video?.file!==render)
      throw new Error("The final video changed. Open the current export.");
    if(!metadata||!isGenerated(metadata)||metadata.render!==render||metadata.version!==metadataVersion)
      throw new Error("Generate metadata for the current final video.");
    if(this.metadata.has(id))throw new Error("Wait for metadata generation to finish.");
    const account=this.accounts.destination("youtube");
    if(account.id!==accountId)throw new Error("The YouTube channel changed. Review the connected channel.");
    const youtubePublishAt=publishAt===undefined?undefined:indiaTime(publishAt);
    return this.confirm(id,{render,mode:"live",targets:[{platform:"youtube",metadataVersion,accountId,accountName:account.name}]},
      shortsDashboard,{approve:true,youtubePublishAt,youtube:{...options,privacy:youtubePublishAt?"private":options.privacy,
        containsSyntheticMedia:options.containsSyntheticMedia??true}});
  }
  async publishVideo(id:string,render:string,requested:GalleryTarget[],youtube?:YouTubeUploadOptions,when?:string){
    const youtubePublishAt=when===undefined?undefined:indiaTime(when);
    if(youtubePublishAt&&Date.parse(youtubePublishAt)<=Date.now())throw new Error("Select a future publication time.");
    const project=this.store.get(id);
    if(renderVersion(project)!==render)throw new Error("The final video changed. Select the current export.");
    const review=this.state(id);
    const targets=requested.map(target=>{
      const {platform,accountId}=target;
      if(!youtubeDashboardEnabled())
        throw new Error(`Live publishing is disabled for ${platform}.`);
      const account=this.accounts.destination(platform);
      if(account.id!==accountId)throw new Error(`The ${platform} account changed. Review the connected account.`);
      return {...target,accountName:account.name};
    }).filter(target=>!review.records.some(record=>existingPublication(record,render,"live",target)));
    if(!targets.length)return project;
    for(const {platform} of targets)this.checkGeneration(id,platform);
    const video=review.video?.file===render?review.video:
      await withExport(this.store,project,render,path=>probeVideo(path,render));
    if(renderVersion(this.store.get(id))!==render)throw new Error("The final video changed. Select the current export.");
    for(const {platform} of targets){
      this.checkGeneration(id,platform);
      checkMedia(video,platform);
    }
    const current=this.state(id);
    const missing=targets.filter(({platform})=>current[platform]?.render!==render).map(({platform})=>platform);
    if(missing.length)await this.generateTargets(id,render,missing,video);
    else if(current.video?.file!==render)await this.update(id,p=>({...p,video}));
    const prepared=this.state(id);
    return this.confirm(id,{render,mode:"live",targets:targets.map(target=>({
      ...target,metadataVersion:prepared[target.platform]?.version??"",
    }))},videoGallery,{approve:true,youtubePublishAt,youtube:youtube&&{...youtube,privacy:youtubePublishAt?"private":youtube.privacy,
      containsSyntheticMedia:youtube.containsSyntheticMedia??true}});
  }
  async republishMissingYouTube(id:string,recordId:string){
    const record=this.state(id).records.find(item=>item.id===recordId);
    if(!record||record.platform!=="youtube"||record.mode!=="live"||!record.mediaId||record.supersededBy||
      !["processing","failed","uncertain"].includes(record.state))
      throw new Error("Select an unresolved YouTube upload to publish again.");
    if(this.working.has(recordId))throw new Error("A YouTube status check is running. Try again in a moment.");
    const account=this.accounts.destination("youtube");
    if(account.id!==record.accountId)throw new Error("Reconnect the original YouTube channel before publishing again.");
    this.working.add(recordId);
    try{
      const send=(url:string,init?:RequestInit,timeout?:number)=>this.accounts.youtubeRequest(account.id,url,init,timeout);
      try{
        const {processing,...video}=await youtubeVideo(record.mediaId,send,account.id);
        await this.changeRecord(id,recordId,{...video,state:processing?"processing":publicationState(record,video),error:undefined,notBefore:stamp()});
        return {queued:false};
      }catch(error){
        if(!(error instanceof YouTubeVideoMissing))throw error;
      }
      const review=this.state(id);
      if(review.records.some(item=>item.id!==recordId&&existingPublication(item,record.render,"live",record)))
        throw new Error("A replacement upload already exists.");
      await this.confirm(id,{render:record.render,mode:"live",targets:[{
        platform:"youtube",metadataVersion:review.youtube?.version??"",accountId:account.id,accountName:account.name,
      }]},videoGallery,{approve:true,youtube:record.youtubeOptions,youtubePublishAt:record.youtubePublishAt,supersede:recordId});
      return {queued:true};
    }finally{this.working.delete(recordId);}
  }
  async confirm(id:string,input:Summary,actor:Actor,options?:{approve:true;youtube?:YouTubeUploadOptions;youtubePublishAt?:string;supersede?:string}) {
    const summary=summarySchema.parse(input);
    if(new Set(summary.targets.map(t=>t.platform)).size!==summary.targets.length)throw new Error("Duplicate platform selection.");
    const time=summary.notBefore?indiaTime(summary.notBefore):stamp();
    if(summary.notBefore&&Date.parse(time)<=Date.now())throw new Error("Select a future publication time.");
    if(options?.youtubePublishAt&&Date.parse(options.youtubePublishAt)<=Date.now())throw new Error("Select a future YouTube publish time.");
    const review=this.state(id);
    const approval=(version:string)=>({state:"approved" as const,at:stamp(),by:actor,version});
    const p={...review};
    if(options?.approve){
      p.videoApproval=approval(summary.render);
      for(const {metadataVersion} of summary.targets){
        if(p.youtube)p.youtube={...p.youtube,approval:approval(metadataVersion)};
      }
    }
    for(const t of summary.targets)this.verify(id,t.platform,summary.render,t.metadataVersion,t.accountId,summary.mode,actor,p);
    const result=await this.update(id,()=>{
      const additions=summary.targets.flatMap(t=>{
        const existing=p.records.find(r=>r.id!==options?.supersede&&existingPublication(r,summary.render,summary.mode,t));
        if(existing) return [];
        const destination=this.accounts.destination(t.platform,summary.mode==="dry");
        return [{...t,accountName:destination.name,id:newId("publish"),render:summary.render,mode:summary.mode,notBefore:time,
          state:summary.notBefore?"scheduled" as const:"queued" as const,createdAt:stamp(),updatedAt:stamp(),attempt:0,by:actor,
          youtubeOptions:options?.youtube,
          youtubePublishAt:options?.youtubePublishAt,
          approvalSnapshot:{video:p.videoApproval!,metadata:p[t.platform]!.approval!}}];
      });
      if(!additions.length)return review;
      const audit=options?.approve?[...(p.audit??[]),
        {target:"video" as const,action:"approved",version:summary.render,at:p.videoApproval!.at,by:actor},
        ...summary.targets.map(({platform,metadataVersion})=>({target:platform,action:"approved",version:metadataVersion,at:p[platform]!.approval!.at,by:actor})),
      ].slice(-250):p.audit;
      const records=options?.supersede?p.records.map(record=>record.id===options.supersede?
        {...record,state:"cancelled" as const,supersededBy:additions[0].id,updatedAt:stamp(),
          error:"YouTube could not find this upload. A replacement was queued."}:record):p.records;
      return {...p,audit,records:[...records,...additions]};
    });
    void this.tick();
    return result;
  }
  async manage(id:string,jobId:string,action:"retry"|"cancel"|"reschedule",when?:string){
    const p=this.state(id).records.find(r=>r.id===jobId);
    if(!p)throw new Error("Publication not found.");
    if(this.working.has(p.id))throw new Error("Publication is already running.");
    if(action==="cancel"){
      if(!["scheduled","queued"].includes(p.state)||p.mediaId||p.checkpoint)throw new Error("This publication can no longer be cancelled.");
      return this.changeRecord(id,p.id,{state:"cancelled"});
    }
    this.verify(id,p.platform,p.render,p.metadataVersion,p.accountId,p.mode,p.by);
    if(action==="retry"){
      if(p.state!=="failed"&&(p.state!=="uncertain"||p.platform!=="youtube"||!p.checkpoint))
        throw new Error("Retry a failed job or a saved YouTube upload session.");
      return this.changeRecord(id,p.id,{state:p.mediaId?"processing":"queued",notBefore:stamp(),error:undefined,attempt:0});
    }
    if(p.state!=="scheduled"||!when)throw new Error("Select an existing scheduled publication and a new time.");
    const time=indiaTime(when);
    if(Date.parse(time)<=Date.now())throw new Error("Select a future publication time.");
    return this.changeRecord(id,p.id,{notBefore:time});
  }
  async reconcile(id:string,recordId:string,mediaId:string|undefined,actor:Actor) {
    const record=this.state(id).records.find(r=>r.id===recordId);
    if(!record||record.mode!=="live"||
      record.state!=="uncertain"&&(record.platform!=="youtube"||record.state!=="failed"))
      throw new Error("Select a publication with an unresolved upload.");
    if(this.working.has(record.id))throw new Error("The publication is already being checked.");
    this.working.add(record.id);
    try{
      const account=await this.accounts.current(record.platform);
      if(account.id!==record.accountId)throw new Error("Reconnect the original destination before reconciling.");
      const send=(url:string,init?:RequestInit,timeout?:number)=>this.accounts.youtubeRequest(account.id,url,init,timeout);
      let existingId=record.mediaId??mediaId;
      if(!existingId&&record.platform==="youtube"&&record.checkpoint){
        const project=this.store.get(id);
        const size=project.exports.find(item=>item.file===record.render)?.blob?.size??
          (project.publishing?.video?.file===record.render?project.publishing.video.size:undefined);
        if(!size)throw new Error("Paste the link from YouTube Studio to identify the existing upload.");
        const session=await youtubeUploadStatus(record.checkpoint,size,send);
        if(!session.mediaId)throw new Error("YouTube reports an incomplete upload. Use Resume existing upload to continue this session.");
        await this.changeRecord(id,recordId,{mediaId:session.mediaId,checkpoint:undefined,state:"processing",
          url:`https://www.youtube.com/shorts/${session.mediaId}`,startedAt:stamp(),notBefore:stamp(),error:undefined,attempt:0});
        existingId=session.mediaId;
      }
      if(!existingId)throw new Error("Paste the existing video link from YouTube Studio.");
      const verified=await verifyExisting(record.platform,existingId,account,send);
      const {processing,...video}=verified;
      await this.changeRecord(id,recordId,{...video,state:processing?"processing":publicationState(record,video),checkpoint:undefined,
        startedAt:processing?stamp():record.startedAt,notBefore:stamp(),attempt:0,error:undefined});
      await this.update(id,p=>({...p,audit:[...(p.audit??[]),{target:record.platform,action:"reconciled",
        version:record.metadataVersion,by:actor,at:stamp()}].slice(-250)}));
    }finally{this.working.delete(record.id);}
  }
  private async process(id:string,p:Publication) {
    const save=(patch:Partial<Publication>)=>this.changeRecord(id,p.id,patch);
    try{
      if(p.platform==="youtube"&&p.mediaId){
        const account=this.accounts.destination("youtube");
        if(account.id!==p.accountId)throw new Error("Reconnect the original YouTube channel to check this upload.");
        const {processing,...video}=await youtubeVideo(p.mediaId,
          (url,init,timeout)=>this.accounts.youtubeRequest(account.id,url,init,timeout));
        if(processing)throw new Processing("YouTube received the upload and is processing it.");
        await save({...video,state:publicationState(p,video),checkpoint:undefined,error:undefined});
        return;
      }
      const {video,m}=this.verify(id,p.platform,p.render,p.metadataVersion,p.accountId,p.mode,p.by);
      const project=this.store.get(id);
      await withExport(this.store,project,p.render,async file=>{
        const size=(await stat(file)).size;
        if(size!==video.size||video.sha256&&await hashFile(file)!==video.sha256)throw new Error("The approved export file changed.");
        if(p.mode==="dry"){await save({state:"validated",error:undefined});return;}
        const account=await this.accounts.current(p.platform);
        this.verify(id,p.platform,p.render,p.metadataVersion,p.accountId,p.mode,p.by);
        if(account.id!==p.accountId)throw new Error("The destination account changed.");
        p=await save({state:p.state==="queued"||p.state==="scheduled"?"uploading":p.state,startedAt:p.startedAt??stamp(),error:undefined});
        const result=await this.drivers.youtube(p,file,size,{...m.value,...p.youtubeOptions},
            (url,init,timeout)=>this.accounts.youtubeRequest(account.id,url,init,timeout),save);
        await save({...result,state:publicationState(p,result),checkpoint:undefined,error:undefined});
      });
    }catch(error){
      const active=this.state(id).records.find(r=>r.id===p.id)??p;
      const message=error instanceof Error?error.message:"Publication failed.";
      if(error instanceof YouTubeScheduleExpired){
        await save({state:active.checkpoint?"uncertain":"cancelled",error:active.checkpoint
          ?"The publish time passed during upload. Check the existing upload in YouTube Studio before scheduling again.":message});
        return;
      }
      if(error instanceof Uncertain){await save({state:"uncertain",error:message});return;}
      if(error instanceof Processing){
        if(Date.now()-Date.parse(active.startedAt??stamp())>24*3600000)
          await save({state:"uncertain",error:error instanceof YouTubeVideoMissing?
            "The video is missing from the connected YouTube channel. You can publish it again.":
            "Status checks exceeded the recovery window. Check the platform before retrying."});
        else await save({state:active.state==="queued"||active.state==="scheduled"||active.state==="publishing"?active.state:"processing",notBefore:new Date(Date.now()+15000).toISOString(),error:message});
        return;
      }
      if(error instanceof RemoteError&&error.transient){
        if(active.platform==="youtube"&&active.mediaId){
          if(Date.now()-Date.parse(active.startedAt??stamp())>24*3600000){
            await save({state:"uncertain",error:"YouTube accepted the upload. Check its processing status in YouTube Studio."});
          }else await save({state:"processing",notBefore:new Date(Date.now()+30000).toISOString(),
            error:"YouTube accepted the upload. Checking its processing status again."});
          return;
        }
        if(active.attempt<5){
          await save({attempt:active.attempt+1,notBefore:new Date(Date.now()+5000*2**active.attempt).toISOString(),
            error:active.platform==="youtube"&&active.checkpoint?"Connection interrupted. Checking the existing YouTube upload before resuming.":message});
          return;
        }
        if(active.platform==="youtube"&&active.checkpoint){
          await save({state:"uncertain",error:"YouTube did not confirm the upload. Check the existing session or link the video from YouTube Studio."});
          return;
        }
      }
      await save({state:active.state==="publishing"&&!active.mediaId?"uncertain":"failed",error:message.slice(0,350)});
    }
  }
}
export {isActive};
