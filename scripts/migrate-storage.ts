import {createHash} from "node:crypto";
import {execFile} from "node:child_process";
import {readFile,readdir} from "node:fs/promises";
import {extname,join} from "node:path";
import {isDeepStrictEqual,promisify} from "node:util";
import type {BlobRef} from "../src/schemas/blob";
import {projectSchema} from "../src/schemas/project";
import {fileDigest,initAzure,uploadBlob} from "../src/server/blob";
import {closeDatabase,database,lockDatabase,settings,testMongo} from "../src/server/database";
import {migrateSceneGenerationLog,sceneGenerationLogFile} from "../src/server/scene-generation-log";
import {loadSceneVersions,projectRecords,projectsRoot,saveSceneVersions} from "../src/server/store";
import {lockWorkspace} from "../src/server/workspace-lock";

const exec=promisify(execFile);
const missing=(error:unknown)=>(error as NodeJS.ErrnoException).code==="ENOENT";
const contentTypes:Record<string,string>={".mp4":"video/mp4",".mp3":"audio/mpeg",".wav":"audio/wav",".m4a":"audio/mp4",
  ".tsx":"text/plain; charset=utf-8",".png":"image/png",".jpg":"image/jpeg",".jpeg":"image/jpeg",".webp":"image/webp",
  ".glb":"model/gltf-binary",".gltf":"model/gltf+json",".json":"application/json"};
