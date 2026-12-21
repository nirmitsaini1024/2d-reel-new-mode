import {z} from "zod";

export const containers=["videos","scenes","assets","previews","audio","projects"] as const;
export const blobSchema=z.object({container:z.enum(containers),path:z.string().min(1),size:z.number().int().nonnegative(),
  sha256:z.string().regex(/^[a-f0-9]{64}$/)});
export type BlobRef=z.infer<typeof blobSchema>;
