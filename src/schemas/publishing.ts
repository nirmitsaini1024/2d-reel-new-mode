import {z} from "zod";

export const platforms=["youtube"] as const;
export const platformSchema=z.enum(platforms);
export type Platform=z.infer<typeof platformSchema>;
export const scheduleIntervals=[1,2,5,10,30] as const;
export const scheduleIntervalSchema=z.literal(scheduleIntervals);
export type ScheduleInterval=z.infer<typeof scheduleIntervalSchema>;
export const defaultScheduleInterval=2;
export const text=(limit:number)=>z.string().trim().min(1).max(limit);
const hashtags=(max:number)=>z.array(z.string().regex(/^#[\p{L}\p{M}\p{N}_]+$/u).max(65)).max(max);
const cover=z.number().int().min(0).max(180000);
export const youtubeSchema=z.object({
  title:text(100),description:text(5000),tags:z.array(text(100)).max(50),hashtags:hashtags(15),
  categoryId:z.string().regex(/^\d{1,3}$/),coverMs:cover,madeForKids:z.boolean(),
  privacy:z.enum(["public","unlisted","private"]),
});
export const defaultYouTubeVisibility="public" as const;
export const youtubeUploadOptions=youtubeSchema.pick({madeForKids:true}).extend({
  privacy:youtubeSchema.shape.privacy.default(defaultYouTubeVisibility),
  containsSyntheticMedia:z.boolean().optional(),
});
export type YouTubeUploadOptions=z.infer<typeof youtubeUploadOptions>;
export const youtubeCopySchema=youtubeSchema.pick({title:true,description:true,hashtags:true}).extend({hashtags:hashtags(15).min(1)});
export type YouTube=z.infer<typeof youtubeSchema>;
export type Metadata=YouTube;
export const youtubeDescription=(value:YouTube)=>[value.description,value.hashtags.join(" ")].filter(Boolean).join("\n\n");
export const actorSchema=z.object({source:z.enum(["dashboard","system"]),id:text(100)});
export type Actor=z.infer<typeof actorSchema>;
export const approval=z.object({
  state:z.enum(["approved","rejected","changes requested"]),at:z.string(),by:actorSchema,
  version:z.string(),feedback:z.string().max(2000).optional(),
});
const versionBase={version:z.string(),render:z.string()};
export const videoSchema=z.object({file:z.string().regex(/^[a-z0-9-]+\.mp4$/),width:z.number().int().positive(),height:z.number().int().positive(),duration:z.number().positive(),size:z.number().int().positive(),codec:z.string(),audio:z.string().optional(),sha256:z.string().regex(/^[a-f0-9]{64}$/).optional(),fps:z.number().positive()});
export const publicationSchema=z.object({
  id:z.string(),platform:platformSchema,render:z.string(),metadataVersion:z.string(),accountId:z.string(),accountName:z.string(),
  mode:z.enum(["dry","live"]),notBefore:z.string(),state:z.enum(["scheduled","scheduled_on_youtube","queued","uploading","processing","publishing","published","validated","failed","cancelled","uncertain"]),
  createdAt:z.string(),startedAt:z.string().optional(),by:actorSchema,attempt:z.number().int(),updatedAt:z.string(),
  youtubeOptions:youtubeUploadOptions.optional(),
  youtubePublishAt:z.iso.datetime().optional(),
  visibility:z.enum(["public","unlisted","private"]).optional(),mediaId:z.string().optional(),url:z.url().optional(),
  error:z.string().optional(),checkpoint:z.string().optional(),
  supersededBy:z.string().optional(),
  approvalSnapshot:z.object({video:approval,metadata:approval}).optional(),
  events:z.array(z.object({state:z.string(),at:z.string(),error:z.string().optional()})).optional(),
});
export type Publication=z.infer<typeof publicationSchema>;
export const isScheduledPublicationState=(state:Publication["state"])=>state==="scheduled"||state==="scheduled_on_youtube";
export const isScheduledPublication=(record:Pick<Publication,"state"|"mode"|"render"|"supersededBy">,render?:string)=>
  isScheduledPublicationState(record.state)&&record.mode==="live"&&!record.supersededBy&&record.render===render;
export const publishingSchema=z.object({
  video:videoSchema.optional(),videoApproval:approval.optional(),
  youtube:z.object({...versionBase,value:youtubeSchema,approval:approval.optional(),generatedByCodex:z.literal(true).optional()}).optional(),
  metadataState:z.enum(["pending","generating","ready","failed"]).optional(),error:z.string().optional(),
  records:z.array(publicationSchema).default([]),
  audit:z.array(z.object({target:z.union([z.literal("video"),platformSchema]),action:z.string(),version:z.string(),
    by:actorSchema,at:z.string(),feedback:z.string().optional()})).optional(),
});
export type Publishing=z.infer<typeof publishingSchema>;
export const isGenerated=(metadata:Publishing["youtube"])=>Boolean(metadata?.generatedByCodex);
export const liveStates=["scheduled","queued","uploading","processing","publishing","uncertain"] as const;
export const isActive=(state:Publication["state"])=>liveStates.some(value=>value===state);
export const emptyPublishing=():Publishing=>({records:[]});

export function validateMetadata(platform:Platform,data:unknown,duration:number):Metadata {
  const m=youtubeSchema.parse(data);
  const tags=m.tags.map(tag=>tag.includes(" ")?`"${tag}"`:tag).join(",");
  if(new TextEncoder().encode(youtubeDescription(m)).length>5000||tags.length>500||/[<>]/.test(m.title+youtubeDescription(m)))
    throw new Error("YouTube description must fit 5,000 UTF-8 bytes, tags 500 characters, and title/description cannot include angle brackets.");
  if(m.coverMs>=duration*1000)throw new Error("Cover time must be inside the video.");
  return m;
}

export function indiaTime(input:string) {
  const normalized=/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}$/.test(input)?input.replace(" ","T")+":00+05:30":input;
  if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(normalized)) throw new Error("Use YYYY-MM-DD HH:mm in Asia/Kolkata or supply an ISO timestamp with offset.");
  const time=new Date(normalized);
  const [,mo,day,h,min]=normalized.slice(0,16).split(/[-T:]/).map(Number);
  const year=Number(normalized.slice(0,4));
  if(!Number.isFinite(time.getTime())||mo<1||mo>12||day<1||day>new Date(Date.UTC(year,mo,0)).getUTCDate()||h>23||min>59)
    throw new Error("Invalid publication time.");
  return time.toISOString();
}
