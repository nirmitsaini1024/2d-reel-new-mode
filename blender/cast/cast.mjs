#!/usr/bin/env node
// Renders stick-character pose cards with the locked kit renderer (kit/characters/rick.js + rick_ext.js).
//
//   node blender/cast/cast.mjs lead <outDir>            the locked Blender-mode lead (lead.json)
//   node blender/cast/cast.mjs pip <outDir>             the mango lead for kids’ reels
//   node blender/cast/cast.mjs cast <spec.json> <outDir> supporting characters, same locked style
//   node blender/cast/cast.mjs sheet <out.png>          a reference sheet of the lead
//
// spec.json: [{"id":"mayor","outfit":{...rick outfit fields}}, ...]. Each character gets <outDir>/<id>/<pose>.png
// and <outDir>/<id>/manifest.json. Cards are transparent PNGs; the feet sit on the anchor pixel in the manifest.
import {copyFileSync,readFileSync,mkdirSync,writeFileSync} from "node:fs";
import {dirname,join,resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {createCanvas} from "@napi-rs/canvas";

const here=dirname(fileURLToPath(import.meta.url));
// The default Blender lead. Edit lead.json and only lead.json to change it: the studio renders
// these cards into each build workspace before the AI provider starts, and the provider must use them unchanged.
const LEAD=JSON.parse(readFileSync(join(here,"lead.json"),"utf8"));
const kit=join(here,"..","kit","characters");
const source=[readFileSync(join(kit,"rick.js"),"utf8"),readFileSync(join(kit,"rick_ext.js"),"utf8")]
  .join("\n").replaceAll("export const","const");
const rick=Function(source+";return rick;")();

// One card per pose. Expressions and arm poses cover narration beats; walk frames cover movement; blink/talk
// frames cover the face layer. Flip the card horizontally in Blender for the opposite facing direction.
const EXPRESSIONS=["neutral","smile","grin","beam","laugh","shock","nervous","think","angry","stern","smirk","bored","sleepy","wink"];
const ARMS=[["hang","hang"],["hip","point"],["hang","wave"],["up","up"],["chin","hang"],["hip","thumb"],["hold","hold"],["cross","cross"]];
export const POSES=[
  ...EXPRESSIONS.flatMap(expr=>ARMS.map(([L,R])=>({name:`${expr}-${L}-${R}`,expr,L,R}))),
  ...EXPRESSIONS.slice(0,3).flatMap(expr=>[{name:`${expr}-blink`,expr,blink:true},{name:`${expr}-talk`,expr,talk:1},{name:`${expr}-talk-small`,expr,talk:.3}]),
  ...Array.from({length:8},(_,i)=>({name:`walk-${i}`,expr:"smile",walk:i/8,L:"hang",R:"hang"})),
  ...Array.from({length:8},(_,i)=>({name:`run-${i}`,expr:"grin",walk:i/8,L:"up",R:"point",lean:-8})),
  {name:"sit-neutral",expr:"neutral",pose:"sit"},{name:"sit-think",expr:"think",pose:"sit",L:"chin"},
];

// Units: head radius 100, feet at (0,0), head top near y=-660. Cards are rendered at 0.5 scale with margins
// so raised arms, hats and props stay inside the card.
const SCALE=.5, W=440, H=460, FOOT_X=W/2, FOOT_Y=H-18;
function card(outfit,pose){
  const canvas=createCanvas(W,H), g=canvas.getContext("2d");
  g.translate(FOOT_X,FOOT_Y);g.scale(SCALE,SCALE);
  if(pose.lean){g.translate(0,-330);g.rotate(pose.lean*Math.PI/180);g.translate(0,330);}
  rick(g,outfit,{pose:pose.pose??"stand",expr:pose.expr,L:pose.L??"hang",R:pose.R??"hang",blink:pose.blink,talk:pose.talk,
    walk:pose.walk??null,look:pose.look??0,headTilt:pose.headTilt??0,propL:pose.propL,propR:pose.propR});
  return canvas;
}
function renderCharacter(id,name,outfit,dir){
  mkdirSync(dir,{recursive:true});
  for(const pose of POSES)writeFileSync(join(dir,`${pose.name}.png`),card(outfit,pose).toBuffer("image/png"));
  const manifest={id,name,outfit,width:W,height:H,anchor:{x:FOOT_X,y:FOOT_Y},headTop:Math.round(FOOT_Y-700*SCALE),
    poses:POSES.map(({name,...pose})=>({file:`${name}.png`,name,...pose}))};
  writeFileSync(join(dir,"manifest.json"),JSON.stringify(manifest,null,2));
  return manifest;
}
function sheet(out){
  const picks=["neutral-hang-hang","smile-hip-point","grin-hang-wave","shock-up-up","think-chin-hang","laugh-hip-thumb","walk-2","sit-neutral"];
  const canvas=createCanvas(picks.length*W,H+70), g=canvas.getContext("2d");
  g.fillStyle="#f2c75c";g.fillRect(0,0,canvas.width,canvas.height);
  picks.forEach((name,i)=>{
    const pose=POSES.find(p=>p.name===name);
    g.drawImage(card(LEAD.outfit,pose),i*W,0);
    g.fillStyle="#2e211d";g.font="bold 26px sans-serif";g.textAlign="center";g.fillText(name,i*W+W/2,H+44);
  });
  mkdirSync(dirname(out),{recursive:true});
  writeFileSync(out,canvas.toBuffer("image/png"));
}

const [mode,...args]=process.argv.slice(2);
if(mode==="lead"&&args[0])renderCharacter(LEAD.id,LEAD.name,LEAD.outfit,resolve(args[0]));
else if(mode==="pip"&&args[0]){
  const sourceDir=join(here,"pip","cards"),dest=resolve(args[0]);
  const manifest=JSON.parse(readFileSync(join(sourceDir,"manifest.json"),"utf8"));
  const files=new Set(manifest.poses.map(p=>p.file));
  if(!POSES.every(p=>files.has(p.name+".png")))throw new Error("Pip is missing standard Blender poses.");
  mkdirSync(dest,{recursive:true});
  for(const file of files)copyFileSync(join(sourceDir,file),join(dest,file));
  writeFileSync(join(dest,"manifest.json"),JSON.stringify(manifest,null,2));
}
else if(mode==="cast"&&args[0]&&args[1]){
  const spec=JSON.parse(readFileSync(resolve(args[0]),"utf8"));
  if(!Array.isArray(spec))throw new Error("The cast spec must be an array of {id, name, outfit}.");
  for(const item of spec){
    if(!/^[a-z][a-z0-9-]{0,40}$/.test(item.id))throw new Error(`Invalid character id: ${item.id}`);
    if(item.id===LEAD.id)throw new Error("The lead is locked. Use the cards in cast/lead.");
    renderCharacter(item.id,item.name??item.id,item.outfit??{},join(resolve(args[1]),item.id));
  }
}
else if(mode==="sheet"&&args[0])sheet(resolve(args[0]));
else{console.error("Usage: cast.mjs lead <outDir> | pip <outDir> | cast <spec.json> <outDir> | sheet <out.png>");process.exit(2);}
