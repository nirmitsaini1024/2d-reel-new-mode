// Run only on demand. Uses the signed-in CLI and bundled evidence, no user projects.
import {writeFile,mkdtemp} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {demoProject} from "../src/schemas/demo";
import {scriptBudget} from "../src/schemas/script-timing";
import {scriptSchema,designSchema} from "../src/schemas/project";
import {codex} from "../src/server/codex";
import {validateDesign} from "../src/server/generated";

const dir=await mkdtemp(join(tmpdir(),"framecraft-sample-"));
console.log(dir);
const {config,research,scenes}=demoProject();
config.humor=5;
config.preferredRenderer="3d";
const shared={signal:new AbortController().signal,log:console.log,humor:config.humor};
const script=await codex({...shared,schema:scriptSchema,skill:"script-generation",
  prompt:JSON.stringify({config,request:"",material:{research,wordBudget:scriptBudget(config.durationSeconds)}})});
await writeFile(join(dir,"script.json"),JSON.stringify(script,null,2));
const scene={...scenes[3],demo:undefined,renderer:"3d"};
const design=await codex({...shared,schema:designSchema,skill:"animation-3d",
  prompt:JSON.stringify({config,request:"",material:{scene,repairFeedback:""}})});
await writeFile(join(dir,"design.json"),JSON.stringify(validateDesign(design,"3d",scene.background),null,2));
console.log(design.meshes.length,"meshes");
