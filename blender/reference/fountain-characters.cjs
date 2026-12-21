const fs=require("fs"),{createCanvas}=require(process.env.HOME+'/Downloads/animation-studio/node_modules/@napi-rs/canvas')
const source=fs.readFileSync(process.env.HOME+'/Downloads/ricksclips-style-kit/ricksclips-style/characters/rick.js','utf8').replaceAll('export const','const')
const draw=Function(source+`
PROPS.spanner=(g,x,y)=>{
g.save();g.translate(x,y);g.rotate(.45);line(g,[[0,26],[0,-94]],23);line(g,[[0,26],[0,-94]],14,'#a3bacb')
ell(g,0,23,13,14,'#c8dfed',4);ell(g,0,23,5,6,LINE,0)
P(g,[[-9,-81],[-25,-94],[-25,-117],[-14,-130],[-12,-105],[0,-98],[12,-105],[14,-130],[25,-117],[25,-94],[9,-81]])
fillLine(g,'#c9e5f3',5);g.restore()}
PROPS.speech=(g,x,y)=>{g.save();g.translate(x,y);g.rotate(.17);P(g,[[-46,-73],[41,-73],[49,49],[-40,49]]);fillLine(g,'#fffae0',5);for(let j=0;j<6;j++)line(g,[[-30,-55+j*14],[j%2?21:31,-55+j*14]],j?3:6,'#855239');g.restore()}
return rick`)()
function ease(a,b,t){let u=Math.min(1,Math.max(0,(t-a)/(b-a)));return u*u*(3-2*u)}
const arm=(a,b,t)=>({a,b,t})
for(const m of [0,1]){
const canvas=createCanvas(4800,7200),g=canvas.getContext('2d')
for(let i=0;i<90;i++){
let t=i/15,f=Math.sin(t*5),pulse=(a,b,c,d)=>ease(a,b,t)-ease(c,d,t)
g.save();g.beginPath();g.rect(i%10*480,Math.floor(i/10)*800,480,800);g.clip();g.translate(i%10*480+240,Math.floor(i/10)*800+785)
g.scale(m?.885:.943,m?.885:.943)
if(!m){
let raise=pulse(.12,.55,1.28,1.94)+pulse(3.4,3.82,4.4,5.1)
draw(g,{hairStyle:'bun',hair:'#743821',outfit:'overalls',top:'#ffb228',pants:'#16658b',shoes:'#512b20'},{
L:arm('hang','hip',ease(.12,.5,t)),R:arm('hang','point',raise*.9+.03*f),propR:'spanner',
expr:t<.35?'think':t<1.05?'grin':t<1.31?'wink':t<3.1?'sly':t<4.2?'smile':'smirk',
look:t<.4?1.7:t<1.3?0:1.5,headTilt:2*f+10*pulse(.2,.46,.63,.93)-8*pulse(1,1.2,1.36,1.8)+6*ease(3,4,t),
squash:.007*f+.04*pulse(.08,.21,.22,.39)-.024*pulse(.32,.41,.42,.6),blink:[4,26,27,52,71].includes(i)})
}else{
let show=pulse(2.6,3.35,4.6,5.12)
draw(g,{hairStyle:'bald',hair:'#bcafa4',outfit:'suit',top:'#263b65',shirt:'#fff8e3',tie:'#ed3841',moustache:'#4c3030',hat:'tophat',hatCol:'#263148',band:'#cc4043'},{
L:t<4.65?arm('hip','point',show):arm('point','chin',ease(4.65,5.13,t)),R:arm('hang','thumb',ease(3.25,3.93,t)*.8+.04*f),propR:'speech',
expr:t<3.34?'smugsmile':t<4.5?'grin':t<4.91?'shock':t<5.51?'think':'nervous',look:t<3.5?-1.2:t<4.46?0:-1.7,headTilt:-4*f-10*pulse(4.43,4.84,5.17,5.44),
blink:[10,42,64,65,82].includes(i),squash:.008*f-.033*pulse(4.48,4.6,4.64,4.87)})
}
g.restore()
}
fs.writeFileSync('Opening/'+(m?'mayor':'mechanic')+'.png',canvas.toBuffer('image/png'))
}
