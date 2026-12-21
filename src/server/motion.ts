import {chromium,type Browser} from "playwright-core";
import {findBrief} from "../motion/briefs";
import {findExample} from "../motion/examples";
import {canvasScene,type MotionDesign} from "../motion/schema";
import {staticChecks} from "../motion/render/checks";
import {ELEMENTS} from "../motion/render/elements";
import {sandboxHtml,connectCanvas} from "../motion/sandbox";
import {browserExecutable} from "./render";

export function motionReference(style:MotionDesign["style"],externalCharacter=false){
  const brief=findBrief(style)!;
  const {notes,drawing,helpers}=findExample(style)!;
  // Leave script, shot planning, speech and MCP instructions out of the art pass.
  const direction=brief.body.match(/<direction>[\s\S]*?<\/character>/)?.[0];
  const customDirection="Build layered flat-vector sets, use visible light sources and keep major props readable. Animate props inside the shot and use modest camera movement. Leave the lower third clear for studio captions.";
  return {style:brief.name,direction:externalCharacter?customDirection:direction,
    character:externalCharacter?undefined:brief.character,example:externalCharacter?undefined:{notes,drawing,helpers},
    elements:Object.values(ELEMENTS).map(({name,description,defaultParams})=>({name,description,defaultParams}))};
}

export function createMotionValidator(signal:AbortSignal){
  let browser:Browser|undefined;
  const getBrowser=async()=>{
    if(!browser?.isConnected()){
      const executablePath=await browserExecutable();
      signal.throwIfAborted();
      browser=await chromium.launch({executablePath,channel:executablePath?undefined:"chrome",headless:true});
    }
    return browser;
  };
  return {
    validate:(motion:MotionDesign,blank:string)=>validateMotion(motion,blank,signal,getBrowser),
    async close(){
      if(browser?.isConnected())await browser.close();
    },
  };
}

async function validateMotion(motion:MotionDesign,blank:string,signal:AbortSignal,getBrowser:()=>Promise<Browser>){
  const scene=canvasScene(motion);
  const issues=staticChecks(scene,new Map());
  if(issues.length)throw new Error(issues.map(issue=>issue.message).join(" "));
  const browser=await getBrowser();
  signal.throwIfAborted();
  const context=await browser.newContext();
  let closing:Promise<void>|undefined;
  const closeContext=()=>closing??=context.close();
  const abort=()=>void closeContext().catch(()=>{});
  signal.addEventListener("abort",abort,{once:true});
  try {
    signal.throwIfAborted();
    const page=await context.newPage();
    await page.route("**/*",route=>route.fulfill({contentType:"text/html",body:"<!doctype html><body></body>"}));
    await page.goto("http://localhost/");
    // Only the trusted transport is installed in the page. All layer text travels as data.
    await page.addScriptTag({content:"const __name = fn => fn; window.connect = "+connectCanvas.toString()});
    const times=new Set([0,scene.durationSec*.5,scene.durationSec*.95]);
    for(const layer of scene.layers) times.add((layer.start+(layer.end??scene.durationSec))/2);
    await page.evaluate(async ({scene,blank,html,times})=>{
      const host=(window as unknown as {connect:typeof connectCanvas}).connect(html);
      const canvas=document.createElement("canvas");
      canvas.width=54;canvas.height=96;
      const ctx=canvas.getContext("2d",{willReadFrequently:true})!;
      let visible=false;
      for(const time of times){
        const bitmap=await new Promise<ImageBitmap>((resolve,reject)=>{
          host.draw({scene,blank,time,check:true},(frame,message)=>frame instanceof ImageBitmap?resolve(frame):reject(new Error(message??"Motion validation did not receive a bitmap")));
        });
        ctx.drawImage(bitmap,0,0,54,96);
        bitmap.close();
        const pixels=new Uint32Array(ctx.getImageData(0,0,54,96).data.buffer);
        if(pixels.some(value=>value!==pixels[0])) visible=true;
      }
      host.stop();
      if(!visible)throw new Error("Only solid backgrounds rendered. Draw visible foreground artwork.");
    },{scene,blank,html:sandboxHtml,times:[...times]});
    return {shapes:[],meshes:[],motion};
  } finally {
    signal.removeEventListener("abort",abort);
    await closeContext();
  }
}
