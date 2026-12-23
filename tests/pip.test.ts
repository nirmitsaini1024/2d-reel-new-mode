import assert from "node:assert/strict";
import {test} from "node:test";
import {mkdtemp,readFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {demoProject} from "../src/schemas/demo";
import {configSchema} from "../src/schemas/project";
import {blenderFingerprint} from "../src/server/blender";

test("Pip is selectable without invalidating old Kabir projects",()=>{
  const project=demoProject();
  const config=configSchema.parse({...project.config,generationMode:"blender",aspectRatio:"9:16",width:720,height:1280});
  const original=blenderFingerprint({...project,config});
  assert.equal(original,blenderFingerprint({...project,config:{...config,blenderLead:"kabir"}}));
  assert.notEqual(original,blenderFingerprint({...project,config:configSchema.parse({...config,blenderLead:"pip"})}));
});

test("Pip stages a full set of transparent pose cards", async t=>{
  const dest=await mkdtemp(join(tmpdir(),"pip-cast-"));
  t.after(()=>rm(dest,{recursive:true,force:true}));
  await promisify(execFile)(process.execPath,["blender/cast/cast.mjs","pip",dest]);
  const m=JSON.parse(await readFile(join(dest,"manifest.json"),"utf8"));
  assert.equal(m.id,"pip");
  assert.deepEqual(m.anchor,{x:220,y:442});
  assert.equal(new Set(m.poses.map((p:{name:string})=>p.name)).size,145);
  for(const pose of m.poses){
    const png=await readFile(join(dest,pose.file));
    assert.equal(png.readUInt32BE(16),440);
    assert.equal(png.readUInt32BE(20),460);
    assert.equal(png[25],6);
  }
});
