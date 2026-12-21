import {z} from "zod";
import type {Provider,tokenUsageSchema} from "../schemas/project";
import type {GenerateOptions} from "./codex";
import type {Store} from "./store";

type Tokens=z.infer<typeof tokenUsageSchema>;
const eventSchema=z.object({type:z.string(),usage:z.unknown().optional()});
const count=z.number().int().nonnegative();
const usageSchema=z.object({
  input_tokens:count,output_tokens:count,cached_input_tokens:count.nullish(),
});

function reportedTokens(value:unknown):Tokens|undefined {
  const result=usageSchema.safeParse(value);
  if(!result.success)return;
  const counts=result.data;
  return {input:counts.input_tokens,output:counts.output_tokens,cachedInput:counts.cached_input_tokens??0,cacheWrite:0};
}

export async function trackGeneration<T>(store:Store,id:string,provider:Provider,
  generate:(observer:Pick<GenerateOptions<T>,"onEvent">)=>Promise<T>):Promise<T> {
  let tokens:Tokens|undefined;
  try {
    return await generate({
      onEvent:value=>{
        const event=eventSchema.safeParse(value);
        if(!event.success)return;
        const {type,usage}=event.data;
        if(type==="turn.completed")tokens=reportedTokens(usage)??tokens;
      },
    });
  } finally {
    if(tokens){
      const project=store.get(id);
      const previous=project.videoGenerationUsage?.[provider];
      const total=previous?{
        input:previous.input+tokens.input,output:previous.output+tokens.output,
        cachedInput:previous.cachedInput+tokens.cachedInput,cacheWrite:previous.cacheWrite+tokens.cacheWrite,
      }:tokens;
      await store.save({...project,videoGenerationUsage:{...project.videoGenerationUsage,[provider]:total}});
    }
  }
}
