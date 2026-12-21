import {Box3,Euler,Matrix4,Vector3} from "three";
import type {Design,Scene} from "../schemas/project";

type Part=Design["meshes"][number];
const smooth=(p:number)=>p*p*(3-2*p);
export function pose(part:Part,progress:number) {
  const t=smooth(Math.max(0,Math.min(1,(progress-part.start)/(part.end-part.start))));
  const position=new Vector3(...part.position).addScaledVector(new Vector3(...part.travel),t);
  const rotation=new Euler(...new Vector3(...part.rotation).addScaledVector(new Vector3(...part.spin),t).toArray());
  return {position,rotation};
}

function extent(part:Part) {
  const [x,y,z]=part.size;
  switch(part.kind) {
    case "box":return new Vector3(x,y,z).multiplyScalar(.5);
    case "sphere":return new Vector3(x,x,x);
    case "cone":return new Vector3(x,y/2,x);
    case "cylinder":return new Vector3(Math.max(x,y),z/2,Math.max(x,y));
    case "torus":return new Vector3(x+y,x+y,y);
  }
}

// Fit the entire path once. Refitting on each frame would cause zooming as
// components separate. Spinning parts may sweep beyond either endpoint.
export function shotBounds(parts:Part[]) {
  const bounds=new Box3();
  for(const part of parts) {
    const half=extent(part);
    const local=new Box3(half.clone().negate(),half);
    if(part.spin.some(Boolean)) local.setFromCenterAndSize(new Vector3(),new Vector3().setScalar(2*half.length()));
    else local.applyMatrix4(new Matrix4().makeRotationFromEuler(new Euler(...part.rotation)));
    for(const t of [0,1]) bounds.union(local.clone().translate(pose(part,t).position));
  }
  return bounds;
}

export function cameraPose(camera:Scene["camera"],bounds:Box3,width:number,height:number,progress:number,subject?:Part) {
  const t=smooth(progress);
  const {movement}=camera;
  const center=bounds.getCenter(new Vector3());
  const half=bounds.getSize(new Vector3()).multiplyScalar(.5);
  const yaw=movement==="orbit"?.78-.84*t:.4;
  const pitch=.32;
  const eye=new Vector3(Math.sin(yaw)*Math.cos(pitch),Math.sin(pitch),Math.cos(yaw)*Math.cos(pitch));
  const right=new Vector3(Math.cos(yaw),0,-Math.sin(yaw));
  const up=new Vector3().crossVectors(eye,right);
  const radius=(axis:Vector3)=>Math.abs(axis.x)*half.x+Math.abs(axis.y)*half.y+Math.abs(axis.z)*half.z;
  const target=center.clone();
  if(movement==="pan") target.addScaledVector(right,(t-.5)*radius(right)*.24);
  if(movement==="follow"&&subject) target.lerp(pose(subject,progress).position,.55);
  const offset=target.clone().sub(center);
  const span=(axis:Vector3)=>radius(axis)+Math.abs(axis.dot(offset));
  const padding=movement==="zoom"?1.38-.26*t:1.13;
  const vertical=Math.max(.01,span(up),span(right)*height/width)*padding;
  const distance=span(eye)+vertical/Math.tan(17*Math.PI/180);
  return {target,position:eye.multiplyScalar(distance).add(target),zoom:height/(2*vertical),far:distance*3+1};
}
