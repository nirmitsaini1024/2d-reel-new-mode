import {projectAction} from "../project-action";
import type {Router,Request} from "express";
import {timingSafeEqual} from "node:crypto";
import {z} from "zod";
import {languageSchema} from "../../schemas/project";
import {emptyPublishing,platformSchema,youtubeUploadOptions,type Actor} from "../../schemas/publishing";
import {readVideoGallery,type Store} from "../store";
import {PublishingService,confirmationSchema,renderVersion,selectionSchema,youtubeDashboardEnabled} from "./service";
import {activeCoordinator} from "../database";
import {readLink} from "../blob";

const dashboard:Actor={source:"dashboard",id:"local-operator"};
const string=(n:number)=>z.string().trim().min(1).max(n);
function mutation(req:Request){
  if(!req.is("application/json"))throw new Error("Use application/json for integration and publishing changes.");
}
export function publishingRoutes(app:Router,store:Store,publish:PublishingService,
  readProject:(id:string)=>Promise<ReturnType<Store["get"]>>,isWorker:()=>boolean){
  const mutate=projectAction(store);
  const accounts=publish.accounts;
  const cookie="framecraft_oauth_"+store.profile;
  app.use(["/api/integrations","/api/projects/:id/publishing"],(req,_res,next)=>{
    if(req.method!=="GET"&&req.method!=="HEAD")mutation(req);
    next();
  });
  app.get("/api/integrations",async(_req,res)=>{
    const local=isWorker();
    const lease=await activeCoordinator();
    const coordinator=lease?{local,role:lease.role,host:lease.host,pid:lease.pid,port:lease.port,
      acquiredAt:lease.acquiredAt,lastRenewedAt:lease.lastRenewedAt,expiresAt:lease.expiresAt}:null;
    res.json({...accounts.public(),coordinator,scheduleInterval:await publish.getScheduleInterval()});
  });
  app.put("/api/integrations/publishing/scheduler",async(req,res)=>{
    res.json({scheduleInterval:await publish.setScheduleInterval(req.body?.minutes)});
  });
  app.post("/api/integrations/:platform/test",async(req,res)=>res.json(await accounts.test(platformSchema.parse(req.params.platform))));
  app.delete("/api/integrations/:platform",async(req,res)=>{
    const platform=platformSchema.parse(req.params.platform);
    if(store.snapshots().some(p=>p.publishing?.records.some(r=>r.platform===platform&&["uploading","publishing","processing"].includes(r.state))))
      throw new Error("Wait for active publications before disconnecting the account.");
    await accounts.disconnect(platform);res.json(accounts.public());
  });
  app.post("/api/integrations/youtube/connect",(_req,res)=>{
    const session=accounts.authorize();
    res.cookie(cookie,session.state,{httpOnly:true,sameSite:"lax",path:"/api/integrations/youtube/callback",maxAge:600000});
    res.json({url:session.url});
  });
  app.get("/api/integrations/youtube/callback",async(req,res)=>{
    const params=z.object({code:string(3000),state:z.string().regex(/^[\w-]{43}$/)}).parse(req.query);
    const state=req.headers.cookie?.split(/;\s*/).find(item=>item.startsWith(cookie+"="))?.slice(cookie.length+1);
    if(!state||state.length!==params.state.length||!timingSafeEqual(Buffer.from(state),Buffer.from(params.state)))throw new Error("OAuth browser state did not match.");
    await accounts.finishGoogle(params.state,params.code);
    res.clearCookie(cookie,{path:"/api/integrations/youtube/callback"});
    res.redirect("/?integrations=1");
  });
  app.get("/api/projects/:id/publishing",async(req,res)=>{
    const project=await readProject(req.params.id);
    res.json({publishing:project.publishing??emptyPublishing(),accounts:accounts.public(),serial:project.serial,
      markedPublishedAt:project.markedPublishedAt,updatedAt:project.updatedAt,youtubeLiveEnabled:youtubeDashboardEnabled()});
  });
  app.get("/api/videos",async(_req,res)=>{
    res.json({videos:await readVideoGallery(store.profile),accounts:accounts.public(),worker:isWorker(),
      enabled:{youtube:youtubeDashboardEnabled()}});
  });
  app.post("/api/projects/:id/publishing/video",mutate(async(req,res)=>{
    const {render,targets,youtube,when}=z.object({
      render:string(200),
      targets:z.array(z.object({platform:platformSchema,accountId:string(120)})).length(1),
      youtube:youtubeUploadOptions,
      when:string(40).optional(),
    }).parse(req.body);
    await publish.publishVideo(req.params.id,render,targets,youtube,when);
    res.status(202).json({accepted:true});
  }));
  app.get("/api/projects/:id/publishing/share-link/:file",async(req,res)=>{
    res.set("Cache-Control","no-store");
    const project=await readProject(req.params.id);
    const file=renderVersion(project);
    if(!file||file!==req.params.file){
      res.status(404).json({error:"Open the current final MP4 to share it."});return;
    }
    const blob=project.exports.find(item=>item.file===file)?.blob;
    if(!blob){
      res.status(404).json({error:"The final MP4 is missing from cloud storage. Render it again to create a share link."});return;
    }
    res.json({url:await readLink(blob,{minutes:24*60,cacheControl:"private, no-store"})});
  });
  app.post("/api/projects/:id/publishing/metadata",mutate(async(req,res)=>{
    const body=z.object({platform:platformSchema,render:string(200),version:z.string(),value:z.unknown()}).parse(req.body);
    const project=await publish.setMetadata(req.params.id,body.platform,body.render,body.value,dashboard,body.version);
    res.json(project.publishing);
  }));
  app.post("/api/projects/:id/publishing/generate",mutate(async(req,res)=>{
    const body=z.object({platform:platformSchema.optional(),language:languageSchema.optional(),
      render:string(200).optional(),wait:z.boolean().optional()}).parse(req.body);
    const file=publish.checkGeneration(req.params.id,body.platform);
    if(body.render&&body.render!==file)throw new Error("The rendered version has changed.");
    const generation=publish.generate(req.params.id,body.platform,body.language);
    if(body.wait){
      await generation;
      res.json(publish.state(req.params.id));
      return;
    }
    void generation.catch(()=>{});
    res.status(202).json({accepted:true});
  }));
  app.post("/api/projects/:id/publishing/youtube",mutate(async(req,res)=>{
    const {render,metadataVersion,accountId,publishAt,...options}=youtubeUploadOptions.extend({
      render:string(200),metadataVersion:string(120),accountId:string(120),publishAt:string(40).optional(),
    }).parse(req.body);
    const project=await publish.publishShort(req.params.id,render,metadataVersion,accountId,options,publishAt);
    res.status(202).json(project.publishing);
  }));
  app.post("/api/projects/:id/publishing/approve",mutate(async(req,res)=>{
    const body=z.object({target:z.union([z.literal("video"),platformSchema]),version:string(200),
      state:z.enum(["approved","rejected","changes requested"]),feedback:z.string().max(2000).optional()}).parse(req.body);
    res.json((await publish.decide(req.params.id,body.target,body.version,body.state,dashboard,body.feedback)).publishing);
  }));
  app.post("/api/projects/:id/publishing/summary",mutate((req,res)=>res.json(publish.summary(req.params.id,selectionSchema.parse(req.body)))));
  app.post("/api/projects/:id/publishing/confirm",mutate(async(req,res)=>
    res.json((await publish.confirm(req.params.id,confirmationSchema.parse(req.body),dashboard)).publishing)));
  app.post("/api/projects/:id/publishing/reconcile",mutate(async(req,res)=>{
    const body=z.object({id:string(120),mediaId:string(500).optional()}).parse(req.body);
    await publish.reconcile(req.params.id,body.id,body.mediaId,dashboard);
    res.json(publish.state(req.params.id));
  }));
  app.post("/api/projects/:id/publishing/republish",mutate(async(req,res)=>{
    const {id}=z.object({id:string(120)}).parse(req.body);
    res.json(await publish.republishMissingYouTube(req.params.id,id));
  }));
  app.post("/api/projects/:id/publishing/job",mutate(async(req,res)=>{
    const body=z.object({id:string(120),action:z.enum(["retry","cancel","reschedule"]),when:z.string().optional()}).parse(req.body);
    res.json(await publish.manage(req.params.id,body.id,body.action,body.when));
  }));
}
