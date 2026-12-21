import {execFileSync} from "node:child_process";
import assert from "node:assert/strict";
import {test} from "node:test";
import {mkdtemp,rm,stat} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {setTimeout as wait} from "node:timers/promises";
import {chromium} from "playwright-core";
import {configSchema,normalDesignSchema} from "../src/schemas/project";
import {demoProject} from "../src/schemas/demo";
import {canvasScene,styles,motionOutput} from "../src/motion/schema";
import type {generateContent} from "../src/server/generate";

const layer={kind:"code" as const,name:"Ball",start:0,end:null,box:{x:0,y:0,w:1080,h:1920},
  code:"ctx.fillStyle='#ff6644'; M.circ(ctx,200+680*u,800,180);ctx.fill()"};
test("legacy projects use normal generation and Motion timing is bounded",()=>{
  const config=configSchema.parse({name:"Example",topic:"Orbit"});
  assert.equal(config.generationMode,"normal");
  assert.equal("motion" in normalDesignSchema.shape,false);
  assert.throws(()=>canvasScene({style:"system",durationSec:1,layers:[{...layer,start:1}]}));
  assert.throws(()=>motionOutput.parse({layers:[]}));
  assert.throws(()=>configSchema.parse({...config,aspectRatio:"1:1",height:1080,generationMode:"motion"}));
});

test("Motion reuses approved timing, repairs a broken layer, saves and exports",{skip:!process.env.STUDIO_TEST_MOTION},async t=>{
  const directory=await mkdtemp(join(tmpdir(),"framecraft-motion-"));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  process.env.STUDIO_PROJECTS_DIR=directory;
  const {Store}=await import("../src/server/store");
  const {Jobs}=await import("../src/server/jobs");
  const {motionReference}=await import("../src/server/motion");
  const launch=chromium.launch.bind(chromium);
  const launchSpy=t.mock.method(chromium,"launch",launch);
  for(const style of styles)assert.ok(motionReference(style).direction);
  const store=new Store(true);await store.init();
  const project=demoProject();
  const scene={...project.scenes[0],transition:{type:"cut" as const,durationInFrames:0},durationInFrames:12,captions:[{text:"Test",startFrame:0,endFrame:12,highlightWords:[]}]};
  await store.save({...store.get("metro"),scenes:[scene],config:{...project.config,generationMode:"motion",motionStyle:"system",width:270,height:480}});
  let calls=0;
  const generate:typeof generateContent=async options=>{
    assert.equal(options.skill,"motion");
    const {material}=JSON.parse(options.prompt);
    assert.equal(material.reference.style,"System");
    if(++calls===2)assert.match(material.repairFeedback,/missingDrawing/);
    return options.schema.parse({layers:[calls===1?{...layer,code:"missingDrawing()"}:layer]});
  };
  const jobs=new Jobs(store,generate);
  await jobs.start(project.id,{task:"scenes",rebuildScenes:true,onlyStage:true});
  for(let i=0;i<600&&jobs.busy(project.id);i++)await wait(50);
  const saved=store.get(project.id);
  assert.equal(saved.job?.state,"completed",saved.job?.error);
  assert.equal(calls,2);
  assert.equal(launchSpy.mock.callCount(),1,"the repair reuses the validation browser");
  assert.equal((await launchSpy.mock.calls[0].result)?.isConnected(),false,"the job closes the validation browser");
  assert.equal(saved.history[scene.id].at(-1)?.design.motion?.style,"system");
  assert.deepEqual(saved.scenes[0].captions,scene.captions);
  const {renderProject}=await import("../src/server/render");
  const output=join(directory,"motion.mp4");
  await renderProject(saved,output,{concurrency:1},new AbortController().signal,()=>{});
  assert.ok((await stat(output)).size>1000);
  const frames=execFileSync("ffmpeg",["-v","error","-i",output,"-vf","scale=54:96","-f","rawvideo","-pix_fmt","rgb24","-"]);
  assert.equal(frames.length,12*54*96*3);
  const red=(frame:number,x:number)=>frames[((frame*96+40)*54+x)*3];
  assert.ok(red(0,10)>220&&red(11,41)>220,"the ball moves from left to right");
  assert.ok(red(0,41)<200&&red(11,10)<200,"the previous position clears");
});
