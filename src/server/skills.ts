import {mkdir,readFile,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {fileURLToPath} from "node:url";

const skillRoot=fileURLToPath(new URL("../../.agents/skills/",import.meta.url));

const stages=["research","script-generation","storyboard","animation-2d","animation-3d","motion","publishing","voice-direction"] as const;
export type Stage=typeof stages[number];

export function selectedSkills(stage:Stage,humor=1,repair=false) {
  if(!stages.includes(stage)) throw new Error("Unknown generation stage");
  const names:string[]=[stage];
  const writing=stage==="script-generation"||stage==="storyboard";
  const artwork=stage==="animation-2d"||stage==="animation-3d";
  if(writing) names.push("short-form-video-script","hook");
  if(stage==="animation-3d") names.push("animation-2d");
  if(stage==="storyboard"||artwork) names.push("captions");
  if((writing||artwork)&&humor>=3) names.push("humor-comedian");
  if(artwork&&repair) names.push("scene-validation");
  return names.map(name=>"framecraft-"+name);
}

async function readSkill(name:string) {
  try {return await readFile(join(skillRoot,name,"SKILL.md"),"utf8");}
  catch(error) {
    if((error as NodeJS.ErrnoException).code==="ENOENT")
      throw new Error(`The Framecraft checkout is missing .agents/skills/${name}/SKILL.md.`,{cause:error});
    throw error;
  }
}

// Inline skill bodies for CLIs that receive instructions through a system prompt.
export async function skillInstructions(stage:Stage,humor?:number,repair?:boolean) {
  const names=selectedSkills(stage,humor,repair);
  const bodies=await Promise.all(names.map(readSkill));
  return {names,text:bodies.map((body,index)=>`<skill name="${names[index]}">\n${body.replace(/^---\n[\s\S]*?\n---\n/,"").trim()}\n</skill>`).join("\n\n")};
}

// Only trusted stage names can select files. Keep the scratch directory outside
// the repository so discovery cannot pick up a second copy from an ancestor.
export async function prepareSkills(cwd:string,stage:Stage,humor?:number,repair?:boolean) {
  const names=selectedSkills(stage,humor,repair);
  await Promise.all(names.map(async name=>{
    const dir=join(cwd,".agents","skills",name);
    await mkdir(dir,{recursive:true});
    await writeFile(join(dir,"SKILL.md"),await readSkill(name));
  }));
  return names.map(name=>"$"+name).join(" ");
}
