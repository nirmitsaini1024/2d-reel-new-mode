import {BlobSASPermissions,BlobServiceClient,SASProtocol} from "@azure/storage-blob";
import {createHash,randomUUID} from "node:crypto";
import {createReadStream} from "node:fs";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {basename,join} from "node:path";
import {setTimeout as wait} from "node:timers/promises";
import {containers,type BlobRef} from "../schemas/blob";

type Location=Pick<BlobRef,"container"|"path">;
const retryOptions={maxTries:4,tryTimeoutInMs:120000,retryDelayInMs:500};
let client:BlobServiceClient|undefined;
let ready:Promise<void>|undefined;
export const azureConfigured=()=>Boolean(process.env.STORAGE_PROVIDER==="azure"&&process.env.AZURE_STORAGE_ACCOUNT_NAME&&process.env.AZURE_STORAGE_CONNECTION_STRING);

function service(){
  if(!azureConfigured())throw new Error("Configure Azure Blob Storage on the studio host.");
  if(client)return client;
  try{
    const next=BlobServiceClient.fromConnectionString(process.env.AZURE_STORAGE_CONNECTION_STRING!,{retryOptions});
    if(next.accountName!==process.env.AZURE_STORAGE_ACCOUNT_NAME||!next.url.startsWith("https:")&&
      !["localhost","127.0.0.1","[::1]"].includes(new URL(next.url).hostname))throw new Error();
    // A shared account key is needed to issue short-lived, blob-scoped SAS URLs.
    if(!/(?:^|;)(?:UseDevelopmentStorage=true|AccountKey=[^;]+)(?:;|$)/i.test(process.env.AZURE_STORAGE_CONNECTION_STRING!))throw new Error();
    return client=next;
  }catch {throw new Error("Azure storage configuration or account key is invalid.");}
}
function blob(ref:Location){
  return service().getContainerClient(ref.container).getBlockBlobClient(ref.path);
}
export function initAzure(){
  const storage=service();
  return ready??=Promise.all(containers.map(async name=>{
    const container=storage.getContainerClient(name);
    await container.createIfNotExists();
    if((await container.getProperties()).blobPublicAccess)throw new Error();
  })).then(()=>{}).catch(()=>{
    ready=undefined;
    throw new Error("Azure storage is unavailable or one of its containers is public.");
  });
}
function errorFor(error:unknown,message:string){
  const status=(error as {statusCode?:number})?.statusCode;
  return status===404?Object.assign(new Error("The requested file is missing from Azure Blob Storage."),{status:404}):new Error(message);
}
export async function digest(bytes:AsyncIterable<Uint8Array>){
  const hash=createHash("sha256");
  let size=0;
  for await(const chunk of bytes){hash.update(chunk);size+=chunk.byteLength;}
  return {size,sha256:hash.digest("hex")};
}
export async function fileDigest(file:string){return digest(createReadStream(file));}
const azureStatus=(error:unknown)=>(error as {statusCode?:number}|null)?.statusCode;
const transient=(status:number|undefined)=>status===undefined||status===408||status===429||status>=500;
const azureError=(message:string,error:unknown)=>{
  const status=azureStatus(error);
  const code=(error as {code?:unknown}|null)?.code;
  const detail=status?`HTTP ${status}`:typeof code==="string"&&/^[a-z\d_]+$/i.test(code)?code:undefined;
  return new Error(`${message}${detail?` (${detail})`:""}. Retry the operation.`);
};
async function verify(ref:BlobRef,target:ReturnType<typeof blob>){
  for(let attempt=0;;attempt++){
    let actual;
    try{
      const response=await target.download(0,undefined,{maxRetryRequests:5});
      if(!response.readableStreamBody)throw new Error("Azure returned an empty download stream.");
      actual=await digest(response.readableStreamBody as AsyncIterable<Buffer>);
    }catch(error){
      const status=azureStatus(error);
      if(attempt>=2||status!==404&&!transient(status))throw error;
      await wait(400*2**attempt);
      continue;
    }
    return actual.size===ref.size&&actual.sha256===ref.sha256;
  }
}
export async function uploadBlob(location:Location,source:Buffer|string,contentType:string):Promise<BlobRef>{
  await initAzure();
  const ref={...location,...(typeof source==="string"?await fileDigest(source):
    {size:source.length,sha256:createHash("sha256").update(source).digest("hex")})};
  const target=blob(ref);
  const options={conditions:{ifNoneMatch:"*"},blobHTTPHeaders:{blobContentType:contentType},metadata:{sha256:ref.sha256}};
  for(let attempt=0;;attempt++){
    let uploadError:unknown;
    try{
      if(typeof source==="string")await target.uploadFile(source,options);
      else await target.uploadData(source,options);
    }catch(error){
      const status=azureStatus(error);
      if(status!==409&&status!==412&&!transient(status))throw azureError("Azure rejected the upload",error);
      uploadError=error;
    }
    let verified;
    try{
      verified=await verify(ref,target);
    }catch(error){
      // A 404 after an ambiguous upload means we can safely retry the same create-only write.
      if(uploadError&&transient(azureStatus(uploadError))&&azureStatus(error)===404){
        if(attempt===0)continue;
        throw azureError("Azure upload did not create the file",uploadError);
      }
      throw azureError("Azure could not read back the uploaded file",error);
    }
    if(!verified)throw new Error("The uploaded Azure file failed its size or SHA-256 check.");
    return ref;
  }
}
export async function downloadBlob(ref:BlobRef,file:string){
  try{
    await blob(ref).downloadToFile(file);
    const actual=await fileDigest(file);
    if(actual.size!==ref.size||actual.sha256!==ref.sha256)throw new Error();
  }catch(error){throw errorFor(error,"Azure download failed verification. Retry the operation.");}
}
export async function blobBytes(ref:BlobRef){
  try{
    const bytes=await blob(ref).downloadToBuffer();
    if(bytes.length!==ref.size||createHash("sha256").update(bytes).digest("hex")!==ref.sha256)throw new Error();
    return bytes;
  }catch(error){throw errorFor(error,"Azure download failed verification. Retry the operation.");}
}
export async function readLink(ref:BlobRef,options:{minutes?:number;attachment?:string;cacheControl?:string}={}){
  try{
    const item=blob(ref);
    const properties=await item.getProperties();
    if(properties.contentLength!==ref.size||properties.metadata?.sha256!==ref.sha256)throw new Error();
    return await item.generateSasUrl({permissions:BlobSASPermissions.parse("r"),
      protocol:item.url.startsWith("https:")?SASProtocol.Https:SASProtocol.HttpsAndHttp,
      expiresOn:new Date(Math.ceil(Date.now()/1000)*1000+(options.minutes??60)*60000),
      cacheControl:options.cacheControl,
      contentDisposition:options.attachment?`attachment; filename="${options.attachment}"`:undefined});
  }catch(error){throw errorFor(error,"Could not create an Azure download link. Retry the operation.");}
}
export function temporaryWorkspace(){return mkdtemp(join(tmpdir(),"framecraft-media-"));}
export async function withBlobFile<T>(ref:BlobRef,filename:string,use:(file:string)=>Promise<T>){
  const dir=await temporaryWorkspace();
  try{
    const path=join(dir,basename(filename));
    await downloadBlob(ref,path);
    return await use(path);
  }finally{await rm(dir,{recursive:true,force:true});}
}
export async function testAzure(){
  // Recheck container permissions and exercise upload, authenticated download and SAS read.
  ready=undefined;
  const location={container:"previews",path:"connection-test/"+randomUUID()} as const;
  const data=Buffer.from("Framecraft storage connection test");
  await initAzure();
  try{
    const ref=await uploadBlob(location,data,"text/plain");
    const response=await fetch(await readLink(ref,{minutes:5}),{signal:AbortSignal.timeout(10000)});
    if(!response.ok||!Buffer.from(await response.arrayBuffer()).equals(data))throw new Error();
  }catch {throw new Error("Azure upload, download, or read-only link test failed.");}
  finally{await blob(location).deleteIfExists().catch(()=>{});}
}
