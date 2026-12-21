import {open} from "node:fs/promises";
import {z} from "zod";
import {youtubeDescription,type YouTube,type Publication} from "../../schemas/publishing";
import {apiJSON,openCheckpoint,RemoteError,sealCheckpoint,type Account,type YouTubeRequest} from "./accounts";
export class Uncertain extends Error {}
export class Processing extends Error {}
export class YouTubeVideoMissing extends Processing {}
export class YouTubeScheduleExpired extends Error {}
type Save=(patch:Partial<Publication>)=>Promise<Publication>;
const ytId=z.string().regex(/^[\w-]{11}$/);
export function uploadSession(raw:string){
  const url=new URL(raw);
  if(url.protocol!=="https:"||url.username||url.password||url.port||
    !["youtube.googleapis.com","www.googleapis.com","upload.youtube.com"].includes(url.hostname)||
    !url.pathname.startsWith("/upload/youtube/"))throw new Error("YouTube returned an invalid upload endpoint.");
  return url.toString();
}
const chunkSize=8*1024*1024;
export function nextByte(range:string|null){
  const match=range?.match(/^bytes=0-(\d+)$/);
  return match?Number(match[1])+1:0;
}
export async function youtubeUploadStatus(checkpoint:string,size:number,send:YouTubeRequest){
  const url=uploadSession(openCheckpoint(checkpoint));
  const response=await send(url,{method:"PUT",headers:{"Content-Range":`bytes */${size}`,"Content-Length":"0"}});
  if(response.status===404||response.status===410)
    throw new Uncertain("YouTube no longer recognizes the upload session. Link the existing video from YouTube Studio.");
  if(response.status===308)return {url,offset:nextByte(response.headers.get("range"))};
  const data=await apiJSON(response);
  const id=ytId.safeParse(data.id);
  if(!id.success)throw new Processing("YouTube has not returned a video ID. Checking the existing upload again.");
  return {url,mediaId:id.data};
}
const youtubeLink=(id:string)=>`https://www.youtube.com/shorts/${id}`;

export async function publishYoutube(p:Publication,file:string,size:number,m:YouTube,send:YouTubeRequest,save:Save){
  const checkPublishTime=()=>{
    if(p.youtubePublishAt&&Date.parse(p.youtubePublishAt)<=Date.now())
      throw new YouTubeScheduleExpired("The YouTube publish time passed before the upload finished. Choose a new time.");
  };
  if(!p.mediaId){
    if(!p.checkpoint){
      checkPublishTime();
      const response=await send("https://youtube.googleapis.com/upload/youtube/v3/videos?part=snippet,status&uploadType=resumable&notifySubscribers=false",{
        method:"POST",headers:{"Content-Type":"application/json","X-Upload-Content-Length":String(size),"X-Upload-Content-Type":"video/mp4"},
        body:JSON.stringify({snippet:{title:m.title,description:youtubeDescription(m),tags:m.tags,categoryId:m.categoryId},
          status:{privacyStatus:p.youtubePublishAt?"private":m.privacy,publishAt:p.youtubePublishAt,selfDeclaredMadeForKids:m.madeForKids,
            containsSyntheticMedia:p.youtubeOptions?.containsSyntheticMedia??true}}),
      });
      if(!response.ok)await apiJSON(response);
      const location=response.headers.get("location");
      if(!location)throw new Error("YouTube did not return an upload session.");
      p=await save({checkpoint:sealCheckpoint(uploadSession(location)),state:"uploading"});
    }
    const status=await youtubeUploadStatus(p.checkpoint!,size,send);
    if(status.mediaId){
      p=await save({state:"processing",mediaId:status.mediaId,url:youtubeLink(status.mediaId),checkpoint:undefined});
    }else{
      const url=status.url;
      const handle=await open(file,"r");
      try {
        let offset=status.offset!;
        while(offset<size){
          checkPublishTime();
          const length=Math.min(size-offset,chunkSize);
          const buffer=new Uint8Array(length);
          const {bytesRead}=await handle.read(buffer,0,length,offset);
          if(bytesRead!==length)throw new Error("Export file changed during upload.");
          const r=await send(url,{method:"PUT",headers:{"Content-Type":"video/mp4","Content-Length":String(length),
            "Content-Range":`bytes ${offset}-${offset+length-1}/${size}`},body:buffer},120000);
          if(r.status===308){
            const next=nextByte(r.headers.get("range"));
            if(next<=offset)throw new RemoteError("YouTube upload made no progress.",true);
            offset=next;
          }else{
            if(r.status===404||r.status===410)throw new Uncertain("YouTube upload session expired. Check YouTube Studio before starting another upload.");
            const data=await apiJSON(r);
            const mediaId=ytId.safeParse(data.id);
            if(!mediaId.success)throw new Processing("YouTube has not returned a video ID. Checking the existing upload again.");
            p=await save({state:"processing",mediaId:mediaId.data,url:youtubeLink(mediaId.data),checkpoint:undefined});
            break;
          }
        }
      } finally {await handle.close();}
    }
  }
  if(!p.mediaId)throw new Processing("YouTube is finalizing the upload.");
  const {processing,...video}=await youtubeVideo(p.mediaId,send);
  if(processing)throw new Processing("YouTube received the upload and is processing it.");
  return video;
}

export async function youtubeVideo(mediaId:string,send:YouTubeRequest,accountId?:string){
  const data=await apiJSON(await send(`https://youtube.googleapis.com/youtube/v3/videos?part=snippet,status,processingDetails&id=${mediaId}`));
  const item=data.items?.[0];
  if(!item){
    if(accountId)throw new YouTubeVideoMissing("That video was not found on the connected YouTube channel.");
    throw new YouTubeVideoMissing("YouTube returned an upload ID, but the video is missing from the connected channel. Checking again.");
  }
  if(accountId&&item.snippet?.channelId!==accountId)
    throw new Error("That video was not found on the connected YouTube channel.");
  const processingStatus=item?.processingDetails?.processingStatus;
  if(["failed","terminated"].includes(processingStatus)||["failed","rejected","deleted"].includes(item?.status?.uploadStatus))
    throw new Error("YouTube rejected or failed to process this upload. Check YouTube Studio.");
  const visibility=z.enum(["public","private","unlisted"]).optional().parse(item?.status?.privacyStatus);
  const publishAt=item.status?.publishAt;
  return {mediaId,url:youtubeLink(mediaId),visibility,...(typeof publishAt==="string"?{publishAt}:{}),
    processing:item?.status?.uploadStatus!=="processed"&&processingStatus!=="succeeded"};
}
function youtubeVideoId(input:string){
  if(ytId.safeParse(input).success)return input;
  let url:URL;
  try{url=new URL(input);}catch{throw new Error("Enter a YouTube video link or an 11-character video ID.");}
  if(url.protocol!=="https:")throw new Error("Enter an HTTPS YouTube link.");
  const host=url.hostname;
  const [,section,segment]=url.pathname.split("/");
  const id=host==="youtu.be"?section:host==="studio.youtube.com"&&section==="video"?segment:
    ["youtube.com","www.youtube.com","m.youtube.com"].includes(host)?
      section==="shorts"?segment:url.searchParams.get("v"):undefined;
  const parsed=ytId.safeParse(id);
  if(!parsed.success)throw new Error("Enter a YouTube video link or an 11-character video ID.");
  return parsed.data;
}

export async function verifyExisting(platform:Publication["platform"],mediaId:string,account:Account,sendYouTube:YouTubeRequest) {
  return youtubeVideo(youtubeVideoId(mediaId),sendYouTube,account.id);
}
