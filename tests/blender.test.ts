import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {test} from "node:test";
import {mkdtemp,readFile,readdir,rm,stat,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {promisify} from "node:util";
import {setTimeout as wait} from "node:timers/promises";
import {configSchema,type Project} from "../src/schemas/project";
import {demoProject} from "../src/schemas/demo";

// Server modules read STUDIO_PROJECTS_DIR when they load, so point them at a temporary root before importing.
const directory=await mkdtemp(join(tmpdir(),"framecraft-blender-"));
process.env.STUDIO_PROJECTS_DIR=directory;
const {blenderFingerprint,shotPlan}=await import("../src/server/blender");

const exec=promisify(execFile);

function blenderProject(fps=12,width=180,height=320):Project{
  const project=demoProject();
  const frames=Math.round(fps*2.5);
  const scenes=project.scenes.slice(0,2).map((scene,index)=>({...scene,startFrame:index*frames,durationInFrames:frames,approved:true,
    transition:{type:"cut" as const,durationInFrames:0},captions:[{text:index?"Second shot":"First shot",startFrame:0,endFrame:frames,highlightWords:[]}]}));
  return {...project,scriptApproved:true,scenes,designs:{},
    config:{...project.config,generationMode:"blender",aspectRatio:"9:16",width,height,fps,durationSeconds:2*frames/fps,audioEnabled:false}};
}

test("Blender keeps long source scripts and direction separate in the build inputs",()=>{
  const project=blenderProject();
  const sourceScript="Script line.\n".repeat(1200);
  const instructions="Camera direction.\n".repeat(1200);
  const config=configSchema.parse({...project.config,sourceScript,instructions});
  assert.equal(config.sourceScript,sourceScript);
  assert.equal(config.instructions,instructions);
  assert.notEqual(blenderFingerprint({...project,config}),blenderFingerprint({...project,config:{...config,sourceScript:sourceScript+"End"}}));
});

test("Blender mode is vertical, plans contiguous shots and fingerprints only what the film depends on",()=>{
  const config=configSchema.parse({name:"Ice house",topic:"Yakhchal",generationMode:"blender"});
  assert.equal(config.generationMode,"blender");
  assert.throws(()=>configSchema.parse({...config,aspectRatio:"16:9",width:1920,height:1080}));
  const project=blenderProject();
  const shots=shotPlan(project);
  assert.deepEqual(shots.map(shot=>[shot.startFrame,shot.endFrame]),[[1,30],[31,60]]);
  const base=blenderFingerprint(project);
  const recaptioned={...project,scenes:project.scenes.map(scene=>({...scene,captions:[{...scene.captions[0],text:"Changed"}]}))};
  assert.equal(blenderFingerprint(recaptioned),base,"caption edits keep the Blender build");
  const restaged={...project,scenes:project.scenes.map((scene,index)=>index?scene:{...scene,visualDescription:"A different set"})};
  assert.notEqual(blenderFingerprint(restaged),base,"staging edits ask for a rebuild");
  assert.notEqual(blenderFingerprint({...project,config:{...project.config,fps:24}}),base);
});

// Stands in for the AI provider: builds a minimal packed film that stages the locked lead card.
const fakeScene=`
import bpy, json
from pathlib import Path
job=Path.cwd(); spec=json.loads((job/'job.json').read_text())
bpy.ops.wm.read_factory_settings(use_empty=True)
scene=bpy.context.scene
scene.frame_start=1; scene.frame_end=spec['totalFrames']
scene.render.resolution_x=spec['width']; scene.render.resolution_y=spec['height']; scene.render.fps=spec['fps']
scene.render.engine='BLENDER_EEVEE' if bpy.app.version>=(5,0,0) else 'BLENDER_EEVEE_NEXT'
scene.eevee.taa_render_samples=4
bpy.ops.mesh.primitive_plane_add(size=20)
image=bpy.data.images.load(str(job/'cast/lead/neutral-hang-hang.png')); image.pack()
material=bpy.data.materials.new('lead'); material.use_nodes=True
texture=material.node_tree.nodes.new('ShaderNodeTexImage'); texture.image=image
material.node_tree.links.new(texture.outputs['Color'],material.node_tree.nodes['Principled BSDF'].inputs['Base Color'])
bpy.ops.mesh.primitive_plane_add(size=2,location=(0,0,1),rotation=(1.5708,0,0)); bpy.context.object.data.materials.append(material)
bpy.ops.object.light_add(type='SUN',rotation=(0.6,0.2,0))
camera=bpy.data.objects.new('Camera',bpy.data.cameras.new('Camera')); scene.collection.objects.link(camera); scene.camera=camera
camera.rotation_euler=(1.4,0,0)
for frame,y in ((1,-8),(spec['totalFrames'],-6)):
    camera.location=(0,y,1.4); camera.keyframe_insert('location',frame=frame)
world=bpy.data.worlds.new('World'); world.color=(0.6,0.7,0.9); scene.world=world
bpy.ops.wm.save_as_mainfile(filepath=str(job/'scene.blend'))
`;

test("Blender builds, validates, pauses, resumes, encodes and adds captions",{skip:!process.env.STUDIO_TEST_BLENDER,timeout:900000},async t=>{
  t.after(()=>process.env.STUDIO_TEST_KEEP?console.log("Kept "+directory):rm(directory,{recursive:true,force:true}));
  const {projectsRoot}=await import("../src/server/store");
  assert.equal(projectsRoot,directory,"the test never writes into the studio's projects folder");
  const {Store}=await import("../src/server/store");
  const {Jobs}=await import("../src/server/jobs");
  const {buildBlenderScene,blenderDir,blenderStatus,blenderTools,previewSegment,renderBlenderFrames}=await import("../src/server/blender");
  const store=new Store(true);await store.init();
  const project=await store.save({...blenderProject(),id:"metro"});
  const {blender}=await blenderTools();
  assert.ok(blender,"Blender is installed");

  let attempts=0;
  const logs:string[]=[];
  const built=await buildBlenderScene(project,{provider:"codex",signal:new AbortController().signal,log:line=>logs.push(line),progress:()=>{},
    agent:async({cwd,prompt})=>{
      assert.match(prompt,/QUALITY\.md/);
      // The first attempt forgets the previews, so the studio must feed the failure back.
      await writeFile(join(cwd,"build.py"),fakeScene);
      await exec(blender!,["-b","--python-exit-code","1","-P","build.py"],{cwd});
      if(attempts++===0)return;
      await exec(blender!,["-b","scene.blend","--python-exit-code","1","-P",join(process.cwd(),"blender","preview_cpu.py")],{cwd});
    }});
  assert.equal(attempts,2);
  assert.ok(logs.some(line=>/Missing review previews/.test(line)),"the missing previews were reported for repair");
  const ready=await store.save({...store.get(project.id),blender:built});
  const lead=join(blenderDir(project.id),"cast","lead");
  const manifest=JSON.parse(await readFile(join(lead,"manifest.json"),"utf8"));
  assert.equal(manifest.id,"lead");
  assert.equal((await readdir(lead)).filter(name=>name.endsWith(".png")).length,manifest.poses.length);

  // Pause after a few frames, then resume and keep the saved ones.
  const pause=new AbortController();
  await assert.rejects(renderBlenderFrames(ready,pause.signal,()=>{},({completed})=>{if(completed>=3)pause.abort(new Error("Paused"));}));
  const paused=await blenderStatus(ready);
  assert.ok(paused.completedFrames>=3&&paused.completedFrames<60,`paused with ${paused.completedFrames} frames`);
  assert.ok(paused.averageFrameSeconds!==null);
  const film=await renderBlenderFrames(ready,new AbortController().signal,()=>{},()=>{});
  assert.ok((await stat(film)).size>1000);
  const done=await blenderStatus(ready);
  assert.equal(done.completedFrames,60);
  assert.equal(done.previewSeconds,5);
  assert.ok(done.video);
  assert.ok((await stat(await previewSegment(ready,1))).size>500,"live preview segments encode");

  // The job runner reuses the frames, then composites captions over the film into a final export.
  const jobs=new Jobs(store);
  await jobs.start(project.id,{task:"render",onlyStage:true});
  for(let i=0;i<2400&&jobs.busy(project.id);i++)await wait(100);
  const rendered=store.get(project.id);
  assert.equal(rendered.job?.state,"completed",rendered.job?.error);
  assert.equal(rendered.exports[0]?.label,"Final MP4");
  const output=join(directory,"metro","renders",rendered.exports[0].file);
  const probe=JSON.parse((await exec("ffprobe",["-v","error","-count_frames","-select_streams","v:0","-show_entries","stream=width,height,nb_read_frames","-of","json",output])).stdout).streams[0];
  assert.deepEqual([probe.width,probe.height,Number(probe.nb_read_frames)],[180,320,60]);

  // Editing the storyboard invalidates the build.
  const edited={...rendered,scenes:rendered.scenes.map((scene,index)=>index?scene:{...scene,script:scene.script+" Again."})};
  await assert.rejects(renderBlenderFrames(edited,new AbortController().signal,()=>{},()=>{}),/storyboard changed/);
});
