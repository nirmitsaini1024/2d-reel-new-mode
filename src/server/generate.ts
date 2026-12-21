import type {Provider} from "../schemas/project";
import {codex,type GenerateOptions} from "./codex";

export function generateContent<T>({provider,...options}:GenerateOptions<T>&{provider:Provider}):Promise<T> {
  return codex(options);
}
