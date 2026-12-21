import {alignNarration} from "./narration";
import type {Scene,SpokenWord} from "./project";

const hindi:Record<string,string>={
  अ:"a",आ:"aa",इ:"i",ई:"ee",उ:"u",ऊ:"oo",ए:"e",ऐ:"ai",ओ:"o",औ:"au",
  क:"k",ख:"kh",ग:"g",घ:"gh",ङ:"n",च:"ch",छ:"chh",ज:"j",झ:"jh",ञ:"n",
  ट:"t",ठ:"th",ड:"d",ढ:"dh",ण:"n",त:"t",थ:"th",द:"d",ध:"dh",न:"n",
  प:"p",फ:"f",ब:"b",भ:"bh",म:"m",य:"y",र:"r",ल:"l",व:"v",श:"sh",ष:"sh",स:"s",ह:"h",
  "ा":"a","ि":"i","ी":"i","ु":"u","ू":"u","े":"e","ै":"ai","ो":"o","ौ":"au","ं":"n","ँ":"n","ृ":"r",
};

function phonetics(word:string) {
  const latin=[...word.toLowerCase()].map(char=>hindi[char]??char).join("").replace(/[^a-z0-9]/g,"").replaceAll("w","v");
  const consonants=latin.replace(/[aeiou]/g,"");
  return {latin,consonants};
}

function similar(a:ReturnType<typeof phonetics>,b:ReturnType<typeof phonetics>) {
  if(!a.latin||!b.latin) return false;
  return a.latin===b.latin||Boolean(a.consonants&&a.consonants===b.consonants);
}

export function syncSpokenCaptions(scenes:Scene[],words:SpokenWord[],duration:number,fps:number) {
  const chunks=scenes.flatMap(scene=>scene.captions.map(cue=>({sceneId:scene.id,text:cue.text,tokens:cue.text.split(/\s+/)})));
  const script=chunks.flatMap(cue=>cue.tokens).map(phonetics);
  const spoken=words.map(word=>phonetics(word.text));
  if(!spoken.length||!script.length) throw new Error("Narration alignment requires spoken words and a storyboard.");
  const columns=spoken.length+1;
  const score=new Float32Array((script.length+1)*columns);
  const path=new Uint8Array(score.length);
  const gap=.75;
  for(let i=1;i<=script.length;i++) {score[i*columns]=-i*gap;path[i*columns]=2;}
  for(let j=1;j<columns;j++) {score[j]=-j*gap;path[j]=3;}
  for(let i=1;i<=script.length;i++) for(let j=1;j<columns;j++) {
    const index=i*columns+j;
    const pairing=score[index-columns-1]+(similar(script[i-1],spoken[j-1])?2:-1);
    const dropScript=score[index-columns]-gap;
    const dropSpoken=score[index-1]-gap;
    const best=Math.max(pairing,dropScript,dropSpoken);
    score[index]=best;path[index]=best===pairing?1:best===dropScript?2:3;
  }
  const matched=new Array<SpokenWord|undefined>(script.length);
  let i=script.length,j=spoken.length;
  while(i||j) {
    const move=path[i*columns+j];
    if(move===1) {matched[--i]=words[--j];}
    else if(move===2) i--;
    else j--;
  }
  // Map transcription gaps to adjacent observed speech boundaries. Never
  // distribute the recording duration across words by character or token count.
  let neighbor:SpokenWord|undefined;
  for(let index=matched.length-1;index>=0;index--){
    if(matched[index])neighbor=matched[index];
    else if(neighbor)matched[index]=neighbor;
  }
  const frameCount=Math.ceil(duration*fps);
  if(frameCount<chunks.length)throw new Error("The recording is too short for the storyboard captions.");
  let previousEnd=0,cursor=0;
  const byScene=new Map<string,{text:string;start:number;end:number}[]>();
  const offsets:number[][]=[];
  for(const [index,cue] of chunks.entries()){
    const anchors=matched.slice(cursor,cursor+cue.tokens.length).map(word=>word??words.at(-1)!);
    cursor+=cue.tokens.length;
    const reserve=chunks.length-index-1;
    const start=Math.min(frameCount-reserve-1,Math.max(previousEnd,Math.round(anchors[0].start*fps)));
    const end=Math.max(start+1,Math.min(frameCount-reserve,Math.round(anchors.at(-1)!.end*fps)));
    offsets.push(anchors.map(word=>Math.min(end-start-1,Math.max(0,Math.round(word.start*fps)-start))));
    const items=byScene.get(cue.sceneId)??[];
    items.push({text:cue.text,start:start/fps,end:Math.min(duration,end/fps)});
    byScene.set(cue.sceneId,items);
    previousEnd=end;
  }
  const aligned=alignNarration(scenes,scenes.map(scene=>({sceneId:scene.id,cues:byScene.get(scene.id)})),duration,fps);
  let cueIndex=0;
  return aligned.map(scene=>({...scene,captions:scene.captions.map(cue=>({...cue,wordStarts:offsets[cueIndex++]}))}));
}
