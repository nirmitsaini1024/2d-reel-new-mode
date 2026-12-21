import {assignVoices} from "../schemas/bean-voices";
import {createHash} from "node:crypto";
import {rm} from "node:fs/promises";
import {join} from "node:path";
import {maxDurationSeconds,type Project,type Recording,type Script} from "../schemas/project";
import {temporaryWorkspace,uploadBlob} from "./blob";
import {importNarration,speechWords} from "./narration-asset";
import {synthesize} from "./elevenlabs";

export const voiceText=(script:Script)=>script.sections.map(section=>section.text.trim()).join("\n\n");
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {readFile,writeFile} from "node:fs/promises";
const exec=promisify(execFile);
const digest=(value:string|Buffer)=>createHash("sha256").update(value).digest("hex");
export function voicePlan(project:Project,script:Script){
  const voices=project.config.story?project.config.beanVoices:undefined;
  const fallback=voices?.defaultId||undefined;
  if(!voices?.speakers.length)return [{text:voiceText(script),voice:fallback,speaker:"Default"}];
  return assignVoices(script,voices.speakers).map(({speaker,voice},index)=>({
    speaker,voice:voice?.voiceId||fallback,text:script.sections[index].text.trim(),
  }));
}
export function scriptHash(script:Script,project?:Project){
  if(project?.config.story){
    const voices=project.config.beanVoices;
    if(voices?.defaultId||voices?.speakers.length)
      return digest(JSON.stringify([voicePlan(project,script),project.config.language,project.config.voiceSettings]));
  }
  return digest(voiceText(script));
}

// Bound the in-process retry cache and isolate clips by project.
export type Delivery={speed:number;stability:number;style:number};
const clips=new Map<string,Awaited<ReturnType<typeof synthesize>>>();
export async function dialogue(project:Project,dir:string,signal:AbortSignal,progress:(label:string,n:number)=>void,upload=uploadBlob,directions?:Delivery[]){
  const plan=voicePlan(project,project.script!);
  const {language}=project.config;
  const words:Recording["words"]=[];
  const parts:Buffer[]=[];
  const rate=44100*2;
  let size=0,aligned=true;
  const pcm=["-ar","44100","-ac","1","-f","s16le"];
  const run=(args:string[])=>exec("ffmpeg",["-v","error","-y",...args],{cwd:dir,signal,timeout:30000});
  for(const [i,line] of plan.entries()){
    signal.throwIfAborted();
    const label=`${line.speaker} · ${i+1}/${plan.length}`;
    progress(label,.6*i/plan.length);
    const voiceSettings={...project.config.voiceSettings,...directions?.[i]};
    const key=digest(JSON.stringify([project.id,line,language,voiceSettings,line.voice||process.env.VOICE_ID]));
    let clip=clips.get(key);
    if(!clip){
      clip=await synthesize(line.text,language,signal,()=>{},voiceSettings,line.voice);
      if(clips.size>=64)clips.delete(clips.keys().next().value!);
      clips.set(key,clip);
    }
    await writeFile(join(dir,"line.mp3"),clip.audio);
    await run(["-i","line.mp3",...pcm,"line.raw"]);
    const part=await readFile(join(dir,"line.raw"));
    if(!clip.words.length||clip.words.at(-1)!.end>part.length/rate+.05)aligned=false;
    for(const word of clip.words)words.push({...word,start:size/rate+word.start,end:size/rate+word.end});
    parts.push(part);
    size+=part.length;
    if(size>maxDurationSeconds*rate)throw new Error(`Dialogue exceeds ${maxDurationSeconds} seconds. Shorten the script.`);
  }
  async function encode(speaker?:string){
    const bytes=Buffer.concat(parts.map((part,i)=>!speaker||plan[i].speaker===speaker?part:Buffer.alloc(part.length)));
    await writeFile(join(dir,"mix.raw"),bytes);
    await run([...pcm,"-i","mix.raw","-b:a","128k","mix.mp3"]);
    return readFile(join(dir,"mix.mp3"));
  }
  const audio=await encode();
  const stems:NonNullable<Recording["stems"]>=[];
  for(const speaker of new Set(plan.map(p=>p.speaker))){
    const bytes=await encode(speaker);
    const blob=await upload({container:"audio",path:`${project.id}/speaker-${digest(bytes)}.mp3`},bytes,"audio/mpeg");
    stems.push({speaker,blob});
  }
  return {audio,words:aligned?words:[],stems};
}


export async function generateRecording(project:Project,signal:AbortSignal,progress:(label:string,n:number)=>void,directions?:Delivery[]):Promise<Recording>{
  if(!project.scriptApproved||!project.script)throw new Error("Approve the script before generating a voiceover.");
  const text=voiceText(project.script);

  signal.throwIfAborted();
  const dir=await temporaryWorkspace();
  try{
    const plan=voicePlan(project,project.script);
    const {audio,words,stems}=plan.length>1?await dialogue(project,dir,signal,progress,uploadBlob,directions):
      {...await synthesize(text,project.config.language,signal,progress,{...project.config.voiceSettings,...directions?.[0]},plan[0].voice),stems:undefined};
    signal.throwIfAborted();
    progress("Checking audio and word timestamps",.68);
    const narration=await importNarration(dir,audio,`Eleven v4 · ${new Date().toISOString().slice(0,19).replace("T"," ")} UTC`);
    const source=join(dir,narration.file);
    const usable=words.length&&words.at(-1)!.end<=narration.durationSeconds+.25;
    if(!usable)progress("Aligning speech locally",.75);
    const timestamps=usable?words:await speechWords(source,text,project.config.language);
    signal.throwIfAborted();
    progress("Saving narration and syncing the timeline",.88);
    const blob=await uploadBlob({container:"audio",path:`${project.id}/${narration.file}`},source,"audio/mpeg");
    return {source:"elevenlabs",narration:{...narration,blob},words:timestamps,stems,scriptHash:scriptHash(project.script,project)};
  }finally{await rm(dir,{recursive:true,force:true});}
}
