import assert from "node:assert/strict";
import {readFile,mkdtemp,writeFile,mkdir} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {test} from "node:test";
import {z} from "zod";
import {configFrames,configSchema,designSchema,draftResolution,projectSchema,researchSchema,sceneSchema,scriptSchema,storyboardSchema,totalFrames} from "../src/schemas/project";
import {demoProject} from "../src/schemas/demo";
import {estimateCaptions,reflow,splitScene,withDuration} from "../src/schemas/timeline";
import {parseEvent,structuredSchema} from "../src/server/codex";
import {compileSceneSource,validateDesign} from "../src/server/generated";

const demo=demoProject();

test("project defaults match the vertical silent export, with validated resolutions",()=>{
  const config=configSchema.parse({name:"Demo",topic:"Topic"});
  assert.deepEqual([config.width,config.height,config.fps,config.durationSeconds],[1080,1920,30,45]);
  assert.equal(config.audioEnabled,false);
  assert.equal(config.captionsEnabled,true);
  assert.equal(configFrames(config),1350);
  assert.equal(configSchema.safeParse({...config,width:1000}).success,false);
  assert.equal(configSchema.safeParse({...config,audioEnabled:true}).success,true);
  assert.deepEqual(draftResolution({width:1080,height:1350,aspectRatio:"4:5"}),{width:544,height:680});
});

test("scripts support Hindi and Hinglish and facts cite a listed research source",()=>{
  assert.ok(scriptSchema.safeParse(demo.script).success);
  assert.ok(scriptSchema.safeParse({...demo.script,sections:[{role:"hook",text:"मेट्रो कहाँ है?"},{role:"closing",text:"यहाँ है।"}]}).success);
  assert.equal(scriptSchema.safeParse({...demo.script,sections:[{role:"hook",text:"मेट्रो"}]}).success,false);
  assert.ok(researchSchema.safeParse(demo.research).success);
  assert.equal(researchSchema.safeParse({...demo.research,sources:demo.research!.sources.slice(1)}).success,false);
});

test("storyboard validates timing, transition boundaries and unique IDs",()=>{
  assert.equal(totalFrames(demo.scenes),1140);
  assert.ok(storyboardSchema.safeParse(demo.scenes).success);
  const first=demo.scenes[0];
  assert.equal(sceneSchema.safeParse({...first,transition:{type:"fade",durationInFrames:0}}).success,false);
  assert.equal(sceneSchema.safeParse({...first,transition:{type:"cut",durationInFrames:1}}).success,false);
  assert.equal(sceneSchema.safeParse({...first,captions:[{...first.captions[0],endFrame:first.durationInFrames+1}]}).success,false);
  assert.equal(storyboardSchema.safeParse([first,first]).success,false);
});

test("caption estimation and duration edits preserve scene-relative ranges",()=>{
  const cues=estimateCaptions("Metro yahan kaise ruki? Odometer aur beacons distance batate hain.",107);
  assert.equal(cues[0].startFrame,0);
  assert.equal(cues.at(-1)?.endFrame,107);
  assert.ok(cues.slice(1).every((cue,index)=>cue.startFrame===cues[index].endFrame));
  const shorter=sceneSchema.parse(withDuration(demo.scenes[0],90));
  assert.equal(shorter.captions.at(-1)?.endFrame,90);
  const overlapping=[shorter.captions[0],{...shorter.captions[1],startFrame:0}];
  assert.equal(sceneSchema.safeParse({...shorter,captions:overlapping}).success,false);
});

test("timeline reorders and splits without shifting scene-relative caption ranges",()=>{
  const flipped=reflow([...demo.scenes].reverse());
  assert.equal(flipped[0].id,"recap");
  assert.equal(flipped[0].startFrame,0);
  assert.equal(flipped[1].startFrame,150);
  assert.deepEqual(flipped[0].captions,demo.scenes.at(-1)?.captions);
  const [left,right]=splitScene(demo.scenes[0],97,"split");
  const result=reflow([left,right,...demo.scenes.slice(1)]);
  assert.equal(result[1].startFrame,97);
  assert.equal(result[1].captions[0].startFrame,0);
  assert.equal(totalFrames(result),1140);
});

