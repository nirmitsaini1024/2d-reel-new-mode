import {mkdir} from "node:fs/promises";
import {resolve,join} from "node:path";
import {demoProject} from "../schemas/demo";
import {frameStills,renderProject} from "./render";

const project=demoProject();
const dir=resolve(process.argv[2]??"projects/metro/renders");
await mkdir(dir,{recursive:true});
if(process.argv.includes("--stills")) await frameStills(project,dir,[106,351,642,944,1100,944]);
else {
  let reported=-1;
  await renderProject(project, join(dir,"metro-explainer.mp4"),{concurrency:Number(process.env.STUDIO_RENDER_CONCURRENCY??3)},
    new AbortController().signal,progress=>{
      const step=Math.floor(progress*20)*5;
      if(step!==reported) {reported=step;console.log(`Render ${step}%`);}
    });
}
