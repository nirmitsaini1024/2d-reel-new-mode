import ts from "typescript";
import {hasForegroundArtwork} from "../schemas/illustration";
import {designSchema,type Design} from "../schemas/project";

export function compileSceneSource(input:unknown) {
  const design=designSchema.parse(input);
  // The only emitted program is a studio-owned React wrapper around a validated literal.
  const source=`import React from "react";
import { SceneVisual } from "../../../src/remotion/composition";
import type { Design, Scene } from "../../../src/schemas/project";
export const design = ${JSON.stringify(design,null,2)} satisfies Design;
export default function GeneratedScene(props: {scene: Scene; frame: number}) {
  return <SceneVisual {...props} design={design} />;
}
`;
  const result=ts.transpileModule(source,{fileName:"scene.tsx",reportDiagnostics:true,compilerOptions:{
    jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,isolatedModules:true,
  }});
  const diagnostics=result.diagnostics?.filter(d=>d.category===ts.DiagnosticCategory.Error);
  if(diagnostics?.length) throw new Error(ts.formatDiagnosticsWithColorAndContext(diagnostics,{
    getCurrentDirectory:()=>process.cwd(),getCanonicalFileName:name=>name,getNewLine:()=>"\n",
  }));
  return {source,design};
}

export function validateDesign(design:Design, renderer:string, background?:string) {
  if(renderer!=="2d" && !design.meshes.length) throw new Error("The spatial renderer requires visible geometry.");
  if(!hasForegroundArtwork(design,background)) throw new Error(
    "The illustration needs visible foreground geometry. Draw the storyboard subject with non-zero dimensions inside the frame. A full-screen rectangle, empty paths, and text alone do not count.",
  );
  return design;
}
