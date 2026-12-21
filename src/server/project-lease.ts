import {projectScope} from "./profile";
import {type ProfileId} from "../schemas/profile";
import {randomUUID} from "node:crypto";
import {activeCoordinator} from "./database";
import {projectRecords} from "./project-records";

export const conflict=(message:string)=>Object.assign(new Error(message),{status:409});
const busy=()=>conflict("Another studio is working on this project. Reopen it after that operation finishes.");
const duration=60000;
const expiry={$add:["$$NOW",duration]};
const availableLease={$expr:{$lte:[{$ifNull:["$lease.until",new Date(0)]},"$$NOW"]}};

export async function coordinatorForWrite(){
  const current=await activeCoordinator();
  if(current&&current.role!=="workers")throw conflict("An older studio or storage migration is active. Stop it before making changes.");
}

// The token is in the project document itself. Every write checks it atomically,
// so even a suspended process cannot save after its lease has been taken over.
export async function claimProject(id:string,profile:ProfileId="main"){
  await coordinatorForWrite();
  const token=randomUUID();
  const row=await projectRecords(profile).findOneAndUpdate({
    ...projectScope(profile),_id:id,trashed:{$ne:true},...availableLease,
  },[{$set:{lease:{token,until:expiry}}}],{returnDocument:"after",projection:{project:1}});
  if(!row){
    const existing=await projectRecords(profile).findOne({...projectScope(profile),_id:id,trashed:{$ne:true}},{projection:{_id:1}});
    if(!existing)throw Object.assign(new Error("Project not found"),{status:404});
    throw busy();
  }
  const filter={...projectScope(profile),_id:id,"lease.token":token,$expr:{$gt:["$lease.until","$$NOW"]}};
  let renewing=false;
  const timer=setInterval(async()=>{
    if(renewing)return;
    renewing=true;
    try{
      const result=await projectRecords(profile).updateOne(filter,[{$set:{"lease.until":expiry}}]);
      if(!result.matchedCount)clearInterval(timer);
    }catch{ /* Retry within the lease window. Expired writes always fail closed. */ }
    finally{renewing=false;}
  },10000);
  timer.unref();
  return {project:row.project,filter,release:async()=>{
    clearInterval(timer);
    await projectRecords(profile).updateOne({...projectScope(profile),_id:id,"lease.token":token},{$unset:{lease:""}})
      .catch(()=>console.warn("Could not release project lease. It will expire automatically."));
  }};
}
