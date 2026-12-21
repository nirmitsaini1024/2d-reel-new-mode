import {readFile} from "node:fs/promises";
import {join} from "node:path";
import {demoProject} from "../src/schemas/demo";
import {designSchema} from "../src/schemas/project";
import {frameStills,renderProject} from "../src/server/render";

const dir=process.argv[2]??"examples/metro";
const project=demoProject();
const scene=project.scenes[3];
project.designs[scene.id]=designSchema.parse(JSON.parse(await readFile(join(dir,"design.json"),"utf8")));
scene.renderer="3d";
scene.demo=undefined;
scene.startFrame=0;
project.scenes=[scene];
await frameStills(project,dir,[0,130,232]);
await renderProject(project,join(dir,"preview.mp4"),{draft:true},new AbortController().signal,()=>{});
