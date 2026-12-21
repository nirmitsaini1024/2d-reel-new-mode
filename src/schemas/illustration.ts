import type {Design} from "./project";

type Shape=Design["shapes"][number];
const bounds={width:1080,height:1920};

function hasContrast(stroke:string|null,width:number,background?:string) {
  return Boolean(stroke&&width>0&&stroke.toLowerCase()!==background);
}

export function hasForegroundArtwork(design:Design, background?:string) {
  if(design.motion) return design.motion.layers.length>0;
  const color=background?.toLowerCase();
  return design.shapes.some(shape=>{
    if(shape.kind==="text") return false;
    const stroke=hasContrast(shape.stroke,shape.strokeWidth,color);
    const fill=shape.fill.toLowerCase()!==color;
    if(shape.kind==="line"||shape.kind==="arrow") {
      const extendsFromOrigin=Math.hypot(shape.dx,shape.dy)>0;
      const painted=shape.kind==="arrow"?fill:hasContrast(shape.stroke??shape.fill,shape.strokeWidth,color);
      return painted&&extendsFromOrigin&&intersectsFrame(shape,
        Math.min(0,shape.dx),Math.min(0,shape.dy),Math.max(0,shape.dx),Math.max(0,shape.dy));
    }
    if(!fill&&!stroke) return false;
    if(shape.kind==="path") {
      return /^\s*[Mm]/.test(shape.path)&&/[LlHhVvCcSsQqTtAa]/.test(shape.path)&&
        intersectsFrame(shape,-bounds.width,-bounds.height,bounds.width,bounds.height);
    }
    if(shape.kind==="rect") {
      if(shape.width===0||shape.height===0) return false;
      if(shape.x<=0&&shape.y<=0&&shape.x+shape.width>=bounds.width&&shape.y+shape.height>=bounds.height) return false;
      return intersectsFrame(shape,0,0,shape.width,shape.height);
    }
    const rx=shape.kind==="circle"?shape.radius:shape.width/2;
    const ry=shape.kind==="circle"?shape.radius:shape.height/2;
    return rx>0&&ry>0&&intersectsFrame(shape,-rx,-ry,rx,ry);
  });
}

function intersectsFrame(shape:Shape,left:number,top:number,right:number,bottom:number) {
  const shift=shape.motion==="slide"||shape.motion==="travel";
  const x1=shape.x+left+(shift?Math.min(0,shape.dx):0);
  const x2=shape.x+right+(shift?Math.max(0,shape.dx):0);
  const y1=shape.y+top+(shift?Math.min(0,shape.dy):0);
  const y2=shape.y+bottom+(shift?Math.max(0,shape.dy):0);
  return x2>=0&&y2>=0&&x1<=bounds.width&&y1<=bounds.height;
}
