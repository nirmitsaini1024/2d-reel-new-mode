import {writeFile} from "node:fs/promises";
import {join} from "node:path";
import type {Provider} from "../schemas/project";
import {runCli} from "./cli";
import {codexStatus,parseEvent} from "./codex";
export type BuildAgentOptions={provider:Provider;cwd:string;prompt:string;signal:AbortSignal;log:(line:string)=>void;blenderRoot:string};

const timeout=()=>Number(process.env.STUDIO_BLENDER_BUILD_TIMEOUT_MS??90*60*1000);
const clip=(text:string,length=160)=>text.replace(/\s+/g," ").trim().slice(0,length);

export function runBuildAgent(options:BuildAgentOptions){
  return codexBuild(options);
}

type CodexItem={type?:string;command?:string;text?:string;exit_code?:number;status?:string;changes?:{path?:string}[]};
async function codexBuild({cwd,prompt,signal,log}:BuildAgentOptions){
  const status=await codexStatus();
  if(!status.available)throw new Error("Codex CLI is missing. Install Codex or set STUDIO_CODEX_BIN.");
  if(!status.authenticated)throw new Error("Sign in using codex login on the studio host.");
  const args=["-a","never","-c",'web_search="disabled"',"exec","--ignore-user-config","--ephemeral","--skip-git-repo-check","--json",
    "--sandbox","workspace-write"];
  if(status.model)args.push("--model",status.model);
  if(status.effort)args.push("-c",`model_reasoning_effort="${status.effort}"`);
  args.push("-");
  let failure="";
  const result=await runCli(process.env.STUDIO_CODEX_BIN||"codex",args,{signal:AbortSignal.any([signal,AbortSignal.timeout(timeout())]),cwd,
    env:{CODEX_HOME:process.env.CODEX_HOME},input:prompt,onLine:line=>{
      const event=parseEvent(line) as (ReturnType<typeof parseEvent>&{item?:CodexItem})|undefined;
      if(!event)return;
      const item=event.item;
      if(event.type==="turn.started")log("Codex started the Blender build.");
      if(event.type==="item.completed"&&item?.type==="command_execution"&&item.command)
        log(`$ ${clip(item.command)}${item.exit_code?` (exit ${item.exit_code})`:""}`);
      if(event.type==="item.completed"&&item?.type==="file_change")
        for(const change of item.changes??[])if(change.path)log(`Wrote ${clip(change.path.replace(cwd+"/",""),120)}`);
      if(event.type==="item.completed"&&item?.type==="agent_message"&&item.text)log(clip(item.text,300));
      if(event.type==="error"||event.type==="turn.failed"){
        failure=clip(event.error?.message??event.message??"Codex reported an error.",700);
        log(failure);
      }
    }});
  if(result.code!==0)throw new Error(failure||result.stderr.split("\n").filter(line=>line&&!line.startsWith("WARNING:")).slice(-3).join(" ").slice(0,700)||"Codex stopped before finishing the Blender build.");
}

