import {createHash} from "node:crypto";

const embeddedUri=/^data:(?:application\/(?:octet-stream|gltf-buffer)|image\/(?:png|jpeg|webp));base64,[a-z0-9+/=]+$/i;

export function inspectModel(name:string, data:Buffer) {
  const isGlb=/\.glb$/i.test(name);
  if(!isGlb&&!/\.gltf$/i.test(name)) throw new Error("Choose a .glb or .gltf model.");
  if(!data.length||data.length>3*1024*1024) throw new Error("Models must be 3 MB or smaller.");
  let json=data.toString("utf8");
  if(isGlb){
    if(data.length<20||data.readUInt32LE(0)!==0x46546c67||data.readUInt32LE(4)!==2||
      data.readUInt32LE(8)!==data.length||data.readUInt32LE(16)!==0x4e4f534a) throw new Error("The file is not a valid glTF 2.0 GLB.");
    const end=20+data.readUInt32LE(12);
    if(end>data.length) throw new Error("The model has an incomplete JSON chunk.");
    json=data.toString("utf8",20,end);
  }
  const content=JSON.parse(json);
  if(content?.asset?.version!=="2.0"||!Array.isArray(content.scenes)||!content.scenes.length) throw new Error("The file must contain a glTF 2.0 scene.");
  if(content.extensionsRequired?.some((extension:unknown)=>typeof extension!=="string"||
    /draco|meshopt|basisu/i.test(extension))) throw new Error("Choose a model with uncompressed geometry and PNG, JPEG or WebP textures.");
  function validateUris(value:unknown) {
    if(!value||typeof value!=="object")return;
    for(const [key,item] of Object.entries(value)){
      if(key==="uri"&&(typeof item!=="string"||!embeddedUri.test(item))) throw new Error("Embed textures and buffers in the model before importing it.");
      validateUris(item);
    }
  }
  validateUris(content);
  return {
    id:`model-${createHash("sha256").update(data).digest("hex").slice(0,32)}`,
    name:name.slice(0,160),
    data:data.toString("base64"),
    mime:isGlb?"model/gltf-binary" as const:"model/gltf+json" as const,
  };
}
