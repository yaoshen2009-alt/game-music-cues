"use strict";

const fs=require("node:fs"),path=require("node:path");
const {readWave,wave}=require("./adapt-mix");
const {readMix}=require("./remix");
const {curves}=require("./mix-plan");

// Both takes use the identical voice and master gain. Only the original BGM fader differs.
function writeVoicePreview(folder,file,at,relativeVoiceGain=1) {
  if(!Number.isFinite(at)||at<0||!Number.isFinite(relativeVoiceGain)||relativeVoiceGain<=0||relativeVoiceGain>2)throw Error("对白试听的起点或音量无效。");
  const speech=readWave(readMix(file));
  const takes=["A","B"].map(k=>readWave(fs.readFileSync(path.join(folder,k+"-回放.wav"))));
  const {rate,channels,frames,stride}=takes[0];
  if(at+speech.frames/speech.rate>frames/rate+.001)throw Error("配音超出试玩记录，请延长回放或选取更短的一句对白。");
  const first=Math.round(at*rate),length=Math.min(frames-first,Math.round(speech.frames*rate/speech.rate));
  const voice=new Float32Array(length*channels);
  for(let i=0;i<length;i++){
    const pos=i*speech.rate/rate,lo=Math.min(speech.frames-1,Math.floor(pos)),hi=Math.min(speech.frames-1,lo+1),f=pos-lo;
    for(let c=0;c<channels;c++){
      const sum=channels===1&&speech.channels===2;
      function sample(n){
        const p=n*speech.stride;
        return sum?(speech.pcm.readInt16LE(p)+speech.pcm.readInt16LE(p+2))/2:speech.pcm.readInt16LE(p+2*Math.min(c,speech.channels-1));
      }
      voice[i*channels+c]=(sample(lo)*(1-f)+sample(hi)*f)*relativeVoiceGain;
    }
  }
  let peak=1;
  const value=(t,i,c)=>t.pcm.readInt16LE(i*stride+2*c)+(i>=first&&i<first+length?voice[(i-first)*channels+c]:0);
  for(const t of takes)for(let i=0;i<frames;i++)for(let c=0;c<channels;c++)peak=Math.max(peak,Math.abs(value(t,i,c)));
  const headroom=Math.min(1,32000/peak);
  for(let v=0;v<2;v++){
    const pcm=Buffer.alloc(frames*stride),take=takes[v];
    for(let i=0;i<frames;i++)for(let c=0;c<channels;c++)pcm.writeInt16LE(Math.round(headroom*value(take,i,c)),i*stride+2*c);
    fs.writeFileSync(path.join(folder,(v===0?"A":"B")+"-带对白试听.wav"),wave(pcm,rate,channels));
  }
  fs.mkdirSync(path.join(folder,"source","voice"),{recursive:true});
  const source=path.posix.join("source","voice",path.basename(file));
  fs.copyFileSync(file,path.join(folder,source));
  return {file:source,at,gain:relativeVoiceGain,durationSec:speech.frames/speech.rate};
}

// Use dispatched B-side targets, including the attack ramp and stopping as soon as release starts.
function coverage(voice,project,take,changes) {
  const round=n=>Math.round(n*1e6)/1e6;
  const startSec=voice.at,endSec=startSec+voice.durationSec,toleranceSec=.001;
  const segments=curves(project,changes).theme;
  const duckWindows=[],uncovered=[];
  let cursor=startSec;
  for(let i=0;i<segments.length;i++) {
    const segment=segments[i],from=segment.at,to=segments[i+1]?.at??take.duration;
    if(segment.to>=project.initial.theme||to<=from)continue;
    duckWindows.push({fromSec:round(from),toSec:round(to),targetGain:segment.to,
      reachesTargetSec:segment.end<=to?round(segment.end):null});
    if(to<=startSec||from>=endSec)continue;
    if(from>cursor)uncovered.push({fromSec:round(cursor),toSec:round(from)});
    cursor=Math.max(cursor,Math.min(endSec,to));
  }
  if(cursor<endSec)uncovered.push({fromSec:round(cursor),toSec:round(endSec)});
  const missing=uncovered.reduce((sum,w)=>sum+w.toSec-w.fromSec,0);
  const status=missing>=voice.durationSec-.000001?"uncovered":missing<=toleranceSec+1e-9?"covered":"partial";
  const warning=status==="covered"?undefined:"请复查 "+uncovered.map(w=>w.fromSec+"–"+w.toSec+" 秒").join("、")+" 的配音与游戏事件，再试听 A/B。";
  return {status,file:voice.file,basis:"decoded-file-duration-including-silence",startSec:round(startSec),
    durationSec:round(voice.durationSec),endSec:round(endSec),toleranceSec,
    windowBasis:"theme-target-below-opening-level-including-attack-until-release",duckWindows,uncovered,warning};
}
module.exports={writeVoicePreview,coverage};