test("Codex only accepts well-formed stream events and compatible schema keywords",()=>{
  assert.equal(parseEvent("connecting..."),undefined);
  assert.equal(parseEvent("null"),undefined);
  assert.equal(parseEvent('{"type":"turn.started"}')?.type,"turn.started");
  assert.equal(JSON.stringify(structuredSchema(researchSchema)).includes('"format":"uri"'),false);
  const schema=structuredSchema(z.object({point:z.tuple([z.number(),z.number()])}));
  assert.ok(JSON.stringify(schema).includes('"minItems":2'));
});

test("scene compilation emits only studio-controlled code for validated 2D and hybrid designs",()=>{
  const label={kind:"text",x:200,y:200,fill:"#ffffff",stroke:null,strokeWidth:0,motion:"static",
    start:0,end:1,dx:0,dy:0,width:0,height:80,radius:0,path:"",content:"Example"};
  const shape={...label,kind:"rect",width:100,height:100,content:""};
  const input=designSchema.parse({shapes:[shape,label],meshes:[]});
  assert.match(compileSceneSource(validateDesign(input,"2d")).source,/export default function GeneratedScene/);
  assert.throws(()=>validateDesign(input,"hybrid"),/geometry/);
  const cube=designSchema.parse({...input,meshes:[{kind:"box",color:"#ffffff",position:[0,0,0],size:[2,2,2],rotation:[0,0,0],travel:[1,0,0]}]});
  assert.ok(compileSceneSource(validateDesign(cube,"hybrid")).source.includes('"kind": "box"'));
  assert.throws(()=>compileSceneSource({shapes:[{...shape,path:"<script>"}],meshes:[]}));
});

test("interrupted jobs recover with completed artifacts and can be retried",async()=>{
  const root=await mkdtemp(join(tmpdir(),"framecraft-test-"));
  process.env.STUDIO_PROJECTS_DIR=root;
  const {Store}=await import("../src/server/store");
  const project=projectSchema.parse({...demo,id:"recovery",job:{task:"scenes",state:"running",label:"Generating scenes",progress:.4,logs:["Completed research"]}});
  const dir=join(root,project.id);
  await mkdir(dir);
  await writeFile(join(dir,"project.json"),JSON.stringify(project));
  const store=new Store(true);
  await store.init();
  const recovered=store.get(project.id);
  assert.equal(recovered.job?.state,"failed");
  assert.match(recovered.job?.error??"",/Retry/);
  assert.deepEqual(recovered.research,project.research);
  assert.equal(JSON.parse(await readFile(join(dir,"project.json"),"utf8")).job.state,"failed");
  const {Jobs}=await import("../src/server/jobs");
  const jobs=new Jobs(store);
  await jobs.start(project.id,{task:"scenes"});
  while(jobs.busy(project.id)) await new Promise(resolve=>setImmediate(resolve));
  assert.equal(store.get(project.id).job?.state,"completed");
});

test("local glTF asset import accepts self-contained buffers and rejects external URLs",async()=>{
  const {inspectModel}=await import("../src/server/model-asset");
  const model={asset:{version:"2.0"},scenes:[{}],buffers:[{uri:"data:application/octet-stream;base64,AAAA",byteLength:3}]};
  assert.equal(inspectModel("sample.gltf",Buffer.from(JSON.stringify(model))).mime,"model/gltf+json");
  assert.throws(()=>inspectModel("external.gltf",Buffer.from(JSON.stringify({...model,
    buffers:[{uri:"https://example.invalid/model.bin",byteLength:34}]}))),/Embed textures and buffers/);
});

test("mesh size validation matches the parameters used by each Three.js geometry",()=>{
  const mesh={color:"#ffffff",position:[0,0,0],rotation:[0,0,0],travel:[0,0,0]};
  const validate=(kind:string,size:number[])=>designSchema.safeParse({shapes:[],meshes:[{...mesh,kind,size}]});
  assert.ok(validate("sphere",[1,0,0]).success);
  assert.ok(validate("torus",[1,.1,0]).success);
  assert.ok(validate("cone",[1,2,0]).success);
  assert.ok(validate("cylinder",[0,1,3]).success);
  assert.equal(validate("cylinder",[0,0,3]).success,false);
  const bad=validate("box",[1,0,1]);
  assert.equal(bad.success,false);
  if(!bad.success) assert.deepEqual(bad.error.issues[0].path,["meshes",0,"size",1]);
  assert.equal(validate("box",[1,-1,1]).success,false);
});

