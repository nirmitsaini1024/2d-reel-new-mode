import {test} from "node:test";
import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {mkdtemp,readFile,readdir,rm} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {importNarration} from "../src/server/narration-asset";

const exec=promisify(execFile);
test("Mac narration imports probe the content and preserve MP3 bytes",async()=>{
  const dir=await mkdtemp(join(tmpdir(),"voice-test-"));
  try {
    for(const [extension,codec] of [["mp3","libmp3lame"],["mpeg","mp2"],["m4a","aac"],["aac","aac"]]) {
      const path=join(dir,"sample."+extension);
      await exec("ffmpeg",["-v","error","-f","lavfi","-i","sine=frequency=600:duration=6","-c:a",codec,path]);
      const bytes=await readFile(path);
      const name=extension==="mp3"?"voice.mp3.mpeg":"voice."+extension;
      const result=await importNarration(dir,bytes,name);
      assert.equal(result.name,name);
      assert.ok(Math.abs(result.durationSeconds-6)<.15);
      assert.ok(result.peaks.some(value=>value>0));
      const output=join(dir,result.file);
      if(extension==="mp3") assert.deepEqual(await readFile(output),bytes);
      const {stdout}=await exec("ffprobe",["-v","error","-show_entries","stream=codec_name","-of","csv=p=0",output]);
      assert.equal(stdout.trim(),"mp3");
    }
    await assert.rejects(importNarration(dir,Buffer.from("invalid"),"voice.mp3.mpeg"),/audio-only/);
    const movie=join(dir,"movie.mpeg");
    await exec("ffmpeg",["-v","error","-f","lavfi","-i","color=size=160x120:duration=6","-i",join(dir,"sample.mp3"),"-c:v","mpeg2video",movie]);
    await assert.rejects(importNarration(dir,await readFile(movie),"movie.mpeg"),/audio-only/);
    assert.ok(!(await readdir(dir)).some(file=>file.startsWith("upload-")));
  } finally {await rm(dir,{recursive:true,force:true});}
});
