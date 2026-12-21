import assert from "node:assert/strict";
import {execFile,spawn,type ChildProcess} from "node:child_process";
import {randomUUID} from "node:crypto";
import {mkdtemp,mkdir,readFile,rm,writeFile} from "node:fs/promises";
import {createServer} from "node:net";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {setTimeout as wait} from "node:timers/promises";
import {promisify} from "node:util";
import {once} from "node:events";
import {test} from "node:test";
import {BlobServiceClient} from "@azure/storage-blob";
import {containers} from "../src/schemas/blob";
import {demoProject} from "../src/schemas/demo";
import type {Project} from "../src/schemas/project";
import {estimateCaptions} from "../src/schemas/timeline";
import {closeDatabase,database,lockDatabase,mongoConfigured} from "../src/server/database";
import {azureConfigured,withBlobFile} from "../src/server/blob";

const exec=promisify(execFile);
const enabled=process.env.STUDIO_TEST_CLOUD==="1";
test("cloud migration, asset upload, render, dashboard SAS links and restart", {skip:!enabled,timeout:240000},async()=>{
  assert.ok(mongoConfigured()&&azureConfigured(),"Configure MongoDB and Azure Blob Storage before running the cloud test.");
  const databaseName=process.env.MONGODB_DATABASE!;
  process.env.MONGODB_DATABASE=`fc_test_${randomUUID().replaceAll("-","").slice(0,16)}`;
  const id=`cloud-test-${randomUUID()}`;
  const root=await mkdtemp(join(tmpdir(),"framecraft-cloud-test-"));
  const storage=BlobServiceClient.fromConnectionString(process.env.AZURE_STORAGE_CONNECTION_STRING!);
  let child:ChildProcess|undefined;
  const listener=createServer();
  listener.listen(0,"127.0.0.1");
  await once(listener,"listening");
  const port=(listener.address() as {port:number}).port;
  await new Promise<void>(resolve=>listener.close(()=>resolve()));
  const origin=`http://127.0.0.1:${port}`;
  const env={...process.env,PORT:String(port),STUDIO_PROJECTS_DIR:root,
    STUDIO_LIVE_PUBLISH:"0",STUDIO_CODEX_BIN:"framecraft-disabled-in-cloud-test"};
  const start=async()=>{
    child=spawn(process.execPath,["--import","tsx","src/server/index.ts"],{env,stdio:"ignore"});
    for(let attempts=0;attempts<100;attempts++){
      if(child.exitCode!==null)throw new Error("Cloud test studio exited during startup.");
      const response=await fetch(origin+"/api/projects").catch(()=>undefined);
      if(response?.ok)return;
      await wait(250);
    }
    throw new Error("Cloud test studio did not initialize.");
  };
  const stop=async()=>{
    if(child&&child.exitCode===null&&child.signalCode===null){
      const exit=once(child,"exit");
      child.kill("SIGTERM");
      await exit;
    }
    child=undefined;
  };
  const getProject=async()=>{
    const response=await fetch(origin+`/api/projects/${id}`);
    assert.ok(response.ok);
    return await response.json() as Project;
  };
  const request=async(path:string,body:unknown,method="POST")=>fetch(origin+path,{method,
    headers:{"Content-Type":"application/json",...(method==="PATCH"?{"If-Match":JSON.stringify((await getProject()).updatedAt)}:{})},
    body:JSON.stringify(body)});

  try{
    const project=demoProject();
    project.id=id;
    project.config={...project.config,width:144,height:256,fps:12,durationSeconds:5,audioEnabled:true};
    project.scenes=[{...project.scenes.at(-1)!,startFrame:0,durationInFrames:60,captions:estimateCaptions(project.scenes.at(-1)!.script,60),transition:{type:"cut",durationInFrames:0}}];
    const legacyDir=join(root,id);
    await mkdir(join(legacyDir,"assets"),{recursive:true});
    const audio="narration-0123456789abcdef01234567.mp3";
    await exec("ffmpeg",["-nostdin","-v","error","-f","lavfi","-i","sine=frequency=440:duration=5",join(legacyDir,"assets",audio)]);
    project.narration={file:audio,name:"Fixture audio",durationSeconds:5,peaks:Array(160).fill(.1)};
    const scene=project.scenes[0].id;
    project.history[scene]=[{version:"version-test",date:new Date().toISOString(),design:{shapes:[],meshes:[]}}];
    const source=`${scene}-version-test.tsx`;
    await mkdir(join(legacyDir,"scenes"));
    await writeFile(join(legacyDir,"scenes",source),"export const fixture = true;\n");
    await writeFile(join(legacyDir,"project.json"),JSON.stringify(project));

    for(let attempt=0;attempt<2;attempt++)
      await exec(process.execPath,["--import","tsx","scripts/migrate-storage.ts"],{env,timeout:90000});
    // A migration reserves exclusive write access, but other studios can still read.
    const release=await lockDatabase(()=>assert.fail("Reader displaced the active writer"));
    try {
      await start();
      assert.equal((await (await fetch(origin+"/api/access")).json()).readOnly,true);
      assert.equal((await getProject()).id,id);
      assert.equal((await request("/api/projects/"+id+"/cancel",{})).status,423);
      assert.equal((await fetch(origin+"/api/integrations/youtube/callback")).status,423);
      assert.equal(await (await fetch(origin+`/api/projects/${id}/source/${source}`)).text(),"export const fixture = true;\n");
      const rows=database().collection<{_id:string}>("projects");
      await rows.updateOne({_id:id},{$set:{trashed:true}});
      assert.equal((await fetch(origin+"/api/projects/"+id)).status,404);
      await rows.updateOne({_id:id},{$unset:{trashed:""}});
    } finally {await release();}
    assert.equal((await request("/api/integrations/mongodb/test",{})).status,200);
    assert.equal((await request("/api/integrations/storage/test",{})).status,200);
    const renamePath=`/api/projects/${id}`;
    assert.equal((await request(renamePath,{op:"rename",name:"   "},"PATCH")).status,400);
    const renamed=await request(renamePath,{op:"rename",name:"  Cloud fixture renamed  "},"PATCH");
    assert.equal(renamed.status,200);
    assert.deepEqual((await renamed.json() as Project).config,{...project.config,name:"Cloud fixture renamed"});
    const sourceResponse=await fetch(origin+`/api/projects/${id}/source/${source}`);
    assert.equal(await sourceResponse.text(),"export const fixture = true;\n");
    assert.equal(new URL(sourceResponse.url).searchParams.get("sp"),"r");
    const audioResponse=await fetch(origin+`/api/projects/${id}/narration`);
    assert.deepEqual(Buffer.from(await audioResponse.arrayBuffer()),await readFile(join(legacyDir,"assets",audio)));
    const model=JSON.stringify({asset:{version:"2.0"},scene:0,scenes:[{}]});
    const imported=await fetch(origin+`/api/projects/${id}/models/${scene}?name=fixture.gltf`,{
      method:"POST",headers:{"Content-Type":"application/octet-stream"},body:model,
    });
    assert.ok(imported.ok);
    const [asset]=Object.values((await imported.json() as Project).models);
    assert.ok(asset.blob);
    assert.equal(asset.data,undefined);
    assert.equal(await (await fetch(origin+`/api/projects/${id}/models/${asset.id}`)).text(),model);

    const sharePath=`/api/projects/${id}/publishing/share-link`;
    for(const draft of [true,false]){
      assert.equal((await request(`/api/projects/${id}/jobs`,{task:"render",force2d:true,draft,concurrency:1})).status,202);
      const deadline=Date.now()+90000;
      let saved=await getProject();
      while(saved.job?.state==="running"&&Date.now()<deadline){
        await wait(700);
        saved=await getProject();
      }
      assert.equal(saved.job?.state,"completed",saved.job?.error);
      const {blob,file}=saved.exports[0];
      assert.ok(blob);
      assert.equal(blob.container,draft?"previews":"videos");
      const preview=await fetch(origin+`/api/projects/${id}/video/${file}`,{headers:{Range:"bytes=0-15"}});
      assert.equal(preview.status,206);
      assert.equal(new URL(preview.url).searchParams.get("sp"),"r");
      assert.equal((await preview.arrayBuffer()).byteLength,16);
      const anonymous=new URL(preview.url);
      anonymous.search="";
      const denied=await fetch(anonymous);
      assert.ok(!denied.ok,`Anonymous Azure read unexpectedly returned HTTP ${denied.status}`);
      await denied.body?.cancel();
      const download=await fetch(origin+`/api/projects/${id}/download/${file}`);
      assert.equal(download.status,200);
      assert.match(download.headers.get("content-disposition")??"",/^attachment/i);
      assert.equal((await download.arrayBuffer()).byteLength,blob.size);
      const requestedAt=Date.now();
      const share=await fetch(origin+`${sharePath}/${file}`);
      assert.equal(share.status,draft?404:200);
      assert.equal(share.headers.get("cache-control"),"no-store");
      if(!draft){
        const {url}=await share.json() as {url:string};
        const params=new URL(url).searchParams;
        assert.equal(params.get("sp"),"r");
        const day=24*60*60*1000;
        const expiration=Date.parse(params.get("se")??"");
        assert.ok(expiration>=requestedAt+day&&expiration<=Date.now()+day+1000);
        const sharedVideo=await fetch(url,{headers:{Range:"bytes=0-15"}});
        assert.equal(sharedVideo.status,206);
        assert.match(sharedVideo.headers.get("cache-control")??"",/no-store/);
        assert.equal((await sharedVideo.arrayBuffer()).byteLength,16);
      }
      await withBlobFile(blob,file,async path=>{
        const {stdout}=await exec("ffprobe",["-v","error","-show_entries","stream=codec_name","-of","csv=p=0",path]);
        assert.match(stdout,/h264/);
        assert.match(stdout,/aac/);
      });
    }

    const projectPath=`/api/projects/${id}`;
    const marked=await request(projectPath,{op:"markPublished",published:true},"PATCH");
    assert.equal(marked.status,200);
    const mark=(await marked.json() as Project).markedPublishedAt;
    assert.ok(mark);
    const projectSummary=async()=>{
      const list=await fetch(origin+"/api/projects").then(response=>response.json()) as {id:string;published:boolean}[];
      return list.find(item=>item.id===id);
    };
    assert.equal((await projectSummary())?.published,true);

    await stop();
    await start();
    const reopened=await getProject();
    assert.equal(reopened.config.name,"Cloud fixture renamed");
    assert.equal(reopened.exports.length,2);
    assert.equal(reopened.markedPublishedAt,mark);
    assert.equal((await projectSummary())?.published,true);
    assert.equal((await request(projectPath,{op:"markPublished",published:false},"PATCH")).status,200);
    assert.equal((await getProject()).markedPublishedAt,undefined);
    assert.equal((await projectSummary())?.published,false);
    assert.ok(reopened.history[scene][0].blob);
    const {blob,file}=reopened.exports[0];
    assert.ok(blob);
    await storage.getContainerClient(blob.container).getBlobClient(blob.path).delete();
    assert.equal((await fetch(origin+`/api/projects/${id}/video/${file}`,{redirect:"manual"})).status,404);
  }finally{
    await stop();
    await database().dropDatabase().catch(()=>{});
    await closeDatabase();
    process.env.MONGODB_DATABASE=databaseName;
    for(const container of containers){
      const client=storage.getContainerClient(container);
      try{
        for await(const blob of client.listBlobsFlat({prefix:id+"/"}))await client.deleteBlob(blob.name);
      }catch{ /* Cleanup is scoped to this test's unique prefix. */ }
    }
    await rm(root,{recursive:true,force:true});
  }
});
