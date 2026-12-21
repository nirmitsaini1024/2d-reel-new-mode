import {mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {prepareSkills,type Stage} from "./skills";
import {runCli,untrustedFields} from "./cli";
import {z} from "zod";

const cli = () => process.env.STUDIO_CODEX_BIN || "codex";
const effortOptions = ["minimal","low","medium","high","xhigh"];
type Event = {type?:string; message?:string; error?:{message?:string}; item?:{type?:string;status?:string;query?:string;action?:{query?:string};text?:string}};

export function parseEvent(line:string): Event | undefined {
  try {
    const data = JSON.parse(line);
    return data && typeof data === "object" && typeof data.type === "string" ? data : undefined;
  } catch { return undefined; }
}

function command(args:string[], signal:AbortSignal, cwd:string, input?:string, log?: (event:Event)=>void) {
  return runCli(cli(),args,{signal,cwd,input,env:{CODEX_HOME:process.env.CODEX_HOME},
    onLine:line=>{const event=parseEvent(line);if(event) log?.(event);}});
}

async function inspect() {
  const details = await Promise.all([
    command(["--version"],AbortSignal.timeout(8000),process.cwd()),
    command(["login","status"],AbortSignal.timeout(8000),process.cwd()),
    command(["exec","--help"],AbortSignal.timeout(8000),process.cwd()),
    command(["--help"],AbortSignal.timeout(8000),process.cwd()),
    command(["features","list"],AbortSignal.timeout(8000),process.cwd()),
  ]);
  const [version, login, execHelp, general, features] = details;
  return {available:version.code===0,version:version.stdout.trim(),authenticated:login.code===0,
    login:(login.stdout || login.stderr).split("\n").find(line=>/logged in|authenticated/i.test(line))??"",
    research:general.stdout.includes("--search"),
    supported:["--json","--output-schema","--output-last-message","--sandbox","--skip-git-repo-check","--ignore-user-config","--ephemeral"].every(flag=>execHelp.stdout.includes(flag)) &&
      general.stdout.includes("--ask-for-approval") && /\bshell_tool\b/.test(features.stdout),
    model:process.env.STUDIO_CODEX_MODEL??"",effort:process.env.STUDIO_CODEX_EFFORT??""};
}

export async function codexStatus() {
  try { return await inspect(); }
  catch { return {available:false,version:"",authenticated:false,login:"",research:false,supported:false,model:"",effort:""}; }
}

export function structuredSchema(schema:z.ZodType) {
  const walk=(value:unknown):unknown=>{
    if(Array.isArray(value)) return value.map(walk);
    if(!value||typeof value!=="object") return value;
    const result=Object.fromEntries(Object.entries(value).filter(([key,entry])=>
      key!=="$schema"&&key!=="default"&&!(key==="format"&&entry==="uri")).map(([key,entry])=>[key,walk(entry)]));
    if(Array.isArray(result.items)) {
      const tuple=result.items;
      result.items=tuple[0]??{};
      result.minItems=tuple.length;
      result.maxItems=tuple.length;
      delete result.additionalItems;
    }
    return result;
  };
  return walk(z.toJSONSchema(schema,{io:"output",target:"draft-07"}));
}

export type GenerateOptions<T>={schema:z.ZodType<T>;skill:Stage;prompt:string;humor?:number;repair?:boolean;signal:AbortSignal; research?:boolean; log:(line:string)=>void;onEvent?:(event:unknown)=>void};
export async function codex<T>(options:GenerateOptions<T>):Promise<T> {
  const {schema,prompt,signal,log}=options;
  signal.throwIfAborted();
  const status=await codexStatus();
  if (!status.available) throw new Error("Codex CLI is missing. Install Codex or set STUDIO_CODEX_BIN.");
  if (!status.authenticated) throw new Error("Sign in using codex login on the studio host.");
  if (!status.supported) throw new Error("This Codex CLI build lacks the structured, isolated exec capabilities the studio requires.");
  if (options.research&&!status.research) throw new Error("Live Codex web research is unavailable on this CLI build.");
  if (status.effort&&!effortOptions.includes(status.effort)) throw new Error("Invalid STUDIO_CODEX_EFFORT.");
  const cwd=await mkdtemp(join(tmpdir(),"framecraft-codex-"));
  try {
    const schemaFile=join(cwd,"schema.json");
    const responseFile=join(cwd,"response.json");
    await writeFile(schemaFile,JSON.stringify(structuredSchema(schema)));
    const skills=await prepareSkills(cwd,options.skill,options.humor,options.repair);
    log(`Codex skills: ${skills}`);
    const args=["-a","never",...(options.research?["--search"]:["-c",'web_search="disabled"']),"exec","--ignore-user-config","--ephemeral","--disable","shell_tool",
      "--sandbox","read-only","--skip-git-repo-check","--json","--output-schema",schemaFile,"--output-last-message",responseFile];
    if(status.model) args.push("--model",status.model);
    if(status.effort) args.push("-c",`model_reasoning_effort="${status.effort}"`);
    args.push("-");
    let searches=0;
    let providerError="";
    const timeout=Number(process.env.STUDIO_CODEX_TIMEOUT_MS??240000);
    const result=await command(args,AbortSignal.any([signal,AbortSignal.timeout(timeout)]),cwd,
      `Use these skills for this task: ${skills}\n\n${untrustedFields}\n\n${prompt.replaceAll("$","\\u0024")}`,
      event=>{
        options.onEvent?.(event);
        if(event.type==="turn.started") log("Codex started a generation turn.");
        if(event.item?.type==="web_search" && event.type==="item.completed") {
          searches++;
          log(`Searched: ${event.item.query??event.item.action?.query??"web"}`);
        }
        if(event.type==="error"||event.type==="turn.failed") {
          providerError=(event.error?.message??event.message??"Codex reported an error.").slice(0,700);
          log(providerError);
        }
        if(event.type==="turn.completed") log("Codex finished its response.");
      });
    if(result.code!==0) throw new Error(providerError||result.stderr.split("\n").filter(line=>line&&!line.startsWith("WARNING:")).slice(-3).join(" ").slice(0,700)||"Codex exited before producing output.");
    if(options.research&&searches===0) throw new Error("Codex returned no live web-search evidence. Research was withheld.");
    const outcome=schema.safeParse(JSON.parse(await readFile(responseFile,"utf8")));
    if(!outcome.success) throw new Error(outcome.error.issues.map(issue=>`${issue.path.join(".")}: ${issue.message}`).join("; "));
    return outcome.data;
  } finally { await rm(cwd,{recursive:true,force:true}); }
}
