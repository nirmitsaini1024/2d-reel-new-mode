import {synthesize} from "./elevenlabs";
import {voiceIdSchema} from "../schemas/project";
import {checkCreation,requestProfile} from "./profile";
import {type ProfileId} from "../schemas/profile";
import {addRecording,chooseRecording,recordings} from "../schemas/recordings";
import {projectAction} from "./project-action";
import {activeCoordinator,StudioInUse,closeDatabase,lockDatabase,mongoConfigured,testMongo} from "./database";
import {azureConfigured,blobBytes,initAzure,readLink,temporaryWorkspace,testAzure,uploadBlob} from "./blob";
import {rm} from "node:fs/promises";
import {Accounts} from "./publishing/accounts";
import {PublishingService} from "./publishing/service";
import {publishingRoutes} from "./publishing/routes";
import {importNarration,speechWords} from "./narration-asset";
import {syncSpokenCaptions} from "../schemas/spoken-alignment";
import express from "express";
import {existsSync} from "node:fs";
import {resolve,join} from "node:path";
import {z} from "zod";
import {createServer} from "vite";
import {configSchema,projectNameSchema,sceneSchema,scriptSchema,researchSchema,configFrames,totalFrames,rendererPreference,type Config,type Project} from "../schemas/project";
import {estimateCaptions,reflow,splitScene,withDuration} from "../schemas/timeline";
import {Store,newId,pollProject,projectsRoot,readSnapshot,readStoryReelIds,readSummaries} from "./store";
import {knownArtworkSchema} from "../schemas/project-poll";
import {Jobs,generationStages,jobOptions} from "./jobs";
import {codexStatus} from "./codex";
import {inspectModel} from "./model-asset";
import {nextStoryProjectId,storyRevision} from "./story";
import {blenderFile,blenderStatus,previewSegment} from "./blender";
import {alignWorkspace,restoreFilm,restorePreviews,restoreScene} from "./blender-cloud";

const app=express();
function workspace(profile:ProfileId){
  const store=new Store(false,profile);
  const jobs=new Jobs(store);
  const accounts=new Accounts(store);
  const publishing=new PublishingService(store,accounts);
  return {profile,store,jobs,accounts,publishing,router:express.Router()};
}
const main=workspace("main");
const workspaces=[main];
let unlockDatabase:(()=>Promise<void>)|undefined;
let initializing:Promise<void>|undefined;
let initialized=false;
let reader=false;

