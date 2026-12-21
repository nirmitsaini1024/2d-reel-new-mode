import assert from "node:assert/strict";
import {test} from "node:test";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {setTimeout as wait} from "node:timers/promises";
import {demoProject} from "../src/schemas/demo";
import type {generateContent} from "../src/server/generate";

const directory=await mkdtemp(join(tmpdir(),"framecraft-settings-"));
process.env.STUDIO_PROJECTS_DIR=directory;

test("saving settings restarts a running job, and regenerate starts over from research",async t=>{
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const {Store}=await import("../src/server/store");
  const {Jobs}=await import("../src/server/jobs");
  const store=new Store(true);await store.init();
  const project=demoProject();
  await store.save({...project,config:{...project.config,language:"hinglish",autoProgress:false,webResearch:true}});
  const languages:string[]=[];
  // The provider blocks until aborted, like a long Codex turn.
  const generate:typeof generateContent=options=>new Promise((_resolve,reject)=>{
    languages.push(JSON.parse(options.prompt).config?.language??store.get(project.id).config.language);
    options.signal?.addEventListener("abort",()=>reject(options.signal!.reason),{once:true});
  });
  const jobs=new Jobs(store,generate);
  const until=async(check:()=>boolean)=>{for(let i=0;i<200&&!check();i++)await wait(25);assert.ok(check());};

  await jobs.start(project.id,{task:"research",onlyStage:true});
  await until(()=>languages.length===1);
  const english=(p:typeof project)=>({...p,config:{...p.config,language:"english" as const}});
  const restarted=await jobs.restartWith(project.id,english);
  assert.equal(restarted.job?.state,"running");
  assert.equal(restarted.job?.task,"research");
  assert.equal(restarted.config.language,"english");
  await until(()=>languages.length===2);
  assert.equal(store.get(project.id).config.language,"english");

  // Without a running job, a save only saves.
  jobs.cancel(project.id);await until(()=>!jobs.busy(project.id));
  const saved=await jobs.restartWith(project.id,p=>({...p,config:{...p.config,humor:4}}));
  assert.equal(saved.job?.state,"cancelled");
  assert.equal(jobs.busy(project.id),false);

  const fresh=await jobs.restartWith(project.id,english,true);
  assert.equal(fresh.job?.task,"research");
  assert.equal(fresh.job?.state,"running");
  assert.equal(fresh.research,null);
  assert.equal(fresh.script,null);
  assert.equal(fresh.scriptApproved,false);
  assert.deepEqual(fresh.scenes,[]);
  assert.deepEqual(fresh.designs,{});
  jobs.cancel(project.id);await until(()=>!jobs.busy(project.id));
});
