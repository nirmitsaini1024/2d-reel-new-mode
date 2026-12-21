import {CanvasVisual} from "../motion/CanvasVisual";
import {AbsoluteFill,Html5Audio,OffthreadVideo,Sequence,useCurrentFrame,useVideoConfig} from "remotion";
import type {ReactNode} from "react";
import {captionAppearanceSchema,type Design,type ModelAsset,type Project,type Scene} from "../schemas/project";
import {AnimatedArrow,BackgroundLayer,CameraPan,CameraZoom,clamp,ease,pop,wipe} from "./motion";
import {MetroArt} from "./metro";
import {CanUseThree,ThreeScene} from "./three";

export type VideoProps = {project:Project; safe?:boolean; force2d?:boolean; requireWebGL?:boolean; narrationUrl?:string;scrubbing?:boolean;
  /** A rendered Blender film. When set, scenes contribute only their captions. */
  background?:string;filmRate?:number};
const normalWord=(word:string)=>word.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu,"");

export function CaptionOverlay({scene,frame,width,height,fps,preset}:{scene:Scene;frame:number;width:number;height:number;fps:number;preset:Project["config"]["captionStyle"]}) {
  const cue = scene.captions.find(c => frame>=c.startFrame && frame<c.endFrame);
  if(!cue) return null;
  const style=scene.captionStyle??preset;
  const custom=captionAppearanceSchema.parse(scene.captionAppearance??{});
  const words=cue.text.split(/\s+/);
  const smallSide=Math.min(width,height);
  const longest=Math.max(...words.map(word=>word.length));
  const fontSize=Math.max(7,Math.min(custom.fontSize, (width/smallSide)*157/Math.max(1,words.join(" ").length)*custom.maxLines*10, (width/smallSide)*1280/longest)*smallSide/1080);
  const age=frame-cue.startFrame;
  const highlighted=cue.wordStarts?.length===words.length?Math.max(0,cue.wordStarts.findLastIndex(start=>start<=age)):Math.floor(clamp(age/Math.max(1,cue.endFrame-cue.startFrame))*words.length);
  const bottom=scene.captionPosition==="bottom";
  const middle=scene.captionPosition==="middle";
  return <div style={{
    position:"absolute",left:"9%",right:"13%",textAlign:"center",top:bottom?"76%":middle?"51%":"11%",
    transform:`translateY(${middle?-50:0}%) scale(${style==="Minimal"?1:.96+.04*pop(age,fps)})`,
    color:custom.textColor,fontFamily:custom.font,fontSize,fontWeight:style==="Minimal"?500:850,lineHeight:custom.lineSpacing,
  }}>
    <span style={{display:"inline-block",padding:style==="Card"?".26em .48em":".13em .22em",borderRadius:".23em",
      background:style==="Card"?custom.backgroundColor:"transparent",textShadow:custom.shadow?"0 3px 9px #000b":undefined,
      WebkitTextStroke:custom.stroke||style==="Outline"?"0.035em #10131f":undefined,paintOrder:"stroke fill",overflowWrap:"anywhere",whiteSpace:custom.maxLines===1?"nowrap":undefined}}>
      {words.map((word,i)=><span key={i} style={{color:style==="Karaoke"&&i===highlighted||style!=="Minimal"&&cue.highlightWords.some(key=>normalWord(key)===normalWord(word))?custom.highlightColor:undefined,
        visibility:style==="Karaoke"&&i>highlighted?"hidden":undefined}}>{word}{i+1<words.length?" ":""}</span>)}
    </span>
  </div>;
}

export function VectorDesign({design,progress,scene}:{design:Design;progress:number;scene:Scene}) {
  return <svg viewBox="0 0 1080 1920" width="100%" height="100%" style={{position:"absolute",inset:0}}>
    <CameraPan x={scene.camera.movement==="pan"?40-80*progress:0} y={0}><CameraZoom amount={scene.camera.movement==="zoom"?1+progress*.12:1}>
    {design.shapes.map((shape,index)=>{
      const t=clamp((progress-shape.start)/(shape.end-shape.start));
      const position=shape.motion==="travel"?ease(t):shape.motion==="slide"?1-ease(t):0;
      const spin=shape.motion==="rotate"?t*360:0;
      const pulse=shape.motion==="pulse"?1+Math.sin(t*Math.PI*6)*.09:1;
      const fade=shape.motion==="static"?1:progress<shape.start?0:shape.motion==="reveal"||shape.motion==="slide"?ease(t):1;
      const stroke=shape.stroke??undefined;
      const common={fill:shape.fill,stroke,strokeWidth:shape.strokeWidth};
      return <g key={index} opacity={fade} transform={`translate(${shape.x+shape.dx*position} ${shape.y+shape.dy*position}) rotate(${spin}) scale(${pulse})`}>
        {shape.kind==="rect" && <rect {...common} width={shape.width} height={shape.height} rx={shape.radius}/>}
        {shape.kind==="circle" && <circle {...common} r={shape.radius}/>}
        {shape.kind==="ellipse" && <ellipse {...common} rx={shape.width/2} ry={shape.height/2}/>}
        {shape.kind==="line" && <path d={`M0 0l${shape.dx} ${shape.dy}`} stroke={stroke??shape.fill} strokeWidth={shape.strokeWidth}/>}
        {shape.kind==="path" && <path {...common} d={shape.path} pathLength={1} strokeDasharray={shape.motion==="trace"?1:undefined} strokeDashoffset={shape.motion==="trace"?1-t:undefined}/>}
        {shape.kind==="arrow" && <AnimatedArrow x={0} y={0} dx={shape.dx} dy={shape.dy} color={shape.fill}/>}
        {shape.kind==="text" && <text {...common} fontFamily="Arial" fontSize={shape.height} fontWeight={800}>{shape.content}</text>}
      </g>;
    })}
    </CameraZoom></CameraPan>
  </svg>;
}

