import assert from "node:assert/strict";
import {test,after} from "node:test";
import {mkdtemp,rm,writeFile,mkdir} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {configSchema} from "../src/schemas/project";
import {demoProject} from "../src/schemas/demo";
import {projectScope,requestProfile} from "../src/server/profile";
import {nextStoryProjectId} from "../src/server/story";
import {trackGeneration} from "../src/server/generation-usage";
import {profileUrl} from "../src/studio/profile";

const root=await mkdtemp(join(tmpdir(),"studio-profiles-"));
after(()=>rm(root,{recursive:true,force:true}));
process.env.STUDIO_PROJECTS_DIR=root;
process.env.STUDIO_INTEGRATION_KEY="cc".repeat(32);
const {Store}=await import("../src/server/store");
const {Accounts}=await import("../src/server/publishing/accounts");
const {PublishingService}=await import("../src/server/publishing/service");
const regular=configSchema.parse({name:"Test",topic:"Topic"});
const story=configSchema.parse({...regular,story:{description:"Series",total:2,previous:[]}});
const blob={container:"videos",path:"metro/old.mp4",size:12,sha256:"a".repeat(64)};
const legacy={...demoProject(),config:story,exports:[{label:"Final MP4",file:"old.mp4",blob,date:new Date().toISOString()}]};
await mkdir(join(root,"metro"));
await writeFile(join(root,"metro","project.json"),JSON.stringify(legacy));
const main=new Store(true),bean=new Store(true,"bean");
await main.init();
await bean.init();

test("legacy reads, nested Mongo filters and conflicting selectors",()=>{
  assert.equal(requestProfile(),"main");
  assert.throws(()=>requestProfile(undefined,"bean"));
  assert.throws(()=>requestProfile("main","bean"));
  assert.throws(()=>requestProfile("other"));
  assert.throws(()=>requestProfile(undefined,["bean"]));
  assert.deepEqual(projectScope("main"),{$or:[{"project.profileId":"main"},{"project.profileId":{$exists:false}}]});
  assert.deepEqual(projectScope("bean"),{"project.profileId":"bean"});
  assert.deepEqual(main.get("metro").exports[0].blob,blob);
  assert.equal(main.all()[0].latestExport,"old.mp4");
  assert.deepEqual(bean.all(),[]);
});

test("creation modes, cross-profile reads, writes and trash",async()=>{
  assert.equal((await main.create(story)).profileId,"main");
  await assert.rejects(bean.create(regular),{status:400});
  const a=await main.create(regular),b=await bean.create(story);
  assert.equal(a.profileId,"main");
  assert.equal(b.profileId,"bean");
  for(const [store,foreign] of [[main,b],[bean,a]] as const){
    assert.throws(()=>store.get(foreign.id),{status:404});
    assert.throws(()=>store.save(foreign),{status:404});
    await assert.rejects(store.trash(foreign.id),{status:404});
  }
});

test("legacy Main and new Bean series continue in their original stores",async()=>{
  for(const store of [main,bean]){
    const parent=store.snapshots().find(p=>p.config.story)!;
    const episode=configSchema.parse({...story,story:{...story.story,episode:2,rootId:parent.id,
      previous:[{script:"The first episode",closingScene:"A door"}]}});
    const next=await store.create(episode,nextStoryProjectId(parent.id));
    assert.equal(next.profileId,store.profile);
    assert.throws(()=>(store===main?bean:main).get(next.id));
  }
});

test("an in-flight generation keeps its usage when the other workspace is opened",async()=>{
  const project=await bean.create(story);
  let release!:()=>void; const gate=new Promise<void>(resolve=>{release=resolve;});
  const job=trackGeneration(bean,project.id,"codex",async({onEvent})=>{
    await gate;
    onEvent?.({type:"turn.completed",usage:{input_tokens:10,output_tokens:3,cached_input_tokens:2}});
  });
  const other=new Store(true);
  await other.init();
  assert.throws(()=>other.get(project.id));
  release();
  await job;
  assert.deepEqual(bean.get(project.id).videoGenerationUsage?.codex,{input:10,output:3,cachedInput:2,cacheWrite:0});
});

test("encrypted accounts, OAuth state and scheduler settings are independent",async t=>{
  t.mock.method(globalThis,"fetch",async(url:unknown)=>String(url).includes("oauth2.googleapis.com")?
    Response.json({access_token:"test",refresh_token:"refresh",expires_in:3600}):
    Response.json({items:[{id:"UC1234",snippet:{title:"Main"}}]}));
  process.env.YT_CLIENT_ID="test";
  process.env.YT_CLIENT_SECRET="test";
  const a=new Accounts(main),b=new Accounts(bean);
  await a.finishGoogle(a.authorize().state,"code");
  await b.init();
  assert.equal(b.public().youtube,undefined);
  const state=b.authorize().state;
  assert.equal(b.hasOAuthState(state),true);
  assert.equal(a.hasOAuthState(state),false);
  await b.disconnect("youtube");
  const restored=new Accounts(main);
  await restored.init();
  assert.equal(restored.destination("youtube").id,"UC1234");
  const first=new PublishingService(main,restored),second=new PublishingService(bean,b);
  await first.setScheduleInterval(5);
  await second.setScheduleInterval(10);
  assert.equal(await first.getScheduleInterval(),5);
  assert.equal(await second.getScheduleInterval(),10);
});
test("Main media URLs preserve queries and fragments",()=>{
  assert.equal(profileUrl("/api/projects/a/video/b?x=1#t=1"),"/api/projects/a/video/b?x=1&profile=main#t=1");
});

test("due publications are reconciled only through the owning workspace account",async t=>{
  const calls:string[]=[];
  for(const store of [main,bean]){
    const project=await store.create(store===main?regular:story);
    const date=new Date(0).toISOString();
    await store.save({...project,publishing:{records:[{
      id:"scheduled-"+store.profile,platform:"youtube",accountId:store.profile,accountName:store.profile,
      state:"scheduled",mode:"live",notBefore:date,createdAt:date,updatedAt:date,attempt:0,
      by:{source:"dashboard",id:"test"},mediaId:"abcdefghijk",render:"test.mp4",metadataVersion:"1",
    }]}});
    const accounts=new Accounts(store);
    t.mock.method(accounts,"destination",()=>({id:store.profile,name:"Test",token:"mock"}));
    t.mock.method(accounts,"youtubeRequest",async(id:string)=>{
      calls.push(id);
      return Response.json({items:[{status:{uploadStatus:"processed",privacyStatus:"public"}}]});
    });
    const service=new PublishingService(store,accounts);
    await service.tick();
    for(let i=0;i<100&&service.state(project.id).records[0].state==="scheduled";i++)
      await new Promise(resolve=>setTimeout(resolve,10));
    assert.equal(service.state(project.id).records[0].state,"published");
  }
  assert.deepEqual(calls,["main","bean"]);
});

test("project and series durations stop at 200 seconds",()=>{
  const config={...story,durationSeconds:200,targetDurationSeconds:200,story:{...story.story,durations:[200],defaultDuration:200}};
  assert.ok(configSchema.safeParse(config).success);
  for(const field of ["durationSeconds","targetDurationSeconds"])
    assert.equal(configSchema.safeParse({...config,[field]:201}).success,false);
  assert.equal(configSchema.safeParse({...config,story:{...config.story,durations:[201]}}).success,false);
});
