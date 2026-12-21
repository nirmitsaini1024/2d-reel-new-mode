import {checkCreation,projectScope} from "./profile";
import {profileKey,type ProfileId} from "../schemas/profile";
import {claimProject,conflict,coordinatorForWrite} from "./project-lease";
import type {AnyBulkWriteOperation} from "mongodb";
import {database,settings} from "./database";
import {execFile} from "node:child_process";
import {existsSync} from "node:fs";
import {projectRecords,type SavedProject} from "./project-records";
import {promisify} from "node:util";
import {visibleExports} from "../schemas/exports";
import {isScheduledPublication} from "../schemas/publishing";
import {randomUUID} from "node:crypto";
import {mkdir,readFile,readdir,rename,writeFile} from "node:fs/promises";
import {resolve, join} from "node:path";
import {demoProject} from "../schemas/demo";
import {configSchema,isProjectPublished,projectSchema,type Config,type Project,type Research} from "../schemas/project";
import {designFingerprint,type KnownArtwork,type ProjectPoll} from "../schemas/project-poll";
import {ZodError} from "zod";

const exec=promisify(execFile);

export const projectsRoot=resolve(process.env.STUDIO_PROJECTS_DIR??"projects");
export const newId=(prefix:string)=>`${prefix}-${randomUUID()}`;

export function projectDir(projectId:string) {
  if(!/^[a-z][a-z0-9_-]{0,63}$/.test(projectId)) throw new Error("Invalid project ID");
  return join(projectsRoot,projectId);
}
export async function atomicJSON(file:string, data:unknown) {
  const part=`${file}.${randomUUID()}.tmp`;
  await writeFile(part,JSON.stringify(data,null,2)+"\n",{mode:0o600});
  await rename(part,file);
}

export {projectRecords} from "./project-records";
const versions=()=>database().collection<{_id:string;design:Project["designs"][string]}>("scene_versions");

// Keep versioned designs in their own documents so the project stays below MongoDB's document size limit.
export async function saveSceneVersions(project:Project,previous?:Project):Promise<SavedProject>{
  const writes:AnyBulkWriteOperation<{_id:string;design:Project["designs"][string]}>[]=[];
  const history:SavedProject["history"]={};
  for(const [scene,items] of Object.entries(project.history)){
    history[scene]=items.map(({design,...item})=>{
      if(!previous?.history[scene]?.some(previousItem=>previousItem.version===item.version)){
        const _id=`${project.id}/${scene}/${item.version}`;
        writes.push({updateOne:{filter:{_id},update:{$setOnInsert:{design}},upsert:true}});
      }
      return item;
    });
  }
  if(writes.length)await versions().bulkWrite(writes,{ordered:false});
  return {...project,history};
}
export async function loadSceneVersions(project:SavedProject){
  const entries=Object.entries(project.history);
  const ids=entries.flatMap(([scene,items])=>items.map(item=>`${project.id}/${scene}/${item.version}`));
  const saved=ids.length?await versions().find({_id:{$in:ids}}).toArray():[];
  const designs=new Map(saved.map(({_id,design})=>[_id,design]));
  return projectSchema.parse({...project,history:Object.fromEntries(entries.map(([scene,items])=>[scene,items.map(item=>({
    ...item,design:designs.get(`${project.id}/${scene}/${item.version}`),
  }))]))});
}

function projectSummary(project:Pick<Project,"id"|"serial"|"config"|"job"|"updatedAt"|"scenes"|"exports"|"narration"|"publishing"|"markedPublishedAt">) {
  const {id,serial,config,job,updatedAt,scenes}=project;
  const exports=visibleExports(project);
  const final=exports.find(item=>item.label==="Final MP4");
  return {id,serial,config,job:job?.label,updatedAt,published:isProjectPublished(project),count:scenes.length,
    scheduled:!!final&&Boolean(project.publishing?.records?.some(record=>isScheduledPublication(record,final.file))),
    renderProgress:job?.task==="render"&&job.state==="running"?job.progress:undefined,
    needsAudioExport:!final&&config.generationMode==="blender"&&config.audioEnabled&&!!project.narration&&
      project.exports.some(item=>item.label==="Final MP4"&&item.audioFile!==project.narration?.file),
    latestExport:(final??exports[0])?.file};
}

