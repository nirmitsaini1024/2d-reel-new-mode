import {createCipheriv,createDecipheriv,createHash,randomBytes} from "node:crypto";
import {z} from "zod";
import {type Platform} from "../../schemas/publishing";
import {Store} from "../store";

export type Account={id:string;name:string;token:string;refresh?:string;expires?:number;picture?:string;permissions?:string[];refreshedAt?:number;reconnectRequired?:true};
type Secrets={youtube?:Account};
const refreshWindow=60000;
const channelUrl="https://youtube.googleapis.com/youtube/v3/channels?part=snippet&mine=true";
const googleTokenSchema=z.object({
  access_token:z.string().min(1),expires_in:z.coerce.number().positive(),refresh_token:z.string().nullish(),
});
export type YouTubeRequest=(url:string,init?:RequestInit,timeout?:number)=>Promise<Response>;
export const youtubeEnvConfigured=()=>Boolean(process.env.YT_CLIENT_ID?.trim()&&process.env.YT_CLIENT_SECRET?.trim());
const key=()=>{
  const secret=process.env.STUDIO_INTEGRATION_KEY;
  if(!secret||!/^([0-9a-f]{64})$/i.test(secret)) throw new Error("Set STUDIO_INTEGRATION_KEY to a 32-byte hex key.");
  return Buffer.from(secret,"hex");
};
export async function request(url:string,init:RequestInit={},timeout=30000) {
  try {return await fetch(url,{...init,redirect:init.redirect??"error",signal:AbortSignal.timeout(timeout)});}
  catch {throw new RemoteError("The platform connection timed out or was interrupted.",true);}
}
export class RemoteError extends Error {
  constructor(message:string,public transient=false,public status=0,public code?:string){super(message);}
}
export async function apiJSON(response:Response) {
  const data=await response.json().catch(()=>({}));
  if(!response.ok||data.error) throw new RemoteError(`Platform API request failed (HTTP ${response.status}).`,
    response.status===429||response.status>=500,response.status);
  return data;
}
const form=(values:Record<string,string>)=>new URLSearchParams(values);
export const auth=(token:string)=>({Authorization:`Bearer ${token}`});
const settingsId="integrations.enc.json";
type EncryptedSettings={iv:string;tag:string;data:string};

