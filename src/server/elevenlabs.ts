import type {ElevenLabsClient} from "@elevenlabs/elevenlabs-js";
import {z} from "zod";
import {defaultVoiceSettings,type Config,type SpokenWord} from "../schemas/project";

export const speechModel="eleven_v4";
function credentials(override?:string){
  const key=process.env.ELEVEN_LAB_API_KEY?.trim()||process.env.ELEVENLABS_API_KEY?.trim();
  const voice=override?.trim()||process.env.VOICE_ID?.trim();
  if(!key||!voice)throw new Error("Set ELEVEN_LAB_API_KEY and VOICE_ID in the server .env and restart Framecraft.");
  return {key,voice};
}

const alignment=z.object({
  characters:z.array(z.string()),
  characterStartTimesSeconds:z.array(z.number().nonnegative()),
  characterEndTimesSeconds:z.array(z.number().nonnegative()),
});
export function timestampWords(value:unknown):SpokenWord[]{
  const parsed=alignment.safeParse(value);
  if(!parsed.success)return [];
  const {characters,characterStartTimesSeconds:starts,characterEndTimesSeconds:ends}=parsed.data;
  if(starts.length!==characters.length||ends.length!==characters.length)return [];
  const words:SpokenWord[]=[];
  let current:SpokenWord|undefined;
  for(const [i,character] of characters.entries()){
    if(ends[i]<starts[i]||i>0&&starts[i]<starts[i-1])return [];
    if(!character.trim()){current=undefined;continue;}
    if(!current){
      current={text:"",start:starts[i],end:ends[i]};
      words.push(current);
    }
    current.text+=character;
    current.end=ends[i];
  }
  return words.filter(word=>word.end>word.start);
}

const failure=z.object({statusCode:z.number(),body:z.object({detail:z.object({status:z.string()})}).optional().catch(undefined)});
async function request<T>(signal:AbortSignal,send:()=>Promise<T>):Promise<T>{
  try{return await send();}
  catch(error){
    signal.throwIfAborted();
    const parsed=failure.safeParse(error);
    if(!parsed.success)throw new Error("ElevenLabs did not return a usable response. Check connectivity and account history before retrying.");
    const {statusCode:code,body}=parsed.data;
    const reason=body?.detail.status==="quota_exceeded"?"Insufficient ElevenLabs credits.":
      code===429?"Rate limit reached. Wait and try again.":
      code===401||code===403?"Check the server key, permissions and voice access.":
      code===404?"Check the configured voice and workspace.":
      code===422||code===400?"Check the approved text, selected voice and model compatibility.":
      "The speech service is unavailable. Try again later.";
    throw new Error(`ElevenLabs (${code}). ${reason}`);
  }
}

// Loaded on first use because the SDK adds over a second to startup. Retries stay
// off since a repeated synthesis request can be billed twice, and redirects are
// refused so the key is never forwarded to another host.
async function connect(apiKey:string):Promise<ElevenLabsClient>{
  const {ElevenLabsClient}=await import("@elevenlabs/elevenlabs-js");
  return new ElevenLabsClient({apiKey,maxRetries:0,fetch:(url,init)=>fetch(url,{...init,redirect:"error"})});
}

export async function synthesize(text:string,language:Config["language"],signal:AbortSignal,progress:(label:string,n:number)=>void,
  voiceSettings:Config["voiceSettings"]=defaultVoiceSettings,override?:string){
  const {key,voice}=credentials(override);
  progress("Checking Eleven v4 availability",.12);
  const client=await connect(key);
  const models=await request(signal,()=>client.models.list({abortSignal:signal,timeoutInSeconds:15}));
  const model=models.find(m=>m.modelId===speechModel&&m.canDoTextToSpeech===true);
  if(!model)throw new Error("Eleven v4 speech synthesis is unavailable for this account. Check model access or upload narration.");
  if(model.maximumTextLengthPerRequest&&text.length>model.maximumTextLengthPerRequest)
    throw new Error("The approved script exceeds this account’s Eleven v4 request limit.");
  progress("Generating the full voiceover with Eleven v4",.3);
  const response=await request(signal,()=>client.textToSpeech.convertWithTimestamps(voice,{
    text,modelId:speechModel,voiceSettings,outputFormat:"mp3_44100_128",...(language==="hinglish"?{}:{languageCode:language==="hindi"?"hi":"en"}),
  },{abortSignal:signal,timeoutInSeconds:180}));
  if(!response.audioBase64)throw new Error("ElevenLabs returned no audio.");
  const original=timestampWords(response.alignment);
  return {audio:Buffer.from(response.audioBase64,"base64"),words:original.length?original:timestampWords(response.normalizedAlignment)};
}
