import {profileSchema,type ProfileId} from "../schemas/profile";

export function requestProfile(header?:string,query?:unknown):ProfileId {
  if(header!==undefined&&query!==undefined&&header!==query)
    throw Object.assign(new Error("Conflicting profiles"),{status:400});
  const profile=profileSchema.parse(header??(query===undefined?"main":query));
  if(profile!=="main")throw Object.assign(new Error("Unknown profile"),{status:400});
  return profile;
}

export function projectScope(profile:ProfileId){
  return profile==="main"
    ? {$or:[{"project.profileId":"main"},{"project.profileId":{$exists:false}}]}
    : {"project.profileId":"bean"};
}

export function checkCreation(profile:ProfileId,story:boolean){
  if(profile!=="main"&&!story)
    throw Object.assign(new Error("Regular projects require Main."),{status:400});
}
