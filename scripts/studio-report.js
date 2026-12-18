"use strict";

const {simulate}=require("./director");
const {curves,tracks,level}=require("./mix-plan");
const {readWave,wave}=require("./adapt-mix");

const {evaluate}=require("./studio-assess");
function review(project,take,checks) {
  const simulation=simulate(project,take);
  return {...simulation,...evaluate(project,take,checks,simulation)};
}

function render(project,take,changes,bank) {
  const {masterGain,stems}=bank;
  const source=tracks.map(k=>readWave(stems[k]));
  const {rate,channels,frames,stride}=source[0];
  if(source.some(w=>w.rate!==rate||w.channels!==channels||w.frames!==frames)) throw Error("试听分轨的格式或长度不一致。");
  const framesOut=Math.round(take.duration*rate);
  const pcm=Buffer.alloc(framesOut*stride);
  const lanes=Object.values(curves(project,changes)), indices=tracks.map(()=>0);
  const amps=[0,0,0,0];
  for(let i=0;i<framesOut;i++) {
    const t=i/rate,srcOffset=(i%frames)*stride;
    for(let k=0;k<tracks.length;k++) {
      const lane=lanes[k];
      while(indices[k]+1<lane.length&&lane[indices[k]+1].at<=t) indices[k]++;
      amps[k]=level(lane[indices[k]],t)*masterGain;
    }
    for(let ch=0;ch<channels;ch++) {
      let value=0;
      for(let k=0;k<tracks.length;k++) value+=amps[k]*source[k].pcm.readInt16LE(srcOffset+2*ch);
      pcm.writeInt16LE(Math.max(-32768,Math.min(32767,Math.round(value))),i*stride+2*ch);
    }
  }
  return wave(pcm,rate,channels);
}
module.exports={review,render};
