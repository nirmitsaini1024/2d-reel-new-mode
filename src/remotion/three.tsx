import {ThreeCanvas} from "@remotion/three";
import {useThree,extend} from "@react-three/fiber";
import {Box3,Object3D,Vector3} from "three";
import {RoundedBoxGeometry} from "three/addons/geometries/RoundedBoxGeometry.js";
import {cameraPose,pose,shotBounds} from "./spatial";
import {useLayoutEffect,useMemo, type ReactNode} from "react";
import type {Design,ModelAsset,Scene} from "../schemas/project";
import {Model} from "./model";
import {ease} from "./motion";

export function webglAvailable() {
  if (typeof document === "undefined") return false;
  const canvas = document.createElement("canvas");
  const gl = canvas.getContext("webgl2");
  if (!gl) return false;
  gl.getExtension("WEBGL_lose_context")?.loseContext();
  return true;
}

const Bevel=extend(RoundedBoxGeometry);
function Box({at,size,color,opacity=1}:{at:[number,number,number];size:[number,number,number];color:string;opacity?:number}) {
  return <mesh position={at} castShadow={opacity===1} receiveShadow><Bevel args={[...size,2,Math.min(.055,Math.min(...size)*.18)]}/><meshStandardMaterial color={color} roughness={.72} opacity={opacity} transparent={opacity<1}/></mesh>;
}
export function IsometricScene({progress}:{progress:number}) {
  const stop=ease(progress/.72);
  const door=ease((progress-.72)/.28);
  return <>
    <Box at={[0,-.45,0]} size={[12,.45,5.7]} color="#384c72"/>
    <Box at={[0,.05,1.85]} size={[11.6,.7,1.85]} color="#8ca3c2"/>
    <Box at={[0,.43,1.57]} size={[11.5,.07,.13]} color="#dcff75"/>
    {[-.22,.79].map(z=><Box key={z} at={[0,-.04,z]} size={[11.7,.13,.07]} color="#afc4dc"/>)}
    {Array.from({length:19},(_,i)=><Box key={i} at={[-5.4+i*.6,-.13,.29]} size={[.17,.12,1.48]} color="#15243e"/>)}
    {[-1.42,1.61].map(x=><group key={x} position={[x,.87,1.19]}>
      {[-.5,.5].map(side=><Box key={side} at={[side*(.47+door*.46),0,0]} size={[.8,.96,.12]} color="#9e95ff" opacity={.38}/>)}
      <Box at={[0,.57,0]} size={[1.98,.055,.10]} color="#dcff75"/>
    </group>)}
    <group position={[-3.3*(1-stop),.56,.29]}>
      <Box at={[0,.22,0]} size={[6.8,1.26,1.21]} color="#e7f3ee"/>
      <Box at={[0,-.3,0]} size={[6.84,.28,1.23]} color="#4a59ca"/>
      <Box at={[0,.24,.617]} size={[6.78,.10,.018]} color="#dcff75"/>
      <Box at={[3.407,.38,0]} size={[.02,.47,1.01]} color="#1c2d4a"/>
      {[-2.73,-.48,.35,2.75].map(x=><Box key={x} at={[x,.5,.616]} size={[.51,.43,.026]} color="#1c2d4a"/>)}
      {[-1.42,1.61].map(x=><group key={x} position={[x,.26,.64]}>
        <Box at={[0,0,0]} size={[.91,.92,.04]} color="#243858"/>
        {[-1,1].map(side=><Box key={side} at={[side*(.22+door*.28),0,.035]} size={[.39,.89,.05]} color="#abb9d9"/>)}
      </group>)}
    </group>
  </>;
}

function Meshes({design,progress}:{design:Design;progress:number}) {
  return <>{design.meshes.map((mesh,index)=>{
    const {position,rotation}=pose(mesh,progress);
    return <mesh key={index} position={position} rotation={rotation} castShadow receiveShadow>
      {mesh.kind==="box" && <Bevel args={[...mesh.size,2,Math.min(.08,Math.min(...mesh.size)*.16)]}/>}
      {mesh.kind==="sphere" && <sphereGeometry args={[mesh.size[0],32,24]}/>}
      {mesh.kind==="cylinder" && <cylinderGeometry args={[...mesh.size,48]}/>}
      {mesh.kind==="cone" && <coneGeometry args={[mesh.size[0],mesh.size[1],32]}/>}
      {mesh.kind==="torus" && <torusGeometry args={[mesh.size[0],mesh.size[1],20,48]}/>}
      <meshStandardMaterial color={mesh.color} metalness={mesh.finish==="metal"?.55:.04}
        roughness={{metal:.32,gloss:.19,matte:.64,glow:.4}[mesh.finish]}
        emissive={mesh.finish==="glow"?mesh.color:"#000000"} emissiveIntensity={.85}/>
    </mesh>;
  })}</>;
}
export function CanUseThree({children,fallback}:{children:ReactNode;fallback:ReactNode}) {
  const supported=useMemo(webglAvailable,[]);
  return supported?children:fallback;
}
function CameraRig({shot}:{shot:ReturnType<typeof cameraPose>}) {
  const camera=useThree(state=>state.camera);
  useLayoutEffect(()=>{
    camera.position.copy(shot.position);
    camera.lookAt(shot.target);
    camera.zoom="isOrthographicCamera" in camera?shot.zoom:1;
    camera.far=shot.far;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
  },[camera,shot]);
  return null;
}
export function ThreeScene({scene,design,model,projectId,progress,width,height}:{scene:Scene;design?:Design;model?:ModelAsset;projectId?:string;progress:number;width:number;height:number}) {
  const orthographic=scene.camera.type==="orthographic";
  const bounds=useMemo(()=>{
    if(model) return new Box3(new Vector3(-3,-3,-3),new Vector3(3,3,3));
    if(scene.demo==="alignment") return new Box3(new Vector3(-6.7,-.7,-2.85),new Vector3(6,1.5,2.85));
    return shotBounds(design!.meshes);
  },[model,scene.demo,design]);
  const subject=model||scene.demo?undefined:design?.meshes.find(part=>part.travel.some(Boolean));
  const shot=cameraPose(scene.camera,bounds,width,height,progress,subject);
  const lightTarget=useMemo(()=>new Object3D(),[]);
  const center=bounds.getCenter(new Vector3());
  const radius=Math.max(.1,bounds.getSize(new Vector3()).length()/2);
  return <ThreeCanvas width={width} height={height} shadows orthographic={orthographic}
    camera={{position:[0,0,20],fov:34,near:.001,far:2000}}>
    <CameraRig shot={shot}/>
    <hemisphereLight args={["#fff9ec","#849ac0",1.25]}/>
    <group position={center}>
      <primitive object={lightTarget}/>
      <directionalLight target={lightTarget} position={[-radius,2*radius,radius]} intensity={2.45} castShadow
        shadow-mapSize={[1024,1024]} shadow-normalBias={radius*.003}
        shadow-camera-left={-radius} shadow-camera-right={radius} shadow-camera-top={radius}
        shadow-camera-bottom={-radius} shadow-camera-near={.01} shadow-camera-far={radius*5}/>
    </group>
    <directionalLight position={[3,2,-4]} color="#a9dfff" intensity={2.1}/>
    <directionalLight position={[3,1,4]} color="#ffdfce" intensity={.62}/>
    {model ? <Model asset={model} projectId={projectId} progress={progress}/> : scene.demo==="alignment" ? <IsometricScene progress={progress}/> : design && <Meshes design={design} progress={progress}/>}
  </ThreeCanvas>;
}
