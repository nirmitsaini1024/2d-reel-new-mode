import {createHash} from "node:crypto";
import {readFile,rm} from "node:fs/promises";
import {join} from "node:path";
import {ObjectId} from "mongodb";
import {z} from "zod";
import {renderer,type Project} from "../schemas/project";
import {database} from "./database";
import {atomicJSON,projectDir,type Store} from "./store";

const attemptSchema=z.object({
  sceneId:z.string(),sceneTitle:z.string(),visualDescription:z.string(),renderer,provider:z.string(),
  date:z.string(),request:z.string().optional(),state:z.enum(["completed","failed","cancelled"]),
  error:z.string().optional(),notes:z.array(z.string()),events:z.array(z.unknown()),omittedEvents:z.number().int().nonnegative(),
});
const logSchema=z.object({finalExport:z.string().nullable(),attempts:z.array(attemptSchema)});
type Attempt=z.infer<typeof attemptSchema>;
type AttemptSummary=Omit<Attempt,"events"|"omittedEvents">;
const collection=()=>database().collection<{
  projectId:string;finalExport:string|null;summary:AttemptSummary;eventsJson:string;omittedEvents:number;
}>("scene_generation_logs");
export const sceneGenerationLogFile="scene-generation-log.json";
const logPath=(id:string)=>join(projectDir(id),sceneGenerationLogFile);
const latestFinal=(project:Project)=>project.exports.find(item=>item.label==="Final MP4")?.file??null;
const logDocument=(projectId:string,finalExport:string|null,{events,omittedEvents,...summary}:Attempt)=>({
  projectId,finalExport,summary,eventsJson:JSON.stringify(events),omittedEvents,
});

export async function migrateSceneGenerationLog(project:Project,file:string){
  const log=logSchema.parse(JSON.parse(await readFile(file,"utf8")));
  if(log.finalExport!==latestFinal(project)||!log.attempts.length)return;
  await collection().bulkWrite(log.attempts.map((attempt,index)=>{
    const document=logDocument(project.id,log.finalExport,attempt);
    const digest=createHash("sha256").update(JSON.stringify([index,document])).digest("hex");
    const _id=ObjectId.createFromHexString(digest.slice(0,24));
    return {updateOne:{filter:{_id},update:{$setOnInsert:document},upsert:true}};
  }));
}

export async function openSceneGenerationLog(store:Store,project:Project){
  const projectId=project.id;
  const finalExport=latestFinal(project);
  let attempts:Attempt[]=[];
  let summaries:AttemptSummary[];
  if(store.local){
    const stored=await readFile(logPath(projectId),"utf8").catch((error:NodeJS.ErrnoException)=>{
      if(error.code!=="ENOENT")throw error;
    });
    if(stored){
      const log=logSchema.parse(JSON.parse(stored));
      if(log.finalExport===finalExport)attempts=log.attempts;
      else await rm(logPath(projectId),{force:true});
    }
    summaries=attempts;
  }else{
    if(finalExport)await clearSceneGenerationLog(store,project);
    const rows=await collection().find({projectId,finalExport},{projection:{summary:1}})
      .sort({"summary.date":1,_id:1}).toArray();
    summaries=rows.map(row=>row.summary);
  }
  const sceneIds=new Set(project.scenes.map(scene=>scene.id));
  return {
    context(sceneId:string){
      const recent=summaries.slice().reverse();
      const same=recent.filter(attempt=>attempt.sceneId===sceneId).slice(0,3);
      const other=recent.filter(attempt=>attempt.sceneId!==sceneId&&sceneIds.has(attempt.sceneId)&&attempt.state==="completed").slice(0,3);
      return [...same,...other].map(({sceneId,sceneTitle,visualDescription,renderer,provider,request,state,error,notes})=>({
        sceneId,sceneTitle,visualDescription:visualDescription.slice(0,600),renderer,provider,request:request?.slice(0,1200),
        state,error:error?.slice(0,1200),notes:notes.slice(-5).map(note=>note.slice(0,400)),
      }));
    },
    async append(attempt:Attempt){
      if(store.local){
        attempts.push(attempt);
        await atomicJSON(logPath(projectId),{finalExport,attempts});
      }else{
        await collection().insertOne(logDocument(projectId,finalExport,attempt));
        const {events,omittedEvents,...summary}=attempt;
        summaries.push(summary);
      }
    },
  };
}

export async function clearSceneGenerationLog(store:Store,project:Project){
  if(store.local)await rm(logPath(project.id),{force:true});
  else await collection().deleteMany({projectId:project.id,finalExport:{$ne:latestFinal(project)}});
}

export function captureSceneEvents(){
  const events:unknown[]=[];
  let bytes=0;
  let omittedEvents=0;
  return {
    onEvent(event:unknown){
      // Structured design output is already saved separately. Keep CLI events within a per-attempt budget.
      const size=Buffer.byteLength(JSON.stringify(event));
      if(size>24*1024||bytes+size>128*1024){omittedEvents++;return;}
      events.push(event);
      bytes+=size;
    },
    result:()=>({events,omittedEvents}),
  };
}
