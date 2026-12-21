import source from "./worker-source";

export type MotionFrame=ImageBitmap|ImageData|Blob;

// Only this fixed bootstrap sees the parent port. Generated code receives no DOM,
// same-origin privileges, network access, project metadata or parent credentials.
export const sandboxHtml=`<!doctype html>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; worker-src blob:; connect-src 'none'">
<script>
onmessage=({ports:[port]})=>{
  onmessage=null;
  const url=URL.createObjectURL(new Blob([${JSON.stringify(source).replaceAll("<","\\u003c")}],{type:"text/javascript"}));
  const worker=new Worker(url);
  URL.revokeObjectURL(url);
  worker.onerror=e=>port.postMessage({error:e.message||"Motion worker failed"});
  worker.onmessage=({data})=>{
    if(data?.bitmap instanceof ImageBitmap) port.postMessage({id:data.id,bitmap:data.bitmap},[data.bitmap]);
    else if(data?.pixels instanceof ImageData) port.postMessage({id:data.id,pixels:data.pixels},[data.pixels.data.buffer]);
    else if(data?.image instanceof Blob) port.postMessage({id:data.id,image:data.image});
    else port.postMessage({id:data?.id,error:String(data?.error||"Invalid frame").slice(0,600)});
  };
  port.onmessage=e=>worker.postMessage(e.data);
};
</script>`;

// Self-contained so browser validation uses exactly the player's transport.
export function connectCanvas(html:string) {
  const iframe=document.createElement("iframe");
  iframe.sandbox.add("allow-scripts");
  iframe.hidden=true;
  const {port1,port2}=new MessageChannel();
  iframe.onload=()=>iframe.contentWindow!.postMessage(null,"*",[port2]);
  iframe.srcdoc=html;
  document.body.append(iframe);
  let serial=0;
  let stopped=false;
  let busy=false;
  let timer:number;
  type Request={id:number;payload:object;done:(frame?:MotionFrame,error?:string)=>void};
  let latest:Request;
  let active:Request;
  let initialized=false;
  function stop(){
    stopped=true;
    clearTimeout(timer);
    port1.close();
    iframe.remove();
  }
  function send(){
    if(stopped||busy)return;
    busy=true;
    timer=window.setTimeout(()=>{stop();latest.done(undefined,"Motion frame timed out");},5000);
    active=latest;
    const payload=active.payload as {time:number;check?:boolean};
    // A host belongs to one scene. Send the artwork once, then seek by time.
    port1.postMessage(initialized?{time:payload.time,check:payload.check,id:active.id}:{...payload,id:active.id});
    initialized=true;
  }
  port1.onmessage=({data})=>{
    clearTimeout(timer);
    busy=false;
    if(data.error){stop();latest.done(undefined,data.error);return;}
    const frame=data.bitmap??data.pixels??data.image;
    if(data.id===active.id)active.done(frame);
    else if(frame instanceof ImageBitmap)frame.close();
    if(active!==latest)send();
  };
  return {stop,draw(payload:object,done:Request["done"]){
    latest={id:++serial,payload,done};
    send();
  }};
}