export class Accounts {
  private values:Secrets={};
  private locked=false;
  private write=Promise.resolve();
  hasOAuthState(state:unknown){return typeof state==="string"&&this.oauth.has(state);}
  private oauth=new Map<string,{verifier:string;expires:number}>();
  private refreshing?:{account:Account;promise:Promise<Account>};
  private pendingRenewal?:{account:Account;updated:Account};
  constructor(private store=new Store()){}
  async init(){
    const saved=await this.store.readSetting<EncryptedSettings>(settingsId);
    if(!saved)return;
    try {
      const {iv,tag,data}=saved;
      const decipher=createDecipheriv("aes-256-gcm",key(),Buffer.from(iv,"hex"));
      decipher.setAuthTag(Buffer.from(tag,"hex"));
      const {youtube}=JSON.parse(Buffer.concat([decipher.update(Buffer.from(data,"hex")),decipher.final()]).toString());
      this.values={youtube};
    }catch{this.locked=true;}
  }
  private async save(patch:Partial<Secrets>,expectedYoutube?:Account){
    if(this.locked)throw new Error("Restore the integration encryption key and restart the studio.");
    this.write=this.write.catch(()=>{}).then(async()=>{
      if(expectedYoutube&&this.values.youtube!==expectedYoutube)throw new Error("The YouTube connection changed. Try again.");
      const snapshot={...this.values,...patch};
      const iv=randomBytes(12);
      const encrypted=createCipheriv("aes-256-gcm",key(),iv);
      const data=Buffer.concat([encrypted.update(JSON.stringify(snapshot)),encrypted.final()]);
      const payload={iv:iv.toString("hex"),tag:encrypted.getAuthTag().toString("hex"),data:data.toString("hex")};
      await this.store.writeSetting(settingsId,payload);
      this.values=snapshot;
      if(!expectedYoutube&&Object.hasOwn(patch,"youtube"))this.pendingRenewal=undefined;
    });
    await this.write;
  }
  public(){
    const strip=(a:Account)=>({id:a.id,name:a.name,picture:a.picture,expires:a.expires,
      expired:a.expires!==undefined&&a.expires<=Date.now(),permissions:a.permissions});
    const youtube=this.values.youtube;
    const now=Date.now();
    return {locked:this.locked,youtube:youtube&&{
      ...strip(youtube),
      authorization:youtube.reconnectRequired?"reconnect_required" as const:"authorized" as const,
      accessTokenState:this.refreshing?.account===youtube?"refreshing" as const:
        youtube.expires===undefined?"unknown" as const:youtube.expires<=now?"expired" as const:
          youtube.expires<=now+refreshWindow?"expiring" as const:"valid" as const,
    },
      dryDefault:process.env.STUDIO_LIVE_PUBLISH!=="1",
      youtubeConfigured:process.env.YT_CLIENT_ID||process.env.YT_CLIENT_SECRET?youtubeEnvConfigured():!!process.env.STUDIO_GOOGLE_CLIENT_ID};
  }
  async disconnect(platform:Platform){await this.save({[platform]:undefined});}
  destination(platform:Platform,dry=false) {
    const account=this.values[platform];
    if(!account&&!dry)throw new Error(`Connect ${platform} before publishing.`);
    return account??{id:`dry-${platform}`,name:`Dry-run ${platform}`,token:""};
  }
  googleConfig(){
    const useYouTubeEnv=Boolean(process.env.YT_CLIENT_ID||process.env.YT_CLIENT_SECRET);
    const id=(useYouTubeEnv?process.env.YT_CLIENT_ID:process.env.STUDIO_GOOGLE_CLIENT_ID)?.trim();
    const secret=(useYouTubeEnv?process.env.YT_CLIENT_SECRET:process.env.STUDIO_GOOGLE_CLIENT_SECRET)?.trim();
    if(!id||useYouTubeEnv&&!secret)throw new Error("Configure YT_CLIENT_ID and YT_CLIENT_SECRET in .env.");
    return {id,secret:secret??"",
      redirect:process.env.STUDIO_GOOGLE_REDIRECT??`http://localhost:${process.env.PORT??4173}/api/integrations/youtube/callback`};
  }
  authorize(){
    if(this.locked)throw new Error("Restore the integration encryption key and restart the studio.");
    key();
    const cfg=this.googleConfig();
    const now=Date.now();
    for(const [state,value] of this.oauth)if(value.expires<now)this.oauth.delete(state);
    const state=randomBytes(32).toString("base64url"),verifier=randomBytes(48).toString("base64url");
    this.oauth.set(state,{verifier,expires:now+600000});
    const params=form({client_id:cfg.id,redirect_uri:cfg.redirect,response_type:"code",access_type:"offline",prompt:"consent",
      scope:"https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly",
      code_challenge:createHash("sha256").update(verifier).digest("base64url"),code_challenge_method:"S256",state});
    return {url:`https://accounts.google.com/o/oauth2/v2/auth?${params}`,state};
  }
  private async googleToken(values:Record<string,string>){
    const cfg=this.googleConfig();
    const response=await request("https://oauth2.googleapis.com/token",{
      method:"POST",body:form({client_id:cfg.id,...(cfg.secret?{client_secret:cfg.secret}:{}),...values}),
    });
    const data:unknown=await response.json().catch(()=>undefined);
    if(!response.ok){
      const code=z.object({error:z.string()}).safeParse(data).data?.error;
      const transient=response.status===429||response.status>=500||code==="temporarily_unavailable"||code==="server_error";
      const message=code==="invalid_client"||code==="unauthorized_client"
        ?"Google rejected the YouTube OAuth client. Check the client ID and secret in .env."
        :transient?"Google could not complete YouTube authorization right now. Retry in a moment."
        :"Google rejected the YouTube token request.";
      throw new RemoteError(message,transient,response.status,code);
    }
    const result=googleTokenSchema.safeParse(data);
    if(!result.success)throw new RemoteError("Google returned an invalid YouTube token response. Retry in a moment.",true);
    return result.data;
  }
  async finishGoogle(state:string,code:string){
    const challenge=this.oauth.get(state);
    this.oauth.delete(state);
    if(!challenge||challenge.expires<Date.now())throw new Error("OAuth request expired or is invalid.");
    const result=await this.googleToken({grant_type:"authorization_code",code,redirect_uri:this.googleConfig().redirect,code_verifier:challenge.verifier});
    const token=result.access_token;
    const expires=Date.now()+result.expires_in*1000;
    const channel=await this.channel(await request(channelUrl,{headers:auth(token)}));
    const refresh=z.string().min(1).parse(result.refresh_token||(channel.id===this.values.youtube?.id?this.values.youtube?.refresh:undefined));
    await this.save({youtube:{...channel,token,refresh,expires}});
  }
  private async channel(response:Response) {
    const result=await apiJSON(response);
    if(result.items?.length!==1)throw new Error("Authorize exactly one YouTube channel using Google’s channel picker.");
    const channel=result.items[0];
    return {id:z.string().regex(/^UC[\w-]+$/).parse(channel.id),name:z.string().min(1).parse(channel.snippet.title),picture:channel.snippet.thumbnails?.default?.url};
  }
  private reconnectError(){
    return new RemoteError("YouTube authorization could not be renewed. Reconnect your channel in Integrations.",false,401);
  }
  private async requireReconnect(account:Account):Promise<never>{
    await this.save({youtube:{...account,reconnectRequired:true}},account);
    throw this.reconnectError();
  }
  private async refreshYouTube(account:Account){
    if(!account.refresh)return this.requireReconnect(account);
    let pending=this.pendingRenewal;
    if(pending?.account!==account){
      let tokens;
      try{
        tokens=await this.googleToken({grant_type:"refresh_token",refresh_token:account.refresh});
      }catch(error){
        if(error instanceof RemoteError&&error.code==="invalid_grant")return this.requireReconnect(account);
        throw error;
      }
      const now=Date.now();
      const updated={...account,token:tokens.access_token,refresh:tokens.refresh_token||account.refresh,
        expires:now+tokens.expires_in*1000,refreshedAt:now};
      pending={account,updated};
      this.pendingRenewal=pending;
    }
    try{
      await this.save({youtube:pending.updated},account);
    }catch(error){
      // Keep a rotated refresh token available while MongoDB is temporarily unavailable.
      if(this.values.youtube===account)throw new RemoteError("Could not save renewed YouTube credentials. Retry in a moment.",true);
      if(this.pendingRenewal===pending)this.pendingRenewal=undefined;
      throw error;
    }
    if(this.pendingRenewal===pending)this.pendingRenewal=undefined;
    return pending.updated;
  }
  private async youtubeAccount(accountId?:string,rejectedToken?:string){
    const account=this.destination("youtube");
    if(accountId&&account.id!==accountId)throw new Error("The YouTube channel changed. Review the connected channel.");
    if(account.reconnectRequired)throw this.reconnectError();
    if(this.refreshing?.account===account)return this.refreshing.promise;
    if(this.pendingRenewal?.account!==account&&account.token!==rejectedToken&&account.expires&&account.expires>Date.now()+refreshWindow)
      return account;
    const pending={account,promise:this.refreshYouTube(account)};
    this.refreshing=pending;
    try{return await pending.promise;}
    finally{if(this.refreshing===pending)this.refreshing=undefined;}
  }
  async current(platform:Platform):Promise<Account>{
    return this.youtubeAccount();
  }
  async youtubeRequest(accountId:string,url:string,init:RequestInit={},timeout?:number){
    const target=new URL(url);
    if(target.username||target.password||!["https://youtube.googleapis.com","https://www.googleapis.com","https://upload.youtube.com"].includes(target.origin))
      throw new Error("Invalid YouTube API endpoint.");
    const send=(token:string)=>{
      const headers=new Headers(init.headers);
      headers.set("Authorization",`Bearer ${token}`);
      return request(url,{...init,headers,redirect:"manual"},timeout);
    };
    const current=await this.youtubeAccount(accountId);
    const response=await send(current.token);
    if(!await needsYouTubeRenewal(response))return response;
    await response.body?.cancel().catch(()=>{});
    const renewed=await this.youtubeAccount(accountId,current.token);
    const retried=await send(renewed.token);
    if(!await needsYouTubeRenewal(retried))return retried;
    await retried.body?.cancel().catch(()=>{});
    return this.requireReconnect(renewed);
  }
  async test(platform:Platform){
    const a=this.destination(platform);
    if((await this.channel(await this.youtubeRequest(a.id,channelUrl))).id!==a.id)throw new Error("YouTube channel mismatch.");
    return {id:a.id,name:a.name,platform};
  }
}

async function needsYouTubeRenewal(response:Response){
  if(response.status===401)return true;
  if(response.status!==403)return false;
  if(response.headers.get("www-authenticate")?.includes("insufficient_scope"))return true;
  const data=await response.clone().json().catch(()=>undefined);
  return Array.isArray(data?.error?.errors)&&data.error.errors.some((item:{reason?:string})=>item?.reason==="insufficientPermissions");
}

export function sealCheckpoint(value:string) {
  const iv=randomBytes(12),cipher=createCipheriv("aes-256-gcm",key(),iv);
  const data=Buffer.concat([cipher.update(value),cipher.final()]);
  return Buffer.concat([iv,cipher.getAuthTag(),data]).toString("base64url");
}
export function openCheckpoint(value:string){
  const data=Buffer.from(value,"base64url");
  const decipher=createDecipheriv("aes-256-gcm",key(),data.subarray(0,12));
  decipher.setAuthTag(data.subarray(12,28));
  return Buffer.concat([decipher.update(data.subarray(28)),decipher.final()]).toString();
}