let startupMessage="MongoDB is starting.";
let testingAzure:Promise<void>|undefined;
let azureStatus:"checking"|"connected"|"unavailable"="checking";
const startStudio=()=>initializing??=(async()=>{
  let release:(()=>Promise<void>)|undefined;
  try{
    await testMongo();
    try{
      release=await lockDatabase(()=>{console.error("Worker lease lost.");process.exit(1);},"workers",{
        port,
      });
    }catch(error){
      if(!(error instanceof StudioInUse))throw error;
      const role=(await activeCoordinator())?.role;
      reader=role!=="workers";
      startupMessage="An older studio or migration is using the database. Project access is read only.";
      if(!initialized){
        for(const {accounts} of workspaces)await accounts.init();
        initialized=true;
      }
      return;
    }
    for(const {store} of workspaces)await store.init();
    for(const {accounts} of workspaces)await accounts.init();
    unlockDatabase=release;
    initialized=true;
    reader=false;
    for(const {publishing,jobs} of workspaces){
      void publishing.init(jobs).catch(()=>console.error("Publishing worker could not start."));
    }
  }catch{
    await release?.();
    if(!initialized)startupMessage=mongoConfigured()?"Could not load the studio from MongoDB.":"Configure MongoDB on the studio host.";
  }
})().finally(()=>{initializing=undefined;});
async function checkAzure(full=false){
  if(full&&testingAzure)await testingAzure.catch(()=>{});
  azureStatus="checking";
  return testingAzure??=(async()=>{
    try{await (full?testAzure():initAzure());azureStatus="connected";}
    catch(error){azureStatus="unavailable";if(full)throw error;}
  })().finally(()=>{testingAzure=undefined;});
}
const uploads=new Set<string>();
app.disable("x-powered-by");
app.use((req,res,next)=>{
  if(!/^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(req.headers.host??"")) {
    res.status(403).json({error:"This studio only accepts local requests."});return;
  }
  const origin=req.headers.origin;
  if(origin&&origin!==`http://${req.headers.host}`) {
    res.status(403).json({error:"Cross-origin requests are disabled."});return;
  }
  next();
});
app.use("/api",(req,res,next)=>{
  if(/^\/bean(\/|$)/i.test(req.path)){res.sendStatus(404);return;}
  res.locals.profile=requestProfile(req.get("X-Profile-Id"),req.query.profile);
  res.vary("X-Profile-Id");
  next();
});
app.use(express.json({limit:"1mb"}));
app.get("/api/integrations/storage",async(_req,res)=>{
  const mongoConnected=mongoConfigured()&&await testMongo().then(()=>true,()=>false);
  res.json({mongo:{configured:mongoConfigured(),connected:mongoConnected},
    azure:{configured:azureConfigured(),state:azureStatus}});
});
app.post("/api/integrations/mongodb/test",async(_req,res)=>{
  await testMongo();
  if(!unlockDatabase)await startStudio();
  res.json({ok:true});
});
app.post("/api/integrations/storage/test",async(_req,res)=>{await checkAzure(true);res.json({ok:true});});
app.use("/api",async(req,res,next)=>{
  if(!initialized)await initializing;
  const read=req.method==="GET"||req.method==="HEAD"||(req.method==="POST"&&/^\/projects\/[^/]+\/poll\/?$/i.test(req.path));
  if(req.path==="/status"||req.path==="/access")return next();
  if(!initialized){res.status(503).json({error:startupMessage});return;}
  if(!unlockDatabase){
    const integration=/^\/integrations(?:\/|$)/i.test(req.path);
    const publishing=/^\/projects\/[^/]+\/publishing(?:\/|$)/i.test(req.path)&&!/\/(metadata|approve|generate)\/?$/i.test(req.path);
    if((integration&&(!read||!/^\/integrations\/?$/i.test(req.path)))||(publishing&&!read)){
      res.status(423).json({error:"Manage connected accounts and publishing on the studio running the shared workers."});return;
    }
  }
  if(reader&&!read){res.status(423).json({error:startupMessage});return;}
  next();
});
for(const workspace of workspaces)registerRoutes(workspace);
app.use((req,res,next)=>{
  if(!res.locals.profile)return next();
  const workspace=main;
  workspace.router(req,res,next);
});

