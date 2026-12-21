import type {Config,Script} from "./project";

type Voice=NonNullable<Config["beanVoices"]>["speakers"][number];
const key=(name:string)=>name.normalize("NFKC").trim().toLowerCase().replace(/\s+/gu," ");
export const speakerKey=(name?:string)=>key(name??"")||"default";
const tokens=(name:string)=>key(name).match(/[\p{L}\p{M}\p{N}]+/gu)??[];
function containsPhrase(name:string,phrase:string){
  const words=tokens(name),match=tokens(phrase);
  return match.length>0&&words.some((_,i)=>match.every((word,j)=>words[i+j]===word));
}

// Reserve across the entire script before the first unmatched speaker takes a slot.
export function assignVoices(script:Script,library:Voice[]){
  const cast=new Map<string,{speaker:string;override?:string;voice?:Voice}>();
  for(const line of script.sections){
    const id=speakerKey(line.speaker);
    const actor=cast.get(id)??{speaker:line.speaker?.trim()||"Default"};
    if(line.voiceOverride)actor.override=line.voiceOverride;
    cast.set(id,actor);
  }
  const used=new Set<Voice>();
  for(const actor of cast.values()){
    actor.voice=library.find(v=>v.name===actor.override);
    if(actor.voice)used.add(actor.voice);
  }
  const reserve=(matches:(speaker:string,name:string)=>boolean)=>{
    for(const actor of cast.values()){
      if(actor.voice||!actor.speaker)continue;
      const voice=library.find(v=>!used.has(v)&&matches(actor.speaker,v.name));
      if(voice){actor.voice=voice;used.add(voice);}
    }
  };
  reserve((speaker,name)=>key(speaker)===key(name));
  reserve((speaker,name)=>containsPhrase(speaker,name)||containsPhrase(name,speaker));
  reserve(()=>true);
  return script.sections.map(line=>cast.get(speakerKey(line.speaker))!);
}
