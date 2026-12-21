import {build} from "esbuild";
import {writeFile} from "node:fs/promises";

// Embed the worker as inert text for both Vite and Remotion's webpack bundle.
const result=await build({entryPoints:["src/motion/worker.ts"],write:false,bundle:true,minify:true,format:"iife"});
await writeFile("src/motion/worker-source.ts","export default "+JSON.stringify(result.outputFiles[0].text)+";\n");
