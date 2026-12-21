import assert from "node:assert/strict";
import {test} from "node:test";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {setTimeout as wait} from "node:timers/promises";
import {alignSceneScripts} from "../src/schemas/script-alignment";
import {demoProject} from "../src/schemas/demo";
import type {generateContent} from "../src/server/generate";

const directory=await mkdtemp(join(tmpdir(),"framecraft-align-"));
process.env.STUDIO_PROJECTS_DIR=directory;

const sections=[
  "Ye guard roz ek chor ko salute karta tha!",
  "Retirement ke din guard bola, “Bhai, ab toh bata de. Tu roz chura kya raha tha?”",
  "Banda muskuraaya… “Wheelbarrows.”",
];
const approved=sections.join(" ");

test("retyped quotes, ellipses and dashes keep the exact approved wording",()=>{
  const retyped=["Ye guard roz ek chor ko salute karta tha!",
    "Retirement ke din guard bola, \"Bhai, ab toh bata de. Tu roz chura kya raha tha?\"",
    "Banda muskuraaya... \"Wheelbarrows.\""];
  assert.deepEqual(alignSceneScripts(approved,retyped),sections);
  // Boundaries may fall anywhere between words, not only at section ends.
  assert.deepEqual(alignSceneScripts(approved,["Ye guard roz ek chor","ko salute karta tha! Retirement ke din guard bola, \"Bhai, ab toh bata de. Tu roz chura kya raha tha?\" Banda muskuraaya... Wheelbarrows"]),
    ["Ye guard roz ek chor","ko salute karta tha! Retirement ke din guard bola, “Bhai, ab toh bata de. Tu roz chura kya raha tha?” Banda muskuraaya… “Wheelbarrows.”"]);
  // A detached punctuation token stays with the scene before the boundary.
  assert.deepEqual(alignSceneScripts("Wait … then go.",["Wait","then go."]),["Wait …","then go."]);
});

test("added, dropped, changed or split words are rejected",()=>{
  assert.equal(alignSceneScripts(approved,[sections[0],sections[1]]),undefined,"dropped scene text");
  assert.equal(alignSceneScripts(approved,[sections[0],sections[1],"Banda hasa… “Wheelbarrows.”"]),undefined,"changed word");
  assert.equal(alignSceneScripts(approved,[sections[0],sections[1]+" Sach mein?",sections[2]]),undefined,"added words");
  assert.equal(alignSceneScripts("Wheelbarrows galore",["Wheel","barrows galore"]),undefined,"boundary inside a word");
  assert.equal(alignSceneScripts(approved,[approved,""]),undefined,"empty scene");
});

test("the storyboard keeps the approved typography and asks once more when words change",async t=>{
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const {Store}=await import("../src/server/store");
  const {Jobs}=await import("../src/server/jobs");
  const store=new Store(true);await store.init();
  const project=demoProject();
  await store.save({...project,scenes:[],designs:{},scriptApproved:true,
    script:{title:"Wheelbarrows",sections:sections.map((text,index)=>({role:index?index===2?"conclusion":"explanation":"hook",text}))}});
  const scene=(script:string)=>({title:"Shot",script,visualDescription:"Factory gate",renderer:"2d",objects:["gate"],animation:"walk",
    camera:{type:"perspective",movement:"pan"},transition:"cut",background:"#223344",captionPosition:"bottom",assets:[],weight:1,keywords:[]});
  let calls=0;
  const generate:typeof generateContent=async options=>{
    calls++;
    const {material}=JSON.parse(options.prompt);
    assert.match(material.sceneRule,/at most 12 scenes/);
    if(calls===1)return options.schema.parse({scenes:[scene(sections[0]),scene("Retirement ke din guard bola, \"Bhai, bata do.\""),scene("Wheelbarrows.")]});
    assert.match(material.revision,/without changing a single word/);
    assert.match(material.revision,/differs at word/);
    return options.schema.parse({scenes:[scene(sections[0]),scene("Retirement ke din guard bola, \"Bhai, ab toh bata de. Tu roz chura kya raha tha?\""),scene("Banda muskuraaya... \"Wheelbarrows.\"")]});
  };
  const jobs=new Jobs(store,generate);
  await jobs.start(project.id,{task:"storyboard",onlyStage:true});
  for(let i=0;i<200&&jobs.busy(project.id);i++)await wait(25);
  const saved=store.get(project.id);
  assert.equal(saved.job?.state,"completed",saved.job?.error);
  assert.equal(calls,2);
  assert.deepEqual(saved.scenes.map(item=>item.script),sections);
});
