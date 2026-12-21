import {z} from "zod";
import type {Scene} from "./render/types";

export const styles = ["story-scene","presenter","system","documentary"] as const;
export const styleNames = {"story-scene":"Story Scene", presenter:"Presenter", system:"System", documentary:"Documentary"};
export const styleImages = {"story-scene":"story-scene-2", presenter:"presenter-1", system:"system-3", documentary:"documentary-1"};

const base = z.object({
  name:z.string().trim().min(1).max(100),
  start:z.number().nonnegative(), end:z.number().positive().nullable(),
  box:z.object({x:z.number(),y:z.number(),w:z.number().positive(),h:z.number().positive()}),
});
export const motionOutput = z.object({
  layers:z.array(z.union([
    base.extend({kind:z.literal("code"),code:z.string().trim().min(1).max(32000)}),
    base.extend({kind:z.literal("element"),elementRef:z.enum(["background","text","chip","counter","stamp","terminal"]),
      paramsJson:z.string().max(4000)}),
  ])).min(1).max(16),
});
export const motionDesign = motionOutput.extend({
  style:z.enum(styles), durationSec:z.number().positive(),
  storyLeadCode:z.string().min(1).max(10000).optional(),
});
export type MotionDesign=z.infer<typeof motionDesign>;

export function canvasScene(design:MotionDesign):Scene {
  return {id:"visual",position:0,shotId:null,title:styleNames[design.style],join:"cut",durationSec:design.durationSec,
    layers:design.layers.map((layer,zIndex)=>{
      if(layer.start >= (layer.end??design.durationSec) || (layer.end??0)>design.durationSec)
        throw new Error(layer.name+" needs a positive time range inside the scene.");
      const common={id:String(zIndex),z:zIndex,opacity:1};
      if(layer.kind==="code"){
        const code=design.storyLeadCode?`function drawStoryLead(ctx, pose) {\n${design.storyLeadCode}\n}\n${layer.code}`:layer.code;
        return {...common,...layer,code,fonts:[],params:{}};
      }
      const params=JSON.parse(layer.paramsJson);
      if(!params || Array.isArray(params) || typeof params!=="object") throw new Error("Element params must be a JSON object");
      return {...common,...layer,params};
    })};
}