// Query committed records on demand so the other studio's edits remain visible.
export async function readSummaries(profile:ProfileId="main") {
  const rows=await projectRecords(profile).find({...projectScope(profile),trashed:{$ne:true}},{projection:{
    "project.id":1,"project.serial":1,"project.config":1,"project.job.label":1,"project.job.task":1,"project.job.state":1,
    "project.job.progress":1,"project.updatedAt":1,
    "project.scenes.id":1,"project.exports":1,"project.narration.file":1,
    "project.publishing.records.state":1,"project.publishing.records.mode":1,
    "project.publishing.records.render":1,"project.publishing.records.supersededBy":1,"project.markedPublishedAt":1,
  }}).sort({"project.updatedAt":-1}).toArray();
  const reels=new Map<string,{id:string;episode:number}[]>();
  for(const {project} of rows){
    const story=project.config.story;
    if(!story?.rootId)continue;
    const entries=reels.get(story.rootId)??[];
    entries.push({id:project.id,episode:story.episode});
    reels.set(story.rootId,entries);
  }
  return rows.filter(({project})=>!project.config.story?.rootId).map(({project})=>({
    ...projectSummary(project),
    reels:reels.get(project.id)?.sort((a,b)=>a.episode-b.episode),
  }));
}

export async function readStoryReelIds(rootId:string,profile:ProfileId="main") {
  const rows=await projectRecords(profile).find({...projectScope(profile),trashed:{$ne:true},"project.config.story.rootId":rootId},
    {projection:{_id:1}}).toArray();
  return rows.map(row=>row._id);
}

export async function readVideoGallery(profile:ProfileId="main"){
  const rows=await projectRecords(profile).find({...projectScope(profile),trashed:{$ne:true},"project.exports.label":"Final MP4"},{projection:{
    "project.id":1,"project.config.name":1,"project.config.topic":1,"project.config.audioEnabled":1,
    "project.script.title":1,"project.exports":1,"project.narration.file":1,"project.job.task":1,"project.job.state":1,
    "project.publishing.youtube.render":1,"project.publishing.youtube.value.title":1,
    "project.publishing.metadataState":1,"project.publishing.records.id":1,"project.publishing.records.platform":1,
    "project.publishing.records.render":1,"project.publishing.records.mode":1,"project.publishing.records.accountId":1,
    "project.publishing.records.state":1,"project.publishing.records.notBefore":1,"project.publishing.records.youtubePublishAt":1,
    "project.publishing.records.error":1,"project.publishing.records.url":1,
    "project.publishing.records.mediaId":1,"project.publishing.records.checkpoint":1,
    "project.publishing.records.supersededBy":1,"project.markedPublishedAt":1,
  }}).toArray();
  return rows.flatMap(({project})=>{
    const video=visibleExports(project).find(item=>item.label==="Final MP4");
    if(!video)return [];
    const {file,date}=video;
    const {id,config,publishing,job}=project;
    const youtube=publishing?.youtube?.render===file?publishing.youtube:undefined;
    return [{id,file,date,title:youtube?.value.title??project.script?.title??(config.name==="Untitled explainer"?config.topic:config.name),
      published:isProjectPublished(project),
      busy:publishing?.metadataState==="generating"||job?.task==="render"&&job.state==="running",
      metadata:{youtube:!!youtube},
      publications:(publishing?.records??[]).filter(record=>record.platform==="youtube"&&!record.supersededBy&&record.mode==="live"&&record.render===file&&
        (record.state!=="cancelled"||record.mediaId||record.checkpoint))
        .map(({id,platform,accountId,state,notBefore,youtubePublishAt,error,url,checkpoint,mediaId})=>({id,platform,accountId,state,notBefore,youtubePublishAt,error,url,resumable:!!checkpoint,
          canRepublish:platform==="youtube"&&!!mediaId&&["processing","uncertain","failed"].includes(state)})),
    }];
  }).sort((a,b)=>b.date.localeCompare(a.date));
}

