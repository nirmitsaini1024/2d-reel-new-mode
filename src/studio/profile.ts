export const activeProfile="main";
export const projectKey="framecraft-main-project";

export function profileUrl(path:string){
  const [url,fragment]=path.split("#");
  return url+(url.includes("?")?"&":"?")+"profile=main"+(fragment?"#"+fragment:"");
}
