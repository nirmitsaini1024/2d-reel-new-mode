import type {Scene} from "../schemas/project";
import {clamp, ease, SvgLabel} from "./motion";

const plate = "#edf4ef";
const lime = "#dfff75";
const violet = "#a095ff";
const blue = "#3d4fb6";
const dark = "#152139";

function Train({x,y,scale=1,opened=0}:{x:number;y:number;scale?:number;opened?:number}) {
  return <g transform={`translate(${x} ${y}) scale(${scale})`}>
    {[60,182,444,541].map(v => <g key={v}><circle cx={v} cy={156} r={29} fill={dark}/><circle cx={v} cy={156} r={13} fill="#7391a8"/></g>)}
    <path d="M0 66Q0 12 55 12H531Q572 12 599 48L635 96V143Q635 163 607 163H30Q0 163 0 135Z" fill={plate} stroke={dark} strokeWidth="8"/>
    <path d="M2 125H632V148Q632 162 606 162H30Q2 162 2 143Z" fill={blue}/>
    <path d="M2 126H633" stroke={lime} strokeWidth="10"/>
    <path d="M537 32Q565 32 589 62L613 91H543Z" fill={dark}/>
    {[35,114,268,347,495].map(v=><rect key={v} x={v} y={45} width={v===495?36:63} height={47} rx={9} fill={dark}/>)}
    {[192,419].map(v=><g key={v}>
      <rect x={v} y={36} width={63} height={105} rx={8} fill={dark}/>
      <rect x={v+4-opened*17} y={39} width={27} height={98} rx={3} fill="#9bacc4"/>
      <rect x={v+33+opened*17} y={39} width={26} height={98} rx={3} fill="#9bacc4"/>
      <path d={`M${v+10-opened*17} 52v41m${36+opened*31} -41v41`} stroke={dark} strokeWidth={7} strokeLinecap="round"/>
    </g>)}
    <circle cx={614} cy={112} r={7} fill={lime}/>
  </g>;
}

function Track({y=884,shift=0}:{y?:number;shift?:number}) {
  return <g transform={`translate(0 ${y})`}>
    {Array.from({length:25},(_,i)=><path key={i} d={`M${i*57-90+shift%57} -5l-19 79`} stroke="#354768" strokeWidth="19" strokeLinecap="round"/>)}
    <path d="M0 6H1080M0 59H1080" stroke="#8192ae" strokeWidth="8"/>
  </g>;
}

const copy = {
  arrival:["HOW IT WORKS","Metro ka","perfect stop","AUTOMATIC TRAIN OPERATION"],
  position:["01 / POSITION","Train kahan","tak pahunchi?","ODOMETRY + FIXED BEACONS"],
  braking:["02 / BRAKING","Speed dheere","dheere ghatti hai","SPEED VS. DISTANCE"],
  alignment:["03 / ALIGNMENT","Doors kaise","line up hote hain?","PLATFORM SCREEN DOORS"],
  recap:["QUICK RECAP","Precise stop,","teen steps","MEASURE · BRAKE · ALIGN"],
};