async function readProjectRecord(id:string,profile:ProfileId="main") {
  const row=await projectRecords(profile).findOne({...projectScope(profile),_id:id,trashed:{$ne:true}},{projection:{project:1}});
  if(!row)throw Object.assign(new Error("Project not found"),{status:404});
  return row.project;
}

export async function readSnapshot(id:string,profile:ProfileId="main") {
  return loadSceneVersions(await readProjectRecord(id,profile));
}

export async function pollProject(id:string,known:KnownArtwork,profile:ProfileId="main"):Promise<ProjectPoll> {
  const project=await readProjectRecord(id,profile);
  const designEntries=Object.entries(project.designs);
  const historyEntries=Object.entries(project.history);
  const knownHistory=new Map(Object.entries(known.history));
  const changedDesigns=await Promise.all(designEntries.map(async ([id,design])=>
    known.designs[id]===await designFingerprint(design)?[]:[[id,design] as const]));
  const snapshot=await loadSceneVersions({...project,
    designs:Object.fromEntries(changedDesigns.flat()),
    history:Object.fromEntries(historyEntries.flatMap(([id,items])=>{
      const missing=items.filter(item=>!knownHistory.get(id)?.includes(item.version));
      return missing.length?[[id,missing] as const]:[];
    })),
  });
  return {snapshot,designIds:designEntries.map(([id])=>id),
    historyVersions:Object.fromEntries(historyEntries.map(([id,items])=>[id,items.map(item=>item.version)])),
  };
}

