import {execFile} from "node:child_process";
import {existsSync} from "node:fs";
import {createHash} from "node:crypto";
import {mkdir,mkdtemp,readFile,writeFile,rm} from "node:fs/promises";
import {join,resolve} from "node:path";
import {promisify} from "node:util";
import {z} from "zod";
import {maxDurationSeconds,narrationSchema,spokenWordSchema} from "../schemas/project";

const exec=promisify(execFile);

const inputOptions=["-protocol_whitelist","file","-format_whitelist","mp3,mpeg,mpegts,mov,mp4,m4a,3gp,3g2,mj2,aac"];
const invalidAudio=`Choose an audio-only MP3, MPEG, M4A or AAC recording between 5 and ${maxDurationSeconds} seconds.`;

async function probe(source:string) {
  const {stdout}=await exec("ffprobe",["-v","error",...inputOptions,"-show_entries",
    "format=format_name,duration:stream=codec_name,codec_type:stream_disposition=attached_pic","-of","json",source],
    {timeout:15000}).catch(()=>{throw new Error(invalidAudio);});
  const {format,streams}=JSON.parse(stdout);
  const tracks=streams.filter((s:{disposition?:{attached_pic:number}})=>!s.disposition?.attached_pic);
  const duration=Number(format?.duration);
  if(tracks.length!==1||tracks[0].codec_type!=="audio"||!["mp3","mp2","aac","alac"].includes(tracks[0].codec_name)
    ||!Number.isFinite(duration)||duration<5||duration>maxDurationSeconds) throw new Error(invalidAudio);
  return {duration,mp3:format.format_name==="mp3"&&tracks[0].codec_name==="mp3"};
}

// Probe bytes independently of Finder's file suffix. Keep MP3s lossless and
// normalize other MPEG audio once for the player, aligner and export pipeline.
export async function importNarration(dir:string,bytes:Buffer,name:string) {
  const temp=await mkdtemp(join(dir,"upload-"));
  try {
    const raw=join(temp,"input");
    await writeFile(raw,bytes,{mode:0o600});
    const input=await probe(raw);
    let audio=bytes;
    let duration=input.duration;
    if(!input.mp3) {
      const converted=join(temp,"audio.mp3");
      await exec("ffmpeg",["-nostdin","-v","error",...inputOptions,"-i",raw,"-map","0:a:0","-map_metadata","-1",
        "-t","181","-ac","1","-ar","44100","-c:a","libmp3lame","-b:a","160k",converted],
        {timeout:30000}).catch(()=>{throw new Error("Could not convert this MPEG recording to MP3.");});
      duration=(await probe(converted)).duration;
      audio=await readFile(converted);
    }
    const file=`narration-${createHash("sha256").update(audio).digest("hex").slice(0,24)}.mp3`;
    const narration=await inspectNarration(input.mp3?raw:join(temp,"audio.mp3"),file,name,duration);
    await writeFile(join(dir,file),audio,{mode:0o600,flag:"wx"}).catch(error=>{
      if((error as NodeJS.ErrnoException).code!=="EEXIST") throw error;
    });
    return narration;
  } finally {await rm(temp,{recursive:true,force:true});}
}

async function inspectNarration(source:string,file:string,name:string,duration:number) {
  const {stdout:pcm}=await exec("ffmpeg",["-nostdin","-v","error",...inputOptions,"-i",source,"-map","0:a:0","-ac","1","-ar","8000","-f","s16le","pipe:1"],
    {encoding:"buffer",maxBuffer:4*1024*1024});
  const sampleCount=Math.floor(pcm.length/2);
  const peaks=Array.from({length:160},(_,bin)=>{
    const first=Math.floor(bin*sampleCount/160);
    const last=Math.floor((bin+1)*sampleCount/160);
    let peak=0;
    for(let i=first;i<last;i++) peak=Math.max(peak,Math.abs(pcm.readInt16LE(i*2)));
    return Math.round(peak/32768*1000)/1000;
  });
  return narrationSchema.parse({file,name:name.slice(0,200),durationSeconds:duration,peaks});
}

export async function speechWords(source:string,script:string,language="hinglish") {
  try {
    const localPython=resolve(".speech/venv/bin/python");
    const localModel=resolve(".speech/model");
    const python=process.env.STUDIO_SPEECH_PYTHON??(existsSync(localPython)?localPython:"python3");
    const model=process.env.STUDIO_SPEECH_MODEL??(existsSync(localModel)?localModel:"small");
    const {stdout}=await exec(python,["scripts/speech-timestamps.py",source],
      {timeout:240000,maxBuffer:1024*1024,env:{...process.env,STUDIO_SPEECH_MODEL:model,FRAMECRAFT_SPEECH_LANGUAGE:language==="english"?"en":"hi",FRAMECRAFT_ALIGNMENT_SCRIPT:script.slice(0,1200)}});
    return z.array(spokenWordSchema).min(1).max(2000).parse(JSON.parse(stdout));
  } catch(error) {
    console.error("Local speech alignment failed",error instanceof Error?error.message.slice(0,500):error);
    throw new Error("Could not time the speech. Verify the recording has audible narration and the local speech model is configured.");
  }
}
