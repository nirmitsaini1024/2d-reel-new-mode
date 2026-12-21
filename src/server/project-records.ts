import type {ProfileId} from "../schemas/profile";
import type {Project} from "../schemas/project";
import type {BlobRef} from "../schemas/blob";
import {database} from "./database";

export type SavedProject=Omit<Project,"history">&{history:Record<string,Omit<Project["history"][string][number],"design">[]>};
// Older studios scan every row in projects. Keep Bean invisible to those workers.
export const projectRecords=(profile:ProfileId="main")=>database().collection<{_id:string;project:SavedProject;lease?:{token:string;until:Date};trashed?:true;migrationHash?:string;legacyFiles?:Record<string,BlobRef>}>(profile==="main"?"projects":"bean_projects");

