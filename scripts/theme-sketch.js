"use strict";

const crypto=require("node:crypto");
function compose(spec) {
  if(!spec || typeof spec.title!=="string" || !spec.title.trim() ||
    typeof spec.seed!=="string" || !spec.seed.trim())throw Error("原创草稿需提供 title 和 seed。");
  const {title,seed,bpm,meter,bars,root,mode,palette,density="medium"}=spec;
  if(!Number.isFinite(bpm)||bpm<50||bpm>210||![3,4].includes(meter)||!Number.isInteger(bars)||bars<1||bars>16||
    bars*meter*60/bpm>60)throw Error("草稿支持 50–210 BPM、3/4 或 4/4、1–16 小节和最多 60 秒。");
  if(!Number.isInteger(root)||root<0||root>11||!["major","minor"].includes(mode)||
    !["chase","race","puzzle"].includes(palette)||!["sparse","medium","busy"].includes(density))throw Error("请检查主音、调式、配器组或密度。");
  let state=crypto.createHash("sha256").update(seed).digest().readUInt32LE(0);
  function random(){state=(Math.imul(1664525,state)+1013904223)>>>0;return state/4294967296;}
  const scale=mode==="major"?[0,2,4,7,9]:[0,3,5,7,10];
  const motif=[0];
  for(let i=1;i<8;i++)motif.push(Math.max(-2,Math.min(7,motif[i-1]+[-2,-1,1,2,3][Math.floor(random()*5)])));
  const notes=[];
  for(let bar=0;bar<bars;bar++){
    const last=bar===bars-1;
    const shift=[0,1,0,-1][bar%4];
    const slots=[0];
    for(let half=1;half<meter*2;half++){
      if(last&&half>=meter*2-2)continue;
      const chance=({sparse:.23,medium:.50,busy:.83})[density]*(half%2===0?1:.75);
      if(random()<chance)slots.push(half/2);
    }
    if(last)slots.push(meter-1);
    slots.forEach((pos,i)=>{
      const cadence=last&&i===slots.length-1;
      const degree=cadence?0:motif[i%motif.length]+shift;
      const pitch=60+root+12*Math.floor(degree/5)+scale[((degree%5)+5)%5];
      const gap=(slots[i+1]??meter)-pos;
      const duration=Number((gap*(cadence?.95:palette==="puzzle"?.87:.71)).toFixed(4));
      notes.push({beat:bar*meter+pos,pitch,duration,velocity:Number(((pos===0?.84:.64)+.11*random()).toFixed(3))});
    });
  }
  return {title,bpm,beatsPerBar:meter,bars,root,mode,palette,notes,composition:{seed,density}};
}
module.exports={compose};
