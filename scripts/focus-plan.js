"use strict";
const {processScene}=require("./signal-dsp");
const {measure}=require("./focus-measure");

const profiles=["light","balanced","strong"];
function plan(original,voice,fixed,rate,settings) {
  const run=profile=>{
    const dsp=processScene({music:original,voice,rate,profile});
    const metrics=measure({original,fixed,adaptive:dsp.music},voice,rate);
    return {dsp,metrics,profile};
  };
  if(settings.targetMargin===undefined)return run(settings.profile??"balanced");
  const target=settings.targetMargin,minEnergy=settings.minMusic??0;
  const choices=[], compact=(id,m)=>({id,...m,meets:m.musicEnergyPct!==null&&m.voiceBandMarginDb!==null&&m.voiceBandMarginDb>=target&&m.musicEnergyPct>=minEnergy});
  // Compare discrete authored profiles. If the reference already meets the target, favour exact bypass.
  const preference=(a,b)=>{
    const list=[a,b];
    if(list.some(x=>x.meets))return list.filter(x=>x.meets).sort((x,y)=>y.musicEnergyPct-x.musicEnergyPct)[0];
    const preserved=list.filter(x=>x.musicEnergyPct!==null&&x.musicEnergyPct>=minEnergy);
    if(preserved.length)return preserved.sort((x,y)=>(y.voiceBandMarginDb??-Infinity)-(x.voiceBandMarginDb??-Infinity))[0];
    return list.sort((x,y)=>(y.musicEnergyPct??-Infinity)-(x.musicEnergyPct??-Infinity))[0];
  };
  let best,chosen;
  for(const profile of profiles){
    const candidate=run(profile);
    if(!best){
      best=compact("original",candidate.metrics.original);choices.push(best);
      const bypassReport={...candidate.dsp.report,profile:"original",maxCutDb:0,affectedSec:0,limitDb:0,targetMarginDb:null};
      const frames=candidate.dsp.frames.map(f=>({...f,cutDb:f.cutDb.map(()=>0)}));
      chosen={profile:"original",metrics:{...candidate.metrics,adaptive:candidate.metrics.original},
        dsp:{...candidate.dsp,music:original,report:bypassReport,frames}};
    }
    const next=compact(profile,candidate.metrics.adaptive);choices.push(next);
    if(preference(best,next)===next){best=next;chosen=candidate;}
  }
  const valid=best.voiceBandMarginDb!==null&&best.musicEnergyPct!==null;
  const fixedChoice=compact("fixed",chosen.metrics.fixed);
  chosen.selection={targetMarginDb:target,minMusicPct:minEnergy,selected:best.id,
    outcome:valid?(best.meets?"met":"best_effort"):"insufficient_evidence",
    baselineMeets:fixedChoice.voiceBandMarginDb===null||fixedChoice.musicEnergyPct===null?null:fixedChoice.meets,candidates:choices};
  return chosen;
}
module.exports={plan,profiles};
