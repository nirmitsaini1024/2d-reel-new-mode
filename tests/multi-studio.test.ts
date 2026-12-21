import assert from "node:assert/strict";
import {spawn,type ChildProcess} from "node:child_process";
import {randomUUID} from "node:crypto";
import {once} from "node:events";
import {chmod,mkdtemp,rm,writeFile} from "node:fs/promises";
import {createServer} from "node:net";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {after,test} from "node:test";
import {setTimeout as wait} from "node:timers/promises";
import {demoProject} from "../src/schemas/demo";
import {closeDatabase,database,settings} from "../src/server/database";
import {Store,projectRecords,readSnapshot} from "../src/server/store";
import {clearSceneGenerationLog,migrateSceneGenerationLog,openSceneGenerationLog,sceneGenerationLogFile} from "../src/server/scene-generation-log";

after(closeDatabase);

test("independent studios coordinate edits, job leases and worker failover",
  {skip:process.env.STUDIO_TEST_CLOUD!=="1",timeout:100000},async()=>{
  assert.ok(process.env.MONGODB_URI);
  const name="fc_multi_"+randomUUID().replaceAll("-","").slice(0,16);
  process.env.MONGODB_DATABASE=name;
  const children:ChildProcess[]=[];
  const stop=async(child:ChildProcess)=>{
    if(child.exitCode!==null||child.signalCode!==null)return;
    const exit=once(child,"exit");
    child.kill("SIGTERM");
    await exit;
  };
  const launch=async()=>{
    const listener=createServer().listen(0,"127.0.0.1");
    await once(listener,"listening");
    const port=(listener.address() as {port:number}).port;
    await new Promise<void>(resolve=>listener.close(()=>resolve()));
    const origin="http://127.0.0.1:"+port+"/api";
    const child=spawn(process.execPath,["--import","tsx","src/server/index.ts","--production"],{
      stdio:"ignore",env:{PATH:process.env.PATH,MONGODB_URI:process.env.MONGODB_URI,MONGODB_DATABASE:name,
        PORT:String(port),STUDIO_CODEX_BIN:"disabled",STUDIO_LIVE_PUBLISH:"0"}});
    children.push(child);
    for(let i=0;i<100;i++){
      assert.equal(child.exitCode,null);
      const check=await fetch(origin+"/projects").catch(()=>undefined);
      if(check?.ok)return origin;
      if(check)throw new Error((await check.json()).error);
      await wait(200);
    }
    throw new Error("Studio failed to start");
  };
  const access=(server:string)=>fetch(server+"/access").then(r=>r.json());
  const post=(server:string,body:unknown)=>fetch(server+"/projects",{method:"POST",
    headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
  const patch=(server:string,id:string,version:string)=>fetch(server+"/projects/"+id,{method:"PATCH",
    headers:{"Content-Type":"application/json","If-Match":JSON.stringify(version)},
    body:JSON.stringify({op:"markPublished",published:true})});
  const mark=(server:string,id:string,published:boolean)=>fetch(server+"/projects/"+id+"/published-mark",{method:"PUT",
    headers:{"Content-Type":"application/json"},body:JSON.stringify({published})});
  try{
    const a=await launch(),b=await launch();
    assert.deepEqual(await access(a),{readOnly:false,workers:true});
    assert.deepEqual(await access(b),{readOnly:false,workers:false});
    const firstLease=await fetch(b+"/integrations").then(r=>r.json()).then(model=>model.coordinator);
    assert.equal(firstLease.local,false);
    assert.equal(firstLease.role,"workers");
    assert.equal(firstLease.pid,children[0].pid);
    assert.equal(firstLease.port,Number(new URL(a).port));
    assert.ok(firstLease.host&&firstLease.lastRenewedAt&&firstLease.expiresAt);
    const created=await Promise.all([post(a,{name:"A",topic:"A"}),post(b,{name:"B",topic:"B"})]);
    for(const response of created)assert.equal(response.status,201);
    const [x,y]=await Promise.all(created.map(r=>r.json()));
    assert.notEqual(x.serial,y.serial);
    assert.equal((await fetch(b+"/projects/"+x.id,{method:"PATCH"})).status,428);
    assert.equal((await fetch(b+"/integrations/youtube/connect",{method:"POST"})).status,423);
    assert.equal((await fetch(b+"/projects/"+x.id)).headers.get("etag"),JSON.stringify(x.updatedAt));
    const results=await Promise.all([patch(a,x.id,x.updatedAt),patch(b,y.id,y.updatedAt)]);
    assert.deepEqual(results.map(r=>r.status),[200,200]);
    await wait(250);
    assert.equal((await patch(b,x.id,x.updatedAt)).status,409);
    const version=(await readSnapshot(x.id)).updatedAt;
    const race=await Promise.all([patch(a,x.id,version),patch(b,x.id,version)]);
    assert.deepEqual(race.map(r=>r.status).sort(),[200,409]);
    await wait(250);
    const renamed=await fetch(a+"/projects/"+x.id,{method:"PATCH",
      headers:{"Content-Type":"application/json","If-Match":JSON.stringify((await readSnapshot(x.id)).updatedAt)},
      body:JSON.stringify({op:"rename",name:"Renamed in another studio"})});
    assert.equal(renamed.status,200);
    const cleared=await mark(b,x.id,false);
    assert.equal(cleared.status,200);
    const clearedProject=await cleared.json();
    assert.equal(clearedProject.markedPublishedAt,undefined);
    assert.equal(clearedProject.config.name,"Renamed in another studio");
    const marked=await mark(b,x.id,true);
    assert.equal(marked.status,200);
    const markedProject=await marked.json();
    assert.ok(markedProject.markedPublishedAt);
    const repeated=await mark(b,x.id,true);
    assert.equal(repeated.status,200);
    assert.equal((await repeated.json()).updatedAt,markedProject.updatedAt);
    const owner=new Store();
    const release=await owner.acquire(x.id);
    const running=await owner.save({...owner.get(x.id),job:{task:"research",label:"Active",state:"running",progress:0,logs:[],options:{task:"research"}}});
    assert.equal((await patch(b,x.id,running.updatedAt)).status,409);
    assert.equal((await patch(b,y.id,(await readSnapshot(y.id)).updatedAt)).status,200);
    await stop(children[0]);
    await fetch(b+"/integrations/mongodb/test",{method:"POST"});
    assert.equal((await access(b)).workers,true);
    const currentLease=await fetch(b+"/integrations").then(r=>r.json()).then(model=>model.coordinator);
    assert.equal(currentLease.local,true);
    assert.equal(currentLease.pid,children[1].pid);
    const history=database().collection("studio_lease_history");
    assert.ok((await history.findOne({pid:children[0].pid}))?.releasedAt);
    assert.ok((await history.findOne({pid:children[1].pid}))?.acquiredAt);
    await wait(3500);
    assert.equal((await readSnapshot(x.id)).job?.state,"running");
    await projectRecords().updateOne({_id:x.id},{$set:{"lease.until":new Date(0)}});
    const replacement=new Store();
    await replacement.recover(x.id);
    await assert.rejects(owner.save({...running,markedPublishedAt:undefined}),{status:409});
    await release();
    assert.equal((await readSnapshot(x.id)).job?.state,"failed");
  }finally{
    await Promise.all(children.map(stop));
    assert.equal(database().databaseName,name);
    await database().dropDatabase();
  }
});

test("independent studios share scene logs and final export removes them from MongoDB",
  {skip:process.env.STUDIO_TEST_CLOUD!=="1",timeout:100000},async()=>{
  const name="fc_scene_logs_"+randomUUID().replaceAll("-","").slice(0,16);
  process.env.MONGODB_DATABASE=name;
  const directory=await mkdtemp(join(tmpdir(),"framecraft-log-migration-"));
  const logs=database().collection("scene_generation_logs");
  try{
    const first=new Store();
    await first.init();
    const demo=demoProject();
    const project=await first.create(demo.config);
    const scene=demo.scenes[0];
    const attempt={sceneId:scene.id,sceneTitle:scene.title,visualDescription:scene.visualDescription,
      renderer:scene.renderer,date:new Date().toISOString(),state:"completed" as const,notes:["Use a green palette"],
      events:[{type:"turn.completed"}],omittedEvents:0};
    const file=join(directory,sceneGenerationLogFile);
    const legacyLog=JSON.stringify({finalExport:null,attempts:[{...attempt,provider:"codex"}]});
    await writeFile(file,legacyLog);
    await migrateSceneGenerationLog(project,file);
    await migrateSceneGenerationLog(project,file);
    assert.equal(await logs.countDocuments({projectId:project.id}),1);
    await rm(file);

    await first.withProject(project.id,async()=>{
      const log=await openSceneGenerationLog(first,first.get(project.id));
      assert.equal(log.context(scene.id)[0].provider,"codex");
      await log.append({...attempt,date:new Date().toISOString(),provider:"codex",state:"failed",error:"Use fewer shapes"});
    });
    const second=new Store();
    await second.withProject(project.id,async()=>{
      const current=second.get(project.id);
      const log=await openSceneGenerationLog(second,current);
      assert.deepEqual(log.context(scene.id).map(item=>item.provider),["codex","codex"]);
      assert.equal(log.context(scene.id)[0].error,"Use fewer shapes");
      const saved=await second.save({...current,exports:[{file:"final-test.mp4",label:"Final MP4",date:new Date().toISOString()}]});
      await clearSceneGenerationLog(second,saved);
    });
    assert.equal(await logs.countDocuments({projectId:project.id}),0);
    await writeFile(file,legacyLog);
    await migrateSceneGenerationLog(await readSnapshot(project.id),file);
    assert.equal(await logs.countDocuments({projectId:project.id}),0);
  }finally{
    await rm(directory,{recursive:true,force:true});
    assert.equal(database().databaseName,name);
    await database().dropDatabase();
  }
});
