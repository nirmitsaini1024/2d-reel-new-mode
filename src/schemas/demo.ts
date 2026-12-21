import {projectSchema, type Scene} from "./project";
import {reflow} from "./timeline";

const handbook = "https://www.mohua.gov.in/upload/uploadfiles/files/Report%205%20Signalling%20and%20Train%20Control%20Systems.pdf#page=25";
const specification = "https://www.emetro.gr/wp-content/uploads/2018/06/AM_19.06.2018_Specifications_ATC_RFP_335_18.pdf#page=78";
const doorSpec = "https://www.emetro.gr/wp-content/uploads/2018/06/AM_19.06.2018_Specifications_ATC_RFP_335_18.pdf#page=79";
const storyboard: {id: NonNullable<Scene["demo"]>; title:string; duration:number; narration:string; visual:string; animation:string; background:string; highlights:string[]}[] = [
  {id:"arrival",title:"The perfect stop",duration:7,narration:"Metro har baar platform par itni sahi jagah kaise rukti hai? Raaz hai automatic train operation, yaani A T O.",visual:"A metro approaches a marked station platform. Show the precise stopping target.",animation:"Slide the train along the rails and ease into the stop marker.",background:"#121c31",highlights:["Metro","automatic","operation"]},
  {id:"position",title:"Finding its position",duration:9,narration:"Odometer se train ko pata chalta hai ki woh kitni door chali. Kuch systems mein fixed track beacons position ko dobara check karte hain.",visual:"Plan-view track with an odometer and a pulsing fixed beacon.",animation:"Move the train past the beacon and show the position reference.",background:"#12273a",highlights:["Odometer","beacons","position"]},
  {id:"braking",title:"The braking curve",duration:9,narration:"A T O speed aur stop tak ki bachi doori check karta rehta hai. Phir brake adjust karta hai, taaki train smoothly slow ho.",visual:"A moving train and a decreasing speed curve share a progress marker.",animation:"Move the train with decreasing speed and trace the braking curve.",background:"#20203a",highlights:["speed","brake","smoothly"]},
  {id:"alignment",title:"Doors line up",duration:8,narration:"Platform screen doors waale station par train ko sahi zone mein rukna hota hai. Tabhi train aur platform doors line up hote hain.",visual:"An isometric cutaway aligns train doors with the platform door openings.",animation:"Ease the train into position. Open paired doors after it stops.",background:"#172b3b",highlights:["doors","zone","line"]},
  {id:"recap",title:"Precision in three steps",duration:5,narration:"Toh formula yaad rakho. Position check karo, braking adjust karo, aur train ko target par roko.",visual:"Summarize positioning, smooth braking, and alignment with three diagrams.",animation:"Reveal the three diagrams in sequence.",background:"#192a37",highlights:["Position","braking","target"]},
];

const phrases:Record<NonNullable<Scene["demo"]>,string[]> = {
  arrival:["Metro har baar platform par","itni sahi jagah kaise rukti hai?","Raaz hai automatic train operation,","yaani A T O."],
  position:["Odometer se train ko pata chalta hai","ki woh kitni door chali.","Kuch systems mein fixed track beacons","position ko dobara check karte hain."],
  braking:["A T O speed aur stop tak ki","bachi doori check karta rehta hai.","Phir brake adjust karta hai,","taaki train smoothly slow ho."],
  alignment:["Platform screen doors waale station par","train ko sahi zone mein rukna hota hai.","Tabhi train aur platform doors","line up hote hain."],
  recap:["Toh formula yaad rakho.","Position check karo,","braking adjust karo,","aur train ko target par roko."],
};

function captionsFor(item:typeof storyboard[number]) {
  const parts=phrases[item.id];
  const weights=parts.map(text=>2+text.split(" ").length);
  const sum=weights.reduce((total,weight)=>total+weight,0);
  let offset=0,startFrame=0;
  return parts.map((text,index)=>{
    offset+=weights[index];
    const endFrame=Math.round(item.duration*30*offset/sum);
    const caption={text,startFrame,endFrame,highlightWords:item.highlights};
    startFrame=endFrame;
    return caption;
  });
}

export function demoProject() {
  const date = new Date().toISOString();
  return projectSchema.parse({
    id:"metro",createdAt:date,updatedAt:date,
    config:{name:"Why metros stop so precisely",topic:"Why does a metro stop at exactly the correct position?",durationSeconds:38},
    research:{
      summary:"An explainer about Automatic Train Operation in equipped systems. The train estimates where it is, adjusts braking as it approaches the target, and stops within the required tolerance for its line.",
      facts:[
        {claim:"ATO-equipped trains can use onboard odometry and fixed beacons to determine distance to the station stopping point.",sourceUrls:[handbook,specification]},
        {claim:"ATO can repeatedly estimate speed and the required service braking effort while closing the distance to the docking point.",sourceUrls:[handbook]},
        {claim:"At stations equipped with platform screen doors, stopping within the specified window lets the signalling system permit the coordinated door release.",sourceUrls:[doorSpec]},
      ],
      sources:[{title:"India Ministry of Housing and Urban Affairs · Signalling and Train Control Systems, §3.11",url:handbook,note:"Describes odometry, fixed beacons, service braking and stopping."},
        {title:"Elliniko Metro · Thessaloniki signalling specification, §6.4.9",url:specification,note:"Defines a line-specific stopping tolerance and provisions for fixed equipment."},
        {title:"Elliniko Metro · Thessaloniki signalling specification, §6.4.12",url:doorSpec,note:"Describes safe release of train doors and platform screen doors."}],
      caveats:["Equipment and stopping tolerances vary by line.","Some systems retain a driver. Platform screen doors are only present at equipped stations."],
    },
    script:{title:"Why metros stop so precisely",sections:storyboard.map((item,index) => ({role:index===0?"hook":index===4?"conclusion":"explanation",text:item.narration}))},
    scriptApproved:true,scenes:reflow(storyboard.map((item):Scene => ({
      id:item.id,title:item.title,renderer:item.id === "alignment" ? "hybrid" : "2d",demo:item.id,startFrame:0,durationInFrames:item.duration*30,
      script:item.narration,visualDescription:item.visual,animation:item.animation,objects:["Metro train","Track","Platform"],
      camera:{type:"orthographic",movement:item.id === "alignment" ? "orbit" : "static"},captions:captionsFor(item),
      transition:{type:"fade",durationInFrames:8},background:item.background,assets:[],captionPosition:"bottom",captionStyle:null,approved:true,
    }))),
    designs:{},history:{},job:null,exports:[],
  });
}
