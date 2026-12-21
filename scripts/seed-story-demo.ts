// Insert sample editable project data only. No jobs, generated media or publishing.
import {projectSchema} from "../src/schemas/project";
import {Store,projectRecords} from "../src/server/store";
import {closeDatabase} from "../src/server/database";

const samples=[
  {id:"demo-cat-fox",name:"Cat & Fox · The Moon Bell (Story demo)",series:true,
    description:"Cat and Fox find a tiny bell that calls the moon. In reel two they must return it before sunrise.",
    lines:[
      ["Cat","Fox, why is the moon under our bridge?","Cat peers over the bridge into a dark pond."],
      ["Fox","That's a reflection. But look at that silver bell!","Fox points at a bell caught in the reeds."],
      ["Cat","It has my name on it. Should I ring it?","Cat lifts the bell by its blue ribbon."],
      ["Fox","Wait! The moon just blinked.","A ripple spreads as the reflected moon opens one eye."],
    ]},
  {id:"demo-motion-lantern",name:"The Little Lantern · Motion demo",series:false,
    description:"A paper lantern guides a lost firefly back to its family.",
    lines:[
      ["Narrator","One little firefly missed the last train home.","A single firefly floats beside an empty station."],
      ["Narrator","A paper lantern flickered twice.","Warm light spills from a lantern above the bench."],
      ["Narrator","Across the river, a hundred tiny lights answered.","The view widens to reveal fireflies along the opposite bank."],
      ["Narrator","This time, she knew which way to fly.","The firefly crosses the water to join the others."],
    ]},
];
const store=new Store();
try{
  for(const {id,name,series,description,lines} of samples){
    if(await projectRecords().findOne({_id:id},{projection:{_id:1}}))continue;
    const now=new Date().toISOString();
    const sample=projectSchema.parse({
      id,profileId:"main",createdAt:now,updatedAt:now,
      config:{name,topic:name,language:"english",generationMode:"motion",motionStyle:"story-scene",
        preferredRenderer:"2d",visualStyle:"Story Scene",durationSeconds:16,targetDurationSeconds:16,
        autoProgress:false,autoNarrate:false,autoRender:false,webResearch:false,researchRequirements:"",
        ...(series?{story:{description,total:2,episode:1,defaultDuration:16,durations:[16,16],previous:[]},
          beanVoices:{defaultId:"",speakers:[{name:"Cat",voiceId:""},{name:"Fox",voiceId:""}]}}:{})},
      research:{summary:description,facts:[],sources:[],caveats:[]},
      script:{title:name,sections:lines.map(([speaker,text],i)=>({speaker,text,role:i===0?"hook":i===3?"closing":"explanation"}))},
      scriptApproved:true,scenes:lines.map(([speaker,script,visualDescription],i)=>({
        id:"beat-"+(i+1),title:(i+1)+" · "+speaker,startFrame:i*120,durationInFrames:120,renderer:"2d",
        script,visualDescription,objects:series?["Cat","Fox","Moon","Bell"]:["Firefly","Lantern"],
        animation:visualDescription,camera:{type:"orthographic",movement:"static"},
        captions:[{text:script,startFrame:0,endFrame:120,highlightWords:[]}],transition:{type:"cut",durationInFrames:0},
        background:"#15213c",assets:[],approved:true,
      })),designs:{},history:{},job:null,exports:[],
    });
    const created=await store.create(sample.config,id,sample.research);
    await store.withProject(id,async()=>{
      const current=store.get(id);
      if(current.updatedAt!==created.updatedAt||current.script||current.job)throw new Error("Project already edited");
      await store.save({...current,script:sample.script,scriptApproved:true,scenes:sample.scenes});
    });
    console.log("Added",id);
  }
}finally{await closeDatabase();}
