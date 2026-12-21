import assert from "node:assert/strict";
import {test,type TestContext} from "node:test";
import {configSchema} from "../src/schemas/project";
import {synthesize} from "../src/server/elevenlabs";

const models=[{model_id:"eleven_v4",name:"Eleven v4",can_do_text_to_speech:true,maximum_text_length_per_request:40}];
const alignment={characters:[..."Hi yo"],character_start_times_seconds:[0,.1,.2,.3,.4],character_end_times_seconds:[.1,.2,.3,.4,.5]};
// Every request is mocked. These tests never contact ElevenLabs or spend credits.
function mockApi(t:TestContext,speech:()=>Response) {
  const previous={key:process.env.ELEVEN_LAB_API_KEY,voice:process.env.VOICE_ID};
  Object.assign(process.env,{ELEVEN_LAB_API_KEY:"test-key",VOICE_ID:"test-voice"});
  t.after(()=>{
    for(const [name,value] of [["ELEVEN_LAB_API_KEY",previous.key],["VOICE_ID",previous.voice]] as const) {
      if(value===undefined)delete process.env[name];else process.env[name]=value;
    }
  });
  const calls:{url:string;init:RequestInit}[]=[];
  t.mock.method(globalThis,"fetch",async(url:unknown,init:RequestInit={})=>{
    calls.push({url:String(url),init});
    return String(url).includes("/models")?Response.json(models):speech();
  });
  return calls;
}
const run=(text="Hi yo",language:"hinglish"|"hindi"="hinglish",signal=new AbortController().signal)=>synthesize(text,language,signal,()=>{});

test("the ElevenLabs SDK sends one v4 request and returns word timestamps",async t=>{
  const calls=mockApi(t,()=>Response.json({audio_base64:Buffer.from("mp3").toString("base64"),alignment,normalized_alignment:null}));
  const {audio,words}=await run("Hi yo","hindi");
  assert.equal(audio.toString(),"mp3");
  assert.deepEqual(words,[{text:"Hi",start:0,end:.2},{text:"yo",start:.3,end:.5}]);
  assert.equal(calls.length,2);
  assert.match(calls[1].url,/api\.elevenlabs\.io\/v1\/text-to-speech\/test-voice\/with-timestamps\?output_format=mp3_44100_128/);
  assert.deepEqual(JSON.parse(String(calls[1].init.body)),{text:"Hi yo",model_id:"eleven_v4",language_code:"hi",
    voice_settings:{stability:.5,similarity_boost:.75,clone_strength:0}});
  assert.equal(new Headers(calls[1].init.headers).get("xi-api-key"),"test-key");
  assert.ok(calls.every(call=>call.init.redirect==="error"));
});

test("existing projects get v4 defaults and per-project overrides preserve Hinglish text and auto language",async t=>{
  const calls=mockApi(t,()=>Response.json({audio_base64:"bXAz"}));
  const legacy=configSchema.parse({name:"Dam",topic:"Hydropower"});
  assert.deepEqual(legacy.voiceSettings,{stability:.5,similarityBoost:.75,cloneStrength:0});
  const voiceSettings={stability:.65,similarityBoost:.8,cloneStrength:.1};
  const config=configSchema.parse({...legacy,voiceSettings});
  const text="Agar ye dam toot gaya toh?";
  await synthesize(text,config.language,new AbortController().signal,()=>{},config.voiceSettings);
  assert.deepEqual(JSON.parse(String(calls[1].init.body)),{text,model_id:"eleven_v4",
    voice_settings:{stability:.65,similarity_boost:.8,clone_strength:.1}});
  for(const value of [-.01,1.01])assert.throws(()=>configSchema.parse({...legacy,voiceSettings:{...voiceSettings,stability:value}}));
});

test("missing timestamps still return the paid audio",async t=>{
  const calls=mockApi(t,()=>Response.json({audio_base64:"bXAz"}));
  assert.deepEqual((await run()).words,[]);
  assert.equal(JSON.parse(String(calls[1].init.body)).language_code,undefined);
});

