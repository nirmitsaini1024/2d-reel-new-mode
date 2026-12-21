import {motionOutput} from "../motion/schema";
import {createMotionValidator,motionReference} from "./motion";
import {addRecording,recordings} from "../schemas/recordings";
import {generateRecording,scriptHash,voicePlan,type Delivery} from "./voiceover";
import type {Stage} from "./skills";
import {setTimeout as wait} from "node:timers/promises";
import {hasForegroundArtwork} from "../schemas/illustration";
import {syncSpokenCaptions} from "../schemas/spoken-alignment";
import {countWords,scriptBudget} from "../schemas/script-timing";
import {mkdir,rm,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {z} from "zod";
import {emptyPublishing} from "../schemas/publishing";
import {type Project,type Scene,totalFrames,type Task,canResumeRender,configFrames,normalDesignSchema,jobOptionsSchema,providerNames,renderer,researchSchema,sceneSchema,plainScriptSchema,dialogueSchema,scriptSchema,storyPlanSchema,storyLeadSchema} from "../schemas/project";
import {estimateCaptions,reflow} from "../schemas/timeline";
import {alignSceneScripts,scriptDifference} from "../schemas/script-alignment";
import {generateContent} from "./generate";
import {trackGeneration} from "./generation-usage";
import type {GenerateOptions} from "./codex";
import {captureSceneEvents,clearSceneGenerationLog,openSceneGenerationLog} from "./scene-generation-log";
import {compileSceneSource,validateDesign} from "./generated";
import {newId,projectDir,Store} from "./store";
import {temporaryWorkspace,uploadBlob} from "./blob";
import {storyRevision} from "./story";
import {renderProject,type RenderOptions} from "./render";
import {blenderDir,buildBlenderScene,renderBlenderFrames} from "./blender";
import {alignWorkspace,chunkUploader,localFrameCount,markBuild,restoreFilm,restoreFrames,restoreScene,uploadBuild,uploadFilm} from "./blender-cloud";

export const jobOptions=jobOptionsSchema;
type JobOptions=z.infer<typeof jobOptions>;
const storyboardOutput=z.object({scenes:z.array(z.object({
  title:z.string(),script:z.string(),visualDescription:z.string(),renderer,
  objects:z.array(z.string()),animation:z.string(),camera:sceneSchema.shape.camera,
  transition:z.enum(["cut","fade","wipe"]),background:z.string(),captionPosition:sceneSchema.shape.captionPosition.unwrap(),
  assets:z.array(z.string()),weight:z.number().min(.1).max(100),keywords:z.array(z.string()).max(12),
})).min(2).max(24)});
const storyStoryboardOutput=z.object({scenes:z.array(storyboardOutput.shape.scenes.element.extend({
  storyLeadVisible:z.boolean(),
})).min(2).max(12)});
// Each Normal or Motion scene is generated separately; Blender shots are camera cuts inside one scene file.
const sceneLimit=(config:Project["config"])=>config.generationMode==="blender"&&!config.story?24:12;
const limitedStoryboard=(max:number)=>z.object({scenes:storyboardOutput.shape.scenes.max(max)});
const noResearchNote="Web research is off for this project, so the brief has no verified facts. Write from widely established knowledge of the topic and the project instructions. Avoid precise statistics, dates, quotes and named claims you cannot be confident of, and do not cite sources.";
const selectedScriptSchema=z.object({text:z.string().min(1).max(3000)});
const labels:Record<Task,string>={research:"Researching",script:"Generating script",audio:"Generating voiceover",storyboard:"Generating storyboard",scenes:"Generating scenes",render:"Rendering"};

const activeRecording=(project:Project)=>recordings(project).find(track=>track.narration.file===project.narration?.file);

// Plan once per request. Rebuilding visuals and automatic progression share
// the same final render, and a manual voiceover request stops after synthesis.
export function generationStages(project:Project,options:JobOptions):Task[]{
  const {task,sceneId,scriptIndex,onlyStage,rebuildScenes,autoRender}=options;
  const plan=new Set<Task>([task]);
  if(onlyStage)return [...plan];
  if(project.config.autoProgress&&!sceneId&&scriptIndex===undefined&&!rebuildScenes){
    const route:Task[]=["research","script","audio","storyboard","scenes"];
    if(autoRender)route.push("render");
    const index=route.indexOf(task);
    if(index>=0)for(const stage of route.slice(index+1))plan.add(stage);
    // Uploads stay selected. Generated speech is replaced once the script changes.
    const uploaded=activeRecording(project)?.source==="upload";
    if(task!=="audio"&&(!project.config.autoNarrate||uploaded))plan.delete("audio");
  }
  if(task==="scenes"&&autoRender)plan.add("render");
  return [...plan];
}

export class Jobs {
  private running=new Map<string,AbortController>();
  private switching=new Set<string>();
  private parallelNarration=new Map<string,Promise<Awaited<ReturnType<typeof generateRecording>>|undefined>>();
  private closingScenes=new Set<string>();
  constructor(private store:Store,private generate:typeof generateContent=generateContent,private voiceover=generateRecording) {}
  busy(id:string) {return this.running.has(id);}
  cancel(id:string) { this.running.get(id)?.abort(new Error("Cancelled by user.")); }
  async restartScenes(id:string,options:JobOptions,stopCurrent:boolean){
    if(this.switching.has(id))throw new Error("A renderer switch is already in progress.");
    const project=this.store.get(id);
    const selected=project.scenes.filter(s=>!options.sceneId||s.id===options.sceneId);
    if(!project.scriptApproved||!selected.length||selected.some(s=>!s.approved))throw new Error("Approve the script and the selected storyboard scenes first.");
    if(this.busy(id)&&!stopCurrent){
      if(options.sceneId)return this.start(id,options);
      throw new Error("Stop the current scene pass before starting a full rebuild.");
    }
    this.switching.add(id);
    try{
      if(this.busy(id)){
        if(project.job?.task!=="scenes")throw new Error("Only a running scene pass can be stopped by this action.");
        this.cancel(id);
        if(project.sceneQueue?.length)await this.store.save({...this.store.get(id),sceneQueue:[]});
        const deadline=Date.now()+15000;
        while(this.busy(id)&&Date.now()<deadline)await wait(75);
        if(this.busy(id))throw new Error("The scene pass is still stopping. Try again once it has stopped.");
      }
      return await this.start(id,options,false,true);
    }finally{this.switching.delete(id);}
  }
  /**
   * Saves changed settings. A running job is stopped first and started again with the same request on the new settings.
   * With regenerate, research, script, storyboard and scenes are cleared and generation starts over from research.
   */
  async restartWith(id:string,apply:(project:Project)=>Project,regenerate=false):Promise<Project>{
    if(!this.store.owns(id))return this.store.withProject(id,()=>this.restartWith(id,apply,regenerate));
    if(this.switching.has(id))throw Object.assign(new Error("The project is already restarting."),{status:409});
    this.switching.add(id);
    try{
      const before=this.store.get(id);
      const running=this.busy(id)?before.job?.options:undefined;
      if(this.busy(id)){
        this.cancel(id);
        const deadline=Date.now()+30000;
        while(this.busy(id)&&Date.now()<deadline)await wait(75);
        if(this.busy(id))throw Object.assign(new Error("The current job is still stopping. Try again in a moment."),{status:409});
      }
      let next=apply(this.store.get(id));
      if(regenerate)next={...next,research:null,script:null,scriptApproved:false,scriptStartedAt:undefined,
        scenes:[],designs:{},blender:undefined,sceneQueue:[]};
      else if(running)next={...next,sceneQueue:[]};
      await this.store.save(next);
      if(regenerate)return await this.start(id,{task:"research",autoRender:next.config.autoRender||Boolean(next.config.story)},false,true);
      if(running)return await this.start(id,{...running,resumeRender:undefined},false,true);
      return this.store.get(id);
    }finally{this.switching.delete(id);}
  }
  async start(id:string, options:JobOptions, fromQueue=false, switching=false):Promise<Project> {
    if(!this.store.owns(id))return this.store.withProject(id,()=>this.start(id,options,fromQueue,switching));
    if(this.switching.has(id)&&!switching)throw new Error("A renderer switch is already in progress.");
    const project=this.store.get(id);
    if(options.resumeRender){
      const previous=project.job?.options;
      if(options.task!=="render"||!canResumeRender(project.job)||!previous)
        throw new Error("There is no interrupted render to resume.");
      const {draft,sceneId,quality,concurrency,force2d}=previous;
      options={task:"render",draft,sceneId,quality,concurrency,force2d,onlyStage:true,resumeRender:true};
    }
    if(options.task!=="scenes"&&(options.rendererOverride||options.rebuildScenes))throw new Error("Renderer changes apply to scene generation.");
    if(options.sceneId&&!project.scenes.some(s=>s.id===options.sceneId)) throw new Error("Scene not found.");
    if(options.scriptIndex!==undefined&&!project.script?.sections[options.scriptIndex]) throw new Error("Script section not found.");
    if(options.task==="script"&&!project.research) throw new Error("Complete research before generating a script.");
    if(options.task==="audio"&&options.onlyStage===undefined)options={...options,onlyStage:true};
    if(options.task==="audio"&&(!project.script||!project.scriptApproved)) throw new Error("Approve the script before generating narration.");
    if(options.task==="storyboard"&&(!project.script||!project.scriptApproved)) throw new Error("Approve the script first.");
    if(options.task==="scenes"&&(!project.scriptApproved||!project.scenes.length||
      project.scenes.some(s=>(!options.sceneId||s.id===options.sceneId)&&!s.approved))) throw new Error("Approve the selected storyboard scenes first.");
    if(options.task==="render"&&!project.scenes.length) throw new Error("Create the storyboard first.");
    if(this.busy(id)) {
      if(options.task==="audio"&&options.onlyStage&&project.job?.state==="running"&&project.job.task==="scenes"){
        return this.startParallelNarration(project,options);
      }
      if(options.task!=="scenes"||!options.sceneId) throw Object.assign(new Error("This project already has an active job."),{status:409});
      const sceneId=options.sceneId;
      const queue=[...(project.sceneQueue??[])];
      const index=queue.findIndex(entry=>entry.sceneId===sceneId);
      const request={sceneId,prompt:options.prompt,autoRender:options.autoRender,rendererOverride:options.rendererOverride};
      if(index<0) queue.push(request);
      else queue[index]=request;
      return this.store.save({...project,sceneQueue:queue});
    }

    const controller=new AbortController();
    this.running.set(id,controller);
    try {
      const config=options.rebuildScenes&&!options.sceneId&&options.rendererOverride
        ?{...project.config,preferredRenderer:options.rendererOverride}:project.config;
      const scriptStartedAt=project.scriptStartedAt??(options.task==="script"?new Date().toISOString():undefined);
      await this.store.save({...project,config,scriptStartedAt,parallelNarration:options.task==="audio"?undefined:project.parallelNarration,sceneQueue:fromQueue?project.sceneQueue?.filter(entry=>entry.sceneId!==options.sceneId):project.sceneQueue,job:{task:options.task,state:"running",label:config.story&&options.task==="research"?"Planning story":labels[options.task],progress:0,logs:[],
        sceneId:options.sceneId,scriptIndex:options.scriptIndex,options}});
    } catch(error) { this.running.delete(id); throw error; }
    const release=this.store.retain(id);
    void this.run(id,options,controller).finally(release).catch(error=>console.error("Project job persistence failed",error));
    return this.store.get(id);
  }
  private async directedAudio(project:Project,options:JobOptions,signal:AbortSignal,progress:(label:string,n:number)=>void){
    const request=options.task==="audio"?options.prompt?.trim():undefined;
    let directions:Delivery[]|undefined;
    if(request){
      progress("Planning voice delivery with Codex",0);
      const plan=voicePlan(project,project.script!).map(({speaker,text})=>({speaker,text}));
      const index=options.scriptIndex;
      if(index!==undefined&&!plan[index])throw new Error("Select a dialogue line with a speaker.");
      const lines=index===undefined?plan:[plan[index]];
      const schema=z.object({lines:z.array(z.object({
        speed:z.number().min(.7).max(1.2),style:z.number().min(0).max(1),stability:z.number().min(0).max(1),
      })).length(lines.length)});
      const result=await trackGeneration<z.infer<typeof schema>>(this.store,project.id,"codex",observer=>this.generate({
        ...observer,provider:"codex",schema,skill:"voice-direction",signal,log:()=>{},
        prompt:JSON.stringify({request,lines,base:{speed:1,style:0,stability:project.config.voiceSettings.stability}}),
      }));
      directions=index===undefined?result.lines:[];
      if(index!==undefined)directions[index]=result.lines[0];
      signal.throwIfAborted();
    }
    return this.voiceover(project,signal,progress,directions);
  }
  private async startParallelNarration(project:Project,options:JobOptions) {
    const {id}=project;
    const signal=this.running.get(id)!.signal;
    if(signal.aborted||this.closingScenes.has(id)||this.parallelNarration.has(id))
      throw Object.assign(new Error("Wait for the current narration or scene pass to finish."),{status:409});
    const active=activeRecording(project);
    if(!options.regenerateAudio&&active&&(active.source==="upload"||active.scriptHash===scriptHash(project.script!,project)))return project;

    const status=(parallelNarration:NonNullable<Project["parallelNarration"]>)=>
      this.store.save({...this.store.get(id),parallelNarration});
    const started=status({state:"running",label:"Generating voiceover",progress:0});
    const result=(async()=>{
      try{
        await started;
        const track=await this.directedAudio(project,options,signal,(label,progress)=>{
          if(signal.aborted)return;
          void status({state:"running",label,progress}).catch(error=>console.error("Could not persist voiceover progress",error));
        });
        signal.throwIfAborted();
        if(!this.closingScenes.has(id))
          await status({state:"running",label:"Voiceover ready to apply after scenes",progress:1});
        return track;
      }catch(error){
        const message=error instanceof Error?error.message:String(error);
        await status({state:signal.aborted?"cancelled":"failed",label:signal.aborted?"Voiceover cancelled":"Voiceover failed",progress:0,error:message})
          .catch(error=>console.error("Could not persist voiceover failure",error));
        return undefined;
      }
    })();
    this.parallelNarration.set(id,result);
    await started;
    return this.store.get(id);
  }

  private async finishParallelNarration(id:string,signal:AbortSignal){
    this.closingScenes.add(id);
    const track=await this.parallelNarration.get(id);
    if(!track)return;
    const latest=this.store.get(id);
    if(signal.aborted){
      await this.store.save({...latest,parallelNarration:{state:"cancelled",label:"Voiceover cancelled",progress:0}});
      return;
    }
    try{
      if(!latest.scriptApproved||!latest.script||track.scriptHash!==scriptHash(latest.script,latest))
        throw new Error("The script changed during synthesis. Approve the new version first.");
      await this.store.save({...addRecording(latest,track),parallelNarration:{state:"completed",label:"Voiceover ready",progress:1}});
    }catch(error){
      const message=error instanceof Error?error.message:String(error);
      await this.store.save({...this.store.get(id),parallelNarration:{state:"failed",label:"Voiceover failed",progress:0,error:message}});
    }
  }

  async resumeQueue(id:string) {
    if(this.busy(id))return;
    const request=this.store.get(id).sceneQueue?.[0];
    if(request){
      const project=this.store.get(id);
      if(!project.scriptApproved||!project.scenes.some(s=>s.id===request.sceneId&&s.approved)){
        await this.unqueue(id,request.sceneId);
        await this.resumeQueue(id);
      } else await this.start(id,{task:"scenes",...request},true);
    }
  }
  async unqueue(id:string,sceneId:string) {
    const project=this.store.get(id);
    return this.store.save({...project,sceneQueue:project.sceneQueue?.filter(entry=>entry.sceneId!==sceneId)});
  }
  private async run(id:string,options:JobOptions,controller:AbortController) {
    const signal=controller.signal;
    const motionValidator=createMotionValidator(signal);

    const save=(changes:Partial<Project>)=>{
      signal.throwIfAborted();
      return this.store.save({...this.store.get(id),...changes});
    };
    const update=(changes:Partial<NonNullable<Project["job"]>>,line?:string)=>{
      const current=this.store.get(id);
      const job=current.job!;
      void this.store.save({...current,job:{...job,...changes,logs:line?[...job.logs,line].slice(-250):job.logs}})
        .catch(error=>console.error("Could not persist job progress",error));
    };
    const log=(line:string)=>update({},line);
    const saveTimings=(transform:(records:NonNullable<Project["timings"]>)=>NonNullable<Project["timings"]>)=>{
      const current=this.store.get(id);
      return this.store.save({...current,timings:transform(current.timings??[]).slice(-250)});
    };
    const timed=async<T>(kind:NonNullable<Project["timings"]>[number]["kind"],title:string,fn:()=>Promise<T>,sceneId?:string)=>{
      const timingId=newId("timing");
      const project=this.store.get(id);
      const start=new Date().toISOString();
      const scriptStartedAt=project.scriptStartedAt??(kind==="script"?start:undefined);
      const timings=[...(project.timings??[]),{id:timingId,kind,title,sceneId,start,state:"running" as const}].slice(-250);
      await this.store.save({...project,scriptStartedAt,timings});
      let state:"completed"|"failed"|"cancelled"="completed";
      try {return await fn();}
      catch(error) {state=signal.aborted?"cancelled":"failed";throw error;}
      finally {
        await saveTimings(records=>records.map(entry=>entry.id===timingId?{...entry,state,end:new Date().toISOString()}:entry));
      }
    };
    const generate=<T>(schema:z.ZodType<T>,skill:Stage,prompt:unknown,research=false,repair=false,callbacks?:Pick<GenerateOptions<T>,"log"|"onEvent">)=>{
      const {provider,generationMode,motionStyle,voiceSettings,beanVoices,...config}=this.store.get(id).config;
      const storyGuidance:Partial<Record<Stage,string>>={
        "script-generation":"Write only the current episode as a fictional narrative with the protagonist given by the premise. Keep the character’s identity and previous approved scripts and closing scenes as canon. Continue from the latest closing beat without resetting the plot or speaking a recap. Fit a single consequential beat into the word budget. End with a handoff or resolve the arc on the last episode.",
        storyboard:"Stage the characters required by each shot. Allow supporting characters to appear without the lead. Describe the camera angle, body action and ground or prop contact. Set storyLeadVisible true whenever the protagonist appears, including partial views. Use bottom captions and match the prior reel’s closing location and action when the story continues directly.",
        motion:"Use Story Scene timing, layered flat-vector staging and the story’s mood. Place the lead with drawStoryLead(ctx, pose) on a code layer between the background and foreground props. Draw props and supporting characters as needed. Do not redraw the lead. Use canvas translate, rotate and uniform scale to place the lead with feet at the intended contact point. For inserts where storyLeadVisible is false, omit the lead. Keep captions and decorative HUD text out of the canvas.",
      };
      const storyRequest=config.story?{
        ...config.story,
        lead:config.story.lead?{name:config.story.lead.name,appearance:config.story.lead.appearance}:undefined,
        durations:Array.from({length:config.story.total},(_,index)=>config.story!.durations[index]??config.story!.defaultDuration??config.durationSeconds),
      }:undefined;
      const {researchRequirements,...storyConfig}=config;
      const scriptGuidance=generationMode==="blender"&&config.sourceScript?.trim()
        ?"Use config.sourceScript as the basis for research, narration and scene details. Preserve its meaning, sequence and specific details while adapting to the requested duration. Apply config.instructions as separate creative direction, not spoken text."
        :undefined;
      const generationConfig={...(config.story?storyConfig:config),story:storyRequest};
      if(config.story&&beanVoices?.speakers.length&&skill==="script-generation")
        storyGuidance[skill]+=" Use one speaker per section. Put only spoken words in text. Use a consistent speaker name for each actual talking character. Include the species or role when known. For translations include the corresponding English species or role. Use Narrator only for spoken narration. These are available voice labels, never a required cast: "+JSON.stringify(beanVoices.speakers.map(s=>s.name))+". Do not invent speakers to fill the list. When replacing a section retain its speaker.";
      const categoryGuidance=config.story&&Object.is(schema,storyPlanSchema)
        ?"This call plans a fictional series. Return a summary containing one numbered story beat per reel, using the requested durations, complete series description and additional instructions. Derive the cast and setting from these inputs. Do not research or cite sources. Include the ending and how each reel leads into the next. Choose the lead from the user’s story premise and treat previous approved reels as canon. Return a plan without writing spoken dialogue or making factual claims.":Object.is(schema,storyLeadSchema)?
          "Design the main character from the series description and approved story. Invent a fitting, distinctive character where the brief leaves details open. Return name, concise appearance and code, a plain Canvas 2D function body with parameters ctx and pose. Draw a complete, recognizable figure in local coordinates: feet at (0,0), head around y=-260, body fully inside x=-105…105. Read pose.view (front, side, or back), pose.expression (neutral, happy, surprised, or asleep) and pose.stride/pose.reach (both -1 to 1) to draw views, expressions and articulated limbs while preserving identity. Draw the same silhouette, colors and identifiers for every pose. Use deterministic paths, shapes and balanced save/restore. Do not draw scenery, include imports, access browser APIs, or wrap the body in a function.":config.story?storyGuidance[skill]:undefined;
      const usePrompt=options.task==="research"?skill==="research"||Object.is(schema,storyPlanSchema):
        options.task==="script"?skill==="script-generation":options.task==="storyboard"?skill==="storyboard":true;
      return trackGeneration<T>(this.store,id,provider,observer=>this.generate({
        provider,schema,skill,humor:config.humor,repair,signal,log,research,...callbacks,...observer,
        onEvent:event=>{observer.onEvent?.(event);callbacks?.onEvent?.(event);},
        prompt:JSON.stringify({config:skill==="motion"?{...generationConfig,generationMode:config.story?"motion":generationMode,motionStyle:config.story?"story-scene":motionStyle}:generationConfig,scriptGuidance,categoryGuidance,request:usePrompt?options.prompt??"":"",material:prompt}),
      }));
    };
    const ensureStoryLead=async()=>{
      const current=this.store.get(id);
      const story=current.config.story;
      if(!story||story.lead)return story?.lead;
      update({label:"Designing series character"},"Designing the recurring character");
      const lead=await generate(storyLeadSchema,"motion",{seriesOutline:current.research?.summary,approvedScript:current.script});
      const poses=["front","side","back"].map((view,index)=>
        `ctx.save(); ctx.translate(${260+index*280}, 1100); drawStoryLead(ctx,{view:${JSON.stringify(view)},expression:"neutral",stride:0,reach:0}); ctx.restore();`).join("\n");
      await motionValidator.validate({
        style:"story-scene",durationSec:1,storyLeadCode:lead.code,
        layers:[{kind:"code",name:"Character turnaround",start:0,end:null,box:{x:0,y:0,w:1080,h:1920},code:poses}],
      },"#faf4e8");
      const latest=this.store.get(id);
      await save({config:{...latest.config,story:{...story,lead}}});
      return lead;
    };
    const execute=async(task:Task)=>{
      signal.throwIfAborted();
      const project=this.store.get(id);
      const config=project.config;
      const currentOptions={...options,task,onlyStage:options.onlyStage??false,...(task==="render"&&options.task==="scenes"&&options.autoRender?{sceneId:undefined}:{}),};
      const label=config.story&&task==="research"?"Planning story":labels[task];
      update({task,options:currentOptions,sceneId:currentOptions.sceneId,label,progress:.08},label);
      if(task==="research") {
        if(config.story){
          const replan=Boolean(options.prompt?.trim()||project.research);
          const plan=config.story.arc&&!replan?{summary:config.story.arc}:
            await generate(storyPlanSchema,"script-generation",{deliverable:"Series outline",previousOutline:project.research?.summary??config.story.arc});
          await save({research:{...plan,facts:[],sources:[],caveats:[]},
            ...(replan?{config:{...config,story:{...config.story,arc:plan.summary}}}:{})});
        }else if(!config.webResearch){
          // Without web research the brief is the topic and instructions themselves; nothing is cited.
          const summary=[`Topic: ${config.topic}`,config.instructions.trim()&&`Instructions: ${config.instructions.trim()}`,
            "Web research is off for this project. The script is written without live sources."].filter(Boolean).join("\n\n").slice(0,3000);
          log("Web research is off. Using the topic and instructions as the brief.");
          await save({research:{summary,facts:[],sources:[],caveats:[]}});
        }else{
          const research=await generate(researchSchema,"research",{topic:config.topic},true);
          await save({research});
        }
      } else if(task==="script") {
        const index=options.scriptIndex;
        let script;
        if(index!==undefined&&project.script) {
          const changed=await generate(selectedScriptSchema,"script-generation",{research:project.research,script:project.script,replaceSection:index,
            ...(config.webResearch||config.story?{}:{researchNote:noResearchNote})});
          script=scriptSchema.parse({...project.script,sections:project.script.sections.map((section,i)=> i===index?{...section,text:changed.text}:section)});
        } else {
          const targetDuration=config.targetDurationSeconds??config.durationSeconds;
          const budget=scriptBudget(targetDuration);
          const write=(revision?:string)=>generate(config.story&&config.beanVoices?.speakers.length?dialogueSchema:plainScriptSchema,"script-generation",{
            research:project.research,wordBudget:budget,...(options.task==="script"&&options.prompt?{previousScript:project.script}:{}),...(config.webResearch||config.story?{}:{researchNote:noResearchNote}),
            timingGuidance:`Aim for ${budget.target} spoken words for ${targetDuration} seconds. Use this word budget for the voiceover pace.`,revision,
          });
          const words=(value:NonNullable<Project["script"]>)=>countWords(value.sections.map(section=>section.text).join(" "));
          const fits=(value:NonNullable<Project["script"]>)=>value.sections[0]?.role==="hook"&&words(value)>=budget.min&&words(value)<=budget.max;
          script=await write();
          if(!fits(script)) script=await write(`The first draft had ${words(script)} words. Stay inside ${budget.min}–${budget.max} words for ${targetDuration} seconds, beginning with a hook section.`);
          if(!fits(script)) throw new Error(`The script has ${words(script)} words. Retry to fit the ${budget.min}–${budget.max} word budget.`);
        }
        await save({script,scriptApproved:config.autoProgress,scenes:[],designs:{}});
      } else if(task==="audio") {
        const active=activeRecording(project);
        const current=active&&(active.source==="upload"||project.script&&active.scriptHash===scriptHash(project.script,project));
        if(current&&!options.regenerateAudio){
          log("Reusing the selected narration.");
          return;
        }
        const track=await this.directedAudio(project,options,signal,(label,progress)=>update({label,progress},label));
        signal.throwIfAborted();
        const latest=this.store.get(id);
        if(!latest.scriptApproved||!latest.script||track.scriptHash!==scriptHash(latest.script,latest))
          throw new Error("The script changed during synthesis. Approve the new version first.");
        await save(addRecording(latest,track));
      } else if(task==="storyboard") {
        await ensureStoryLead();
        const old=project.scenes.find(scene=>scene.id===options.sceneId);
        const approvedText=old?.script??project.script!.sections.map(section=>section.text).join(" ");
        const maxScenes=sceneLimit(config);
        const sceneRule=`Use at most ${maxScenes} scenes. Every word of the approved script must appear in exactly one scene, in order. If the instructions describe more shots than that, merge beats into fewer scenes rather than leaving narration out.`;
        const plan=(revision?:string)=>generate(config.story?storyStoryboardOutput:limitedStoryboard(maxScenes),"storyboard",
          {script:project.script,research:project.research,sceneToReplace:old,...(!old&&options.task==="storyboard"&&options.prompt?{previousScenes:project.scenes}:{}),...(old?{}:{sceneRule}),...(revision?{revision}:{})},false,Boolean(revision));
        // Scenes keep the exact approved wording; typography the provider retyped is restored from the script.
        const align=(result:Awaited<ReturnType<typeof plan>>)=>{
          const scenes=old?[result.scenes[0]]:result.scenes;
          const texts=alignSceneScripts(approvedText,scenes.map(scene=>scene.script));
          if(!texts)log(difference=scriptDifference(approvedText,scenes.map(scene=>scene.script)));
          return texts&&scenes.map((scene,index)=>({...scene,script:texts[index]}));
        };
        let difference="";
        let candidates=align(await plan());
        if(!candidates){
          log("The storyboard changed words of the approved script. Asking for a storyboard that keeps them.");
          candidates=align(await plan("The previous storyboard changed, added or dropped words of the approved narration ("+difference+"). Split the approved script text into scenes without changing a single word; each scene's script must be a consecutive piece of it, and together they must cover all of it in order, through the final word. "+sceneRule));
        }
        if(!candidates)throw new Error("Storyboard generation changed the approved script text twice. Retry the storyboard to preserve it.");
        const frames=old?.durationInFrames??configFrames(config);
        const weights=candidates.map(item=>Math.max(1,countWords(item.script)));
        const sum=weights.reduce((total,weight)=>total+weight,0);
        let used=0, weight=0;
        const scenes=candidates.map((item,i):Scene=>{
          weight+=weights[i];
          const end=Math.min(frames-(candidates.length-i-1),Math.max(used+1,Math.round(frames*weight/sum)));
          const durationInFrames=end-used;
          used=end;
          return sceneSchema.parse({id:old?.id??newId("scene"),startFrame:0,title:item.title,script:item.script,
            renderer:config.story||config.generationMode!=="normal"?"2d":config.preferredRenderer==="auto"?item.renderer:config.preferredRenderer,plannedRenderer:item.renderer,durationInFrames,
            visualDescription:item.visualDescription,animation:item.animation,objects:item.objects,camera:item.camera,
            captions:estimateCaptions(item.script,durationInFrames).map(c=>({...c,highlightWords:item.keywords})),
            transition:{type:durationInFrames<2?"cut":item.transition,durationInFrames:item.transition==="cut"?0:Math.min(Math.round(config.fps*.25),Math.floor(durationInFrames/2))},
            background:item.background,captionPosition:config.story?"bottom":item.captionPosition,captionStyle:null,assets:item.assets,modelAssetId:old?.modelAssetId,storyLeadVisible:"storyLeadVisible" in item?item.storyLeadVisible:undefined,approved:config.autoProgress});
        });
        const designs={...project.designs};
        if(old) delete designs[old.id];
        const current=this.store.get(id);
        const ordered=reflow(old?current.scenes.map(s=>s.id===old.id?scenes[0]:s):scenes);
        const timed=current.narration&&current.narrationWords?.length
          ?syncSpokenCaptions(ordered,current.narrationWords,current.narration.durationSeconds,current.config.fps):ordered;
        await save({scenes:timed,designs:old?designs:{},config:{...current.config,durationSeconds:timed.reduce((sum,scene)=>sum+scene.durationInFrames,0)/current.config.fps}});

      } else if(task==="scenes"&&config.generationMode==="blender") {
        // Blender mode builds one film for the whole storyboard, so a scene request rebuilds every shot.
        if(options.sceneId)log("Blender builds one film for the storyboard. Rebuilding all shots with this request.");
        let blender:NonNullable<Project["blender"]>=await buildBlenderScene(project,{provider:config.provider,signal,log,feedback:options.prompt,
          progress:(progress,label)=>update({progress,label})});
        await markBuild(blenderDir(id),blender.builtAt);
        // Azure copies let another studio render or rebuild from this scene.
        if(!this.store.local){
          update({progress:.92,label:"Saving the Blender scene to Azure"});
          try{blender={...blender,...await uploadBuild(project,blender)};log("Saved the Blender scene and review stills to Azure.");}
          catch(error){log(`Could not save the Blender scene to Azure (${error instanceof Error?error.message:String(error)}). It stays on this studio.`);}
        }
        await save({blender});
      } else if(task==="scenes") {
        const scenes=project.scenes.filter(scene=>{
          if(options.sceneId)return scene.id===options.sceneId;
          if(options.rebuildScenes)return true;
          const design=project.designs[scene.id];
          return !scene.demo&&(!design||!hasForegroundArtwork(design,scene.background));
        });
        if(!scenes.length)return;
        const lead=await ensureStoryLead();
        const journal=await openSceneGenerationLog(this.store,project);
        const maxRepairs=Math.max(0,Math.min(5,Number(process.env.STUDIO_REPAIR_ATTEMPTS??2)||0));

        for(const [index,savedScene] of scenes.entries()) {
          const motion=Boolean(config.story)||config.generationMode==="motion";
          const style=config.story?"story-scene":config.motionStyle;
          const renderer=motion?"2d":options.rendererOverride==="auto"?savedScene.plannedRenderer??savedScene.renderer:options.rendererOverride??savedScene.renderer;
          const scene={...savedScene,renderer,...(lead?{
            storyActing:undefined,storyPose:undefined,
            storyLeadVisible:savedScene.storyLeadVisible??savedScene.storyActing?.action!=="offscreen",
          }:{})};
          const progress=(index+.15)/scenes.length;
          await timed("scene",scene.title,async()=>{
            let errorText="";
            for(let attempt=0;;attempt++) {
              signal.throwIfAborted();
              const phase=attempt?"Repairing scenes":"Generating scenes";
              const provider=this.store.get(id).config.provider;
              const capture=captureSceneEvents();
              const notes:string[]=[];
              let state:"completed"|"failed"|"cancelled"="failed";
              update({label:phase,progress},`${phase}: ${scene.title} (${index+1}/${scenes.length}) · ${providerNames[provider]}`);
              try {
                const context=journal.context(scene.id);
                const material={
                  scene,previousDesign:(()=>{
                    const previous=this.store.get(id).designs[scene.id];
                    return previous&&savedScene.renderer===renderer&&hasForegroundArtwork(previous,scene.background)?previous:undefined;
                  })(),repairFeedback:errorText,
                  ...(context.length?{priorSceneAttempts:context}:{}),
                };
                const callbacks={onEvent:capture.onEvent,log:(line:string)=>{
                  notes.push(line);
                  log(line);
                }};
                const durationSec=scene.durationInFrames/config.fps;
                const previous=project.scenes[project.scenes.indexOf(savedScene)-1];
                let design;
                if(motion){
                  const started=performance.now();
                  let validationStarted:number|undefined;
                  try {
                    const output=await generate(motionOutput,"motion",{
                      ...material,durationSec,reference:motionReference(style,Boolean(config.story)),
                      continuity:previous?this.store.get(id).designs[previous.id]?.motion:undefined,
                      ...(lead?{leadDrawing:{name:lead.name,appearance:lead.appearance,
                        call:'drawStoryLead(ctx, {view:"front", expression:"neutral", stride:0, reach:0})',
                        coordinates:"Feet at (0,0), head around y=-260. Canvas transform positions the character. Use side/back for camera angle and animate stride and reach between -1 and 1."}}:{}),
                    },false,attempt>0,callbacks);
                    if(lead&&scene.storyLeadVisible&&!output.layers.some(layer=>layer.kind==="code"&&/\bdrawStoryLead\s*\(\s*ctx\s*,/.test(layer.code)))
                      throw new Error("Place the saved lead by calling drawStoryLead(ctx, pose) in a visible character layer.");
                    validationStarted=performance.now();
                    design=await motionValidator.validate({...output,durationSec,style,storyLeadCode:lead?.code},scene.background);
                  } finally {
                    const ended=performance.now();
                    const model=((validationStarted??ended)-started)/1000;
                    const validation=validationStarted===undefined?"":` · validation ${((ended-validationStarted)/1000).toFixed(1)}s`;
                    log(`${scene.title} · ${attempt?`repair ${attempt}`:"first attempt"} · model ${model.toFixed(1)}s${validation}`);
                  }
                } else {
                  design=await generate(normalDesignSchema,scene.renderer==="2d"?"animation-2d":"animation-3d",material,false,attempt>0,callbacks);
                }
                update({label:"Validating scenes"},`Validating ${scene.title}`);
                if(scene.assets.length) log("Rendering procedural assets. External storyboard asset requests remain reference notes.");
                const compiled=compileSceneSource(validateDesign(design,scene.renderer,scene.background));
                const version=newId("version");
                const filename=`${scene.id}-${version}.tsx`;
                const blob=this.store.local?undefined:await uploadBlob({container:"scenes",path:`${id}/${filename}`},
                  Buffer.from(compiled.source),"text/plain; charset=utf-8");
                if(this.store.local){
                  const dir=join(projectDir(id),"scenes");
                  await mkdir(dir,{recursive:true});
                  await writeFile(join(dir,filename),compiled.source);
                }
                const latest=this.store.get(id);
                await save({designs:{...latest.designs,[scene.id]:compiled.design},
                  scenes:latest.scenes.map(item=>item.id===scene.id?{...item,renderer,plannedRenderer:item.plannedRenderer??savedScene.renderer,demo:undefined}:item),
                  history:{...latest.history,[scene.id]:[...(latest.history[scene.id]??[]),
                    {version,date:new Date().toISOString(),design:compiled.design,blob}].slice(-30)}});
                const colors=[...new Set([...compiled.design.shapes.map(shape=>shape.fill),...compiled.design.meshes.map(mesh=>mesh.color)])].slice(0,12);
                notes.push(compiled.design.motion?`Validated ${compiled.design.motion.style} motion scene with ${compiled.design.motion.layers.length} layers.`:`Validated design: ${compiled.design.shapes.length} shapes, ${compiled.design.meshes.length} meshes. Palette: ${colors.join(", ")}`);
                state="completed";
                break;
              } catch(error) {
                errorText=error instanceof Error?error.message:String(error);
                state=signal.aborted?"cancelled":"failed";
                signal.throwIfAborted();
                if(attempt>=maxRepairs) throw error;
                log(errorText);
              } finally {
                await journal.append({
                  sceneId:scene.id,sceneTitle:scene.title,visualDescription:scene.visualDescription,renderer,provider,state,notes,
                  date:new Date().toISOString(),request:options.prompt,error:state==="completed"?undefined:errorText,...capture.result(),
                });
              }
            }
          },scene.id);
        }
      } else {
        const selected=activeRecording(project);
        if(selected?.scriptHash&&(!project.scriptApproved||!project.script||scriptHash(project.script,project)!==selected.scriptHash))
          throw new Error("The selected voiceover belongs to an earlier script. Approve the script and regenerate audio or select a matching recording.");
        if(project.publishing?.records.some(r=>["uploading","processing","publishing"].includes(r.state)))
          throw new Error("Wait for active publications before starting a render.");
        // Blender renders checkpointed frames first; the composition then adds captions and narration.
        const blender=config.generationMode==="blender";
        let blenderVideo:string|undefined;
        if(blender){
          let frameTime=0;
          const cloud=!this.store.local&&Boolean(project.blender);
          const build=project.blender?.builtAt;
          // Records Azure copies on the project unless the scene was rebuilt meanwhile.
          const record=async(change:(current:NonNullable<Project["blender"]>)=>NonNullable<Project["blender"]>)=>{
            const latest=this.store.get(id).blender;
            if(latest&&latest.builtAt===build)await this.store.save({...this.store.get(id),blender:change(latest)});
          };
          const total=totalFrames(project.scenes);
          if(cloud)await alignWorkspace(project,true);
          const reuse=options.reuseFilm||cloud&&project.blender?.film&&await localFrameCount(project)<total;
          const film=reuse?await restoreFilm(project):undefined;
          if(options.reuseFilm&&!film)throw new Error("The finished Blender film is missing. Render the scene first.");
          if(film){
            // Another studio finished the frames; its verified film only needs captions and narration.
            log("Reusing the finished Blender film.");
            blenderVideo=film;
          }else{
            update({label:"Preparing the Blender workspace",progress:.01});
            if(cloud){
              await restoreScene(project);
              await restoreFrames(project,signal,log);
              if(!project.blender!.scene)try{
                const copies=await uploadBuild(project,project.blender!);
                await record(current=>({...current,...copies}));
                log("Saved the Blender scene and review stills to Azure.");
              }catch(error){log(`Could not save the Blender scene to Azure (${error instanceof Error?error.message:String(error)}).`);}
            }
            const uploader=cloud?await chunkUploader(project,{log,onChunk:chunk=>record(current=>({...current,
              chunks:[...(current.chunks??[]).filter(item=>item.start!==chunk.start),chunk].sort((a,b)=>a.start-b.start)}))}):undefined;
            update({label:"Rendering Blender frames",progress:.01});
            try{
              blenderVideo=await renderBlenderFrames(project,signal,log,({completed,total,eta,lastFrame})=>{
                uploader?.frame(lastFrame);
                if(Date.now()-frameTime<750&&completed<total)return;
                frameTime=Date.now();
                update({label:"Rendering Blender frames",progress:completed/total*.85,eta,renderedFrames:completed,totalRenderFrames:total});
              });
            }finally{await uploader?.flush();}
            if(cloud&&!this.store.get(id).blender?.film)try{
              update({label:"Saving the Blender film to Azure",progress:.855});
              const blob=await uploadFilm(project,blenderVideo);
              await record(current=>({...current,film:blob}));
            }catch(error){log(`Could not save the Blender film to Azure (${error instanceof Error?error.message:String(error)}).`);}
          }
          update({label:"Adding captions and narration",progress:.86,eta:undefined},"Adding captions and narration to the Blender film.");
        }
        const dir=this.store.local?join(projectDir(id),"renders"):await temporaryWorkspace();
        await mkdir(dir,{recursive:true});
        const file=`${newId(options.draft&&!blender?"draft":"final")}.mp4`;
        let statusTime=0;
        const checkpoints={directory:join(projectDir(id),".render-checkpoints"),resume:options.resumeRender,
          onResume:(count:number)=>log(count?`Reusing ${count} completed ${count===1?"scene":"scenes"}.`:
            "No matching scene checkpoints on this studio. Rendering from the beginning.")};
        const forExport:RenderOptions=blender?{blenderVideo,fitFilm:options.reuseFilm}:{...currentOptions,checkpoints};
        const output=join(dir,file);
        try{await renderProject(project,output,forExport satisfies RenderOptions,signal,(progress,eta,renderedFrames,totalRenderFrames)=>{
          if(Date.now()-statusTime<750&&progress<1) return;
          statusTime=Date.now();
          if(blender)update({progress:.86+progress*.14,eta:Number.isFinite(eta)?eta:undefined});
          else update({progress,eta:Number.isFinite(eta)?eta:undefined,renderedFrames,totalRenderFrames});
        });
        }catch(error){
          if(!this.store.local)await rm(dir,{recursive:true,force:true});
          throw error;
        }
        const final=blender||!forExport.sceneId&&!options.draft;
        const blob=this.store.local?undefined:await uploadBlob({container:final?"videos":"previews",path:`${id}/${file}`},output,"video/mp4");
        const latest=this.store.get(id);
        const saved=await save({...(final?{publishing:{...(latest.publishing??emptyPublishing()),metadataState:"pending" as const}}:{}),
          exports:[{file,blob,storyRevision:final&&project.config.story?storyRevision(project):undefined,label:blender?"Final MP4":forExport.sceneId?`Scene · ${project.scenes.find(s=>s.id===forExport.sceneId)?.title}`:options.draft?"Draft MP4":"Final MP4",date:new Date().toISOString(),audioFile:project.config.audioEnabled?project.narration?.file:undefined,hasAudio:Boolean(project.config.audioEnabled&&project.narration)},...latest.exports]});
        await rm(checkpoints.directory,{recursive:true,force:true}).catch(()=>console.warn("Could not remove completed render checkpoints."));
        if(!this.store.local)await rm(dir,{recursive:true,force:true}).catch(()=>console.warn("Could not remove a verified render workspace."));
        if(final)await clearSceneGenerationLog(this.store,saved);
      }
    };
    try {
      const runStage=(task:Task)=>timed(task,labels[task],()=>execute(task));
      for(const stage of generationStages(this.store.get(id),options)){
        if(stage==="scenes"){
          try{await runStage(stage);}
          finally{await this.finishParallelNarration(id,signal);}
        }else if(stage!=="render"||!this.parallelNarration.has(id)||this.store.get(id).parallelNarration?.state==="completed"){
          await runStage(stage);
        }
      }
      const p=this.store.get(id);
      const label= p.job!.task==="research"?(p.config.story?"Story plan ready":"Research ready"):p.job!.task==="script"?"Awaiting script approval":
        p.job!.task==="audio"?"Voiceover ready":p.job!.task==="storyboard"?"Awaiting storyboard approval":p.job!.task==="scenes"?"Ready for preview":"Completed";
      await save({job:{...p.job!,state:"completed",label,progress:1,eta:undefined}});
    } catch(error) {
      const p=this.store.get(id);
      const message=error instanceof Error?error.message:String(error);
      const job=p.job!;
      const state=signal.aborted?"cancelled":"failed";
      await this.store.save({...p,job:{...job,state,label:state==="cancelled"?"Cancelled":"Failed",eta:undefined,error:message,logs:[...job.logs,message].slice(-250)}});
    } finally {
      await motionValidator.close().catch(error=>console.error("Could not close motion validator",error));
      this.parallelNarration.delete(id);
      this.closingScenes.delete(id);
      this.running.delete(id);
      if(!signal.aborted) await this.resumeQueue(id);
    }
  }
}
