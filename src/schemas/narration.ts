import {z} from "zod";
import {storyboardSchema,type Scene} from "./project";

export const narrationTimingSchema=z.array(z.object({
  sceneId:z.string(),
  cues:z.array(z.object({
    text:z.string().trim().min(1).max(110),
    start:z.number().min(0),
    end:z.number().positive(),
  })).min(1),
})).min(1);

export function alignNarration(scenes:Scene[],input:unknown,duration:number,fps:number):Scene[] {
  const timing=narrationTimingSchema.parse(input);
  if(scenes.length!==timing.length||scenes.some((scene,index)=>scene.id!==timing[index].sceneId)) {
    throw new Error("The timing sheet must list every scene in storyboard order.");
  }
  const frames=Math.ceil(duration*fps);
  return storyboardSchema.parse(scenes.map((scene,index)=>{
    const {cues}=timing[index];
    const start=index===0?0:Math.round(cues[0].start*fps);
    const end=index+1<timing.length?Math.round(timing[index+1].cues[0].start*fps):frames;
    const durationInFrames=end-start;
    const keywords=[...new Set(scene.captions.flatMap(cue=>cue.highlightWords))];
    const originalSeconds=scene.transition.originalSeconds??scene.transition.durationInFrames/fps;
    return {...scene,startFrame:start,durationInFrames,
      captions:cues.map((cue,i)=>{
        if(cue.end<=cue.start||cue.end>duration||cue.start<(cues[i-1]?.end??0)) {
          throw new Error(`Invalid narration timing in ${scene.title}, cue ${i+1}.`);
        }
        return {text:cue.text,startFrame:Math.round(cue.start*fps)-start,
          endFrame:Math.round(cue.end*fps)-start,highlightWords:keywords.filter(word=>cue.text.toLowerCase().includes(word.toLowerCase())).slice(0,12)};
      }),
      transition:durationInFrames<2||scene.transition.type==="cut"?{type:"cut",durationInFrames:0}:
        {...scene.transition,originalSeconds,durationInFrames:Math.max(1,Math.min(Math.round(originalSeconds*fps),Math.floor(durationInFrames/2)))},
    };
  }));
}
