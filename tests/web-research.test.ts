import assert from "node:assert/strict";
import {test} from "node:test";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {setTimeout as wait} from "node:timers/promises";
import {configSchema} from "../src/schemas/project";
import {demoProject} from "../src/schemas/demo";
import type {generateContent} from "../src/server/generate";

// Server modules read STUDIO_PROJECTS_DIR when they load, so point them at a temporary root first.
const directory=await mkdtemp(join(tmpdir(),"framecraft-research-"));
process.env.STUDIO_PROJECTS_DIR=directory;

test("web research defaults on for new and existing projects",()=>{
  assert.equal(configSchema.parse({name:"Example",topic:"Orbit"}).webResearch,true);
});

test("with web research off, the brief comes from the topic and the script is told there are no verified facts",async t=>{
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const {Store}=await import("../src/server/store");
  const {Jobs}=await import("../src/server/jobs");
  const store=new Store(true);await store.init();
  const project=demoProject();
  await store.save({...project,research:null,script:null,scriptApproved:false,
    config:{...project.config,topic:"Why trains need gaps in the rails",instructions:"Keep it playful.",webResearch:false}});
  const calls:{skill:string;material:Record<string,unknown>}[]=[];
  const generate:typeof generateContent=async options=>{
    const {material}=JSON.parse(options.prompt);
    calls.push({skill:options.skill,material});
    assert.notEqual(options.research,true,"no live web research is requested");
    return options.schema.parse({title:"Rail gaps",sections:[
      {role:"hook",text:Array.from({length:40},()=>"word").join(" ")},
      {role:"conclusion",text:Array.from({length:40},()=>"word").join(" ")}]});
  };
  const jobs=new Jobs(store,generate);
  const finish=async()=>{for(let i=0;i<200&&jobs.busy(project.id);i++)await wait(25);};

  await jobs.start(project.id,{task:"research",onlyStage:true});
  await finish();
  const researched=store.get(project.id);
  assert.equal(researched.job?.state,"completed",researched.job?.error);
  assert.equal(calls.length,0,"skipping web research makes no provider call");
  assert.match(researched.research!.summary,/Why trains need gaps in the rails/);
  assert.match(researched.research!.summary,/Keep it playful/);
  assert.deepEqual(researched.research!.facts,[]);

  await jobs.start(project.id,{task:"script",onlyStage:true});
  await finish();
  assert.equal(calls[0]?.skill,"script-generation");
  assert.match(String(calls[0].material.researchNote),/Web research is off/);
});
