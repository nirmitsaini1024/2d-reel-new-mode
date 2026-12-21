import assert from "node:assert/strict";
import {test} from "node:test";
import {mkdtemp} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {setTimeout as wait} from "node:timers/promises";
import {configSchema,type Project,type Recording} from "../src/schemas/project";
import {demoProject} from "../src/schemas/demo";
import type {codex} from "../src/server/codex";

process.env.STUDIO_PROJECTS_DIR=await mkdtemp(join(tmpdir(),"framecraft-auto-narration-"));
const {Store}=await import("../src/server/store");
const {Jobs,generationStages}=await import("../src/server/jobs");
const {scriptHash}=await import("../src/server/voiceover");

const base={name:"A video",topic:"A topic",autoProgress:true};
const recording=(source:Recording["source"],digit:string,hash?:string):Recording=>({source,scriptHash:hash,
  narration:{file:`narration-${digit.repeat(24)}.mp3`,name:"Voice",durationSeconds:38,peaks:Array(160).fill(0)},
  words:[{text:"Metro",start:0,end:1}]});
const withRecording=(project:Project,track:Recording):Project=>({...project,recordings:[track],narration:track.narration,narrationWords:track.words});

test("automatic projects create narration between script and storyboard by default",()=>{
  const project={...demoProject(),narration:undefined,config:configSchema.parse(base)};
  const stages=(value:Project,task:"research"|"scenes"="research")=>generationStages(value,{task,autoRender:true});
  assert.deepEqual(stages(project),["research","script","audio","storyboard","scenes","render"]);
  assert.ok(!stages({...project,config:{...project.config,autoNarrate:false}}).includes("audio"));
  assert.ok(!stages(withRecording(project,recording("upload","a"))).includes("audio"));
  assert.ok(stages(withRecording(project,recording("elevenlabs","a","old"))).includes("audio"));
  assert.ok(!stages(project,"scenes").includes("audio"));
  assert.deepEqual(generationStages({...project,config:{...project.config,autoProgress:false}},{task:"script"}),["script"]);
});

test("a script rerun replaces stale speech and a storyboard rerun reuses it",async()=>{
  const store=new Store(true);await store.init();
  const demo=demoProject();
  const created=await store.create(configSchema.parse({...base,durationSeconds:60}));
  await store.save(withRecording({...created,research:demo.research,script:demo.script,scriptApproved:true},recording("elevenlabs","a","old")));
  const calls:string[]=[];
  // Stop at the storyboard: this test covers only what happens before it.
  const generate:typeof codex=async options=>{
    if(options.skill!=="script-generation")throw new Error("storyboard reached");
    assert.equal(JSON.parse(options.prompt).material.wordBudget.target,180);
    const words=demo.script!.sections.flatMap(section=>section.text.split(/\s+/));
    const text=Array.from({length:175},(_,index)=>words[index%words.length]).join(" ");
    return options.schema.parse({title:demo.script!.title,sections:[{role:"hook",text:"Why does the metro stop here?"},{role:"explanation",text}]});
  };
  const jobs=new Jobs(store,generate,async project=>{
    calls.push("audio");
    return recording("elevenlabs","b",scriptHash(project.script!));
  });
  const run=async(task:"script"|"audio")=>{
    await jobs.start(created.id,{task,onlyStage:false});
    while(jobs.busy(created.id))await wait(10);
    return store.get(created.id);
  };
  const first=await run("script");
  assert.equal(first.job?.error,"storyboard reached");
  assert.deepEqual(calls,["audio"]);
  assert.equal(first.narration?.file,recording("elevenlabs","b").narration.file);
  assert.equal(first.config.audioEnabled,true);
  assert.equal(first.config.durationSeconds,38);
  assert.equal(first.config.targetDurationSeconds,60);
  assert.equal((await run("script")).job?.error,"storyboard reached");
  await run("audio");
  assert.deepEqual(calls,["audio"]);
});

