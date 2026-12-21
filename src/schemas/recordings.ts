import {totalFrames,type Project,type Recording} from "./project";
import {syncSpokenCaptions} from "./spoken-alignment";

export function recordings(project:Project):Recording[]{
  const list=project.recordings??[];
  if(!project.narration||list.some(track=>track.narration.file===project.narration!.file))return list;
  // Older projects stored just the active manual upload.
  return [{source:"upload",narration:project.narration,words:project.narrationWords??[]},...list];
}

export function chooseRecording(project:Project,track:Recording):Project {
  const {narration,words}=track;
  if(!words.length)throw new Error("This legacy audio has no word timestamps. Re-upload it to align the captions.");
  const scenes=project.scenes.length?syncSpokenCaptions(project.scenes,words,narration.durationSeconds,project.config.fps):[];
  const durationSeconds=scenes.length?totalFrames(scenes)/project.config.fps:narration.durationSeconds;
  return {...project,scenes,narration,narrationWords:words,config:{...project.config,audioEnabled:true,durationSeconds}};
}

export function addRecording(project:Project,track:Recording):Project{
  const list=recordings(project);
  const active=list.find(item=>item.narration.file===project.narration?.file);
  const preserveUpload=track.source==="elevenlabs"&&active?.source==="upload";
  if(preserveUpload&&active.narration.file===track.narration.file)return project;
  const exports=project.exports.map(item=>item.hasAudio&&!item.audioFile&&project.narration
    ?{...item,audioFile:project.narration.file}:item);
  const next={...project,exports,recordings:[track,...list.filter(item=>item.narration.file!==track.narration.file)]};
  return preserveUpload?next:chooseRecording(next,track);
}

// Follow same-length script revisions only when the generated take confirms the
// new wording and the captions still match the original storyboard verbatim.
export function filmCaptions(project:Project){
  const {scenes,script,narration,narrationWords:words}=project;
  if(!script||!narration||!words?.length||!project.config.audioEnabled||
    project.recordings?.find(r=>r.narration.file===project.narration?.file)?.source!=="elevenlabs")return scenes;
  const tokens=(text:string)=>text.trim().split(/\s+/);
  const revised=script.sections.flatMap(section=>tokens(section.text));
  const original=scenes.flatMap(scene=>tokens(scene.script));
  if(revised.length!==words.length||original.length!==words.length||
    revised.some((word,i)=>word!==words[i].text)||original.every((word,i)=>word===revised[i])||
    scenes.flatMap(scene=>scene.captions.map(c=>c.text)).join(" ")!==original.join(" "))return scenes;
  let index=0;
  const updated=scenes.map(scene=>({...scene,captions:scene.captions.map(cue=>{
    const before=tokens(cue.text);
    const after=before.map(()=>revised[index++]);
    const highlightWords=cue.highlightWords.map(word=>{
      const i=before.findIndex(token=>token===word);
      return i<0?word:after[i];
    });
    return {...cue,text:after.join(" "),highlightWords};
  })}));
  // A replacement can exceed caption length or timing limits. Keep the
  // authored cues in that case so the recording remains playable.
  try{return syncSpokenCaptions(updated,words,narration.durationSeconds,project.config.fps);}
  catch{return scenes;}
}
