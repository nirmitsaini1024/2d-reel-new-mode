import assert from "node:assert/strict";
import {test} from "node:test";
import {copyFile,mkdir,mkdtemp,readFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {setTimeout as wait} from "node:timers/promises";
import {indiaTime,isScheduledPublication,validateMetadata,youtubeUploadOptions,type Actor,type Publication} from "../src/schemas/publishing";
import {configSchema} from "../src/schemas/project";

const root=await mkdtemp(join(tmpdir(),"framecraft-publishing-test-"));
process.env.STUDIO_PROJECTS_DIR=root;
process.env.STUDIO_INTEGRATION_KEY="ef".repeat(32);
const {Store,projectDir}=await import("../src/server/store");
const {Accounts}=await import("../src/server/publishing/accounts");
const {PublishingService,probeVideo,checkMedia}=await import("../src/server/publishing/service");
const {publishYoutube,nextByte,uploadSession,verifyExisting,youtubeUploadStatus,youtubeVideo,Processing,Uncertain}=await import("../src/server/publishing/providers");
const {RemoteError,sealCheckpoint}=await import("../src/server/publishing/accounts");
const dashboard:Actor={source:"dashboard",id:"local"};
const reviewer:Actor={source:"dashboard",id:"99"};
const yt={title:"Metro ka exact stop",description:"A short engineering explainer.",tags:["metro"],hashtags:["#Shorts"],categoryId:"27",coverMs:250,madeForKids:false,privacy:"private" as const};
const typeConfig=configSchema.parse({name:"Publication test",topic:"Engineering"});
async function done(predicate:()=>boolean|Promise<boolean>){
  for(let i=0;i<120;i++){if(await predicate())return;await wait(25);}
  assert.fail("Worker did not settle");
}

test("Publication input validation",()=>{
  assert.equal(indiaTime("2027-02-02 10:30"),"2027-02-02T05:00:00.000Z");
  assert.throws(()=>indiaTime("2027-02-30 10:30"),/Invalid/);
  assert.throws(()=>validateMetadata("youtube",{...yt,description:"🎬".repeat(1800)},10),/YouTube/);
  assert.throws(()=>validateMetadata("youtube",{...yt,coverMs:10000},10),/inside/);
  assert.equal(youtubeUploadOptions.parse({madeForKids:false}).privacy,"public");
  assert.equal(youtubeUploadOptions.parse({madeForKids:false,privacy:"private"}).privacy,"private");
  assert.equal(nextByte("bytes=0-511"),512);
  assert.throws(()=>uploadSession("https://example.com/upload/youtube/x"));
});

test("shared approvals, scheduling, serial persistence, retry isolation and dry-run",async()=>{
  const store=new Store(true);await store.init();
  const accounts=new Accounts(new Store(true));await accounts.init();
  const service=new PublishingService(store,accounts);
  const project=await store.create(typeConfig);
  const next=await store.create({...typeConfig,name:"Other project"});
  assert.ok(next.serial!>project.serial!);
  const id=project.id,file="fixture.mp4";
  const path=join(projectDir(id),"renders",file);
  await mkdir(join(projectDir(id),"renders"));
  await copyFile(resolve("public/demo/metro-explainer.mp4"),path);
  const video=await probeVideo(path,file);
  checkMedia(video,"youtube");
  await store.save({...store.get(id),exports:[{file,label:"Final MP4",date:new Date().toISOString()}],publishing:{video,records:[]}});
  await service.setMetadata(id,"youtube",file,yt,reviewer,"");
  assert.throws(()=>service.summary(id,{platforms:["youtube"],mode:"dry"}),/Approve the current final/);
  await service.decide(id,"video",file,"approved",reviewer);
  const versions=service.state(id);
  await service.decide(id,"youtube",versions.youtube!.version,"approved",reviewer);
  const future=new Date(Date.now()+600000).toISOString();
  const initial=service.summary(id,{platforms:["youtube"],mode:"dry",when:future});
  await service.confirm(id,initial,dashboard);await service.confirm(id,initial,reviewer);
  assert.equal(service.state(id).records.length,1);
  const scheduled=service.state(id).records[0];
  const later=new Date(Date.now()+900000).toISOString();
  await service.manage(id,scheduled.id,"reschedule",later);
  assert.equal(service.state(id).records[0].notBefore,later);
  await service.setMetadata(id,"youtube",file,{...yt,title:"Revised title"},reviewer,versions.youtube!.version);
  assert.equal(service.state(id).records[0].state,"cancelled");
  assert.equal(service.state(id).youtube?.approval,undefined);
  await assert.rejects(service.confirm(id,initial,dashboard),/Approve the current youtube/);
  await assert.rejects(service.decide(id,"youtube",versions.youtube!.version,"approved",reviewer),/outdated/);
  await service.decide(id,"youtube",service.state(id).youtube!.version,"approved",dashboard);
  const summary=service.summary(id,{platforms:["youtube"],mode:"dry"});
  await Promise.all([service.confirm(id,summary,reviewer),service.confirm(id,summary,dashboard)]);
  await done(()=>service.state(id).records.filter(r=>r.state==="validated").length===1);
  // The worker updates memory before the atomic file write finishes.
  await done(async()=>{
    const saved=JSON.parse(await readFile(join(projectDir(id),"project.json"),"utf8"));
    return saved.publishing.records.filter((record:Publication)=>record.state==="validated").length===1;
  });
  const loaded=new Store(true);await loaded.init();
  assert.equal(loaded.get(id).serial,project.serial);
  assert.equal(loaded.get(id).publishing?.videoApproval?.by.source,"dashboard");
  assert.equal(loaded.get(id).publishing?.records.filter(r=>r.state==="validated").length,1);
  await assert.rejects(service.decide(id,"video","old.mp4","approved",reviewer),/outdated/);

  class TestAccounts extends Accounts {
    override destination(platform:"youtube"){return {id:platform,name:platform,token:"fixture"};}
    override async current(platform:"youtube"){return this.destination(platform);}
  }
  let ytCalls=0;
  process.env.STUDIO_LIVE_PUBLISH="1";
  try{
    const live=new PublishingService(store,new TestAccounts(),{
      youtube:async()=>{if(++ytCalls===1)throw new Error("Mock YouTube rejection");return {mediaId:"Z1234567890",url:"https://www.youtube.com/shorts/Z1234567890",visibility:"private"};},
    });
    const input=live.summary(id,{platforms:["youtube"],mode:"live"});
    await live.confirm(id,input,dashboard);
    await done(()=>live.state(id).records.some(r=>r.mode==="live"&&r.state==="failed")&&ytCalls===1);
    const retry=live.state(id).records.find(r=>r.mode==="live"&&r.state==="failed")!;
    await live.manage(id,retry.id,"retry");await live.tick();
    await done(()=>live.state(id).records.filter(r=>r.state==="published").length===1);
    await live.confirm(id,input,reviewer);
    assert.equal(ytCalls,2);
  }finally{delete process.env.STUDIO_LIVE_PUBLISH;}
});

test("the Shorts dashboard queues one live upload using only the current Codex metadata",async t=>{
  t.mock.method(globalThis,"fetch",async(url:unknown,init?:RequestInit)=>{
    if(String(url).includes("oauth2.googleapis.com")){
      const body=new URLSearchParams(String(init?.body));
      assert.equal(body.get("client_id"),"shorts-client");
      assert.equal(body.get("client_secret"),"shorts-secret");
      return Response.json({access_token:"shorts-token",refresh_token:"shorts-refresh",expires_in:3600});
    }
    assert.match(String(url),/youtube\.googleapis\.com/);
    return Response.json({items:[{id:"UCshorts",snippet:{title:"Shorts channel"}}]});
  });
  const env=process.env;
  const previous={YT_CLIENT_ID:env.YT_CLIENT_ID,YT_CLIENT_SECRET:env.YT_CLIENT_SECRET,STUDIO_LIVE_PUBLISH:env.STUDIO_LIVE_PUBLISH};
  Object.assign(env,{YT_CLIENT_ID:"shorts-client",YT_CLIENT_SECRET:"shorts-secret",STUDIO_LIVE_PUBLISH:"0"});
  try{
    const store=new Store(true);
    await store.init();
    const accounts=new Accounts(store);
    const oauth=accounts.authorize();
    assert.equal(new URL(oauth.url).searchParams.get("client_id"),"shorts-client");
    assert.ok(!oauth.url.includes("shorts-secret"));
    await accounts.finishGoogle(oauth.state,"code");
    const project=await store.create(typeConfig),id=project.id,file="shorts-fixture.mp4";
    const dir=join(projectDir(id),"renders");
    await mkdir(dir);
    await copyFile(resolve("public/demo/metro-explainer.mp4"),join(dir,file));
    const uploads:{title:string;privacy:string;madeForKids:boolean}[]=[];
    let generations=0;
    const service=new PublishingService(store,accounts,{
      youtube:async(_p,_file,_size,metadata)=>{
        uploads.push({title:metadata.title,privacy:metadata.privacy,madeForKids:metadata.madeForKids});
        return {mediaId:"Z1234567890",url:"https://www.youtube.com/shorts/Z1234567890",visibility:metadata.privacy};
      },
    },async options=>{
      generations++;
      assert.equal(JSON.parse(options.prompt).platform,"youtube");
      assert.doesNotMatch(options.prompt,/shorts-secret|shorts-token/);
      options.onEvent?.({type:"turn.completed",usage:{input_tokens:100,output_tokens:10}});
      return options.schema.parse(yt);
    });
    await store.save({...project,exports:[{file,label:"Final MP4",date:new Date().toISOString()}],publishing:{records:[],metadataState:"pending"}});
    await service.tick();
    assert.equal(generations,0);
    await service.generate(id,"youtube");
    const metadata=service.state(id).youtube!;
    assert.equal(generations,1);
    assert.equal(store.get(id).videoGenerationUsage,undefined);
    assert.equal(metadata.generatedByCodex,true);
    assert.equal(metadata.value.privacy,"public");

    const options={privacy:"unlisted" as const,madeForKids:true};
    await assert.rejects(service.publishShort(id,file,"stale-metadata","UCshorts",options),/current final/);
    await assert.rejects(service.publishShort(id,file,metadata.version,"UCother",options),/channel changed/);
    await Promise.all([
      service.publishShort(id,file,metadata.version,"UCshorts",options),
      service.publishShort(id,file,metadata.version,"UCshorts",options),
    ]);
    await done(()=>service.state(id).records.some(record=>record.state==="published"));
    assert.deepEqual(uploads,[{title:yt.title,...options}]);
    assert.equal(service.state(id).records.length,1);
    assert.equal(service.state(id).records[0].approvalSnapshot?.metadata.version,metadata.version);
    assert.equal(service.state(id).records[0].youtubeOptions?.containsSyntheticMedia,true);
    assert.throws(()=>service.summary(id,{platforms:["youtube"],mode:"live"}),/disabled/);
  }finally{
    for(const [key,value] of Object.entries(previous)){
      if(value===undefined)delete env[key];
      else env[key]=value;
    }
  }
});

test("All videos publishes now or on schedule, reusing metadata and queuing each destination once",async t=>{
  let youtubeVideoFound=true;
  class GalleryAccounts extends Accounts {
    override destination(platform:"youtube"){return {id:platform,name:platform,token:"fixture"};}
    override async current(platform:"youtube"){return this.destination(platform);}
    override async youtubeRequest(){
      return Response.json({items:youtubeVideoFound?[{snippet:{channelId:"youtube"},status:{uploadStatus:"processed",privacyStatus:"private"}}]:[]});
    }
  }
  const store=new Store(true);
  await store.init();
  const project=await store.create(typeConfig),id=project.id,file="gallery-fixture.mp4";
  const dir=join(projectDir(id),"renders");
  await mkdir(dir);
  await copyFile(resolve("public/demo/metro-explainer.mp4"),join(dir,file));
  const generated:string[]=[];
  const uploaded:string[]=[];
  const service=new PublishingService(store,new GalleryAccounts(store),{
    youtube:async(_record,_file,_size,metadata)=>{
      assert.equal(metadata.title,yt.title);
      assert.equal(metadata.privacy,"private");
      uploaded.push("youtube");
      return {mediaId:"Z1234567890",url:"https://www.youtube.com/shorts/Z1234567890",visibility:metadata.privacy};
    },
  },async options=>{
    const {platform}=JSON.parse(options.prompt);
    generated.push(platform);
    return options.schema.parse(yt);
  });
  await store.save({...project,exports:[{file,label:"Final MP4",date:new Date().toISOString()}]});
  await service.generate(id,"youtube");
  const youtubeVersion=service.state(id).youtube!.version;
  const targets=[{platform:"youtube",accountId:"youtube"}] as const;
  const live=process.env.STUDIO_LIVE_PUBLISH;
  process.env.STUDIO_LIVE_PUBLISH="1";
  try{
    const clock=Date.now();
    t.mock.timers.enable({apis:["Date"],now:clock});
    assert.equal(await service.getScheduleInterval(),2);
    await assert.rejects(service.setScheduleInterval(3));
    await service.setScheduleInterval(1);
    const when=new Date(clock+30_000).toISOString();
    const options={privacy:"private" as const,madeForKids:false};
    await assert.rejects(service.publishVideo(id,file,[targets[0]],undefined,new Date(clock-1000).toISOString()),/future publication time/);
    await service.decide(id,"video",file,"approved",dashboard);
    await service.decide(id,"youtube",service.state(id).youtube!.version,"approved",dashboard);
    await service.confirm(id,service.summary(id,{platforms:["youtube"],mode:"live",when}),dashboard,{approve:true,youtube:options});
    const loadedStore=new Store(true);
    await loadedStore.init();
    const loadedService=new PublishingService(loadedStore,new GalleryAccounts(loadedStore));
    assert.equal(await loadedService.getScheduleInterval(),1);
    const scheduled=loadedService.state(id).records.find(record=>record.platform==="youtube");
    assert.ok(scheduled);
    assert.equal(scheduled.state,"scheduled");
    assert.equal(scheduled.notBefore,when);
    assert.equal(isScheduledPublication(scheduled,file),true);
    assert.equal(isScheduledPublication(scheduled,"outdated.mp4"),false);
    assert.equal(isScheduledPublication({...scheduled,mode:"dry"},file),false);
    assert.equal(isScheduledPublication({...scheduled,state:"cancelled"},file),false);
    assert.equal(isScheduledPublication({...scheduled,supersededBy:"replacement"},file),false);
    t.mock.timers.setTime(clock+30_000);
    await service.tick();
    assert.equal(service.state(id).records.find(record=>record.platform==="youtube")?.state,"scheduled");
    assert.deepEqual(uploaded,[]);
    t.mock.timers.setTime(clock+60_000);
    await service.tick();
    await done(()=>service.state(id).records.filter(record=>record.state==="published").length===1);
    await service.publishVideo(id,file,[...targets],{privacy:"private",madeForKids:false});
    assert.deepEqual(generated,["youtube"]);
    assert.deepEqual(uploaded.sort(),["youtube"]);
    const result=service.state(id);
    assert.equal(result.records.some(record=>isScheduledPublication(record,file)),false);
    assert.equal(result.youtube?.version,youtubeVersion);
    assert.equal(result.records.length,1);
    assert.ok(result.records.every(record=>record.approvalSnapshot?.metadata.version===result[record.platform]?.version));
    await assert.rejects(service.publishVideo(id,"outdated.mp4",[...targets]),/final video changed/);
    const previous=result.records.find(record=>record.platform==="youtube")!;
    const markUncertain=()=>store.save({...store.get(id),publishing:{...result,records:result.records.map(record=>
      record.id===previous.id?{...record,state:"uncertain"}:record)}});
    await markUncertain();
    assert.deepEqual(await service.republishMissingYouTube(id,previous.id),{queued:false});
    assert.equal(service.state(id).records.length,1);
    await markUncertain();
    youtubeVideoFound=false;
    assert.deepEqual(await service.republishMissingYouTube(id,previous.id),{queued:true});
    await done(()=>service.state(id).records.some(record=>record.platform==="youtube"&&record.id!==previous.id&&record.state==="published"));
    const replacement=service.state(id).records.find(record=>record.platform==="youtube"&&record.id!==previous.id)!;
    assert.equal(service.state(id).records.find(record=>record.id===previous.id)?.supersededBy,replacement.id);
    await assert.rejects(service.republishMissingYouTube(id,previous.id),/unresolved YouTube upload/);
    assert.deepEqual(uploaded,["youtube","youtube"]);
  }finally{
    if(live===undefined)delete process.env.STUDIO_LIVE_PUBLISH;
    else process.env.STUDIO_LIVE_PUBLISH=live;
  }
});

test("YouTube Shorts and All videos upload immediately and confirm the YouTube schedule",async t=>{
  const clock=Date.now();
  t.mock.timers.enable({apis:["Date"],now:clock});
  const previous=process.env.STUDIO_LIVE_PUBLISH;
  process.env.STUDIO_LIVE_PUBLISH="1";
  t.after(()=>{
    if(previous===undefined)delete process.env.STUDIO_LIVE_PUBLISH;
    else process.env.STUDIO_LIVE_PUBLISH=previous;
  });
  const publishAt=new Date(clock+3600000).toISOString();
  let uploads=0;
  class ScheduleAccounts extends Accounts {
    override destination(){return {id:"youtube",name:"YouTube fixture",token:"mock"};}
    override async current(){return this.destination();}
    override async youtubeRequest(_accountId:string,url:string,init?:RequestInit){
      if(init?.method==="POST"){
        const {status}=JSON.parse(String(init.body));
        assert.equal(status.privacyStatus,"private");
        assert.equal(status.publishAt,publishAt);
        uploads++;
        return new Response(null,{headers:{location:"https://youtube.googleapis.com/upload/youtube/v3/videos?upload_id=schedule"}});
      }
      if(init?.method==="PUT")return Response.json({id:"Z1234567890"});
      assert.match(url,/processingDetails/);
      return Response.json({items:[{status:{uploadStatus:"processed",privacyStatus:"private",publishAt}}]});
    }
  }
  const store=new Store(true);
  await store.init();
  const service=new PublishingService(store,new ScheduleAccounts(store),undefined,async options=>options.schema.parse(yt));
  const file="youtube-schedule.mp4",options={privacy:"public" as const,madeForKids:false};
  for(const entry of ["shorts","gallery"]){
    const project=await store.create({...typeConfig,name:`Schedule ${entry}`});
    const dir=join(projectDir(project.id),"renders");
    await mkdir(dir);
    await copyFile(resolve("public/demo/metro-explainer.mp4"),join(dir,file));
    await store.save({...project,exports:[{file,label:"Final MP4",date:new Date().toISOString()}]});
    if(entry==="shorts"){
      await service.generate(project.id,"youtube");
      const version=service.state(project.id).youtube!.version;
      await assert.rejects(service.publishShort(project.id,file,version,"youtube",options,new Date(clock-1).toISOString()),/future YouTube publish time/);
      await service.publishShort(project.id,file,version,"youtube",options,publishAt);
    }else await service.publishVideo(project.id,file,[{platform:"youtube",accountId:"youtube"}],options,publishAt);
    await done(()=>service.state(project.id).records[0]?.state==="scheduled_on_youtube");
    const [record]=service.state(project.id).records;
    assert.equal(record.notBefore,new Date(clock).toISOString());
    assert.equal(record.youtubePublishAt,publishAt);
    assert.equal(record.mediaId,"Z1234567890");
  }
  assert.equal(uploads,2);
  t.mock.timers.setTime(Date.parse(publishAt));
  await service.tick();
  assert.equal(uploads,2);
});

test("YouTube renews credentials before requests, preserves refresh tokens and retries authentication once",async t=>{
  process.env.STUDIO_GOOGLE_CLIENT_ID="fake-desktop-client";
  class RetryStore extends Store {
    failNextWrite=false;
    override async writeSetting(id:string,value:unknown){
      if(this.failNextWrite){
        this.failNextWrite=false;
        throw new Error("fixture storage outage");
      }
      await super.writeSetting(id,value);
    }
  }
  const store=new RetryStore(true);
  const accounts=new Accounts(store);
  const channel={items:[{id:"UCfixture",snippet:{title:"Fixture channel"}}]};
  const presented:string[]=[];
  const usedRefresh:string[]=[];
  let retryFailure:"temporary"|"revoked"|undefined;
  let quota=false;
  const mock=t.mock.method(globalThis,"fetch",async(url:unknown,init?:RequestInit)=>{
    if(String(url).includes("oauth2.googleapis.com")){
      const form=new URLSearchParams(init?.body as URLSearchParams);
      if(form.get("grant_type")==="authorization_code")
        return Response.json({access_token:"first-access",refresh_token:"first-refresh",expires_in:45});
      usedRefresh.push(form.get("refresh_token")!);
      if(usedRefresh.length===1)return Response.json({access_token:"second-access",expires_in:3600});
      if(usedRefresh.length===2)return Response.json({access_token:"third-access",refresh_token:"rotated-refresh",expires_in:7200});
      if(retryFailure==="temporary")return Response.json({error:"temporarily_unavailable"},{status:503});
      if(retryFailure==="revoked")return Response.json({error:"invalid_grant"},{status:400});
      assert.fail("YouTube refreshed unnecessarily.");
    }
    const token=new Headers(init?.headers).get("Authorization");
    presented.push(token!);
    if(quota)return Response.json({error:{errors:[{reason:"quotaExceeded"}]}},{status:403});
    if(token==="Bearer second-access"||retryFailure)return new Response(null,{status:401});
    return Response.json(channel);
  });
  const oauth=accounts.authorize();
  assert.match(oauth.url,/code_challenge_method=S256/);
  await assert.rejects(accounts.finishGoogle("forged-state","code"),/invalid/);
  await accounts.finishGoogle(oauth.state,"fixture-code");
  assert.equal(accounts.public().youtube?.authorization,"authorized");
  assert.equal(accounts.public().youtube?.accessTokenState,"expiring");
  await Promise.all([accounts.current("youtube"),accounts.current("youtube")]);
  assert.deepEqual(usedRefresh,["first-refresh"]);
  store.failNextWrite=true;
  await assert.rejects(accounts.test("youtube"),/Could not save renewed YouTube credentials/);
  assert.equal((await accounts.test("youtube")).id,"UCfixture");
  assert.deepEqual(presented,["Bearer first-access","Bearer second-access","Bearer third-access"]);
  assert.deepEqual(usedRefresh,["first-refresh","first-refresh"]);

  const persisted=await readFile(join(root,"integrations.enc.json"),"utf8");
  assert.doesNotMatch(persisted,/first-refresh|rotated-refresh|first-access|third-access/);
  const reopened=new Accounts(store);await reopened.init();
  assert.equal(reopened.public().youtube?.accessTokenState,"valid");
  assert.equal(reopened.public().youtube?.expires,accounts.public().youtube?.expires);
  assert.equal(JSON.stringify(reopened.public()).includes("rotated-refresh"),false);

  quota=true;
  await assert.rejects(reopened.test("youtube"),/HTTP 403/);
  assert.equal(usedRefresh.length,2);
  assert.equal(reopened.public().youtube?.authorization,"authorized");
  quota=false;

  retryFailure="temporary";
  await assert.rejects(reopened.test("youtube"),error=>error instanceof RemoteError&&error.transient);
  assert.equal(usedRefresh.at(-1),"rotated-refresh");
  assert.equal(reopened.public().youtube?.authorization,"authorized");

  retryFailure="revoked";
  await assert.rejects(reopened.test("youtube"),/Reconnect your channel/);
  assert.equal(usedRefresh.at(-1),"rotated-refresh");
  const revoked=new Accounts(store);await revoked.init();
  assert.equal(revoked.public().youtube?.authorization,"reconnect_required");
  const before=mock.mock.callCount();
  await assert.rejects(revoked.test("youtube"),/Reconnect your channel/);
  assert.equal(mock.mock.callCount(),before);
});

test("YouTube recovery checks the existing session and links videos while they process",async t=>{
  const resume="https://youtube.googleapis.com/upload/youtube/v3/videos?upload_id=fixture";
  const videoId="Z1234567890";
  const calls:{url:string;method?:string;redirect?:RequestRedirect;range?:string|null}[]=[];
  t.mock.method(globalThis,"fetch",async(url:string,init?:RequestInit)=>{
    if(url==="https://oauth2.googleapis.com/token")
      return Response.json({access_token:"fixture-access",refresh_token:"fixture-refresh",expires_in:3600});
    if(url.includes("/channels?"))return Response.json({items:[{id:"UCfixture",snippet:{title:"Fixture channel"}}]});
    calls.push({url,method:init?.method,redirect:init?.redirect,range:new Headers(init?.headers).get("Content-Range")});
    if(url===resume)return calls.length===1?new Response(null,{status:308,headers:{Range:"bytes=0-7"}}):
      Response.json({id:videoId},{status:201});
    return Response.json({items:[{snippet:{channelId:"UCfixture"},status:{uploadStatus:"uploaded"},processingDetails:{processingStatus:"processing"}}]});
  });
  const accounts=new Accounts(new Store(true));
  const session=accounts.authorize();
  await accounts.finishGoogle(session.state,"fixture-code");
  const account=accounts.destination("youtube");
  const send=(url:string,init?:RequestInit,timeout?:number)=>accounts.youtubeRequest(account.id,url,init,timeout);
  const checkpoint=sealCheckpoint(resume);
  assert.equal((await youtubeUploadStatus(checkpoint,16,send)).offset,8);
  assert.equal((await youtubeUploadStatus(checkpoint,16,send)).mediaId,videoId);
  const verified=await verifyExisting("youtube",`https://studio.youtube.com/video/${videoId}/edit`,account,send);
  assert.ok("processing" in verified&&verified.processing);
  assert.equal(verified.url,`https://www.youtube.com/shorts/${videoId}`);
  assert.deepEqual(calls.slice(0,2).map(call=>[call.method,call.redirect,call.range]),
    [["PUT","manual","bytes */16"],["PUT","manual","bytes */16"]]);
  assert.equal(calls.length,3);
  const missing=async()=>Response.json({items:[]});
  await assert.rejects(youtubeVideo(videoId,missing),error=>error instanceof Processing&&/video is missing/.test(error.message));
  await assert.rejects(verifyExisting("youtube",videoId,account,missing),/not found on the connected YouTube channel/);
  assert.throws(()=>checkMedia({file:"sample.mp4",width:1920,height:1080,duration:30,size:10,codec:"h264",fps:30},"youtube"),/vertical/);
  assert.throws(()=>checkMedia({file:"sample.mp4",width:1080,height:1920,duration:180.01,size:10,codec:"h264",fps:30},"youtube"),/three minutes/);
});

test("YouTube sends the selected AI disclosure when opening the upload session",async()=>{
  const at=new Date().toISOString();
  const resume="https://youtube.googleapis.com/upload/youtube/v3/videos?upload_id=fixture";
  for(const disclosure of [undefined,false]){
    let record:Publication={id:"disclosure-fixture",render:"fixture.mp4",platform:"youtube",metadataVersion:"version",accountId:"UCfixture",
      accountName:"Fixture channel",mode:"live",notBefore:at,state:"uploading",createdAt:at,updatedAt:at,by:dashboard,attempt:0,
      youtubeOptions:disclosure===undefined?undefined:{privacy:"private",madeForKids:false,containsSyntheticMedia:disclosure}};
    let sent=false;
    const result=await publishYoutube(record,"unused-fixture.mp4",16,yt,async(url,init)=>{
      if(init?.method==="POST"){
        const {status}=JSON.parse(String(init.body));
        assert.equal(status.containsSyntheticMedia,disclosure??true);
        sent=true;
        return new Response(null,{headers:{Location:resume}});
      }
      if(url===resume)return Response.json({id:"Z1234567890"},{status:201});
      return Response.json({items:[{status:{uploadStatus:"processed"}}]});
    },async patch=>record={...record,...patch});
    assert.ok(sent);
    assert.equal(result.mediaId,"Z1234567890");
  }
});

test("YouTube resumes from a persisted upload session",async t=>{
  const calls:string[]=[];
  const resume="https://youtube.googleapis.com/upload/youtube/v3/videos?upload_id=fixture";
  let responses:Response[]=[
    new Response(null,{status:308,headers:{range:"bytes=0-8"}}),
    Response.json({id:"Z1234567890"},{status:201}),
    Response.json({items:[{status:{uploadStatus:"processed"}}]}),
  ];
  t.mock.method(globalThis,"fetch",async(url:unknown,init?:RequestInit)=>{
    calls.push(`${String(url)} ${init?.method??"GET"} ${new Headers(init?.headers).get("content-range")??""}`);
    return responses.shift()!;
  });
  const file=resolve("public/demo/metro-explainer.mp4");
  const size=(await readFile(file)).length;
  let p:Publication={id:"pub-1",render:"video.mp4",platform:"youtube",metadataVersion:"version",accountId:"account",accountName:"Test",
    mode:"live",notBefore:new Date().toISOString(),state:"uploading",createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),
    by:dashboard,attempt:0,checkpoint:sealCheckpoint(resume)};
  const patch=async(data:Partial<Publication>)=>p={...p,...data};
  const output=await publishYoutube(p,file,size,yt,(url,init)=>fetch(url,init),patch);
  assert.equal(output.mediaId,"Z1234567890");
  assert.match(calls[0],/bytes \*\//);
  assert.match(calls[1],/bytes 9-/);
  assert.equal(calls.every(call=>!call.includes("POST")),true);
  assert.ok(new RemoteError("retry",true).transient);
});

test("one studio process owns a workspace at a time",async()=>{
  const {lockWorkspace}=await import("../src/server/workspace-lock");
  const directory=await mkdtemp(join(tmpdir(),"framecraft-lock-test-"));
  const unlock=await lockWorkspace(directory);
  await assert.rejects(lockWorkspace(directory),/already uses/);
  await unlock();
  await (await lockWorkspace(directory))();
});

