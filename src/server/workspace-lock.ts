import {randomUUID} from "node:crypto";
import {mkdir,open,readFile,unlink} from "node:fs/promises";
import {join} from "node:path";

export async function lockWorkspace(root:string) {
  await mkdir(root,{recursive:true});
  const file=join(root,".studio-process");
  const owner=`${process.pid} ${randomUUID()}\n`;
  for(let attempt=0;attempt<2;attempt++){
    try{
      const lock=await open(file,"wx",0o600);
      try{await lock.writeFile(owner);}
      finally{await lock.close();}
      return async()=>{
        if(await readFile(file,"utf8").catch(()=>"")===owner)await unlink(file).catch(()=>{});
      };
    }catch(error){
      if((error as NodeJS.ErrnoException).code!=="EEXIST")throw error;
      const current=await readFile(file,"utf8").catch(()=>"");
      const pid=Number(current.split(" ")[0]);
      if(!Number.isInteger(pid)||pid<1)throw new Error("The project workspace is already being opened by another studio.");
      try{process.kill(pid,0);}
      catch(check){
        if((check as NodeJS.ErrnoException).code!=="ESRCH")throw new Error("The project workspace is owned by another studio process.");
        const recovery=`${file}.recovery`;
        const claim=await open(recovery,"wx",0o600).catch(()=>undefined);
        if(!claim)throw new Error("Another process is recovering the studio workspace.");
        try{
          if(await readFile(file,"utf8").catch(()=>"")===current)await unlink(file).catch(()=>{});
        }finally{
          await claim.close();
          await unlink(recovery).catch(()=>{});
        }
        continue;
      }
      throw new Error("Another studio process already uses this projects directory.");
    }
  }
  throw new Error("Could not lock the studio projects directory.");
}
