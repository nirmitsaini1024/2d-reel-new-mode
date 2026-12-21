import {useEffectEvent,useLayoutEffect,useMemo,useRef,useState} from "react";
import {cancelRender,continueRender,delayRender,getRemotionEnvironment} from "remotion";
import {canvasScene,type MotionDesign} from "./schema";
import {connectCanvas,sandboxHtml} from "./sandbox";
import {cachedThumbnail,MotionThumbnail} from "./thumbnail";

type Props={design:MotionDesign;progress:number;blank:string;stillOnly?:boolean};

export function CanvasVisual({stillOnly,...props}:Props){
  const rendering=getRemotionEnvironment().isRendering;
  return stillOnly&&!rendering?<MotionThumbnail design={props.design} blank={props.blank}/>:
    <MotionCanvas {...props} rendering={rendering}/>;
}

function MotionCanvas({design,progress,blank,rendering}:Omit<Props,"stillOnly">&{rendering:boolean}){
  const canvas=useRef<HTMLCanvasElement>(null);
  const host=useRef<ReturnType<typeof connectCanvas>|null>(null);
  const width=rendering?1080:540;
  const height=rendering?1920:960;
  const artwork=useMemo(()=>JSON.stringify(design),[design]);
  const scene=useMemo(()=>canvasScene(JSON.parse(artwork)),[artwork]);
  const [error,setError]=useState("");
  const [surfaceRevision,setSurfaceRevision]=useState(0);
  const drawPlaceholder=useEffectEvent(()=>{
    if(rendering)return;
    const image=cachedThumbnail(design,blank);
    if(image)canvas.current?.getContext("2d",{willReadFrequently:true})?.drawImage(image,0,0,width,height);
  });
  useLayoutEffect(()=>{
    const surface=canvas.current;
    if(rendering||!surface)return;
    const redraw=()=>setSurfaceRevision(revision=>revision+1);
    surface.addEventListener("contextrestored",redraw);
    return ()=>surface.removeEventListener("contextrestored",redraw);
  },[error,rendering]);
  useLayoutEffect(()=>{
    setError("");
    drawPlaceholder();
    const connection=connectCanvas(sandboxHtml);
    host.current=connection;
    return ()=>{
      host.current=null;
      connection.stop();
    };
  },[scene,blank,surfaceRevision,rendering]);
  useLayoutEffect(()=>{
    const handle=rendering?delayRender("Drawing Motion scene"):null;
    const connection=host.current!;
    let pending=true;
    const release=()=>{
      if(pending&&handle!==null)continueRender(handle);
      pending=false;
    };
    connection.draw({scene,blank,time:progress*scene.durationSec,output:{width,height,format:rendering?"bitmap":"pixels"}},(frame,message)=>{
      // Show completed frames from this scene while the interactive worker catches up.
      if(host.current!==connection||(!pending&&(rendering||!frame))){
        if(frame instanceof ImageBitmap)frame.close();
        return;
      }
      if(frame instanceof ImageBitmap){
        const context=canvas.current?.getContext("2d");
        if(blank==="transparent")context?.clearRect(0,0,width,height);
        context?.drawImage(frame,0,0);
        frame.close();
      }else if(frame instanceof ImageData){
        canvas.current?.getContext("2d",{willReadFrequently:true})?.putImageData(frame,0,0);
      }else if(rendering)cancelRender(new Error(message??"Motion frame failed"));
      else setError(message||"Motion frame failed");
      release();
    });
    return release;
  },[scene,blank,progress,rendering,width,height,surfaceRevision]);
  if(error)return <MotionThumbnail design={design} blank={blank} fallback={<div role="alert" style={{color:"white",background:"#351721",padding:"5%",fontSize:32}}>{error}</div>}/>;
  return <canvas ref={canvas} width={width} height={height} style={{width:"100%",height:"100%"}}/>;
}
