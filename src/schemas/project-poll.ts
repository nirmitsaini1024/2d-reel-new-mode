import {z} from "zod";
import type {Design,Project} from "./project";

const id=z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/);
export const knownArtworkSchema=z.object({
  designs:z.record(id,z.string().regex(/^[a-f0-9]{64}$/)),
  history:z.record(id,z.array(id)),
});
export type KnownArtwork=z.infer<typeof knownArtworkSchema>;
export type ProjectPoll={
  snapshot:Project;
  designIds:string[];
  historyVersions:KnownArtwork["history"];
};

const fingerprints=new WeakMap<Design,Promise<string>>();
export function designFingerprint(design:Design){
  let fingerprint=fingerprints.get(design);
  if(!fingerprint){
    fingerprint=crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(design)))
      .then(bytes=>Array.from(new Uint8Array(bytes),byte=>byte.toString(16).padStart(2,"0")).join(""));
    fingerprints.set(design,fingerprint);
  }
  return fingerprint;
}

export async function knownArtwork(project:Project):Promise<KnownArtwork>{
  return {
    designs:Object.fromEntries(await Promise.all(Object.entries(project.designs).map(async ([id,design])=>[id,await designFingerprint(design)] as const))),
    history:Object.fromEntries(Object.entries(project.history).map(([id,items])=>[id,items.map(item=>item.version)])),
  };
}

export function applyProjectPoll(previous:Project,{snapshot,designIds,historyVersions}:ProjectPoll):Project{
  const designs=Object.fromEntries(designIds.map(id=>[id,snapshot.designs[id]??previous.designs[id]]));
  const history=Object.fromEntries(Object.entries(historyVersions).map(([id,versions])=>{
    const entries=new Map([...(previous.history[id]??[]),...(snapshot.history[id]??[])].map(item=>[item.version,item]));
    return [id,versions.map(version=>entries.get(version)!)];
  }));
  return {...snapshot,designs,history};
}
