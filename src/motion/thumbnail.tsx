import {useEffect,useState,type ReactNode} from "react";
import {canvasScene,type MotionDesign} from "./schema";
import {connectCanvas,sandboxHtml} from "./sandbox";

type Thumbnail={image?:HTMLImageElement;loading?:Promise<HTMLImageElement>};
const thumbnails=new WeakMap<MotionDesign,Map<string,Thumbnail>>();
let thumbnailQueue:Promise<unknown>=Promise.resolve();

export const cachedThumbnail=(design:MotionDesign,blank:string)=>thumbnails.get(design)?.get(blank)?.image;

function loadThumbnail(design:MotionDesign,blank:string){
  let backgrounds=thumbnails.get(design);
  if(!backgrounds)thumbnails.set(design,backgrounds=new Map());
  const entry=backgrounds.get(blank)??{};
  backgrounds.set(blank,entry);
  if(entry.image)return Promise.resolve(entry.image);
  if(entry.loading)return entry.loading;
  entry.loading=thumbnailQueue.then(async ()=>{
    const scene=canvasScene(design);
    const host=connectCanvas(sandboxHtml);
    let blob:Blob;
    try{
      blob=await new Promise<Blob>((resolve,reject)=>{
        host.draw({scene,blank,time:scene.durationSec*.7,output:{format:"thumbnail",width:108,height:192}},(frame,error)=>{
          if(frame instanceof Blob)resolve(frame);
          else reject(new Error(error??"Motion thumbnail did not receive an image"));
        });
      });
    }finally{host.stop();}
    const src=await new Promise<string>((resolve,reject)=>{
      const reader=new FileReader();
      reader.onload=()=>resolve(String(reader.result));
      reader.onerror=()=>reject(reader.error);
      reader.readAsDataURL(blob);
    });
    const image=new Image();
    image.src=src;
    await image.decode();
    entry.image=image;
    return image;
  }).finally(()=>{entry.loading=undefined;});
  thumbnailQueue=entry.loading.catch(()=>{});
  return entry.loading;
}

export function MotionThumbnail({design,blank,fallback=null}:{design:MotionDesign;blank:string;fallback?:ReactNode}){
  const cached=cachedThumbnail(design,blank);
  const [failed,setFailed]=useState<HTMLImageElement>();
  const [,setLoaded]=useState<HTMLImageElement>();
  useEffect(()=>{
    let active=true;
    if(!cached)void loadThumbnail(design,blank).then(image=>{if(active)setLoaded(image);},()=>{});
    return ()=>{active=false;};
  },[design,blank,cached]);
  return cached&&cached!==failed?<img src={cached.src} alt="" draggable={false}
    onError={()=>setFailed(cached)} style={{width:"100%",height:"100%",objectFit:"fill",display:"block",pointerEvents:"none"}}/>:fallback;
}
