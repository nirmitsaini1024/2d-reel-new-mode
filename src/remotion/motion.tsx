import type {ReactNode} from "react";
import {interpolate, spring} from "remotion";

export const clamp = (t:number) => Math.max(0, Math.min(1, t));
export const ease = (t:number) => 1 - (1-clamp(t))**3;
export const tween = (frame:number, start:number, end:number) => interpolate(frame,[start,end],[0,1],{extrapolateLeft:"clamp",extrapolateRight:"clamp"});
export const pop = (frame:number,fps:number) => spring({frame:Math.max(0,frame),fps,config:{damping:20,stiffness:190,mass:.7}});
export const stagger = (frame:number,index:number,gap=5) => Math.max(0,frame-index*gap);
export const rotate = (t:number, degrees=360) => clamp(t)*degrees;
export const slide = (t:number, distance:number) => (1-ease(t))*distance;
export const fade = (t:number) => clamp(t);
export const scale = (t:number, from=.9) => from+(1-from)*ease(t);
export const wipe = (t:number) => `inset(0 ${100*(1-clamp(t))}% 0 0)`;
export const follow = (points:[number,number][], t:number) => {
  if (!points.length) return [0,0];
  const step=clamp(t)*(points.length-1), from=points[Math.floor(step)], to=points[Math.ceil(step)];
  return from.map((p,i)=>p+(to[i]-p)*(step%1));
};
export function SvgLabel({x,y,label,color="#dfff75"}:{x:number;y:number;label:string;color?:string}) {
  return <text x={x} y={y} fill={color} fontFamily="Arial" fontSize="26" fontWeight="800" letterSpacing="3">{label}</text>;
}
export const AnimatedLabel = SvgLabel;
export function AnimatedText({progress,children}:{progress:number;children:ReactNode}) {
  return <g opacity={fade(progress)} transform={`translate(0 ${slide(progress,30)})`}>{children}</g>;
}
export function AnimatedArrow({x,y,dx,dy,color}:{x:number;y:number;dx:number;dy:number;color:string}) {
  const angle=Math.atan2(dy,dx)*180/Math.PI;
  return <g fill="none" stroke={color} strokeWidth="8" strokeLinecap="round" strokeLinejoin="round">
    <path d={`M${x} ${y}l${dx} ${dy}`}/><path d="M-21 -16L0 0l-21 16" transform={`translate(${x+dx} ${y+dy}) rotate(${angle})`}/>
  </g>;
}
export const HighlightBox = ({x,y,width,height,color}:{x:number;y:number;width:number;height:number;color:string}) =>
  <rect x={x} y={y} width={width} height={height} rx={14} fill="none" stroke={color} strokeWidth={5}/>;
export const ObjectReveal = AnimatedText;
export const CameraPan = ({x,y,children}:{x:number;y:number;children:ReactNode}) => <g transform={`translate(${x} ${y})`}>{children}</g>;
export const CameraZoom = ({amount,children}:{amount:number;children:ReactNode}) => <g transform={`translate(540 960) scale(${amount}) translate(-540 -960)`}>{children}</g>;
export const ProgressBar = ({progress,color}:{progress:number;color:string}) => <path d={`M80 1745h${920*clamp(progress)}`} stroke={color} strokeWidth="5"/>;
export const AnimatedPath = ({d,progress,color}:{d:string;progress:number;color:string}) =>
  <path d={d} fill="none" stroke={color} strokeWidth={7} pathLength="1" strokeDasharray="1" strokeDashoffset={1-clamp(progress)}/>;
export const SVGIllustration = ({children}:{children:ReactNode}) => <svg width="100%" height="100%" viewBox="0 0 1080 1920">{children}</svg>;
export const BackgroundLayer = ({color}:{color:string}) => <div style={{position:"absolute",inset:0,background:color}}/>;
export const Comparison = ({children}:{children:ReactNode}) => <g>{children}<path d="M540 555v730" stroke="#8192ae" strokeDasharray="9 12" strokeWidth="3"/></g>;
export const CrossSection = ({children}:{children:ReactNode}) => <g><path d="M130 1310l830-530" stroke="#8192ae" strokeDasharray="9 12" strokeWidth="3"/>{children}</g>;
export const Diagram = CameraPan;
export const Timeline = ProgressBar;
