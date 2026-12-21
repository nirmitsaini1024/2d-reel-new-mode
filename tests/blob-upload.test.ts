import assert from "node:assert/strict";
import {Readable} from "node:stream";
import {test} from "node:test";
import {BlockBlobClient,ContainerClient} from "@azure/storage-blob";
import {uploadBlob} from "../src/server/blob";

test("ambiguous Azure uploads can be recovered but still require matching bytes",async t=>{
  const settings={STORAGE_PROVIDER:"azure",AZURE_STORAGE_ACCOUNT_NAME:"devstoreaccount1",
    AZURE_STORAGE_CONNECTION_STRING:"UseDevelopmentStorage=true"};
  const previous=Object.entries(settings).map(([name])=>[name,process.env[name]] as const);
  Object.assign(process.env,settings);
  t.after(()=>{for(const [name,value] of previous)if(value===undefined)delete process.env[name];else process.env[name]=value;});

  t.mock.method(ContainerClient.prototype,"createIfNotExists",async()=>{});
  t.mock.method(ContainerClient.prototype,"getProperties",async()=>({}));
  const bytes=Buffer.from("test audio bytes");
  const upload=t.mock.method(BlockBlobClient.prototype,"uploadData",async()=>{
    throw Object.assign(new Error("Connection reset after Azure received the upload"),{code:"ECONNRESET"});
  });
  const download=t.mock.method(BlockBlobClient.prototype,"download",async()=>{
    if(download.mock.callCount()===0){
      return {readableStreamBody:Readable.from((async function*(){
        yield bytes.subarray(0,4);
        throw Object.assign(new Error("Connection dropped during checksum read-back"),{code:"ECONNRESET"});
      })())};
    }
    return {readableStreamBody:Readable.from([bytes])};
  });
  const location={container:"audio",path:"test/audio.mp3"} as const;
  assert.equal((await uploadBlob(location,bytes,"audio/mpeg")).size,bytes.length);
  assert.equal(upload.mock.callCount(),1);
  assert.equal(download.mock.callCount(),2);

  download.mock.mockImplementation(async()=>({readableStreamBody:Readable.from([Buffer.alloc(bytes.length)])}));
  await assert.rejects(uploadBlob(location,bytes,"audio/mpeg"),/failed its size or SHA-256 check/);
  assert.equal(download.mock.callCount(),3);
});
