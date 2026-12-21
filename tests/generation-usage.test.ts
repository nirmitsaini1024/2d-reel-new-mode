import assert from "node:assert/strict";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {test} from "node:test";
import {trackGeneration} from "../src/server/generation-usage";

test("video usage persists across failed attempts without including legacy usage",async t=>{
  const directory=await mkdtemp(join(tmpdir(),"framecraft-usage-"));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  process.env.STUDIO_PROJECTS_DIR=directory;
  const {Store}=await import("../src/server/store");
  const store=new Store(true);await store.init();
  const id="metro",resetsAt=1_800_000_000;
  const legacy={codex:{
    tokens:{input:1000,output:100,cachedInput:0,cacheWrite:0},
    fiveHour:{usedPercent:56,resetsAt,observedAt:new Date().toISOString()},
  }};
  await store.save({...store.get(id),generationUsage:legacy});
  await trackGeneration(store,id,"codex",async ({onEvent})=>{
    onEvent?.({type:"turn.completed",usage:{input_tokens:100,cached_input_tokens:50,output_tokens:10}});
  });
  await assert.rejects(trackGeneration(store,id,"codex",async ({onEvent})=>{
    onEvent?.({type:"turn.completed",usage:{input_tokens:30,cached_input_tokens:8,output_tokens:5}});
    throw new Error("Output failed validation");
  }),/failed validation/);
  await trackGeneration(store,id,"codex",async ({onEvent})=>{
    onEvent?.({type:"turn.completed",usage:{input_tokens:10,cached_input_tokens:0,output_tokens:3}});
  });
  const reopened=new Store(true);await reopened.init();
  const project=reopened.get(id);
  assert.deepEqual(project.generationUsage,legacy);
  assert.deepEqual(project.videoGenerationUsage,{
    codex:{input:140,output:18,cachedInput:58,cacheWrite:0},
  });
});