test("manual narration synthesizes during scenes and applies only after scene generation",async()=>{
  const store=new Store(true);await store.init();
  const demo=demoProject();
  const created=await store.create(configSchema.parse({...base,autoNarrate:false}));
  const scene={...demo.scenes[0],demo:undefined,renderer:"2d" as const};
  await store.save({...created,script:demo.script,scriptApproved:true,scenes:[scene]});
  let markSceneStarted!:()=>void;
  let releaseScene!:()=>void;
  const sceneStarted=new Promise<void>(resolve=>{markSceneStarted=resolve;});
  const sceneReleased=new Promise<void>(resolve=>{releaseScene=resolve;});
  const generate:typeof codex=async options=>{
    markSceneStarted();
    await sceneReleased;
    return options.schema.parse({shapes:[{kind:"rect",x:150,y:500,width:200,height:240,
      fill:"#ff8030",stroke:null,strokeWidth:0,dx:0,dy:0,radius:0,content:"",path:"",start:0,end:1,motion:"static"}],meshes:[]});
  };
  const track=recording("elevenlabs","e",scriptHash(demo.script!));
  track.words=scene.script.split(/\s+/).map((text,index)=>({text,start:index*.3,end:index*.3+.25}));
  const jobs=new Jobs(store,generate,async()=>track);
  await jobs.start(created.id,{task:"scenes",onlyStage:true});
  await sceneStarted;
  try{
    await jobs.start(created.id,{task:"audio"});
    await assert.rejects(jobs.start(created.id,{task:"audio"}),/current narration/);
    for(let i=0;i<100&&store.get(created.id).parallelNarration?.progress!==1;i++)await wait(10);
    const pending=store.get(created.id);
    assert.equal(pending.job?.task,"scenes");
    assert.equal(pending.parallelNarration?.progress,1);
    assert.equal(pending.narration,undefined);
  }finally{releaseScene();}
  for(let i=0;i<100&&jobs.busy(created.id);i++)await wait(10);
  const finished=store.get(created.id);
  assert.equal(finished.job?.state,"completed",finished.job?.error);
  assert.equal(finished.parallelNarration?.state,"completed",finished.parallelNarration?.error);
  assert.equal(finished.narration?.file,track.narration.file);
  assert.ok(finished.designs[scene.id]);
});

test("voice directions target the selected speaker line without editing spoken words",async()=>{
  const store=new Store(true);await store.init();
  const project=await store.create(configSchema.parse({...base,story:{description:"A bell",total:2},
    beanVoices:{defaultId:"",speakers:[{name:"Cat",voiceId:""},{name:"Fox",voiceId:""}]}}));
  const script={title:"Bell",sections:[{role:"hook" as const,speaker:"Cat",text:"Look!"},{role:"closing" as const,speaker:"Fox",text:"A bell."}]};
  await store.save({...project,script,scriptApproved:true});
  const direction={speed:.85,style:.4,stability:.6};
  let applied=false;
  const jobs=new Jobs(store,async options=>{
    assert.equal(options.skill,"voice-direction");
    const input=JSON.parse(options.prompt);
    assert.equal(input.request,"Slow down");
    assert.deepEqual(input.lines,[{speaker:"Fox",text:"A bell."}]);
    return options.schema.parse({lines:[direction]});
  },async (current,_signal,_progress,directions)=>{
    assert.equal(directions?.[0],undefined);
    assert.deepEqual(directions?.[1],direction);
    assert.deepEqual(current.script,script);
    applied=true;
    return recording("elevenlabs","d",scriptHash(script,current));
  });
  await jobs.start(project.id,{task:"audio",prompt:"Slow down",scriptIndex:1,regenerateAudio:true});
  while(jobs.busy(project.id))await wait(10);
  assert.equal(store.get(project.id).job?.error,undefined);
  assert.ok(applied);
});
