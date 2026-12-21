import type {Script} from "./project";

export const countWords=(value:string)=>value.trim().split(/\s+/).filter(Boolean).length;
export const durationPresets=[40,45,50,60] as const;

export function scriptBudget(durationSeconds:number) {
  if(durationPresets.some(preset=>preset===durationSeconds)) {
    // Recent Eleven v4 narration reads about 180 words per minute.
    const target=durationSeconds*3;
    const tolerance=Math.round(target*.05);
    return {target,min:target-tolerance,max:target+tolerance};
  }
  return {target:Math.max(3,Math.round(durationSeconds*2.25)),
    min:Math.max(2,Math.floor(durationSeconds*1.85)),max:Math.ceil(durationSeconds*2.65)};
}

export function scriptPacing(script:Script,durationSeconds:number) {
  const counts=script.sections.map(section=>countWords(section.text));
  const words=counts.reduce((sum,count)=>sum+count,0);
  let read=0;
  return {words,wordsPerMinute:Math.round(words*60/durationSeconds),sections:counts.map(count=>{
    const start=durationSeconds*read/Math.max(1,words);
    read+=count;
    return {start,end:durationSeconds*read/Math.max(1,words)};
  })};
}
