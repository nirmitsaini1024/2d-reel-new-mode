import {profileSchema} from "./profile";
import {motionDesign,styles} from "../motion/schema";
import {blobSchema} from "./blob";
import {publishingSchema} from "./publishing";
import {z} from "zod";

const text = (max = 3000) => z.string().trim().min(1).max(max);
const id = z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/);
const color = z.string().regex(/^#[\da-f]{6}$/i);
export const presets = ["Highlight", "Minimal", "Karaoke", "Outline", "Card"] as const;
export const position = z.enum(["top", "middle", "bottom"]);
export const renderer = z.enum(["2d", "3d", "hybrid"]);
export const rendererPreference=z.enum(["auto","2d","3d","hybrid"]);
export const maxDurationSeconds=200;
export const exportDefaults={concurrency:5,quality:19};
export const providers=["codex"] as const;
export type Provider=typeof providers[number];
export const languageSchema=z.enum(["hinglish","hindi","english"]);
export const providerNames:Record<Provider,string>={codex:"Codex"};
export const projectNameSchema=text(90);
const voiceLevel=z.number().min(0).max(1);
export const defaultVoiceSettings={stability:0.5,similarityBoost:0.75,cloneStrength:0};
const voiceSettingsSchema=z.object({
  stability:voiceLevel,similarityBoost:voiceLevel,cloneStrength:voiceLevel,
});
export const storyPoseSchema=z.enum(["standing","waving","running","jumping","reading","surprised"]);
export const storyActingSchema=z.object({
  action:z.enum(["stand","wave","walk","run","jump","read","surprise","sleep","wake","sit","reach","sad","talk","offscreen"]),
  x:z.number().min(0).max(100),
  y:z.number().min(0).max(100),
  size:z.number().min(8).max(55),
  facing:z.enum(["left","right"]),
  view:z.enum(["front","back"]).optional(),
  cue:z.number().min(0).max(1),
});
export const storyLeadSchema=z.object({
  name:text(100),
  appearance:text(1600),
  code:text(10000),
});
const storySchema=z.object({
  lead:storyLeadSchema.optional(),
  episode:z.number().int().min(1).max(10).default(1),
  total:z.number().int().min(2).max(10).default(2),
  rootId:id.optional(),
  description:z.string().trim().min(1).max(20000),
  durations:z.array(z.number().min(5).max(maxDurationSeconds).nullable()).max(10).default([]),
  defaultDuration:z.number().min(5).max(maxDurationSeconds).optional(),
  arc:z.string().max(3000).optional(),
  previous:z.array(z.object({
    script:z.string().max(12000), closingScene:z.string().max(3000),
    closingPose:storyPoseSchema.optional(),closingActing:storyActingSchema.optional(),
  })).max(9).default([]),
}).refine(story=>story.episode<=story.total&&story.previous.length===story.episode-1);
export const voiceIdSchema=z.string().trim().regex(/^[a-zA-Z0-9_-]{0,128}$/,"Use a valid ElevenLabs voice ID.");
export const beanVoicesSchema=z.object({
  defaultId:voiceIdSchema,
  speakers:z.array(z.object({name:text(60),voiceId:voiceIdSchema})).max(24),
}).refine(v=>new Set(v.speakers.map(s=>s.name.toLowerCase())).size===v.speakers.length,"Give each speaker a unique name.");
export const configSchema = z.object({
  beanVoices:beanVoicesSchema.optional(),
  voiceSettings:voiceSettingsSchema.default(defaultVoiceSettings),
  name: projectNameSchema, topic: text(300), instructions: z.string().default(""),
  sourceScript:z.string().optional(),
  language: languageSchema.default("hinglish"),
  aspectRatio: z.enum(["9:16", "16:9", "1:1", "4:5"]).default("9:16"),
  width: z.number().int().min(128).max(3840).multipleOf(2).default(1080),
  height: z.number().int().min(128).max(3840).multipleOf(2).default(1920),
  fps: z.number().int().min(12).max(60).default(30),
  durationSeconds: z.number().min(5).max(maxDurationSeconds).default(45),
  targetDurationSeconds: z.number().min(5).max(maxDurationSeconds).optional(),
  autoNarrate:z.boolean().default(true),
  audioEnabled: z.boolean().default(false),
  captionsEnabled: z.literal(true).default(true),
  preferredRenderer: rendererPreference.default("auto"),
  humor:z.number().int().min(1).max(5).default(2),
  provider:z.literal("codex").catch("codex").default("codex"),
  blenderLead:z.enum(["kabir","pip"]).optional(),
  generationMode:z.enum(["normal","motion","blender"]).default("normal"),
  videoCategory:z.literal("general").catch("general").default("general"),
  motionStyle:z.enum(styles).default("story-scene"),
  visualStyle: text(140).default("Editorial motion graphics"),
  captionStyle: z.enum(presets).default("Highlight"),
  // Off: the script is written from the topic and instructions without live web research or citations.
  webResearch: z.boolean().default(true),
  researchRequirements: z.string().max(2000).default("Prefer primary sources and verify each claim."),
  story:storySchema.optional(),
  autoProgress: z.boolean().default(false), autoRender:z.boolean().default(false),
}).refine((c) => {
  const [width, height] = c.aspectRatio.split(":").map(Number);
  return c.width * height === c.height * width;
}, {path: ["width"], message: "Resolution must match the selected aspect ratio"})
  .refine(c=>c.generationMode==="blender"||c.instructions.length<=6000,
    {path:["instructions"],message:"Additional instructions must be at most 6000 characters."})
  .refine(c=>c.story||c.generationMode!=="motion"||c.aspectRatio==="9:16",
    {path:["aspectRatio"],message:"Motion scenes require a vertical 9:16 canvas."})
  .refine(c=>c.generationMode!=="blender"||c.aspectRatio==="9:16"&&!c.story,
    {path:["aspectRatio"],message:"Blender reels use a vertical 9:16 canvas and cannot be story series."});
export const researchSchema = z.object({
  summary: text(), facts: z.array(z.object({claim: text(), sourceUrls: z.array(z.url({protocol: /^https?$/})).min(1).max(5)})).min(1).max(20),
  sources: z.array(z.object({title: text(250), url: z.url({protocol: /^https?$/}), note: text()})).min(1).max(20),
  caveats: z.array(text()).max(20),
}).refine((r) => r.facts.every(f => f.sourceUrls.every(url => r.sources.some(s => s.url === url))), "Each fact must link to a listed source");
export const storyPlanSchema=z.object({summary:text()});
const savedStoryPlanSchema=storyPlanSchema.extend({
  facts:z.tuple([]),sources:z.tuple([]),caveats:z.tuple([]),
});
export const plainScriptSchema = z.object({
  title: text(200),
  sections: z.array(z.object({role: z.enum(["hook", "intro", "explanation", "conclusion", "closing"]), text: text()})).min(2).max(24),
});
const section=plainScriptSchema.shape.sections.element;
export const scriptSchema=plainScriptSchema.extend({
  sections:z.array(section.extend({speaker:text(60).optional(),voiceOverride:text(60).optional()})).min(2).max(24),
});
export const dialogueSchema=plainScriptSchema.extend({
  sections:z.array(section.extend({speaker:text(60)})).min(2).max(24),
});
export const captionSchema = z.object({
  text: text(110), startFrame: z.number().int().min(0), endFrame: z.number().int().positive(),
  wordStarts:z.array(z.number().int().nonnegative()).optional(),
  highlightWords: z.array(text(32)).max(12),
});
export const captionAppearanceSchema = z.object({
  font: z.enum(["Arial", "Georgia", "Trebuchet MS"]).default("Arial"),
  fontSize: z.number().min(20).max(90).default(63),
  textColor: color.default("#ffffff"), highlightColor: color.default("#ffe36e"),
  backgroundColor: color.default("#0e1629"), stroke: z.boolean().default(false),
  shadow: z.boolean().default(true), lineSpacing: z.number().min(1).max(1.8).default(1.12),
  maxLines: z.number().int().min(1).max(2).default(2),
});
export const sceneSchema = z.object({
  id, title: text(100), startFrame: z.number().int().min(0), durationInFrames: z.number().int().min(1).max(maxDurationSeconds*60),
  renderer, plannedRenderer:renderer.optional(), script: text(), visualDescription: text(), objects: z.array(text(150)).max(40),
  animation: text(), camera: z.object({type: z.enum(["orthographic", "perspective"]), movement: z.enum(["static", "pan", "zoom", "follow", "orbit"])}),
  captions: z.array(captionSchema).min(1).max(150),
  transition: z.object({originalSeconds:z.number().nonnegative().optional(),type: z.enum(["cut", "fade", "wipe"]), durationInFrames: z.number().int().min(0).max(90)}),
  background: color, assets: z.array(text(160)).max(40), captionPosition: position.default("bottom"),
  captionStyle: z.enum(presets).nullable().default(null), captionAppearance: captionAppearanceSchema.optional(),
  approved: z.boolean().default(false), modelAssetId: id.optional(),
  storyPose:storyPoseSchema.optional(), storyActing:storyActingSchema.optional(), storyLeadVisible:z.boolean().optional(),
  demo: z.enum(["arrival", "position", "braking", "alignment", "recap"]).optional(),
}).superRefine((s, ctx) => {
  if (s.transition.type === "cut" ? s.transition.durationInFrames !== 0 : s.transition.durationInFrames < 1 || s.transition.durationInFrames > Math.floor(s.durationInFrames / 2))
    ctx.addIssue({code:"custom", path:["transition"], message:"Transition must fit within half the scene, or be a zero-frame cut"});
  let end = 0;
  for (const [index, cue] of s.captions.entries()) {
    if (cue.startFrame < end || cue.endFrame <= cue.startFrame || cue.endFrame > s.durationInFrames)
      ctx.addIssue({code:"custom", path:["captions", index], message:"Captions must have ordered, non-overlapping scene-relative ranges"});
    end = cue.endFrame;
  }
});
export type Scene = z.infer<typeof sceneSchema>;
export type Caption = z.infer<typeof captionSchema>;
export type Config = z.infer<typeof configSchema>;
export type Research = z.infer<typeof researchSchema>;
export type Script = z.infer<typeof scriptSchema>;

export const storyboardSchema = z.array(sceneSchema).max(32).superRefine((scenes, ctx) => {
  const ids = new Set<string>();
  let start = 0;
  for (const [index, scene] of scenes.entries()) {
    if (scene.startFrame !== start || ids.has(scene.id)) {
      ctx.addIssue({code:"custom", path:[index], message:"Scenes need unique IDs and a contiguous timeline"});
    }
    start += scene.durationInFrames;
    ids.add(scene.id);
  }
});
const shapeBase = z.object({
  x: z.number().min(-2000).max(3000), y: z.number().min(-2000).max(4000),
  fill: color, stroke: color.nullable(), strokeWidth: z.number().min(0).max(80),
  motion: z.enum(["static", "reveal", "slide", "pulse", "rotate", "trace", "travel"]),
  start: z.number().min(0).max(1), end: z.number().min(0).max(1),
  dx: z.number().min(-2500).max(2500), dy: z.number().min(-2500).max(2500),
});
const shapeSchema = shapeBase.extend({
  kind: z.enum(["rect", "circle", "ellipse", "line", "path", "arrow", "text"]),
  width: z.number().min(0).max(3200), height: z.number().min(0).max(3200), radius: z.number().min(0).max(1600),
  content: z.string().max(110), path: z.string().max(2400).regex(/^[MmLlHhVvCcSsQqTtAaZz0-9eE+. ,\-\n]*$/),
}).refine(s => s.end > s.start, "Shape end must follow its start");
const vector = z.tuple([z.number().min(-100).max(100),z.number().min(-100).max(100),z.number().min(-100).max(100)]);
const dimension = z.number().min(0).max(100);
const meshSchema = z.object({
  kind: z.enum(["box", "sphere", "cylinder", "cone", "torus"]), color, position: vector,
  size: z.tuple([dimension,dimension,dimension]), rotation: vector, travel: vector,
  start:z.number().min(0).max(1).default(0),
  end:z.number().min(0).max(1).default(1),
  spin:vector.default([0,0,0]),
  finish:z.enum(["matte","metal","gloss","glow"]).default("matte"),
}).superRefine(({kind,size,start,end},ctx)=>{
  if(end<=start) ctx.addIssue({code:"custom",path:["end"],message:"Mesh end must follow its start"});
  const positiveAxes = {box:[0,1,2],sphere:[0],cylinder:[2],cone:[0,1],torus:[0,1]}[kind];
  for(const axis of positiveAxes) {
    if(size[axis]===0) ctx.addIssue({code:"custom",path:["size",axis],
      message:`${kind} dimension ${axis+1} must be greater than zero`});
  }
  if(kind==="cylinder"&&size[0]===0&&size[1]===0) {
    ctx.addIssue({code:"custom",path:["size"],message:"A cylinder needs at least one positive radius"});
  }
});
export const normalDesignSchema = z.object({
  shapes: z.array(shapeSchema).max(90),
  meshes: z.array(meshSchema).max(60),
});
export const designSchema=normalDesignSchema.extend({motion:motionDesign.optional()});
export type Design = z.infer<typeof designSchema>;
export type CaptionSource = "estimated" | "manual" | "transcript";
export type AudioTrack = {kind:"narration" | "music" | "effects"; assetId:string; startFrame:number; words?:Caption[]};
export const taskNames = ["research", "script", "audio", "storyboard", "scenes", "render"] as const;
export type Task = typeof taskNames[number];
const stageSchema = z.enum(taskNames);
export const jobOptionsSchema=z.object({
  regenerateAudio:z.boolean().optional(),
  task:stageSchema,sceneId:z.string().optional(),scriptIndex:z.number().int().nonnegative().optional(),
  autoRender:z.boolean().optional(),rendererOverride:rendererPreference.optional(),rebuildScenes:z.boolean().optional(),onlyStage:z.boolean().optional(),prompt:z.string().max(2000).optional(),draft:z.boolean().optional(),
  concurrency:z.number().int().min(1).max(16).optional(),quality:z.number().int().min(12).max(35).optional(),force2d:z.boolean().optional(),reuseFilm:z.boolean().optional(),resumeRender:z.boolean().optional(),
});

const modelSchema=z.object({id,name:text(160),data:z.string().max(4194304).regex(/^[a-z0-9+/=]+$/i).optional(),blob:blobSchema.optional(),mime:z.enum(["model/gltf-binary","model/gltf+json"])});
export type ModelAsset=z.infer<typeof modelSchema>;
export const narrationSchema=z.object({
  blob:blobSchema.optional(),
  file:z.string().regex(/^narration-[\da-f]{24}\.mp3$/),
  name:z.string().trim().min(1).max(200),
  durationSeconds:z.number().min(5).max(maxDurationSeconds),
  peaks:z.array(z.number().min(0).max(1)).length(160),
});
export type Narration=z.infer<typeof narrationSchema>;
export const spokenWordSchema=z.object({text:z.string().min(1).max(100),start:z.number().min(0),end:z.number().min(0)});
export type SpokenWord=z.infer<typeof spokenWordSchema>;
export const recordingSchema=z.object({
  stems:z.array(z.object({speaker:text(60),blob:blobSchema})).optional(),
  narration:narrationSchema,words:z.array(spokenWordSchema).max(2000),
  source:z.enum(["upload","elevenlabs"]),scriptHash:z.string().optional(),
});
export type Recording=z.infer<typeof recordingSchema>;
const timingSchema=z.object({
  id,kind:z.enum(["research","script","audio","storyboard","scenes","scene","render"]),
  title:text(180),sceneId:id.optional(),start:z.string(),end:z.string().optional(),
  state:z.enum(["running","completed","failed","cancelled"]),
});

const tokenCount=z.number().int().nonnegative();
const percent=z.number().min(0).max(100);
export const tokenUsageSchema=z.object({
  input:tokenCount,output:tokenCount,cachedInput:tokenCount,cacheWrite:tokenCount,
});
const fiveHourSnapshotSchema=z.object({
  usedPercent:percent,resetsAt:z.number().int().positive().optional(),
});
const providerUsageSchema=z.object({
  tokens:tokenUsageSchema.optional(),
  fiveHour:fiveHourSnapshotSchema.extend({
    observedAt:z.iso.datetime(),change:percent.optional(),
  }).optional(),
});

export const projectSchema = z.object({
  profileId:profileSchema.optional(),
  id, serial:z.number().int().positive().optional(), publishing:publishingSchema.optional(), config: configSchema, createdAt: z.string(), updatedAt: z.string(),
  markedPublishedAt:z.iso.datetime().optional(),
  storyApproval:z.object({file:z.string(),nextProjectId:id}).optional(),
  generationUsage:z.object({codex:providerUsageSchema.optional()}).optional(),
  videoGenerationUsage:z.object({codex:tokenUsageSchema.optional()}).optional(),
  research: z.union([researchSchema,savedStoryPlanSchema]).nullable(), script: scriptSchema.nullable(), scriptApproved: z.boolean(), scriptStartedAt:z.iso.datetime().optional(),
  parallelNarration:z.object({
    state:z.enum(["running","completed","failed","cancelled"]),label:text(180),
    progress:z.number().min(0).max(1),error:z.string().optional(),
  }).optional(),
  recordings:z.array(recordingSchema).optional(),
  scenes: storyboardSchema, narration:narrationSchema.optional(), narrationWords:z.array(spokenWordSchema).max(2000).optional(),
  timings:z.array(timingSchema).optional(), sceneQueue:z.array(z.object({sceneId:id,prompt:z.string().max(2000).optional(),autoRender:z.boolean().optional(),rendererOverride:rendererPreference.optional()})).max(32).optional(), models: z.record(id,modelSchema).default({}), designs: z.record(id, designSchema),
  history: z.record(id, z.array(z.object({version: id, date:z.string(), design: designSchema, blob:blobSchema.optional()}))),
  job: z.object({
    task: stageSchema, state: z.enum(["running", "completed", "failed", "cancelled"]),
    label: text(180), progress: z.number().min(0).max(1), logs: z.array(z.string()),
    sceneId:id.optional(), scriptIndex:z.number().int().nonnegative().optional(), options:jobOptionsSchema.optional(), error: z.string().optional(), eta: z.number().optional(), renderedFrames:z.number().int().nonnegative().optional(), totalRenderFrames:z.number().int().positive().optional(),
  }).nullable(),
  // Set once the AI provider's scene.blend passes Blender validation. The fingerprint covers the storyboard
  // and canvas the scene was built from, so later storyboard edits ask for a rebuild.
  // Azure copies let any studio continue a Blender project: the scene, its review stills, rendered frames in
  // near-lossless 5-second chunks, and the finished silent film.
  blender:z.object({fingerprint:z.string().regex(/^[\da-f]{64}$/),builtAt:z.iso.datetime(),provider:z.string(),
    scene:blobSchema.optional(),previews:blobSchema.optional(),film:blobSchema.optional(),
    chunks:z.array(z.object({start:z.number().int().positive(),end:z.number().int().positive(),blob:blobSchema})).max(5000).optional(),
  }).optional(),
  exports: z.array(z.object({file: z.string().regex(/^[a-z0-9-]+\.mp4$/), label: text(180), date: z.string(), storyRevision:z.string().optional(),hasAudio:z.boolean().optional(),audioFile:z.string().optional(), blob:blobSchema.optional()})),
});
export type Project = z.infer<typeof projectSchema>;
export const canResumeRender=(job:Project["job"]|undefined)=>
  job?.task==="render"&&(job.state==="failed"||job.state==="cancelled")&&job.options?.task==="render";
export const isProjectPublished=(project:Pick<Project,"markedPublishedAt"|"publishing">)=>
  Boolean(project.markedPublishedAt||project.publishing?.records?.some(record=>record.state==="published"));
export const totalFrames = (scenes: Scene[]) => scenes.reduce((total, scene) => total + scene.durationInFrames, 0);
export const configFrames = (config: Config) => Math.round(config.fps * config.durationSeconds);


export function draftResolution(config:Pick<Config,"width"|"height"|"aspectRatio">) {
  const [aw,ah]=config.aspectRatio.split(":").map(Number);
  const unit=Math.max(Math.ceil(128/(2*Math.min(aw,ah))),Math.round(config.width/(4*aw)));
  return {width:Math.min(config.width,2*aw*unit),height:Math.min(config.height,2*ah*unit)};
}
