import {mkdtemp} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {setTimeout as wait} from "node:timers/promises";
import {configSchema,providerNames,type Task} from "../src/schemas/project";

const provider="codex";
process.env.STUDIO_PROJECTS_DIR ??= await mkdtemp(join(tmpdir(),"framecraft-codex-smoke-"));
const {Store,projectsRoot}=await import("../src/server/store");
const {Jobs}=await import("../src/server/jobs");
const store=new Store(true);
await store.init();
const jobs=new Jobs(store);
const project=await store.create(configSchema.parse({
  name:`Metro ${providerNames[provider]} smoke test`,
  provider,
  topic:"Why does a metro stop at exactly the correct position?",
  durationSeconds:10,
  researchRequirements:"Use the Indian Ministry of Housing and Urban Affairs signalling committee report and the Thessaloniki metro ATC tender if available. Verify odometry and automatic braking.",
  preferredRenderer:"2d",
}));
console.log(`Artifacts: ${projectsRoot}/${project.id}`);
const run=async(task:Task,draft=false)=>{
  await jobs.start(project.id,{task,draft,concurrency:2});
  while(jobs.busy(project.id)) await wait(300);
  const current=store.get(project.id);
  console.log(task,current.job?.state,current.job?.logs.join("\n"));
  if(current.job?.state!=="completed") throw new Error(current.job?.error??"Job failed");
  return current;
};

await run("research");
const scripted=await run("script");
await store.save({...scripted,scriptApproved:true});
const planned=await run("storyboard");
await store.save({...planned,scenes:planned.scenes.map(s=>({...s,approved:true}))});
await run("scenes");
await run("render",true);
