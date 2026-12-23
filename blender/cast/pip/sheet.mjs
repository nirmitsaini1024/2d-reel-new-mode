import {createCanvas, loadImage} from '@napi-rs/canvas'
import {writeFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
process.chdir(fileURLToPath(new URL('.',import.meta.url)))
const poses=['hello','curious','dash','jump','read','gasp']
for (const wide of [false,true]) {
 const w=wide?2400:1290,h=wide?440:920
 const c=createCanvas(w,h),g=c.getContext('2d')
 const wash=g.createLinearGradient(0,0,0,h)
 wash.addColorStop(0,'#fffaf0');wash.addColorStop(1,'#fff1d7')
 g.fillStyle=wash;g.fillRect(0,0,w,h)
 for(let i=0;i<6;i++){
  const x=wide?200+400*i:215+430*(i%3)
  const y=wide?398:405+445*Math.floor(i/3)
  const pic=await loadImage('cards/'+poses[i]+'.png')
  g.save();g.translate(x,y-1);g.scale(1,.14)
  const sh=g.createRadialGradient(0,0,0,0,0,136)
  sh.addColorStop(0,i==3?'#9b542825':'#9b54284c');sh.addColorStop(1,'#b56e2700')
  g.fillStyle=sh;g.fillRect(-140,-140,280,280);g.restore()
  g.drawImage(pic,x-220,y-442)
 }
 writeFileSync(wide?'../../../public/blender/pip-sheet.png':'Pip-poses.png',c.toBuffer('image/png'))
}
