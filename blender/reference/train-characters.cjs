const fs=require("fs"),{createCanvas}=require(process.env.HOME+'/Downloads/animation-studio/node_modules/@napi-rs/canvas')
let src=fs.readFileSync(process.env.HOME+'/Downloads/ricksclips-style-kit/ricksclips-style/characters/rick.js','utf8').replaceAll('export const','const')
src=src.replace('  // head\n', '  // head\n').replace('  face(g, hcx','  if(!opts.back)face(g, hcx').replace('  if (o.laurel)',`  if(opts.back){P(g,hp);fillLine(g,o.hair,LW);line(g,qc([-75,hcy-27],[-40,hcy-86],[12,hcy-74]),7,"#83543b") }
  if (o.laurel)`).replace('sw = ph * 10','sw = ph * 65').replace('up = Math.max(0, ph) * 34','up = Math.max(0, ph) * 53')
const draw=Function(src+';return rick')()
const ease=(a,b,t)=>{let x=Math.min(1,Math.max(0,(t-a)/(b-a)));return x*x*(3-2*x)}
for(let j=0;j<3;j++){
let cv=createCanvas(4200,6480),g=cv.getContext('2d')
for(let i=0;i<90;i++){
let t=i/15,w=Math.sin(16*t),go=ease(3.76,4.46,t),run=ease(4.63,5.28,t),back=t>2.22&&t<3.98
let kid=j===1,help=j===2
let lean=help?(13+2*w-21*go):kid?(2*w+run*-9):(-12+2*w+7*ease(2,2.5,t)-16*go+12*run)
g.save();g.beginPath();g.rect(i%10*420,Math.floor(i/10)*720,420,720);g.clip();g.translate(i%10*420+210,Math.floor(i/10)*720+704)
let h=kid?423:542
g.scale(.83,.92);g.translate(j===0?-9:help?-17:0,0);g.translate(0,-h*.58);g.rotate(lean*.01745);g.translate(0,h*.58)
let outfit=help?{outfit:'hoodie',top:'#308561',hat:'cap',hatCol:'#273445',hair:'#462819'}:kid?{kid:true,outfit:'tee',top:'#ffca1b',pants:'#ffbf17',hairStyle:'pigtails',hair:'#4d2c25',shoes:'#e63222'}:{outfit:'hoodie',top:'#e96729',hair:'#512f28',hairStyle:'hair',pants:'#223855'}
let opts={weight:1.18,expr:help?(go>.3?'shock':'angry'):kid?(t<1.1?'think':t<4.1?'nervous':'shock'):(t<1.55?'angry':t<4.12?'shock':'stern'),blink:[10,22,23,61,77].includes(i+j*2),headTilt:help?-7:kid?5*Math.sin(t*5):4*w,look:help?1:kid?(t<1.5?1:-1.4):-1.2,back:back&&!help,walk:t>4.68&&!help?2.4*(t-4.68):null,squash:.009*w}
if(help){opts.R={a:'point',b:'wave',t:go};opts.L='hang'}
else if(kid){opts.L=go>.25?'mouth':'hang';opts.R={a:'hang',b:'up',t:go};opts.squash+=.03*run*w}
else{opts.R={a:'point',b:'hip',t:go};opts.L={a:'hang',b:'hold',t:go};opts.squash+=.03*run*w}
draw(g,outfit,opts);g.restore()
}
fs.writeFileSync('Crossing/'+['Father','Daughter','Helper'][j]+'.png',cv.toBuffer('image/png'))
}
