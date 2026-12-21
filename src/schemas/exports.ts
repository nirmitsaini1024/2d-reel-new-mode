import type {Project} from "./project";

export function visibleExports(project:Pick<Project,"exports"|"config"|"narration">) {
  const needsAudio=project.config.audioEnabled&&Boolean(project.narration);
  const eligible=project.exports.filter(item=>needsAudio?item.hasAudio===true&&(!item.audioFile||item.audioFile===project.narration?.file):!item.audioFile);
  const latestFinal=eligible.find(item=>item.label==="Final MP4");
  return eligible.filter(item=>item.label!=="Final MP4"||item===latestFinal);
}
