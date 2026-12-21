import assert from "node:assert/strict";
import {test} from "node:test";
import {mkdtemp} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {setTimeout as wait} from "node:timers/promises";
import {configSchema} from "../src/schemas/project";
import {demoProject} from "../src/schemas/demo";
import type {codex} from "../src/server/codex";

test("humor defaults to little humor and validates the whole 1–5 range",()=>{
  const base={name:"A video",topic:"A topic"};
  assert.equal(configSchema.parse(base).humor,2);
  assert.equal(configSchema.parse({...base,humor:5}).humor,5);
  assert.equal(configSchema.safeParse({...base,humor:0}).success,false);
  assert.equal(configSchema.safeParse({...base,humor:3.5}).success,false);
});

test("renderer changes can stop a running pass, rebuild all scenes, and switch just one scene",async()=>{
  const directory=await mkdtemp(join(tmpdir(),"framecraft-renderer-switch-"));
  process.env.STUDIO_PROJECTS_DIR=directory;
  const mockCodex:typeof codex=async options=>{
    const prompt=JSON.parse(options.prompt);
    options.log("Codex started a generation turn.");
    await wait(prompt.request==="block"?10000:10,undefined,{signal:options.signal});
    const shape={kind:"rect",x:250,y:500,width:200,height:200,radius:1,fill:"#99ff44",stroke:null,strokeWidth:0,motion:"static",start:0,end:1,dx:0,dy:0,content:"",path:""};
    const cube={kind:"box",color:"#ffffff",position:[0,0,0],size:[2,2,2],rotation:[0,0,0],travel:[1,0,0]};
    return options.schema.parse({shapes:[shape],meshes:prompt.material.scene.renderer==="2d"?[]:[cube]});
  };
  const {Store}=await import("../src/server/store");
  const {Jobs}=await import("../src/server/jobs");
  const store=new Store(true);await store.init();
  const project=demoProject();
  await store.save({...store.get("metro"),scenes:project.scenes.slice(0,2)});
  const jobs=new Jobs(store,mockCodex);
  const until=async(predicate:()=>boolean)=>{
    for(let i=0;i<200;i++){if(predicate())return;await wait(25);}
    assert.fail(JSON.stringify(store.get("metro").job));
  };
  await jobs.start("metro",{task:"scenes",sceneId:project.scenes[0].id,prompt:"block"});
  await until(()=>store.get("metro").job?.logs.some(x=>x.includes("started a generation"))??false);
  await jobs.restartScenes("metro",{task:"scenes",rendererOverride:"3d",rebuildScenes:true},true);
  await until(()=>!jobs.busy("metro"));
  let current=store.get("metro");
  assert.equal(current.job?.state,"completed");
  assert.equal(current.config.preferredRenderer,"3d");
  assert.ok(current.scenes.every(s=>s.renderer==="3d"&&current.designs[s.id].meshes.length===1));
  assert.deepEqual(current.scenes.map(s=>s.captions),project.scenes.slice(0,2).map(s=>s.captions));
  assert.deepEqual(current.script,project.script);
  assert.ok(current.timings?.some(t=>t.state==="cancelled"));
  await jobs.restartScenes("metro",{task:"scenes",sceneId:project.scenes[0].id,rendererOverride:"2d"},false);
  await until(()=>!jobs.busy("metro"));
  current=store.get("metro");
  assert.equal(current.job?.state,"completed");
  assert.deepEqual(current.scenes.map(s=>s.renderer),["2d","3d"]);
  assert.equal(current.designs[project.scenes[0].id].meshes.length,0);
  assert.equal(current.config.preferredRenderer,"3d");
});

test("trashing a project preserves its files and keeps it out of the project list after restart",async()=>{
  const {Store,projectDir,projectsRoot}=await import("../src/server/store");
  const {readFile,writeFile}=await import("node:fs/promises");
  const store=new Store(true);await store.init();
  const config=configSchema.parse({name:"Trash fixture",topic:"Trash fixture"});
  const project=await store.create(config);
  await writeFile(join(projectDir(project.id),"fixture.txt"),"saved project file");
  await store.trash(project.id);
  assert.throws(()=>store.get(project.id),/Project not found/);
  assert.equal(await readFile(join(projectsRoot,".trash",project.id,"fixture.txt"),"utf8"),"saved project file");

  await store.trash("metro");
  const reopened=new Store(true);await reopened.init();
  assert.ok(!reopened.all().some(item=>item.id===project.id||item.id==="metro"));
  await assert.rejects(reopened.create(config,project.id),/moved to trash/);
  assert.ok((await reopened.create(config)).serial!>project.serial!);
});
