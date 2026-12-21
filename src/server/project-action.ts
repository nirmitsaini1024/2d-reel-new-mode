import type {Request,Response} from "express";
import type {Store} from "./store";
import {conflict} from "./project-lease";

type Handler=(req:Request<Record<string,string>>,res:Response)=>unknown;
// Bind to handler completion, not socket close. An upload can still be
// processing after a browser navigates away.
export function projectAction(store:Store){
  return (handler:Handler):Handler=>async(req,res)=>{
    const id=req.params.id;
    await store.withProject(id,async()=>{
      const expected=req.get("If-Match");
      if(!expected&&(req.method==="PATCH"||(req.method==="DELETE"&&!req.params.sceneId)))
        throw Object.assign(new Error("Refresh the studio to load the current project version."),{status:428});
      if(expected&&expected!==JSON.stringify(store.get(id).updatedAt))
        throw conflict("Another edit was saved. Reopen this project to load the latest version.");
      await handler(req,res);
    });
  };
}
