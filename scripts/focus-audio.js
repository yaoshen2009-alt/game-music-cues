"use strict";

const fs=require("node:fs"),path=require("node:path");
const {loadMix}=require("./remix");
const {readWave,wave}=require("./adapt-mix");

function decode(file) {
  if(![".wav",".flac",".ogg",".m4a",".mp3"].includes(path.extname(file).toLowerCase()))throw Error("请选择 WAV、MP3、M4A、OGG 或 FLAC 音频。");
  const data=loadMix(file);
  return {...readWave(data.wav),source:data.source};
}
function channels(n,length) {return Array.from({length:n},()=>new Float32Array(length));}
function excerpt(input,start,length,n) {
  const result=channels(n,length);
  for(let c=0;c<n;c++){
    const ch=Math.min(c,input.channels-1);
    for(let i=0;i<length;i++)result[c][i]=input.pcm.readInt16LE((start+i)*input.stride+2*ch)/32768;
  }
  return result;
}
function alignVoice(input,rate,n,length,first,gain) {
  const result=channels(n,length), end=Math.min(length-first,Math.round(input.frames*rate/input.rate));
  if(rate===input.rate) {
    for(let c=0;c<n;c++)for(let i=0;i<end;i++)result[c][first+i]=gain*input.pcm.readInt16LE(i*input.stride+2*Math.min(c,input.channels-1))/32768;
    return result;
  }
  // Windowed sinc low-pass resampling; retain stereo and avoid folding ultrasonics on downsampling.
  const cutoff=Math.min(1,rate/input.rate), half=Math.ceil(12/cutoff);
  for(let i=0;i<end;i++) {
    const pos=i*input.rate/rate, left=Math.max(0,Math.ceil(pos-half)), right=Math.min(input.frames-1,Math.floor(pos+half));
    let total=0,l=0,r=0;
    for(let j=left;j<=right;j++) {
      const d=pos-j, p=Math.PI*d*cutoff;
      const w=cutoff*(Math.abs(p)<1e-10?1:Math.sin(p)/p)*(.5+.5*Math.cos(Math.PI*d/half));
      const off=j*input.stride;
      l+=w*input.pcm.readInt16LE(off);
      if(input.channels===2)r+=w*input.pcm.readInt16LE(off+2);
      total+=w;
    }
    result[0][first+i]=l*gain/(32768*total);
    if(n===2)result[1][first+i]=input.channels===1?result[0][first+i]:r*gain/(32768*total);
  }
  return result;
}
function fixedDuck(music,rate,start,release) {
  const fade=.18,low=.25;
  const atExit=1-(1-low)*Math.max(0,Math.min(1,(release-start)/fade));
  return music.map(input=>Float32Array.from(input,(amp,i)=>{
    const t=i/rate;
    if(t<start)return amp;
    if(t<release)return amp*(1-(1-low)*Math.min(1,(t-start)/fade));
    return amp*(atExit+(1-atExit)*Math.min(1,(t-release)/fade));
  }));
}
function writeTakes(dir,music,voice,rate,files) {
  let peak=1;
  for(const track of Object.values(music))for(let c=0;c<track.length;c++)for(let i=0;i<track[c].length;i++){
    peak=Math.max(peak,Math.abs(track[c][i]+voice[c][i]),Math.abs(track[c][i]));
  }
  const scale=peak>1?.985/peak:1;
  function write(name,input,addVoice) {
    const n=input.length,len=input[0].length,data=Buffer.alloc(n*len*2);
    for(let i=0;i<len;i++)for(let c=0;c<n;c++){
      const sample=input[c][i]+(addVoice?voice[c][i]:0);
      data.writeInt16LE(Math.max(-32768,Math.min(32767,Math.round(32768*scale*sample))),(i*n+c)*2);
    }
    fs.writeFileSync(path.join(dir,name),wave(data,rate,n));
  }
  for(const [id,track] of Object.entries(music))write(files[id],track,true);
  write(files.musicOnly,music.adaptive,false);
  return scale;
}
module.exports={decode,excerpt,alignVoice,fixedDuck,writeTakes};
