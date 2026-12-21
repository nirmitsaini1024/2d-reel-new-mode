import assert from "node:assert/strict";
import {mkdtemp,readFile,readdir,rm} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {test} from "node:test";
import {OrthographicCamera,PerspectiveCamera,Vector3} from "three";
import {cameraPose,pose,shotBounds} from "../src/remotion/spatial";
import {designSchema} from "../src/schemas/project";
import {prepareSkills,selectedSkills} from "../src/server/skills";

test("native skill mentions match the frontmatter of only the selected stage",async()=>{
  for(const stage of ["research","script-generation","storyboard","animation-2d","animation-3d","publishing"] as const) {
    const cwd=await mkdtemp(join(tmpdir(),"studio-test-"));
    try {
      const names=selectedSkills(stage,5,true);
      const mentions=await prepareSkills(cwd,stage,5,true);
      const root=join(cwd,".agents","skills");
      assert.deepEqual((await readdir(root)).sort(),[...names].sort());
      assert.equal(mentions,names.map(name=>"$"+name).join(" "));
      for(const name of names) {
        const source=await readFile(join(root,name,"SKILL.md"),"utf8");
        assert.match(source,new RegExp(`^---\\nname: ${name}\\ndescription: .+\\n---\\n`));
      }
    } finally {await rm(cwd,{recursive:true,force:true});}
  }
  assert.deepEqual(selectedSkills("research",5),["framecraft-research"]);
  assert.deepEqual(selectedSkills("publishing",5),["framecraft-publishing"]);
  assert.ok(!selectedSkills("script-generation",2).includes("framecraft-humor-comedian"));
  assert.ok(selectedSkills("storyboard",3).includes("framecraft-humor-comedian"));
  assert.ok(!selectedSkills("animation-3d").includes("framecraft-scene-validation"));
  assert.ok(selectedSkills("animation-3d",1,true).includes("framecraft-scene-validation"));
});

const box={kind:"box",color:"#ffffff",size:[3,2,1],position:[8,2,4],travel:[-8,2,0],rotation:[0,0,0]};
test("legacy parts remain valid and timed parts hold before and after their move",()=>{
  const [legacy,part]=designSchema.parse({shapes:[],meshes:[box,{...box,start:.2,end:.8,spin:[0,Math.PI,0]}]}).meshes;
  assert.equal(legacy.finish,"matte");
  assert.equal(pose(part,.1).position.x,8);
  assert.equal(pose(part,.9).position.x,0);
  assert.ok(Math.abs(pose(part,.5).rotation.y-Math.PI/2)<1e-6);
  assert.throws(()=>designSchema.parse({shapes:[],meshes:[{...box,start:.6,end:.5}]}));
});

test("moving geometry remains framed in portrait and landscape across camera modes",()=>{
  const parts=designSchema.parse({shapes:[],meshes:[box,{...box,kind:"torus",spin:[0,4,0]}]}).meshes;
  const bounds=shotBounds(parts);
  for(const [w,h] of [[1080,1240],[1920,690]]) for(const movement of ["static","zoom","pan","orbit","follow"] as const)
    for(const t of [0,.25,.5,.75,1]) for(const type of ["orthographic","perspective"] as const) {
      const shot=cameraPose({movement,type},bounds,w,h,t,parts[0]);
      const camera=type==="orthographic"?new OrthographicCamera(-w/2,w/2,h/2,-h/2,.001,shot.far):
        new PerspectiveCamera(34,w/h,.001,shot.far);
      camera.position.copy(shot.position);
      camera.lookAt(shot.target);
      if(type==="orthographic") camera.zoom=shot.zoom;
      camera.updateProjectionMatrix();
      camera.updateMatrixWorld();
      for(const a of [bounds.min,bounds.max]) for(const b of [bounds.min,bounds.max]) for(const c of [bounds.min,bounds.max]) {
        const point=new Vector3(a.x,b.y,c.z).project(camera);
        assert.ok(Math.max(Math.abs(point.x),Math.abs(point.y),Math.abs(point.z))<1);
      }
    }
});