export function MetroArt({kind,progress,withThree=false}:{kind: NonNullable<Scene["demo"]>;progress:number;withThree?:boolean}) {
  const [tag,first,second,foot] = copy[kind];
  const m = ease(progress / .84);
  const movingX = -485 + 686*m;
  const p = ease((progress-.58)/.42);
  const graph = "M182 734 C340 736 381 782 480 819 S720 914 868 933";
  return <svg viewBox="0 0 1080 1920" width="100%" height="100%" aria-hidden="true">
    <defs>
      <pattern id="grid-metro" width="66" height="66" patternUnits="userSpaceOnUse"><path d="M0 66V0h66" stroke="#899dc6" strokeOpacity=".17" fill="none"/></pattern>
      <pattern id="edge-metro" width="18" height="14" patternUnits="userSpaceOnUse"><path d="M-6 14L8 0m3 14L25 0" stroke="#162541" strokeWidth="4"/></pattern>
    </defs>
    <rect x="60" y="567" width="960" height="738" rx="40" fill="url(#grid-metro)"/>
    <path d="M76 569h928m-928 734h928" stroke="#7283a8" strokeOpacity=".32" strokeWidth="2"/>
    <circle cx={94} cy={212} r={11} fill={lime}/>
    <text x="124" y="224" fill={lime} fontSize="29" letterSpacing="7" fontFamily="Arial" fontWeight="700">{tag}</text>
    <text x="79" y="378" fill={plate} fontSize={kind==="alignment"?106:117} fontWeight="900" letterSpacing="-6" fontFamily="Arial">{first}</text>
    <text x="79" y="510" fill={kind==="braking"?violet:lime} fontSize={kind==="alignment"?96:kind==="braking"?96:112} fontWeight="900" letterSpacing="-6" fontFamily="Arial">{second}</text>
    {kind==="arrival" && <>
      <path d="M0 1054h1080v157H0z" fill="#263657"/><path d="M0 1065h1080" stroke={lime} strokeWidth="12"/>
      <Track y={975}/>
      <path d="M833 675v364" stroke={lime} strokeWidth="4" strokeDasharray="12 12"/>
      <circle cx="833" cy="691" r="33" fill={dark} stroke={lime} strokeWidth="4"/><path d="M816 691h34m-17-17v34" stroke={lime} strokeWidth="4"/>
      <SvgLabel x={622} y={644} label="STOP POINT" color={lime}/>
      <Train x={movingX} y={817}/>
      <path d="M128 1148h109m-27-24 29 24-29 24" fill="none" stroke={violet} strokeWidth="8" strokeLinecap="round"/>
      <text x="267" y="1158" fill={plate} fontFamily="Arial" fontWeight="700" fontSize="33" letterSpacing="4">PLATFORM</text>
    </>}
    {kind==="position" && <>
      <Track y={946} shift={-m*100}/>
      <Train x={movingX*.76+53} y={793} scale={.94}/>
      {[243,530,808].map((x,i)=><g key={x}>
        <circle cx={x} cy={1000} r={35+(i===1?Math.sin(progress*20)*12:0)} fill="none" stroke={i===1?lime:violet} strokeWidth={4}/>
        <rect x={x-16} y={984} width={32} height={32} rx={5} fill={i===1?lime:violet}/>
      </g>)}
      <path d="M530 1028v104h128" stroke={lime} strokeWidth="4" fill="none" strokeDasharray="10 9"/>
      <SvgLabel x={670} y={1141} label="FIXED BEACON" color={lime}/>
      <SvgLabel x={137} y={713} label={`ODOMETER  +${Math.round(m*340)} m`} color={violet}/>
    </>}
    {kind==="braking" && <>
      <path d="M160 691v273h745" stroke="#7786a8" strokeWidth="4" fill="none"/>
      <path d={graph} stroke="#5b5480" strokeWidth="11" strokeLinecap="round" fill="none"/>
      <path d={graph} stroke={violet} strokeWidth="11" strokeLinecap="round" fill="none" pathLength="1" strokeDasharray="1" strokeDashoffset={1-m}/>
      <SvgLabel x={192} y={687} label="SPEED" color={violet}/>
      <SvgLabel x={690} y={1010} label="DISTANCE →" color={violet}/>
      <path d="M0 1194h1080" stroke="#7687ab" strokeWidth="8"/>
      <Train x={movingX*.68+465} y={1089} scale={.63}/>
      <path d="M1002 1059v143" stroke={lime} strokeWidth="4" strokeDasharray="11 9"/>
    </>}
    {kind==="alignment" && <>
      {!withThree && <><Track y={936}/><Train x={movingX} y={777} opened={p}/><path d="M110 1069h860v106H110z" fill="#536789"/><path d="M110 1069h860" stroke={lime} strokeWidth="10"/>{[409,636].map(x=><g key={x}><path d={`M${x} 930v175`} stroke={lime} strokeWidth="4" strokeDasharray="11 8"/><rect x={x-33} y={1030} width={66} height={79} rx={7} stroke={lime} strokeWidth={5} fill={dark} fillOpacity=".45"/></g>)}</>}
      <SvgLabel x={92} y={1234} label={p>.25?"DOORS ALIGNED":"APPROACHING PLATFORM"} color={lime}/>
    </>}
    {kind==="recap" && [0,1,2].map(i => {
      const a = ease((progress-i*.22)/.3); const y=686+i*197;
      return <g key={i} opacity={a} transform={`translate(${(1-a)*48} 0)`}>
        <path d={`M116 ${y+138}H945`} stroke="#556584" strokeWidth="3"/>
        <circle cx={188} cy={y+66} r={56} fill={i===1?violet:lime}/>
        <text x="188" y={y+84} fontSize="51" textAnchor="middle" fontFamily="Arial" fontWeight="800" fill={dark}>{i+1}</text>
        <text x="290" y={y+85} fontSize="63" fontFamily="Arial" fontWeight="800" fill={plate}>{["Position check","Brake adjust","Target par stop"][i]}</text>
      </g>;
    })}
    <rect x={80} y={1350} width={39} height={6} rx={3} fill={lime}/>
    <text x="139" y="1366" fill="#a9b8d1" fontSize="26" fontWeight="700" fontFamily="Arial" letterSpacing="4">{foot}</text>
    <path d="M80 1745h920" stroke="#8b9ebf" strokeOpacity=".35" strokeWidth="2"/>
    <path d={`M80 1745h${920*clamp(progress)}`} stroke={lime} strokeWidth="4"/>
  </svg>;
}
