import {type Caption, type Scene, storyboardSchema} from "./project";

export function reflow(scenes: Scene[]): Scene[] {
  let start = 0;
  return storyboardSchema.parse(scenes.map(scene => {
    const current = {...scene, startFrame: start};
    start += scene.durationInFrames;
    return current;
  }));
}

export function estimateCaptions(script: string, duration: number): Caption[] {
  const words = script.trim().split(/\s+/);
  const phrases: string[][] = [];
  let phrase: string[] = [];
  for (const word of words) {
    if (phrase.length && (phrase.length >= 5 || [...phrase, word].join(" ").length > 34)) {
      phrases.push(phrase);
      phrase = [];
    }
    phrase.push(word);
    if (phrase.length >= 2 && /[.!?,;]$/.test(word)) {
      phrases.push(phrase);
      phrase = [];
    }
  }
  if (phrase.length) phrases.push(phrase);
  if (phrases.length > duration || phrases.length > 150) throw new Error("The scene is too short for its script. Increase the duration or shorten the text.");
  const weights = phrases.map(part => part.length + (/[.!?]$/.test(part.at(-1)!) ? .65 : .2));
  const weight = weights.reduce((sum, item) => sum + item, 0);
  let start = 0;
  let consumed = 0;
  return phrases.map((part, index) => {
    consumed += weights[index];
    const end = Math.max(start + 1, Math.min(duration - (phrases.length - index - 1), Math.round(consumed / weight * duration)));
    const cue = {text:part.join(" "),startFrame:start,endFrame:end,highlightWords:[]};
    start = end;
    return cue;
  });
}

export function withDuration(scene: Scene, duration: number): Scene {
  const ratio = duration / scene.durationInFrames;
  const captions = scene.captions.map(cue => ({...cue,wordStarts:cue.wordStarts?.map(offset=>Math.round(offset*ratio)),startFrame:Math.round(cue.startFrame * ratio),endFrame:Math.round(cue.endFrame * ratio)}));
  return {...scene,durationInFrames:duration,captions:captions.every(c => c.endFrame > c.startFrame) ? captions : estimateCaptions(scene.script, duration),
    transition: duration < 2 ? {type:"cut",durationInFrames:0} :
      {...scene.transition,durationInFrames:Math.min(scene.transition.durationInFrames,Math.floor(duration / 2))}};
}

export function splitScene(scene: Scene, frame: number, newId: string): [Scene, Scene] {
  if (frame <= 0 || frame >= scene.durationInFrames) throw new Error("Move the playhead inside the selected scene before splitting.");
  const slice = (start:number, end:number, id:string, title:string): Scene => {
    const captions = scene.captions.filter(c => c.startFrame < end && c.endFrame > start)
      .map(c => ({...c,wordStarts:c.wordStarts?.map(offset=>Math.max(0,offset-Math.max(0,start-c.startFrame))),startFrame:Math.max(c.startFrame,start)-start,endFrame:Math.min(c.endFrame,end)-start}));
    const script = captions.map(c => c.text).join(" ") || scene.script;
    const duration = end - start;
    return {...scene,id,title,script,durationInFrames:duration,captions:captions.length ? captions : estimateCaptions(script,duration),
      transition: {type:"cut",durationInFrames:0},approved:false};
  };
  return [slice(0,frame,scene.id,scene.title), slice(frame,scene.durationInFrames,newId,`${scene.title} (cont.)`)];
}
