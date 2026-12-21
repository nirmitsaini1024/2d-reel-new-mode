import {z} from "zod";

export const profileSchema=z.enum(["main","bean"]);
export type ProfileId=z.infer<typeof profileSchema>;
export const profileKey=(profile:ProfileId,key:string)=>profile==="main"?key:"bean-"+key;