test("speech failures are explained and never retried",async t=>{
  let response=()=>new Response("down",{status:503});
  const calls=mockApi(t,()=>response());
  await assert.rejects(run(),/ElevenLabs \(503\)\. The speech service is unavailable/);
  assert.equal(calls.length,2);
  response=()=>Response.json({detail:{status:"quota_exceeded"}},{status:401});
  await assert.rejects(run(),/Insufficient ElevenLabs credits/);
  response=()=>Response.json({detail:"denied"},{status:401});
  await assert.rejects(run(),/Check the server key/);
  calls.length=0;
  await assert.rejects(run("x".repeat(41)),/exceeds this account/);
  assert.equal(calls.length,1);
  await assert.rejects(run("Hi","hinglish",AbortSignal.abort(new Error("Cancelled by user."))),/Cancelled by user/);
});

import {execFileSync} from "node:child_process";
import {rm} from "node:fs/promises";
import {demoProject} from "../src/schemas/demo";
import {temporaryWorkspace} from "../src/server/blob";
import {dialogue,voicePlan,scriptHash} from "../src/server/voiceover";

test("Story overrides, individual tracks, timing and Main isolation",async t=>{
  const project=demoProject();
  project.profileId="main";
  project.config.story={description:"Test",episode:1,total:2,previous:[],durations:[]};
  const script=project.script!;
  script.sections=["Bean","Mom","Friend"].map(speaker=>({speaker,role:"explanation",text:"Hi yo"}));
  project.config.beanVoices={defaultId:"bean-id",speakers:[
    {name:"Bean",voiceId:""},{name:"Mom",voiceId:"mom-id"},{name:"Friend",voiceId:"friend-id"}]};
  const main={...project,config:{...project.config,story:undefined}};
  assert.equal(voicePlan(main,script)[0].voice,undefined);
  assert.equal(voicePlan(main,script).length,1);
  assert.equal(scriptHash(script,main),scriptHash(script));
  const hash=scriptHash(script,project);
  const audio=execFileSync("ffmpeg",["-v","error","-f","lavfi","-i","sine=duration=2","-f","mp3","pipe:1"]);
  const calls=mockApi(t,()=>Response.json({audio_base64:audio.toString("base64"),alignment}));
  const dir=await temporaryWorkspace();
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const generate=()=>dialogue(project,dir,new AbortController().signal,()=>{},async(location,bytes)=>{
    assert.ok(Buffer.isBuffer(bytes)&&bytes.length>1000);
    return {...location,size:bytes.length,sha256:"a".repeat(64)};
  });
  const mix=await generate();
  assert.deepEqual(mix.stems.map(s=>s.speaker),["Bean","Mom","Friend"]);
  assert.equal(new Set(mix.stems.map(s=>s.blob.path)).size,3);
  assert.ok(Math.abs(mix.words[4].start-4)<.2);
  assert.deepEqual(calls.filter(c=>c.url.includes("text-to-speech")).map(c=>c.url.split("/").at(-2)),["bean-id","mom-id","friend-id"]);
  project.config.beanVoices.defaultId="";
  assert.notEqual(scriptHash(script,project),hash);
  await generate();
  assert.equal(calls.length,8);
  assert.match(calls.at(-1)!.url,/test-voice/);
});

test("Story reserves matching voices before allocating the ordered library",()=>{
  const project=demoProject();
  project.profileId="main";
  project.config.story={description:"Test",episode:1,total:2,previous:[],durations:[]};
  project.config.beanVoices={defaultId:"fallback",speakers:["Generic male","Generic female","Child","Fox","Lion"]
    .map((name,i)=>({name,voiceId:String(i+1)}))};
  const script=project.script!;
  function plan(names:string[],override?:string){
    script.sections=names.map((speaker,i)=>({role:"explanation",speaker,text:"Hi",voiceOverride:i===0?override:undefined}));
    return voicePlan(project,script).map(line=>line.voice);
  }
  assert.deepEqual(plan(["A","B","C"]),["1","2","3"]);
  assert.deepEqual(plan(["A","B","Mr. Fox"]),["1","2","4"]);
  assert.deepEqual(plan(["A","Clever Fox","Lion","clever fox"]),["1","4","5","4"]);
  assert.deepEqual(plan(["A","B","Generic male"]),["2","3","1"]);
  assert.deepEqual(plan(["Foxglove","Fox","Foxy"]),["1","4","2"]);
  assert.deepEqual(plan(["Mr Fox","Fox","A"]),["1","4","2"]);
  assert.deepEqual(plan(["A","B","A"],"Generic female"),["2","1","2"]);
  assert.deepEqual(plan(["A","B","C","D","E","F"]),["1","2","3","4","5","fallback"]);
});