export function SceneVisual({scene,design,model,projectId,frame,fallbackOnly=false,requireWebGL=false,scrubbing}:{scene:Scene;design?:Design;model?:ModelAsset;projectId?:string;frame:number;fallbackOnly?:boolean;requireWebGL?:boolean;scrubbing?:boolean}) {
  const progress=clamp(frame/Math.max(1,scene.durationInFrames-1));
  if(design?.motion)return <CanvasVisual design={design.motion} progress={frame/scene.durationInFrames} blank={scene.background} stillOnly={scrubbing}/>;
  const has3d=scene.renderer!=="2d" && (Boolean(model||design?.meshes.length)||scene.demo==="alignment");
  const fallback=<>{scene.demo?<AbsoluteFill><MetroArt kind={scene.demo} progress={progress}/></AbsoluteFill>:design&&<VectorDesign design={design} scene={scene} progress={progress}/>}</>;
  return <AbsoluteFill>
    <BackgroundLayer color={scene.background}/>
    {has3d&&!fallbackOnly ? <CanUseThree fallback={requireWebGL?<WebGLFailure/>:fallback}>
      <ThreeViewport scene={scene} design={design} model={model} projectId={projectId} progress={progress}/>
      {scene.demo && <AbsoluteFill><MetroArt kind={scene.demo} progress={progress} withThree/></AbsoluteFill>}
      {!scene.demo && scene.renderer==="hybrid" && design && <VectorDesign design={design} scene={scene} progress={progress}/>}
    </CanUseThree> : fallback}
  </AbsoluteFill>;
}
function WebGLFailure(): never {
  throw new Error("WebGL2 is unavailable. Enable the 2D fallback in Render settings or select a supported Chrome executable.");
}

function ThreeViewport({scene,design,model,projectId,progress}:{scene:Scene;design?:Design;model?:ModelAsset;projectId?:string;progress:number}) {
  const {width,height}=useVideoConfig();
  const [top,region]=scene.demo?[.28,.4]:scene.captionPosition==="top"?[.29,.61]:
    scene.captionPosition==="middle"?[.055,.39]:[.075,.64];
  return <div style={{position:"absolute",top:`${top*100}%`,width:"100%",height:`${region*100}%`}}>
    <ThreeScene scene={scene} design={design} model={model} projectId={projectId} progress={progress} width={width} height={Math.max(1,Math.round(height*region))}/>
  </div>;
}
export function SceneTransition({scene,frame,children}:{scene:Scene;frame:number;children:ReactNode}) {
  const phase=scene.startFrame===0||!scene.transition.durationInFrames?1:ease((frame+1)/scene.transition.durationInFrames);
  return <AbsoluteFill style={{opacity:scene.transition.type==="fade"?phase:1,clipPath:scene.transition.type==="wipe"?wipe(phase):undefined}}>{children}</AbsoluteFill>;
}
function SceneLayer({scene,project,force2d,requireWebGL,scrubbing,captionsOnly}:{scene:Scene;project:Project;force2d?:boolean;requireWebGL?:boolean;scrubbing?:boolean;captionsOnly?:boolean}) {
  const frame=useCurrentFrame();
  const {width,height,fps}=useVideoConfig();
  if(captionsOnly)return <AbsoluteFill><CaptionOverlay scene={scene} frame={frame} width={width} height={height} fps={fps} preset={project.config.captionStyle}/></AbsoluteFill>;
  return <AbsoluteFill style={{background:scene.background}}><SceneTransition scene={scene} frame={frame}>
    <SceneVisual scene={scene} projectId={project.id} design={project.designs[scene.id]} model={scene.modelAssetId?project.models[scene.modelAssetId]:undefined} frame={frame} fallbackOnly={force2d} requireWebGL={requireWebGL} scrubbing={scrubbing}/>
    <CaptionOverlay scene={scene} frame={frame} width={width} height={height} fps={fps} preset={project.config.captionStyle}/>
  </SceneTransition></AbsoluteFill>;
}

export function Video({project,safe,force2d,requireWebGL,narrationUrl,scrubbing,background,filmRate=1}:VideoProps) {
  const {fps}=useVideoConfig();
  return <AbsoluteFill style={{background:"#121826",overflow:"hidden"}}>
    {background&&<OffthreadVideo src={background} playbackRate={filmRate} muted style={{width:"100%",height:"100%",objectFit:"cover"}}/>}
    {narrationUrl&&project.config.audioEnabled&&<Html5Audio src={narrationUrl}/>}
    {project.scenes.map(scene=><Sequence key={scene.id} from={scene.startFrame} durationInFrames={scene.durationInFrames} name={scene.title}
      premountFor={project.designs[scene.id]?.motion?Math.round(fps*.75):undefined}>
      <SceneLayer scene={scene} project={project} force2d={force2d} requireWebGL={requireWebGL} scrubbing={scrubbing} captionsOnly={Boolean(background)}/>
    </Sequence>)}
    {safe && <div style={{position:"absolute",inset:"9% 12% 14% 8%",border:"3px dashed #dcff75",pointerEvents:"none"}}/>}
  </AbsoluteFill>;
}