async function files(dir:string,prefix=""):Promise<string[]>{
  const entries=await readdir(dir,{withFileTypes:true});
  const result:string[]=[];
  for(const entry of entries.sort((a,b)=>a.name.localeCompare(b.name))){
    const relative=prefix+entry.name;
    if(entry.isDirectory())result.push(...await files(join(dir,entry.name),relative+"/"));
    else if(entry.isFile())result.push(relative);
    else throw new Error(`Unsupported non-regular file: ${relative}`);
  }
  return result;
}
async function migrateProject(root:string,id:string,trashed=false){
  const dir=join(root,id);
  const raw=await readFile(join(dir,"project.json"),"utf8");
  const project=projectSchema.parse(JSON.parse(raw));
  if(project.id!==id)throw new Error("Project directory and record ID differ.");
  const manifest=new Map<string,BlobRef>();
  const names=new Set(await files(dir));
  const expected=new Map<string,BlobRef["container"]>();
  for(const item of project.exports)expected.set("renders/"+item.file,item.label==="Final MP4"?"videos":"previews");
  if(project.narration)expected.set("assets/"+project.narration.file,"audio");
  for(const [scene,items] of Object.entries(project.history))
    for(const item of items)expected.set(`scenes/${scene}-${item.version}.tsx`,"scenes");
  for(const name of expected.keys())if(!names.has(name))throw new Error(`Referenced file is missing: ${name}`);
  for(const name of names){
    if(name==="project.json"||name===sceneGenerationLogFile)continue;
    const extension=extname(name).toLowerCase();
    const container=expected.get(name)??(name.startsWith("renders/")?"videos":
      name.startsWith("scenes/")?"scenes":name.startsWith("previews/")?"previews":
      [".mp3",".wav",".m4a",".aac",".mpeg",".ogg"].includes(extension)?"audio":
      name.startsWith("assets/")?"assets":"projects");
    const file=join(dir,name);
    const digest=await fileDigest(file);
    const ref=await uploadBlob({container,path:`${id}/legacy/${digest.sha256}/${name}`},file,contentTypes[extension]??"application/octet-stream");
    if(ref.sha256!==digest.sha256)throw new Error(`Legacy file changed during upload: ${name}`);
    manifest.set(name,ref);
  }
  for(const item of project.exports){
    item.blob=manifest.get("renders/"+item.file)!;
    if(item.hasAudio===undefined&&project.narration&&project.config.audioEnabled){
      const probe=await exec("ffprobe",["-v","error","-select_streams","a","-show_entries","stream=index","-of","csv=p=0",
        join(dir,"renders",item.file)],{timeout:5000}).catch(()=>undefined);
      if(probe)item.hasAudio=Boolean(probe.stdout.trim());
    }
  }
  if(project.narration)project.narration.blob=manifest.get("assets/"+project.narration.file)!;
  for(const [scene,items] of Object.entries(project.history))
    for(const item of items)item.blob=manifest.get(`scenes/${scene}-${item.version}.tsx`)!;
  for(const model of Object.values(project.models)){
    if(!model.data)throw new Error(`Legacy model bytes are missing: ${model.id}`);
    const filename=model.id+(model.mime==="model/gltf-binary"?".glb":".gltf");
    model.blob=await uploadBlob({container:"assets",path:`${id}/${filename}`},Buffer.from(model.data,"base64"),model.mime);
    delete model.data;
  }
  const migrationHash=createHash("sha256").update(raw).update(JSON.stringify([...manifest])).digest("hex");
  // Keep a manifest for legacy files that aren't referenced by the project record.
  const legacyFiles=Object.fromEntries([...manifest].filter(([name])=>!expected.has(name)));
  const record={project:await saveSceneVersions(project),trashed:trashed?true as const:undefined,migrationHash,legacyFiles};
  const result=await projectRecords().updateOne({_id:id},{$setOnInsert:record},{upsert:true});
  const stored=await projectRecords().findOne({_id:id});
  if(stored?.migrationHash!==migrationHash||!isDeepStrictEqual(stored.legacyFiles,legacyFiles)||
    result.upsertedCount&&!isDeepStrictEqual(JSON.parse(JSON.stringify(await loadSceneVersions(stored.project))),JSON.parse(JSON.stringify(project))))
    throw new Error("MongoDB record conflicts with the local snapshot or failed read-back verification.");
  if(names.has(sceneGenerationLogFile))await migrateSceneGenerationLog(stored.project,join(dir,sceneGenerationLogFile));
  return {files:manifest.size+Object.keys(project.models).length,serial:project.serial??0};
}
async function migrateSetting(id:string){
  const file=await readFile(join(projectsRoot,id),"utf8").catch(error=>{if(!missing(error))throw error;});
  if(!file)return;
  const value:unknown=JSON.parse(file);
  await settings().updateOne({_id:id},{$setOnInsert:{value}},{upsert:true});
  if(!isDeepStrictEqual((await settings().findOne({_id:id}))?.value,value))
    throw new Error(`MongoDB setting conflicts with the local snapshot: ${id}`);
}
async function migrate(){
  // Coordinate with both the legacy studio and the MongoDB-backed workers.
  await readdir(projectsRoot);
  await testMongo();
  const releaseDatabase=await lockDatabase(()=>{console.error("The migration lost its MongoDB lock.");process.exit(1);});
  try{
    const releaseLocal=await lockWorkspace(projectsRoot);
    try{
      await initAzure();
      const counter=await readFile(join(projectsRoot,"serial-counter.json"),"utf8").catch(error=>{
        if(missing(error))return "100";
        throw error;
      });
      let serial=Number(JSON.parse(counter)),verified=0,uploaded=0,failures=0;
      if(!Number.isSafeInteger(serial)||serial<100)throw new Error("The legacy project serial counter is invalid.");
      for(const [root,trashed] of [[projectsRoot,false],[join(projectsRoot,".trash"),true]] as const){
        const entries=await readdir(root,{withFileTypes:true}).catch(error=>{if(trashed&&missing(error))return [];throw error;});
        for(const entry of entries){
          if(!entry.isDirectory()||!/^[a-z][a-z0-9_-]{0,63}$/.test(entry.name))continue;
          try{
            const result=await migrateProject(root,entry.name,trashed);
            serial=Math.max(serial,result.serial);
            verified++;
            uploaded+=result.files;
            console.log(`Verified project ${entry.name}${trashed?" (trash)":""}`);
          }catch(error){
            failures++;
            console.error(`${entry.name}: ${error instanceof Error&&error.name.startsWith("Mongo")?"MongoDB operation failed.":error instanceof Error?error.message:"Migration failed."}`);
          }
        }
      }
      const counters=database().collection<{_id:string;value:number}>("counters");
      await counters.updateOne({_id:"serial"},{$max:{value:serial}},{upsert:true});
      if(((await counters.findOne({_id:"serial"}))?.value??0)<serial)throw new Error("MongoDB counter verification failed.");
      if(failures)throw new Error(`${verified} projects verified. ${failures} projects need attention before migration is complete.`);
      await migrateSetting("integrations.enc.json");
      console.log(`Verified ${verified} projects and ${uploaded} files. Local originals are intact.`);
    }finally{await releaseLocal();}
  }finally{await releaseDatabase();}
}
try{await migrate();}
catch(error){
  console.error(error instanceof Error&&error.name.startsWith("Mongo")?"MongoDB migration operation failed.":error instanceof Error?error.message:"Migration failed.");
  process.exitCode=1;
}finally{await closeDatabase();}
