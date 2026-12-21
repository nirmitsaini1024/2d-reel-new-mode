import {Composition,registerRoot} from "remotion";
import {Video, type VideoProps} from "./composition";
import {demoProject} from "../schemas/demo";
import {totalFrames} from "../schemas/project";

const initial=demoProject();
const defaults:VideoProps={project:initial};
const Root=()=> <Composition id="Explainer" component={Video} defaultProps={defaults} width={1080} height={1920} fps={30}
  durationInFrames={totalFrames(initial.scenes)} calculateMetadata={({props})=>{
    const {width,height,fps}=props.project.config;
    return {width,height,fps,durationInFrames:Math.max(1,totalFrames(props.project.scenes))};
  }}/>;
registerRoot(Root);
