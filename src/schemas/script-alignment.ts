// Storyboard providers often retype the approved narration while splitting it into scenes: curly quotes become
// straight ones, "…" becomes "...", dashes change. The words still matter, the typography does not, so scenes are
// rebuilt from the exact approved text at the provider's scene boundaries whenever the words agree.
const wordKey=(token:string)=>token.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu,"");

/**
 * Splits `approved` into one slice per candidate scene, at the same word boundaries the candidates use.
 * Returns undefined when the candidates add, drop or change words.
 */
export function alignSceneScripts(approved:string,candidates:string[]):string[]|undefined {
  const tokens=approved.trim().split(/\s+/).filter(Boolean);
  // Each approved token covers a range of the letters-and-digits stream; punctuation-only tokens cover nothing.
  const ends:number[]=[];
  let stream="";
  for(const token of tokens){stream+=wordKey(token);ends.push(stream.length);}
  const pieces=candidates.map(text=>text.trim().split(/\s+/).map(wordKey).join(""));
  if(pieces.join("")!==stream||pieces.some(piece=>!piece))return undefined;
  const slices:string[]=[];
  let start=0,position=0;
  for(const [index,piece] of pieces.entries()){
    position+=piece.length;
    // The boundary must fall between approved words; trailing punctuation-only tokens join this scene.
    let end=ends.findIndex(value=>value===position);
    if(end<0)return undefined;
    if(index===pieces.length-1)end=tokens.length-1;
    else while(end+1<tokens.length&&ends[end+1]===position)end++;
    slices.push(tokens.slice(start,end+1).join(" "));
    start=end+1;
  }
  return slices.every(Boolean)?slices:undefined;
}

/** Describes where the candidate scenes first differ from the approved words, for the job log. */
export function scriptDifference(approved:string,candidates:string[]):string {
  const words=(text:string)=>text.trim().split(/\s+/).filter(token=>wordKey(token));
  const expected=words(approved);
  const actual=candidates.flatMap(words);
  let index=0;
  while(index<expected.length&&index<actual.length&&wordKey(expected[index])===wordKey(actual[index]))index++;
  const around=(list:string[])=>(index>0?"… ":"")+list.slice(Math.max(0,index-4),index+8).join(" ")+(index+8<list.length?" …":"");
  const empty=candidates.filter(text=>!words(text).length).length;
  return `Scene text differs at word ${index+1} of ${expected.length} (storyboard has ${actual.length} words in ${candidates.length} scenes${empty?`, ${empty} without narration`:""}). `+
    `Approved: "${around(expected)}". Storyboard: "${around(actual)}".`;
}
