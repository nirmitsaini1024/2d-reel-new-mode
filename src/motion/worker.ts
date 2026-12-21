import {createCodeRuntime,renderScene} from "./render/render";
import {instrument,textChecks,type TextDraw} from "./render/checks";
import type {Layer,Scene} from "./render/types";

const canvas=new OffscreenCanvas(1080,1920);
const code=createCodeRuntime();
let ctx:OffscreenCanvasRenderingContext2D;
let scene:Scene;
let blank:string;
let output:OffscreenCanvasRenderingContext2D|null=null;
let format:"bitmap"|"pixels"|"thumbnail"="bitmap";
let layer:Layer;
let draws:TextDraw[]|undefined;
self.onmessage=async ({data})=>{
  const {id,time,check}=data;
  try {
    if(data.scene){
      scene=data.scene;
      blank=data.blank;
      format=data.output?.format??"bitmap";
      const options=format==="bitmap"?undefined:{willReadFrequently:true};
      ctx=canvas.getContext("2d",options)!;
      instrument(ctx,1,(px,text)=>draws?.push({layer,px,text:String(text)}));
      if(data.output&&data.output.width<canvas.width){
        output=new OffscreenCanvas(data.output.width,data.output.height).getContext("2d",options);
        if(!output)throw new Error("Could not allocate the preview surface");
      }
    }
    ctx.reset();
    draws=check?[]:undefined;
    renderScene(ctx as unknown as CanvasRenderingContext2D,scene,time,{
      code,blank,fonts:{sans:"Arial",mono:"monospace"},
      onLayer:value=>{layer=value;},
      onError:(item,error)=>{throw new Error(item.name+" — "+error);}
    });
    if(draws){
      const issue=textChecks(scene,time,draws)[0];
      if(issue) throw new Error(issue.message);
    }
    if(output){
      output.clearRect(0,0,output.canvas.width,output.canvas.height);
      output.drawImage(canvas,0,0,output.canvas.width,output.canvas.height);
    }
    if(format==="thumbnail"){
      const image=await (output?.canvas??canvas).convertToBlob();
      self.postMessage({id,image});
    }else if(format==="pixels"){
      const source=output??ctx;
      const pixels=source.getImageData(0,0,source.canvas.width,source.canvas.height);
      self.postMessage({id,pixels},{transfer:[pixels.data.buffer]});
    }else{
      const bitmap=canvas.transferToImageBitmap();
      self.postMessage({id,bitmap},{transfer:[bitmap]});
    }
  } catch(error) {
    self.postMessage({id,error:String(error).slice(0,600)});
  }
};
