import {MongoClient} from "mongodb";
import {hostname} from "node:os";

let client:MongoClient|undefined;
export const mongoConfigured=()=>Boolean(process.env.MONGODB_URI&&process.env.MONGODB_DATABASE);
export function database(){
  if(!mongoConfigured())throw new Error("Configure MONGODB_URI and MONGODB_DATABASE on the studio host.");
  try {
    client??=new MongoClient(process.env.MONGODB_URI!,{serverSelectionTimeoutMS:12000,timeoutMS:20000,ignoreUndefined:true});
    return client.db(process.env.MONGODB_DATABASE);
  }catch {throw new Error("MongoDB configuration is invalid.");}
}
export async function testMongo(){
  const db=database();
  try {await db.command({ping:1});}
  catch(error){
    const failure=error as {codeName?:string;code?:number|string;cause?:{code?:string}};
    const code=failure.codeName??failure.code??failure.cause?.code;
    const detail=/^[a-z0-9_]+$/i.test(String(code??""))?` (${code})`:"";
    throw new Error(`MongoDB connection test failed${detail}.`);
  }
}
export const closeDatabase=()=>client?.close();
export const settings=()=>database().collection<{_id:string;value:unknown}>("settings");

export class StudioInUse extends Error {}

// Keep the legacy key so older servers cannot also start publishing.
type Role="workers"|"maintenance";
type Coordinator={_id:string;owner:string;role?:Role;expiresAt:Date;acquiredAt?:Date;lastRenewedAt?:Date;
  host?:string;pid?:number;port?:number};
const locksCollection=()=>database().collection<Coordinator>("locks");
const leaseHistory=()=>database().collection<{
  _id:string;role:Role;host:string;pid:number;port?:number;acquiredAt:Date;releasedAt?:Date;
}>("studio_lease_history");
export async function activeCoordinator(){
  return locksCollection().findOne({_id:"studio",$expr:{$gt:["$expiresAt","$$NOW"]}});
}
export async function lockDatabase(onLost:()=>void,role:Role="maintenance",
  options:{port?:number}={}){
  const {randomUUID}=await import("node:crypto");
  const owner=randomUUID();
  const locks=locksCollection();
  const _id="studio";
  const duration=60000;
  const identity={host:hostname(),pid:process.pid,...(options.port===undefined?{}:{port:options.port})};
  // Use the database clock so two hosts with different wall clocks agree.
  const deadline={$add:["$$NOW",duration]};
  let renewedAt=performance.now();
  let acquiredAt:Date;
  try{
    const result=await locks.findOneAndUpdate({_id},[{$replaceWith:{$cond:[
      {$lte:[{$ifNull:["$expiresAt",new Date(0)]},"$$NOW"]},
      {_id,owner,role,...identity,host:{$literal:identity.host},acquiredAt:"$$NOW",lastRenewedAt:"$$NOW",expiresAt:deadline},"$$ROOT",
    ]}}],{upsert:true,returnDocument:"after"});
    if(result?.owner!==owner)throw new StudioInUse("Another studio or migration owns the worker lease.");
    acquiredAt=result.acquiredAt!;
  }catch(error){
    if(error instanceof StudioInUse)throw error;
    if((error as {code?:number}).code===11000)throw new StudioInUse("Another studio or migration is using this MongoDB database.");
    throw new Error("Could not obtain the MongoDB studio lock.");
  }
  let stopped=false;
  let renewing:Promise<void>|undefined;
  const timer=setInterval(()=>{
    if(stopped||renewing)return;
    const started=performance.now();
    renewing=locks.updateOne({_id,owner,$expr:{$gt:["$expiresAt","$$NOW"]}},[{$set:{
      expiresAt:deadline,lastRenewedAt:"$$NOW",
    }}]).then(result=>{
      if(!result.matchedCount){stopped=true;onLost();return;}
      renewedAt=started;
    }).catch(()=>{
      if(performance.now()-renewedAt>=duration-15000){stopped=true;onLost();}
    }).finally(()=>{renewing=undefined;});
  },5000);
  timer.unref();
  await leaseHistory().insertOne({_id:owner,role,...identity,acquiredAt},{timeoutMS:3000})
    .catch(()=>console.warn("Could not record the MongoDB studio lease acquisition."));
  return async()=>{
    stopped=true;
    clearInterval(timer);
    await renewing;
    const release=await locks.deleteOne({_id,owner}).catch(()=>undefined);
    if(release?.deletedCount)await leaseHistory().updateOne({_id:owner},{$currentDate:{releasedAt:true}},{timeoutMS:3000})
      .catch(()=>console.warn("Could not record the MongoDB studio lease release."));
  };
}
