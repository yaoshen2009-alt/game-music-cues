"use strict";

// Independent output meter: octave-width time-domain band filters rather than the planner's FFT grid.
const probeHz = [315,500,800,1250,2000,3150,5000];
const variants = ["original","fixed","adaptive"];
const round = x => Math.round(x*100)/100;

function probe(center,rate) {
  const angle = 2*Math.PI*center/rate, alpha = Math.sin(angle)/(2*1.4);
  const b = alpha/(1+alpha), a1 = -2*Math.cos(angle)/(1+alpha), a2 = (1-alpha)/(1+alpha);
  let z1=0,z2=0;
  return x => {
    const y=b*x+z1;
    z1=z2-a1*y;
    z2=-b*x-a2*y;
    return y;
  };
}
function measure(music,voice,rate) {
  const lanes=[voice,...variants.map(k=>music[k])];
  const frequencies=probeHz.filter(f=>f<rate*.44);
  const state=lanes.map(channels=>channels.map(()=>frequencies.map(f=>probe(f,rate))));
  const count=voice[0].length, block=Math.round(.08*rate);
  const windows=[];
  for(let start=0;start<count;start+=block) {
    const end=Math.min(count,start+block);
    const bands=lanes.map(()=>new Float64Array(frequencies.length));
    const full=lanes.map(()=>0);
    for(let s=0;s<lanes.length;s++) for(let c=0;c<lanes[s].length;c++) {
      const input=lanes[s][c], filters=state[s][c], energy=bands[s];
      for(let i=start;i<end;i++) {
        const x=input[i];
        full[s]+=x*x;
        for(let k=0;k<filters.length;k++){const y=filters[k](x); energy[k]+=y*y;}
      }
    }
    windows.push({bands,full,msVoice:full[0]/((end-start)*voice.length),duration:(end-start)/rate});
  }
  const ordered=windows.map(w=>w.msVoice).sort((a,b)=>b-a);
  const activeFloor=Math.max(1e-6,ordered[Math.floor((ordered.length-1)*.05)]*.001);
  const energy=[0,0,0], interference=[0,0,0];
  let speech=0,seconds=0;
  for(const w of windows) {
    if(w.msVoice<activeFloor)continue;
    seconds+=w.duration;
    const strongest=Math.max(...w.bands[0]);
    for(let v=0;v<variants.length;v++)energy[v]+=w.full[v+1];
    for(let k=0;k<frequencies.length;k++) {
      if(w.bands[0][k]<Math.max(1e-12,strongest*.16))continue;
      speech+=w.bands[0][k];
      for(let v=0;v<variants.length;v++)interference[v]+=w.bands[v+1][k];
    }
  }
  const result={evaluationSec:round(seconds),windowMs:80,frequenciesHz:frequencies};
  variants.forEach((v,i)=>{
    result[v]={musicEnergyPct:seconds>0&&energy[0]>1e-10?round(100*energy[i]/energy[0]):null,
      voiceBandMarginDb:speech>1e-9&&interference[i]>1e-9?round(10*Math.log10(speech/interference[i])):null};
  });
  return result;
}

module.exports={measure};
