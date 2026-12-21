import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {existsSync} from "node:fs";
import {mkdtemp,readFile,rm,stat} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {test} from "node:test";
import {demoProject} from "../src/schemas/demo";
import {reflow} from "../src/schemas/timeline";
import {frameStills,renderProject} from "../src/server/render";

const exec=promisify(execFile);
async function inspect(file:string) {
  const {stdout}=await exec("ffprobe",["-v","error","-show_entries",
    "stream=codec_name,codec_type,width,height,avg_frame_rate,nb_frames:format=duration","-of","json",file]);
  return JSON.parse(stdout);
}

test("the bundled demo is a 38-second, silent 1080 × 1920 H.264 MP4",async()=>{
  const {streams,format}=await inspect("public/demo/metro-explainer.mp4");
  assert.equal(streams.length,1);
  const {codec_name,codec_type,width,height,avg_frame_rate,nb_frames}=streams[0];
  assert.deepEqual({codec_name,codec_type,width,height,avg_frame_rate,nb_frames},
    {codec_name:"h264",codec_type:"video",width:1080,height:1920,avg_frame_rate:"30/1",nb_frames:"1140"});
  assert.equal(Number(format.duration),38);
});

test("interrupted exports resume at completed scene boundaries without frame gaps",
  {skip:process.env.STUDIO_TEST_RENDER!=="1",timeout:120000},async(t)=>{
    const dir=await mkdtemp(join(tmpdir(),"framecraft-render-checkpoints-"));
    t.after(()=>rm(dir,{recursive:true,force:true}));
    const directory=join(dir,"checkpoints");
    const project=demoProject();
    project.config={...project.config,width:144,height:256,fps:29};
    project.scenes=reflow(project.scenes.slice(0,3).map((scene,index)=>{
      const durationInFrames=[7,1,13][index];
      return {...scene,durationInFrames,captions:[{text:"Metro",startFrame:0,endFrame:durationInFrames,highlightWords:[]}],
        transition:index===2?{type:"wipe",durationInFrames:4}:{type:"cut",durationInFrames:0}};
    }));
    const interrupted=new AbortController();
    const checkpoint=join(directory,"scene-0.mp4");
    const output=join(dir,"resume.mp4");
    await assert.rejects(renderProject(project,output,{force2d:true,checkpoints:{directory}},interrupted.signal,()=>{
      if(existsSync(checkpoint))interrupted.abort(new Error("Interrupted after first scene"));
    }),/Interrupted after first scene/);
    assert.equal(existsSync(output),false);
    assert.equal(existsSync(join(directory,"scene-1.mp4")),false);
    const before=await stat(checkpoint);

    let reused:number|undefined;
    const resume={directory,resume:true,onResume:(count:number)=>{reused=count;}};
    await renderProject(project,output,{force2d:true,checkpoints:resume},new AbortController().signal,()=>{});
    assert.equal(reused,1);
    const after=await stat(checkpoint);
    assert.equal(after.ino,before.ino);
    assert.equal(after.mtimeMs,before.mtimeMs);
    const {streams}=await inspect(output);
    assert.equal(streams[0].nb_frames,"21");
    assert.equal(streams[0].avg_frame_rate,"29/1");
    const {stdout}=await exec("ffprobe",["-v","error","-select_streams","v:0","-show_frames","-show_entries","frame=pts_time","-of","json",output]);
    const frames: {pts_time:string}[]=JSON.parse(stdout).frames;
    assert.equal(frames.length,21);
    frames.forEach(({pts_time},index)=>assert(Math.abs(Number(pts_time)-index/29)<.000002));

    project.scenes[0].background="#123456";
    const changed=new AbortController();
    await assert.rejects(renderProject(project,output,{force2d:true,checkpoints:{...resume,onResume:count=>{
      reused=count;
      changed.abort(new Error("Changed render inputs"));
    }}},changed.signal,()=>{}),/Changed render inputs/);
    assert.equal(reused,0);
  });

test("2D and 3D previews render independently and deterministically, with H.264 scene export",
  {skip:process.env.STUDIO_TEST_RENDER!=="1",timeout:240000},async()=>{
    const dir=await mkdtemp(join(tmpdir(),"framecraft-render-test-"));
    const project=demoProject();
    await frameStills(project,dir,[106,944,106,944]);
    for(let i=0;i<2;i++){
      const before=await readFile(join(dir,`frame-${i}.png`));
      const after=await readFile(join(dir,`frame-${i+2}.png`));
      assert.deepEqual(before,after);
    }
    const file=join(dir,"scene.mp4");
    await renderProject(project,file,{draft:true,sceneId:"recap"},new AbortController().signal,()=>{});
    const {streams,format}=await inspect(file);
    assert.equal(streams.length,1);
    assert.equal(streams[0].codec_name,"h264");
    assert.equal(streams[0].nb_frames,"150");
    assert.equal(Number(format.duration),5);
  });

test("an imported self-contained glTF model renders in the hybrid composition",
  {skip:process.env.STUDIO_TEST_RENDER!=="1",timeout:120000},async()=>{
    const {inspectModel}=await import("../src/server/model-asset");
    const positions=[-1,-1,0,1,-1,0,0,1,0];
    const binary=Buffer.alloc(positions.length*4);
    positions.forEach((number,index)=>binary.writeFloatLE(number,index*4));
    const asset=inspectModel("triangle.gltf",Buffer.from(JSON.stringify({
      asset:{version:"2.0"},scene:0,scenes:[{nodes:[0]}],nodes:[{mesh:0}],meshes:[{primitives:[{attributes:{POSITION:0},material:0}]}],
      materials:[{doubleSided:true,pbrMetallicRoughness:{baseColorFactor:[.8,.3,.1,1],metallicFactor:0}}],
      accessors:[{bufferView:0,componentType:5126,count:3,type:"VEC3",min:[-1,-1,0],max:[1,1,0]}],
      bufferViews:[{buffer:0,byteLength:binary.length,target:34962}],
      buffers:[{uri:`data:application/octet-stream;base64,${binary.toString("base64")}`,byteLength:binary.length}],
    })));
    const project=demoProject();
    const scene=project.scenes.find(item=>item.id==="alignment")!;
    scene.modelAssetId=asset.id;
    project.models[asset.id]=asset;
    const dir=await mkdtemp(join(tmpdir(),"framecraft-model-test-"));
    await frameStills(project,dir,[880]);
    const imported=await readFile(join(dir,"frame-0.png"));
    delete scene.modelAssetId;
    await frameStills(project,dir,[880]);
    assert.notDeepEqual(imported,await readFile(join(dir,"frame-0.png")));
  });