export class Store {
  constructor(readonly local=false,readonly profile:ProfileId="main") {}
  private committed=new Map<string,Project>();
  private creating=new Map<string,Promise<Project>>();
  private nextSerial=100;
  private removing=new Set<string>();
  private trashed=new Set<string>();
  private projects=new Map<string,Project>();
  private unreadable=new Map<string,string>();
  private writes=new Map<string,Promise<void>>();
  private held=new Map<string,{lease:Awaited<ReturnType<typeof claimProject>>;users:number}>();
  private claiming=new Set<string>();
  private releasing=new Map<string,Promise<void>>();
  owns(id:string){return this.local||this.held.has(id);}
  private fence(id:string){
    const entry=this.held.get(id);
    if(!entry)throw conflict("Project write requires an active lease.");
    return entry.lease.filter;
  }
  // Background jobs retain ownership after the initiating HTTP response ends.
  retain(id:string){
    if(this.local)return async()=>{};
    const entry=this.held.get(id);
    if(!entry)throw conflict("Project lease unavailable.");
    entry.users++;
    let done=false;
    return async()=>{
      if(done)return;
      done=true;
      if(--entry.users)return;
      this.held.delete(id);
      const pending=(async()=>{
        await this.writes.get(id)?.catch(()=>{});
        await entry.lease.release();
      })();
      this.releasing.set(id,pending);
      try{await pending;}finally{this.releasing.delete(id);}
    };
  }
  async acquire(id:string){
    if(this.releasing.has(id))await this.releasing.get(id);
    if(this.owns(id))return this.retain(id);
    if(this.claiming.has(id))throw conflict("This project is busy. Retry in a moment.");
    this.claiming.add(id);
    try{
      const lease=await claimProject(id,this.profile);
      try{
        const project=await loadSceneVersions(lease.project);
        this.projects.set(id,project);
        this.committed.set(id,project);
        this.held.set(id,{lease,users:0});
        return this.retain(id);
      }catch(error){await lease.release();throw error;}
    }finally{this.claiming.delete(id);}
  }
  async withProject<T>(id:string,fn:()=>Promise<T>){
    const release=await this.acquire(id);
    try{return await fn();}finally{await release();}
  }
  // Only the elected worker maintains a cross-project cache for
  // scheduling. Dashboard reads query Mongo directly. Never replace local work.
  async refresh(){
    if(this.local)return;
    const original=new Map(this.projects);
    const rows=await projectRecords(this.profile).find({...projectScope(this.profile),trashed:{$ne:true}},{projection:{"project.updatedAt":1}}).toArray();
    const seen=new Set(rows.map(row=>row._id));
    const idle=(id:string)=>!this.owns(id)&&!this.releasing.has(id)&&!this.claiming.has(id)&&!this.creating.has(id)&&!this.writes.has(id);
    const refreshProject=async({_id:id,project}:typeof rows[number])=>{
      const before=this.projects.get(id);
      if(!idle(id)||before?.updatedAt===project.updatedAt||this.unreadable.get(id)===project.updatedAt)return;
      const snapshot=await readSnapshot(id,this.profile).catch(error=>{
        if(error instanceof ZodError){
          if(idle(id)&&this.projects.get(id)===before){
            this.unreadable.set(id,project.updatedAt);
            this.projects.delete(id);
            this.committed.delete(id);
            console.warn(`Project ${id} could not be loaded because its saved data failed validation.`);
          }
        }else if(error.status!==404)throw error;
      });
      if(snapshot&&idle(id)&&this.projects.get(id)===before){
        this.unreadable.delete(id);
        this.projects.set(id,snapshot);
        this.committed.set(id,snapshot);
      }
    };
    for(let index=0;index<rows.length;index+=5){
      await Promise.all(rows.slice(index,index+5).map(refreshProject));
    }
    for(const id of this.unreadable.keys())if(!seen.has(id))this.unreadable.delete(id);
    for(const [id,before] of original)if(!seen.has(id)&&idle(id)&&this.projects.get(id)===before){
      this.projects.delete(id);this.committed.delete(id);
    }
  }
  async recover(id:string){
    if(this.local||this.owns(id))return;
    await this.withProject(id,async()=>{
      const p=this.get(id);
      const running=p.job?.state==="running";
      const metadata=p.publishing?.metadataState==="generating";
      if(!running&&!metadata&&p.serial!==undefined)return;
      const error="The previous studio stopped during this job. Retry to resume from saved artifacts.";
      await this.save({...p,serial:p.serial??await this.allocateSerial(),
        ...(running?{job:{...p.job!,state:"failed" as const,label:"Failed",error,logs:[...p.job!.logs,error]},
          timings:p.timings?.map(t=>t.state==="running"?{...t,state:"failed" as const,end:new Date().toISOString()}:t)}:{}),
        ...(p.parallelNarration?.state==="running"?{parallelNarration:{state:"failed" as const,label:"Voiceover interrupted",progress:0,error}}:{}),
        ...(metadata?{publishing:{...p.publishing!,metadataState:"pending" as const}}:{})});
    });
  }
  async init() {
    if(!this.local){
      await this.refresh();
      const legacyDemo=["metro",".trash/metro"].some(dir=>existsSync(join(projectsRoot,dir,"project.json")));
      if(this.profile==="main"&&!legacyDemo&&!await projectRecords(this.profile).findOne({_id:"metro"},{projection:{_id:1}})){
        await this.insert(demoProject());
      }
      const max=Math.max(100,...this.snapshots().map(project=>project.serial??0));
      await database().collection<{_id:string;value:number}>("counters").updateOne({_id:"serial"},{$max:{value:max}},{upsert:true});
      return;
    }
    await mkdir(projectsRoot,{recursive:true});
    for(const entry of await readdir(projectsRoot,{withFileTypes:true})) {
      if(!entry.isDirectory()||!/^[a-z][a-z0-9_-]{0,63}$/.test(entry.name)) continue;
      try {
        const p=projectSchema.parse(JSON.parse(await readFile(join(projectDir(entry.name),"project.json"),"utf8")));
        if((p.profileId??"main")!==this.profile)continue;
        if(p.id!==entry.name) throw new Error("Mismatched project ID");
        if(p.job?.state==="running") {
          p.job.state="failed";
          p.job.label="Failed";
          p.job.error="The studio stopped during this job. Retry to resume from saved artifacts.";
          p.job.logs.push(p.job.error);
          if(p.parallelNarration?.state==="running")
            p.parallelNarration={state:"failed",label:"Voiceover interrupted",progress:0,error:p.job.error};
          p.timings=p.timings?.map(t=>t.state==="running"?{...t,state:"failed",end:new Date().toISOString()}:t);
          await this.save(p);
        } else {this.projects.set(p.id,p);this.committed.set(p.id,p);}
      } catch(error) {
        if((error as NodeJS.ErrnoException).code!=="ENOENT") console.warn("Unable to load project",entry.name,String(error));
      }
    }
    for(const entry of await readdir(join(projectsRoot,".trash"),{withFileTypes:true}).catch(error=>{
      if((error as NodeJS.ErrnoException).code==="ENOENT")return [];
      throw error;
    })){
      if(entry.isDirectory())this.trashed.add(entry.name);
    }
    if(this.profile==="main"&&!this.projects.has("metro")&&!this.trashed.has("metro")) await this.save(demoProject());
    const counter=join(projectsRoot,"serial-counter.json");
    let stored=100;
    try {stored=Number(JSON.parse(await readFile(counter,"utf8")));} catch(error) {
      if((error as NodeJS.ErrnoException).code!=="ENOENT") throw error;
    }
    this.nextSerial=Math.max(stored,100,...[...this.projects.values()].map(p=>p.serial??0));
    for(const project of [...this.projects.values()].sort((a,b)=>a.createdAt.localeCompare(b.createdAt)||a.id.localeCompare(b.id))){
      const serial=project.serial??await this.allocateSerial();
      let exports=project.exports;
      if(project.config.audioEnabled&&project.narration&&exports.some(item=>item.hasAudio===undefined)){
        exports=await Promise.all(exports.map(async item=>{
          if(item.hasAudio!==undefined)return item;
          try{
            const {stdout}=await exec("ffprobe",["-v","error","-select_streams","a","-show_entries","stream=index",
              "-of","csv=p=0",join(projectDir(project.id),"renders",item.file)],{timeout:5000});
            return {...item,hasAudio:Boolean(stdout.trim())};
          }catch{return item;}
        }));
      }
      if(serial!==project.serial||exports.some((item,index)=>item!==project.exports[index])) await this.save({...project,serial,exports});
    }
  }
  private serialWrite:Promise<void>=Promise.resolve();
  private async allocateSerial() {
    if(!this.local){
      const record=await database().collection<{_id:string;value:number}>("counters")
        .findOneAndUpdate({_id:"serial"},[{$set:{value:{$add:[{$ifNull:["$value",100]},1]}}}],{returnDocument:"after",upsert:true});
      if(!record)throw new Error("The project serial counter is unavailable.");
      return record.value;
    }
    const serial=++this.nextSerial;
    this.serialWrite=this.serialWrite.catch(()=>{}).then(()=>atomicJSON(join(projectsRoot,"serial-counter.json"),serial));
    await this.serialWrite;
    return serial;
  }
  snapshots(){return [...this.projects.values()].filter(project=>!this.removing.has(project.id));}
  get(id:string) {
    if(this.removing.has(id)) throw Object.assign(new Error("Project is being moved to trash."),{status:409});
    const p=this.projects.get(id);
    if(!p) throw Object.assign(new Error("Project not found"),{status:404});
    return p;
  }
  all() {
    return this.snapshots().sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)).map(projectSummary);
  }
  async readSetting<T>(id:string):Promise<T|undefined>{
    id=profileKey(this.profile,id);
    if(!this.local)return (await settings().findOne({_id:id}))?.value as T|undefined;
    try{return JSON.parse(await readFile(join(projectsRoot,id),"utf8")) as T;}
    catch(error){if((error as NodeJS.ErrnoException).code!=="ENOENT")throw error;}
  }
  async writeSetting(id:string,value:unknown){
    id=profileKey(this.profile,id);
    if(!this.local){
      await settings().replaceOne({_id:id},{value},{upsert:true});
    }else await atomicJSON(join(projectsRoot,id),value);
  }
  private async insert(value:Project){
    const project=projectSchema.parse({...value,profileId:this.profile});
    if(this.local)return this.save(project);
    await coordinatorForWrite();
    try{
      await projectRecords(this.profile).insertOne({_id:project.id,project:await saveSceneVersions(project)});
    }catch(error){
      if((error as {code?:number}).code!==11000)throw error;
      return readSnapshot(project.id,this.profile);
    }
    this.projects.set(project.id,project);
    this.committed.set(project.id,project);
    return project;
  }
  async create(config:Config,id=newId("project"),research:Research|null=null) {
    if(!config.story?.rootId)checkCreation(this.profile,!!config.story);
    const pending=this.creating.get(id);
    if(pending)return pending;
    const creation=this.createProject(config,id,research);
    this.creating.set(id,creation);
    try{return await creation;}finally{this.creating.delete(id);}
  }
  private async createProject(config:Config,id:string,research:Research|null){
    if(this.trashed.has(id)) throw Object.assign(new Error("This project was moved to trash."),{status:410});
    if(this.projects.has(id)) return this.get(id);
    const date=new Date().toISOString();
    const initialConfig=configSchema.parse({...config,targetDurationSeconds:config.targetDurationSeconds??config.durationSeconds});
    return this.insert({id,profileId:this.profile,serial:await this.allocateSerial(),config:initialConfig,createdAt:date,updatedAt:date,
      research,script:null,scriptApproved:false,scenes:[],models:{},designs:{},history:{},job:null,exports:[]});
  }
  async trash(id:string) {
    this.get(id);
    this.removing.add(id);
    const dir=join(projectsRoot,".trash");
    try{
      await this.writes.get(id);
      if(this.local){
        await mkdir(dir,{recursive:true,mode:0o700});
        await rename(projectDir(id),join(dir,id));
      }else {
        const result=await projectRecords(this.profile).updateOne(this.fence(id),{$set:{trashed:true}});
        if(!result.matchedCount)throw conflict("The project lease expired. Reopen the project.");
      }
      this.committed.delete(id);
      this.projects.delete(id);
      this.trashed.add(id);
    }finally{this.removing.delete(id);}
  }
  save(project:Project) {
    if((project.profileId??"main")!==this.profile)throw Object.assign(new Error("Project not found"),{status:404});
    if(this.removing.has(project.id)||this.trashed.has(project.id)) throw new Error("Cannot save a project that is being moved to trash or has been trashed.");
    const fence=this.local?undefined:this.fence(project.id);
    const previous=this.projects.get(project.id);
    if(!this.local&&previous&&previous.updatedAt!==project.updatedAt)
      throw conflict("The project changed. Reopen it before saving.");
    const nextTime=Math.max(Date.now(),previous?Date.parse(previous.updatedAt)+1:0);
    const current=projectSchema.parse({...project,profileId:this.profile,updatedAt:new Date(nextTime).toISOString()});
    this.projects.set(current.id,current);
    const persist=(this.writes.get(current.id)??Promise.resolve()).catch(()=>{}).then(async()=>{
      if(this.local){
        const dir=projectDir(current.id);
        await mkdir(dir,{recursive:true,mode:0o700});
        await atomicJSON(join(dir,"project.json"),current);
      }else{
        try{
          const project=await saveSceneVersions(current,this.committed.get(current.id));
          const result=await projectRecords(this.profile).updateOne({...fence!,trashed:{$ne:true},
            "project.updatedAt":this.committed.get(current.id)!.updatedAt},{$set:{project}});
          if(!result.matchedCount)throw conflict("Project ownership or contents changed. Reopen the project.");
        }
        catch(error){if((error as {status?:number}).status===409)throw error;throw new Error("MongoDB could not save the project. Retry the operation.");}
      }
      this.committed.set(current.id,current);
    });
    this.writes.set(current.id,persist);
    return persist.catch(error=>{
      if(this.projects.get(current.id)===current){
        const previous=this.committed.get(current.id);
        if(previous)this.projects.set(current.id,previous);
        else this.projects.delete(current.id);
      }
      throw error;
    }).finally(()=>{if(this.writes.get(current.id)===persist) this.writes.delete(current.id);}).then(()=>current);
  }
}