function registerRoutes({profile,store,jobs,publishing,router:app}:typeof main){
  app.post("/api/voices/preview",async(req,res)=>{
    const {voiceId,language,voiceSettings}=z.object({language:configSchema.shape.language,voiceSettings:configSchema.shape.voiceSettings,voiceId:voiceIdSchema}).parse(req.body);
    const controller=new AbortController();
    res.on("close",()=>controller.abort());
    const text=language==="english"?"Hello! Let's start our story.":language==="hindi"?"नमस्ते, कहानी शुरू करें?":"Namaste, kahani shuru karein?";
    const {audio}=await synthesize(text,language,controller.signal,()=>{},voiceSettings,voiceId);
    res.json({audio:audio.toString("base64")});
  });
  app.get("/api/projects/:id/stem",async(req,res)=>{
    const project=await readSnapshot(req.params.id,profile);
    const stem=recordings(project).find(r=>r.narration.file===req.query.file)?.stems?.find(s=>s.speaker===req.query.speaker);
    if(!stem){res.sendStatus(404);return;}
    res.set("Cache-Control","no-store").redirect(await readLink(stem.blob));
  });
const readProject=(id:string)=>readSnapshot(id,profile);
const mutate=projectAction(store);
function initial(config:z.infer<typeof configSchema>):z.infer<typeof configSchema>{
  if(!config.story)delete config.beanVoices;
  else config.researchRequirements="";
  checkCreation(profile,!!config.story);
  return config.story?{
    ...config,story:{episode:1,total:config.story.total,description:config.story.description,durations:config.story.durations,
      defaultDuration:config.targetDurationSeconds??config.durationSeconds,previous:[]},
    durationSeconds:config.story.durations[0]??config.durationSeconds,
    targetDurationSeconds:config.story.durations[0]??config.targetDurationSeconds??config.durationSeconds,
    generationMode:"motion",motionStyle:"story-scene",videoCategory:"general",preferredRenderer:"2d",autoProgress:true,autoRender:true,
  }:config;
}
publishingRoutes(app,store,publishing,readProject,()=>!!unlockDatabase);
app.get("/api/access",(_req,res)=>res.json({readOnly:reader||!initialized,workers:!!unlockDatabase}));
app.get("/api/status",async(_req,res)=>res.json({providers:{codex:await codexStatus()},projectTrash:initialized&&!reader,readOnly:reader||!initialized,workers:!!unlockDatabase}));
app.get("/api/projects",async(_req,res)=>res.json(await readSummaries(profile)));
app.post("/api/projects",async(req,res)=>{
  const config=configSchema.parse(req.body);
  const project=await store.create(initial(config));
  res.status(201).json(project.config.autoProgress?await jobs.start(project.id,{task:"research",autoRender:project.config.autoRender}):project);
});
app.get("/api/projects/:id",async(req,res)=>{
  const project=await readProject(req.params.id);
  res.set("ETag",JSON.stringify(project.updatedAt)).json(project);
});
app.post("/api/projects/:id/poll",async(req,res)=>{
  res.json(await pollProject(req.params.id,knownArtworkSchema.parse(req.body),profile));
});
app.delete("/api/projects/:id",mutate(async(req,res)=>{
  if(!req.is("application/json")) throw Object.assign(new Error("Use application/json to confirm project deletion."),{status:415});
  z.object({confirm:z.literal(true)}).parse(req.body);
  const project=store.get(req.params.id);
  if(project.config.story?.rootId)throw Object.assign(new Error("Delete this series from its main project."),{status:409});
  const reels=project.config.story?await readStoryReelIds(project.id,profile):[];
  const release:(()=>Promise<void>)[]=[];
  try{
    for(const id of reels)release.push(await store.acquire(id));
    const ids=[...reels,project.id];
    if(ids.some(id=>uploads.has(id)||jobs.busy(id)||store.get(id).sceneQueue?.length||publishing.blocksDeletion(id))){
      throw Object.assign(new Error("Finish or cancel active jobs and scheduled publications before deleting the project."),{status:409});
    }
    for(const id of ids)await store.trash(id);
  }finally{
    await Promise.all(release.map(close=>close()));
  }
  res.json({id:project.id});
}));
app.post("/api/projects/:id/jobs",mutate(async(req,res)=>{
  const options=jobOptions.parse(req.body);
  if(uploads.has(req.params.id)) throw new Error("Wait for the asset upload before starting a job.");
  res.status(202).json(await jobs.start(req.params.id,options));
}));
app.post("/api/projects/:id/story/advance",mutate(async(req,res)=>{
  const {file}=z.object({file:z.string()}).parse(req.body);
  const project=store.get(req.params.id);
  const story=project.config.story;
  if(!story||story.episode>=story.total)throw new Error("This project has no next episode.");
  if(project.storyApproval){
    res.json(await startStoryEpisode(await readProject(project.storyApproval.nextProjectId)));
    return;
  }
  if(jobs.busy(project.id)||uploads.has(project.id)||project.sceneQueue?.length){
    res.status(409).json({error:"Finish the active work before approving this episode."});return;
  }
  const revision=storyRevision(project);
  const final=project.exports.find(item=>item.label==="Final MP4"&&item.storyRevision===revision);
  const closing=project.scenes.at(-1);
  if(!final||final.file!==file||!project.script||!project.scriptApproved||!closing||project.scenes.some(scene=>!scene.approved)){
    res.status(409).json({error:"Export a final MP4 of the current approved episode before continuing."});return;
  }

  const episode=story.episode+1;
  const rootId=story.rootId??project.id;
  const root=rootId===project.id?project:await readProject(rootId);
  const targetDurationSeconds=story.durations[episode-1]??story.defaultDuration??project.config.durationSeconds;
  const next=await store.create({
    ...project.config,name:root.config.name,durationSeconds:targetDurationSeconds,targetDurationSeconds,
    generationMode:"motion",motionStyle:"story-scene",audioEnabled:false,autoProgress:true,autoRender:true,
    story:{
      ...story,episode,rootId,arc:story.arc??project.research?.summary,
      previous:[...story.previous,{
        script:project.script.sections.map(section=>section.text).join("\n").slice(-12000),
        closingScene:closing.visualDescription,closingPose:closing.storyPose,closingActing:closing.storyActing,
      }],
    },
  },nextStoryProjectId(project.id));
  await store.save({...project,storyApproval:{file,nextProjectId:next.id}});
  res.status(201).json(await startStoryEpisode(next));
}));

async function startStoryEpisode(project:Awaited<ReturnType<typeof readProject>>){
  return store.withProject(project.id,async()=>{
    const current=store.get(project.id);
    return current.job||jobs.busy(current.id)?current:
      jobs.start(current.id,{task:"research",autoRender:true});
  });
}
app.post("/api/projects/:id/renderer",mutate(async(req,res)=>{
  const {renderer,sceneId,stopCurrent,autoRender,prompt}=z.object({
    renderer:rendererPreference,sceneId:z.string().optional(),stopCurrent:z.boolean().default(false),
    autoRender:z.boolean().default(false),prompt:z.string().max(2000).optional(),
  }).parse(req.body);
  if(uploads.has(req.params.id))throw new Error("Wait for the asset upload before switching renderers.");
  res.status(202).json(await jobs.restartScenes(req.params.id,{
    task:"scenes",rendererOverride:renderer,sceneId,rebuildScenes:!sceneId,autoRender,prompt,
  },stopCurrent));
}));
app.delete("/api/projects/:id/scene-queue/:sceneId",mutate(async(req,res)=>res.json(await jobs.unqueue(req.params.id,req.params.sceneId))));
app.post("/api/projects/:id/cancel",mutate(async(req,res)=>{
  const project=store.get(req.params.id);
  jobs.cancel(project.id);
  const latest=store.get(project.id);
  if(latest.sceneQueue?.length) await store.save({...latest,sceneQueue:[]});
  res.sendStatus(202);
}));
app.post("/api/projects/:id/models/:sceneId",express.raw({type:"application/octet-stream",limit:"3mb"}),mutate(async(req,res)=>{
  const project=store.get(req.params.id);
  if(jobs.busy(project.id)||uploads.has(project.id)){res.status(409).json({error:"Finish or cancel the active job or asset upload before importing a model."});return;}
  if(!project.scenes.some(scene=>scene.id===req.params.sceneId)) throw new Error("Scene not found.");
  if(!Buffer.isBuffer(req.body)||typeof req.query.name!=="string") throw new Error("Choose a .glb or .gltf file.");
  const model=inspectModel(req.query.name,req.body);
  const {data,...metadata}=model;
  const extension=model.mime==="model/gltf-binary"?"glb":"gltf";
  const scenes=project.scenes.map(scene=>scene.id===req.params.sceneId?{
    ...scene,modelAssetId:model.id,renderer:scene.renderer==="2d"?"hybrid" as const:scene.renderer,
  }:scene);
  const used=new Set(scenes.map(s=>s.modelAssetId));
  const others=Object.fromEntries(Object.entries(project.models).filter(([id])=>id!==model.id&&used.has(id)));
  if(data.length+Object.values(others).reduce((sum,item)=>sum+(item.blob?Math.ceil(item.blob.size/3)*4:item.data?.length??0),0)>9*1024*1024)
    throw new Error("The project has reached its 3D asset size limit.");
  uploads.add(project.id);
  try{
    const blob=await uploadBlob({container:"assets",path:`${project.id}/${model.id}.${extension}`},req.body,model.mime);
    res.json(await store.save({...store.get(project.id),scenes,models:{...others,[model.id]:{...metadata,blob}}}));
  }finally{uploads.delete(project.id);}
}));
app.post("/api/projects/:id/narration",express.raw({type:"application/octet-stream",limit:"16mb"}),mutate(async(req,res)=>{
  const project=store.get(req.params.id);
  if(uploads.has(project.id)) throw new Error("A narration upload is already being processed.");
  if(project.job?.state==="running"&&(project.job.task==="render"||project.job.task==="audio"||project.job.options?.autoRender||generationStages(project,{...project.job.options,task:project.job.task}).includes("audio"))) throw new Error("Wait for generation to finish before replacing narration.");
  if(!Buffer.isBuffer(req.body)||!req.body.length||typeof req.query.name!=="string") throw new Error("Choose an audio recording.");
  uploads.add(project.id);
  let dir:string|undefined;
  let cleanup=true;
  try {
    dir=await temporaryWorkspace();
    const narration=await importNarration(dir,req.body,req.query.name);
    const source=join(dir,narration.file);
    const words=await speechWords(source,project.script?.sections.map(section=>section.text).join(" ")??"",project.config.language);
    cleanup=false;
    const blob=await uploadBlob({container:"audio",path:`${project.id}/${narration.file}`},source,"audio/mpeg");
    const latest=store.get(project.id);
    const saved=await store.save(addRecording(latest,{source:"upload",narration:{...narration,blob},words}));
    cleanup=true;
    res.json(saved);
  } finally {
    uploads.delete(project.id);
    if(dir&&cleanup)await rm(dir,{recursive:true,force:true}).catch(()=>{});
  }
}));
app.get("/api/projects/:id/models/:modelId",async(req,res)=>{
  const model=(await readProject(req.params.id)).models[req.params.modelId];
  if(!model?.blob){res.sendStatus(404);return;}
  res.set("Cache-Control","private, immutable, max-age=86400").type(model.mime).send(await blobBytes(model.blob));
});
app.get("/api/projects/:id/narration",async(req,res)=>{
  const project=await readProject(req.params.id);
  const blob=req.query.file===undefined?project.narration?.blob:
    recordings(project).find(item=>item.narration.file===req.query.file)?.narration.blob;
  if(!blob){res.sendStatus(404);return;}
  res.set("Cache-Control","no-store").redirect(await readLink(blob));
});
app.get("/api/projects/:id/video/:file",async(req,res)=>{
  const blob=(await readProject(req.params.id)).exports.find(item=>item.file===req.params.file)?.blob;
  if(!blob){res.sendStatus(404);return;}
  res.set("Cache-Control","no-store").redirect(await readLink(blob));
});
app.get("/api/projects/:id/download/:file",async(req,res)=>{
  const blob=(await readProject(req.params.id)).exports.find(item=>item.file===req.params.file)?.blob;
  if(!blob){res.sendStatus(404);return;}
  res.set("Cache-Control","no-store").redirect(await readLink(blob,{attachment:req.params.file}));
});
app.get("/api/projects/:id/source/:file",async(req,res)=>{
  const project=(await readProject(req.params.id));
  const blob=Object.entries(project.history).flatMap(([id,items])=>items.filter(item=>`${id}-${item.version}.tsx`===req.params.file))
    .find(item=>item.blob)?.blob;
  if(!blob){res.sendStatus(404);return;}
  res.set("Cache-Control","no-store").redirect(await readLink(blob,{attachment:req.params.file}));
});

// Blender mode: render monitor status, latest frame, shot previews, one-second live preview segments and downloads.
// Files live on the studio host that built the scene; another studio sees the status without the files.
const blenderProject=async(id:string)=>{
  const project=await readProject(id);
  if(project.config.generationMode!=="blender")throw Object.assign(new Error("This is not a Blender project."),{status:404});
  return project;
};
const frameNumber=(value:string)=>{
  if(!/^\d{1,6}$/.test(value))throw Object.assign(new Error("Invalid frame."),{status:400});
  return Number(value);
};
app.get("/api/projects/:id/blender",async(req,res)=>{
  const project=await blenderProject(req.params.id);
  // Another studio may have built or rendered this project: drop a stale workspace and fetch review stills from Azure.
  await alignWorkspace(project);
  void restorePreviews(project).catch(error=>console.error("Could not restore Blender previews",error));
  res.set("Cache-Control","no-store").json(await blenderStatus(project));
});
app.get("/api/projects/:id/blender/frame/:frame",async(req,res)=>{
  await blenderProject(req.params.id);
  res.set("Cache-Control","no-store").sendFile(await blenderFile(req.params.id,{frame:frameNumber(req.params.frame)}));
});
app.get("/api/projects/:id/blender/shot/:frame",async(req,res)=>{
  await restorePreviews(await blenderProject(req.params.id));
  res.set("Cache-Control","no-store").sendFile(await blenderFile(req.params.id,{preview:frameNumber(req.params.frame)}));
});
app.get("/api/projects/:id/blender/preview/:index",async(req,res)=>{
  const project=await blenderProject(req.params.id);
  res.set("Cache-Control","no-store").type("video/webm").sendFile(await previewSegment(project,frameNumber(req.params.index)));
});
app.get("/api/projects/:id/blender/log",async(req,res)=>{
  await blenderProject(req.params.id);
  res.set("Cache-Control","no-store").type("text/plain").sendFile(await blenderFile(req.params.id,"log"));
});
app.get("/api/projects/:id/blender/scene.blend",async(req,res)=>{
  await restoreScene(await blenderProject(req.params.id));
  res.set("Cache-Control","no-store").download(await blenderFile(req.params.id,"blend"),`${req.params.id}.blend`);
});
app.get("/api/projects/:id/blender/video",async(req,res)=>{
  await restoreFilm(await blenderProject(req.params.id));
  res.set("Cache-Control","no-store").sendFile(await blenderFile(req.params.id,"video"));
});

const publishedMark=z.object({published:z.boolean()});
const setPublishedMark=(project:Awaited<ReturnType<typeof readProject>>,published:boolean)=>({
  ...project,markedPublishedAt:published?project.markedPublishedAt??new Date().toISOString():undefined,
});
app.put("/api/projects/:id/published-mark",mutate(async(req,res)=>{
  const {published}=publishedMark.parse(req.body);
  const project=store.get(req.params.id);
  if(jobs.busy(project.id)||uploads.has(project.id)){
    res.status(409).json({error:"Finish the current job or asset upload before editing."});return;
  }
  const next=setPublishedMark(project,published);
  res.json(next.markedPublishedAt===project.markedPublishedAt?project:await store.save(next));
}));

const edits=z.discriminatedUnion("op",[
  z.object({op:z.literal("rename"),name:projectNameSchema}),
  z.object({op:z.literal("selectAudio"),file:z.string()}),
  z.object({op:z.literal("settings"),config:configSchema}),
  z.object({op:z.literal("research"),research:researchSchema}),
  z.object({op:z.literal("script"),script:scriptSchema,approve:z.boolean().optional()}),
  z.object({op:z.literal("approveScript"),approved:z.boolean()}),
  z.object({op:z.literal("approveAll")}),
  publishedMark.extend({op:z.literal("markPublished")}),
  z.object({op:z.literal("scene"),scene:sceneSchema}),
  z.object({op:z.literal("split"),sceneId:z.string(),frame:z.number().int()}),
  z.object({op:z.literal("duplicate"),sceneId:z.string()}),
  z.object({op:z.literal("move"),sceneId:z.string(),to:z.number().int()}),
  z.object({op:z.literal("rollback"),sceneId:z.string(),version:z.string()}),
  z.object({op:z.literal("estimate"),sceneId:z.string()}),
]);
// Applies saved project settings, rescaling scene timing when the duration or frame rate changes.
function applySettings(project:Project,config:Config):Project{
  const scenes=[...project.scenes];
  if(!project.config.story)delete config.beanVoices;
  else config.researchRequirements="";
  config.story=project.config.story;
  if(config.generationMode!==project.config.generationMode)throw new Error("Generation mode is set at project creation.");
  if(config.durationSeconds!==project.config.durationSeconds){
    config.targetDurationSeconds=config.durationSeconds;
  }else{
    config.targetDurationSeconds??=project.config.targetDurationSeconds??project.config.durationSeconds;
  }
  let resized=scenes;
  if(project.narration&&project.narrationWords?.length){
    if(config.fps!==project.config.fps)resized=scenes.length?syncSpokenCaptions(scenes,project.narrationWords,project.narration.durationSeconds,config.fps):[];
    config.durationSeconds=resized.length?totalFrames(resized)/config.fps:project.narration.durationSeconds;
  }else if(scenes.length&&(config.durationSeconds!==project.config.durationSeconds||config.fps!==project.config.fps)){
    const target=configFrames(config);
    const original=totalFrames(scenes);
    let start=0, prior=0;
    resized=scenes.map((scene,index)=>{
      prior+=scene.durationInFrames;
      const end=Math.max(start+1, Math.min(target-scenes.length+index+1,Math.round(target*prior/original)));
      const result=withDuration(scene,end-start);start=end;return result;
    });
  }
  return {...project,config,scenes:reflow(resized)};
}
// Saving settings during a job stops it and starts it again on the new settings; regenerate starts over from research.
// The version check is optional here: a running job changes the project every second.
app.put("/api/projects/:id/settings",mutate(async(req,res)=>{
  const project=store.get(req.params.id);
  if(uploads.has(project.id)){res.status(409).json({error:"Wait for the asset upload before changing settings."});return;}
  const {config,regenerate}=z.object({config:configSchema,regenerate:z.boolean().default(false)}).parse(req.body);
  res.json(await jobs.restartWith(project.id,current=>applySettings(current,config),regenerate));
}));
app.patch("/api/projects/:id",mutate(async(req,res)=>{
  const project=store.get(req.params.id);
  if(jobs.busy(project.id)||uploads.has(project.id)){res.status(409).json({error:"Finish the current job or asset upload before editing."});return;}
  const edit=edits.parse(req.body);
  const scenes=[...project.scenes];
  let next=project;
  if(edit.op==="rename"){
    next={...project,config:{...project.config,name:edit.name}};
  } else if(edit.op==="selectAudio"){
    const track=recordings(project).find(item=>item.narration.file===edit.file);
    if(!track)throw new Error("Recording not found.");
    next=chooseRecording(project,track);
  } else if(edit.op==="markPublished"){
    next=setPublishedMark(project,edit.published);
  } else if(edit.op==="settings"){
    next=applySettings(project,edit.config);
  } else if(edit.op==="research") next={...project,research:edit.research};
  else if(edit.op==="script") next={...project,script:edit.script,scriptApproved:edit.approve??false,scenes:scenes.map(s=>({...s,approved:false}))};
  else if(edit.op==="approveScript") {
    if(!project.script) throw new Error("Create a script first.");
    next={...project,scriptApproved:edit.approved};
  } else if(edit.op==="approveAll") {
    if(!project.scriptApproved) throw new Error("Approve the script before approving scenes.");
    next={...project,scenes:scenes.map(s=>({...s,approved:true}))};
  } else {
    const index=scenes.findIndex(s=>s.id===(edit.op==="scene"?edit.scene.id:edit.sceneId));
    if(index<0) throw new Error("Scene not found.");
    const scene=scenes[index];
    let designs=project.designs;
    if(edit.op==="scene") {
      if(edit.scene.approved&&!project.scriptApproved) throw new Error("Approve the script before approving scenes.");
      if(edit.scene.modelAssetId&&!project.models[edit.scene.modelAssetId]) throw new Error("The assigned 3D model is missing.");
      scenes[index]={...edit.scene,demo:scene.demo};
    } else if(edit.op==="estimate") scenes[index]={...scene,captions:estimateCaptions(scene.script,scene.durationInFrames)};
    else if(edit.op==="move") {
      if(edit.to<0||edit.to>=scenes.length) throw new Error("Invalid timeline destination.");
      scenes.splice(index,1);scenes.splice(edit.to,0,scene);
    } else if(edit.op==="rollback") {
      const item=project.history[scene.id]?.find(item=>item.version===edit.version);
      if(!item) throw new Error("Version not found.");
      designs={...designs,[scene.id]:item.design};
    } else {
      const id=newId("scene");
      if(edit.op==="duplicate") scenes.splice(index+1,0,{...scene,id,title:`${scene.title} (copy)`.slice(0,100)});
      else scenes.splice(index,1,...splitScene(scene,edit.frame,id));
      if(designs[scene.id]) designs={...designs,[id]:designs[scene.id]};
    }
    next={...project,scenes:reflow(scenes),designs,config:{...project.config,durationSeconds:totalFrames(scenes)/project.config.fps}};
  }
  res.json(await store.save(next));
}));
}
app.use("/api",(_req,res)=>res.status(404).json({error:"Endpoint not found."}));
if(process.argv.includes("--production")){
  app.use(express.static(resolve("dist")));
  app.get("/{*path}",(_req,res)=>res.sendFile(resolve("dist/index.html")));
} else {
  const vite=await createServer({server:{middlewareMode:true,hmr:false,ws:false,fs:{
    deny:[".env",".env.*","*.{crt,pem}","**/.git/**","**/.aws/**","**/.codex/**",projectsRoot+"/**"],
  }},appType:"spa"});
  app.use(vite.middlewares);
}
app.use((error:Error&{status?:number},_req:express.Request,res:express.Response,_next:express.NextFunction)=>{
  const databaseError=error.name.startsWith("Mongo");
  res.status(databaseError?503:error.status??400).json({error:databaseError?"MongoDB operation failed. Retry the operation.":error instanceof z.ZodError
    ?error.issues.map(issue=>`${issue.path.join(".")}: ${issue.message}`).join(" · "):error.message});
});
const port=Number(process.env.PORT??4173);
const server=app.listen(port,"127.0.0.1");
server.once("listening",()=>{
  console.log(`Framecraft Studio · http://localhost:${port}`);
  void startStudio();
  void checkAzure();
});
const reconnect=setInterval(()=>{if(!unlockDatabase&&mongoConfigured())void startStudio();},10000);
reconnect.unref();
server.on("error",error=>{console.error(error);process.exitCode=1;clearInterval(reconnect);});
const shutdown=()=>{
  for(const {publishing} of workspaces)publishing.stop();
  clearInterval(reconnect);
  server.close(()=>void (async()=>{
    await initializing;
    await unlockDatabase?.();
    await closeDatabase();
  })().finally(()=>process.exit(0)));
  server.closeAllConnections();
};
process.once("SIGTERM",shutdown);
process.once("SIGINT",shutdown);
if(existsSync(resolve("dist/index.html"))&&!process.argv.includes("--production")) console.log("Serving Vite source in development mode.");