test("narration timing moves scene cuts and preserves pauses between caption cues",async()=>{
  const {alignNarration}=await import("../src/schemas/narration");
  const [first,last]=demo.scenes;
  const timing=[
    {sceneId:first.id,cues:[{text:"First phrase",start:.1,end:1.5},{text:"Second phrase",start:2,end:3}]},
    {sceneId:last.id,cues:[{text:"Last phrase",start:3.4,end:6.18}]},
  ];
  const result=alignNarration([first,last],timing,6.21,30);
  assert.equal(result[1].startFrame,102);
  assert.equal(totalFrames(result),187);
  assert.deepEqual(result[0].captions.map(c=>[c.startFrame,c.endFrame]),[[3,45],[60,90]]);
  assert.equal(result[1].captions[0].startFrame,0);
  assert.throws(()=>alignNarration([last,first],timing,6.21,30),/storyboard order/);
});

test("script pacing budgets the full video runtime",async()=>{
  const {scriptBudget,scriptPacing}=await import("../src/schemas/script-timing");
  const pace=scriptPacing(demo.script!,38);
  assert.equal(pace.sections[0].start,0);
  assert.equal(pace.sections.at(-1)?.end,38);
  assert.equal(scriptBudget(20).target,45);
  assert.deepEqual(scriptBudget(45),{target:135,min:128,max:142});
  assert.deepEqual(scriptBudget(60),{target:180,min:171,max:189});
});

test("spoken caption sync keeps approved Hinglish words and preserves scene order",async()=>{
  const {syncSpokenCaptions}=await import("../src/schemas/spoken-alignment");
  const scenes=demo.scenes.slice(0,2).map((scene,index)=>({...scene,captions:[{
    startFrame:0,endFrame:60,text:index?"Yeh window hai.":"Metro ka stop.",highlightWords:[],
  }]}));
  const words=[{text:"मेट्रो",start:.2,end:.7},{text:"का",start:.7,end:.9},{text:"stop",start:.9,end:1.5},
    {text:"ये",start:3,end:3.4},{text:"window",start:3.4,end:4},{text:"है",start:4,end:4.8}];
  const result=syncSpokenCaptions(scenes,words,5.1,30);
  assert.equal(result[0].captions[0].text,"Metro ka stop.");
  assert.equal(result[1].startFrame,90);
  assert.equal(totalFrames(result),153);
});

test("illustration validation rejects zero-size, flat background and offscreen placeholders",()=>{
  const base={kind:"rect",x:0,y:0,width:0,height:0,radius:0,dx:0,dy:0,content:"",path:"",
    fill:"#00ff00",stroke:null,strokeWidth:0,motion:"static",start:0,end:1};
  const design=(properties:Partial<typeof base>)=>designSchema.parse({shapes:[{...base,...properties}],meshes:[]});
  for(const shape of [{},{width:1080,height:1920},{x:1600,width:170,height:200}]) {
    assert.throws(()=>validateDesign(design(shape),"2d","#eaf5fa"),/foreground/);
  }
  assert.doesNotThrow(()=>validateDesign(design({x:300,y:400,width:170,height:200}),"2d","#eaf5fa"));
});

test("export downloads show only the newest narrated final and hide silent exports for narrated projects",async()=>{
  const {visibleExports}=await import("../src/schemas/exports");
  const exports=[
    {file:"new-silent.mp4",label:"Final MP4",hasAudio:false,date:"2026-12-17"},
    {file:"latest-voice.mp4",label:"Final MP4",hasAudio:true,date:"2026-12-16"},
    {file:"older-voice.mp4",label:"Final MP4",hasAudio:true,date:"2026-12-15"},
    {file:"draft.mp4",label:"Draft MP4",hasAudio:true,date:"2026-12-14"},
  ];
  const {config}=demoProject();
  const narration={file:"narration-123456789012345678901234.mp3",name:"Voice",durationSeconds:38,peaks:Array(160).fill(0)};
  assert.deepEqual(visibleExports({config:{...config,audioEnabled:true},narration,exports}).map(item=>item.file),["latest-voice.mp4","draft.mp4"]);
  assert.deepEqual(visibleExports({config,exports}).map(item=>item.file),["new-silent.mp4","draft.mp4"]);
});
