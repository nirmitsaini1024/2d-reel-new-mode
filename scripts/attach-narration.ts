import {readFile,rm} from "node:fs/promises";
import {basename,join} from "node:path";
import {importNarration} from "../src/server/narration-asset";
import {alignNarration} from "../src/schemas/narration";
import {totalFrames} from "../src/schemas/project";
import {temporaryWorkspace,uploadBlob} from "../src/server/blob";
import {closeDatabase} from "../src/server/database";
import {Store} from "../src/server/store";

const [id,source,timingFile]=process.argv.slice(2);
if(!id||!source||!timingFile)throw new Error("Pass the project ID, audio path, and caption timing JSON.");
try{
  const store=new Store();
  const unlock=await store.acquire(id);
  try{
    const project=store.get(id);
    const dir=await temporaryWorkspace();
    let cleanup=true;
    try{
      const narration=await importNarration(dir,await readFile(source),basename(source));
      const duration=narration.durationSeconds;
      const scenes=alignNarration(project.scenes,JSON.parse(await readFile(timingFile,"utf8")),duration,project.config.fps);
      cleanup=false;
      const blob=await uploadBlob({container:"audio",path:`${id}/${narration.file}`},join(dir,narration.file),"audio/mpeg");
      await store.save({...project,scenes,
        config:{...project.config,audioEnabled:true,durationSeconds:totalFrames(scenes)/project.config.fps},
        narration:{...narration,blob},narrationWords:undefined,
      });
      cleanup=true;
      console.log(`Attached ${duration.toFixed(2)}s of narration to ${scenes.length} scenes with ${scenes.flatMap(s=>s.captions).length} caption cues.`);
    }finally{if(cleanup)await rm(dir,{recursive:true,force:true});}
  }finally{await unlock();}
}catch(error){
  console.error(error instanceof Error&&error.name.startsWith("Mongo")?"MongoDB operation failed.":error instanceof Error?error.message:"Narration import failed.");
  process.exitCode=1;
}finally{await closeDatabase();}
