import {createHash} from "node:crypto";
import type {Project} from "../schemas/project";

export function storyRevision(project:Project) {
  const {width,height,fps,captionStyle,audioEnabled}=project.config;
  return createHash("sha256").update(JSON.stringify({
    animationVersion:3,width,height,fps,captionStyle,
    narration:audioEnabled?project.narration:null,
    script:project.script,
    scenes:project.scenes,
    artwork:project.scenes.map(scene=>project.designs[scene.id]),
    models:project.scenes.map(scene=>scene.modelAssetId&&project.models[scene.modelAssetId]),
  })).digest("hex");
}

export function nextStoryProjectId(id:string) {
  return "story-"+createHash("sha256").update(id).digest("hex").slice(0,40);
}
