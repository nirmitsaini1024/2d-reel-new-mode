import {test} from "node:test";
import assert from "node:assert/strict";
import {demoProject} from "../src/schemas/demo";
import {filmCaptions,chooseRecording} from "../src/schemas/recordings";
import {visibleExports} from "../src/schemas/exports";
import {jobOptionsSchema,type Recording} from "../src/schemas/project";

function example(){
  const project=demoProject();
  project.config.generationMode="blender";
  project.script!.sections=[{...project.script!.sections[0],text:"Bring coffee"}];
  project.scenes=[{...project.scenes[0],script:"Bring tea",captions:[
    {text:"Bring tea",highlightWords:["tea"],startFrame:0,endFrame:30}]}];
  const track:Recording={source:"elevenlabs",words:[{text:"Bring",start:0,end:.5},{text:"coffee",start:.6,end:1}],
    narration:{file:"narration-aaaaaaaaaaaaaaaaaaaaaaaa.mp3",name:"Voice",durationSeconds:2,peaks:Array(160).fill(0)}};
  project.recordings=[track];
  project.exports=[{label:"Final MP4",file:"old.mp4",date:new Date().toISOString(),hasAudio:true,audioFile:"old.mp3"}];
  return chooseRecording(project,track);
}

test("a new Blender voice hides the previous final and updates matching captions without editing the storyboard",()=>{
  const project=example();
  assert.equal(visibleExports(project).length,0);
  const cue=filmCaptions(project)[0].captions[0];
  assert.equal(cue.text,"Bring coffee");
  assert.deepEqual(cue.highlightWords,["coffee"]);
  assert.equal(project.scenes[0].captions[0].text,"Bring tea");
  assert.equal(jobOptionsSchema.parse({task:"render",reuseFilm:true}).reuseFilm,true);
});

test("custom captions, uploads and unmatched scripts keep the authored cues",()=>{
  const project=example();
  project.recordings![0].source="upload";
  assert.equal(filmCaptions(project),project.scenes);
  project.recordings![0].source="elevenlabs";
  project.script!.sections[0].text="Bring water";
  assert.equal(filmCaptions(project),project.scenes);
  project.script!.sections[0].text="Bring coffee";
  project.scenes[0].captions[0].text="Custom caption";
  assert.equal(filmCaptions(project),project.scenes);
});
