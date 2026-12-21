import {profileUrl} from "../studio/profile";
import {useLoader} from "@react-three/fiber";
import {useLayoutEffect, useMemo} from "react";
import {AnimationMixer,Box3,LoopOnce,Vector3} from "three";
import {GLTFLoader} from "three/addons/loaders/GLTFLoader.js";
import {clone} from "three/addons/utils/SkeletonUtils.js";
import type {ModelAsset} from "../schemas/project";

export function Model({asset,progress,projectId}:{asset:ModelAsset;progress:number;projectId?:string}) {
  const content=useLoader(GLTFLoader,asset.data?`data:${asset.mime};base64,${asset.data}`:profileUrl(`/api/projects/${projectId}/models/${asset.id}`));
  const {object,center,scale,mixer,clip}=useMemo(()=>{
    const object=clone(content.scene);
    const bounds=new Box3().setFromObject(object);
    const center=bounds.getCenter(new Vector3());
    const size=bounds.getSize(new Vector3());
    const scale=5.5/Math.max(.01,size.x,size.y,size.z);
    const mixer=new AnimationMixer(object);
    const clip=content.animations[0];
    if(clip) {
      const action=mixer.clipAction(clip);
      action.setLoop(LoopOnce,1);
      action.clampWhenFinished=true;
      action.play();
    }
    return {object,center,scale,mixer,clip};
  },[content]);
  useLayoutEffect(()=>{
    if(clip) {
      const action=mixer.clipAction(clip);
      action.paused=false;
      mixer.setTime(Math.min(clip.duration*.9999,progress*clip.duration));
    }
  },[clip,mixer,progress]);
  return <group scale={scale} rotation={[0,clip?0:progress*Math.PI*.3,0]}>
    <group position={[-center.x,-center.y,-center.z]}><primitive object={object}/></group>
  </group>;
}
