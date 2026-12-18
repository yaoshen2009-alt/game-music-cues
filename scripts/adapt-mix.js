"use strict";

// Score a stereo mix in place in the music-production sense: use its original
// sample grid for every variation. Never write back to the input buffer.
function demand(value, message) {
  if (!value) throw Error(message);
}

function readWave(buffer) {
  demand(Buffer.isBuffer(buffer) && buffer.length >= 12 && buffer.toString("ascii",0,4) === "RIFF" &&
    buffer.toString("ascii",8,12) === "WAVE", "现成配乐需要 16 位 PCM WAV。");
  const limit=8+buffer.readUInt32LE(4);
  demand(limit <= buffer.length, "WAV 文件被截断。");
  let format, pcm;
  for (let cursor=12; cursor<limit;) {
    demand(cursor+8<=limit, "WAV 块头不完整。");
    const id=buffer.toString("ascii",cursor,cursor+4), size=buffer.readUInt32LE(cursor+4);
    const pos=cursor+8;
    demand(pos+size<=limit, "WAV 块数据不完整。");
    if (id === "fmt ") {
      demand(!format && size>=16, "WAV 格式块不完整或重复。");
      const tag=buffer.readUInt16LE(pos), channels=buffer.readUInt16LE(pos+2);
      const rate=buffer.readUInt32LE(pos+4), stride=buffer.readUInt16LE(pos+12);
      const extensiblePCM = tag === 0xfffe && size>=40 && buffer.readUInt16LE(pos+16)>=22 &&
        buffer.readUInt16LE(pos+18)===16 && buffer.toString("hex",pos+24,pos+40)==="0100000000001000800000aa00389b71";
      demand((tag===1 || extensiblePCM) && [1,2].includes(channels) && buffer.readUInt16LE(pos+14)===16,
        "请提供单声道或立体声的 16 位线性 PCM WAV。");
      demand(rate>=8000 && rate<=96000 && stride===channels*2 && buffer.readUInt32LE(pos+8)===rate*stride,
        "支持 8 至 96 kHz，WAV 帧宽度与采样率须一致。");
      format={rate,channels,stride};
    }
    if (id==="data") {
      demand(!pcm && size>0, "需要一段非空 WAV data 块。");
      pcm=buffer.subarray(pos,pos+size);
    }
    cursor=pos+size+(size%2);
    demand(cursor<=limit, "WAV 块缺少填充字节。");
  }
  demand(format && pcm && pcm.length%format.stride===0,"缺少正确的 WAV 格式或 PCM 帧。");
  return {...format, pcm, frames:pcm.length/format.stride};
}

function wave(pcm, rate, channels) {
  const header=Buffer.alloc(44);
  header.write("RIFF"); header.writeUInt32LE(36+pcm.length,4);
  header.write("WAVEfmt ",8); header.writeUInt32LE(16,16); header.writeUInt16LE(1,20);
  header.writeUInt16LE(channels,22); header.writeUInt32LE(rate,24); header.writeUInt32LE(rate*channels*2,28);
  header.writeUInt16LE(channels*2,32); header.writeUInt16LE(16,34); header.write("data",36);
  header.writeUInt32LE(pcm.length,40);
  return Buffer.concat([header,pcm]);
}

function renderWave(samples, rate, channels, loop) {
  const frames=samples.length/channels;
  const edge=Math.min(Math.floor(frames/2),Math.ceil(rate*.012));
  for (let c=0;c<channels;c++) {
    const jump=samples[(frames-1)*channels+c]-samples[c];
    for(let i=0;i<edge;i++) {
      const weight=(1+Math.cos(Math.PI*i/edge))/2;
      if(loop) {
        // Distribute unmatched endpoints across both sides, over 12 ms.
        samples[i*channels+c]+=jump*.5*weight;
        samples[(frames-1-i)*channels+c]-=jump*.5*weight;
      } else samples[(frames-1-i)*channels+c]*=1-weight;
    }
  }
  let peak=0;
  for(const v of samples) peak=Math.max(peak,Math.abs(v));
  const gain=Math.min(1,.94/Math.max(.001,peak));
  const pcm=Buffer.alloc(samples.length*2);
  for(let i=0;i<samples.length;i++) pcm.writeInt16LE(Math.round(32767*gain*samples[i]),2*i);
  return wave(pcm,rate,channels);
}

function noiseHit(mix, frame, rate, kind, strength, loop, salt) {
  const shapes={
    low:[.23,150,600,.82,.22],
    snare:[.16,1150,3700,.36,.62],
    tick:[.072,4300,6500,.13,.60],
    splash:[.48,3600,6800,.22,.40],
    air:[.38,950,4300,.27,.39]
  };
  const [seconds,lo,hi,body,top]=shapes[kind];
  // Noise bands and decaying envelopes keep these cues compatible with a mix
  // in any key, including recordings for which no key has been given.
  const a=1-Math.exp(-2*Math.PI*lo/rate), b=1-Math.exp(-2*Math.PI*hi/rate);
  const len=Math.round(seconds*rate);
  const attack=kind==="air" ? Math.round(.12*rate) : Math.round(.0018*rate);
  let state=(Math.imul(frame+31,823)+salt)>>>0, low=0, high=0, env=1;
  const decay=Math.exp(-(kind==="air"?3.9:5.6)/len);
  let pos=frame%mix.length;
  for(let i=0;i<len && (loop||frame+i<mix.length);i++) {
    state=(Math.imul(1664525,state)+1013904223)>>>0;
    const raw=state/2147483648-1;
    low+=a*(raw-low); high+=b*(raw-high);
    let v=body*low+top*(high-low);
    if(kind==="low") v=3.3*low;
    mix[pos]+=strength*env*Math.min(1,i/Math.max(attack,1))*v;
    if(++pos===mix.length) pos=0;
    env*=decay;
  }
}

function drumBed(frames, rate, score, scene) {
  const bed=new Float32Array(frames);
  const at=beat=>Math.round(beat*60/score.bpm*rate);
  for(let bar=0;bar<score.bars;bar++) {
    const base=bar*score.beatsPerBar;
    for(let beat=0;beat<score.beatsPerBar;beat++) {
      if(scene==="chase") {
        noiseHit(bed,at(base+beat),rate,beat%2 ? "snare":"low",beat===0 ? .68:.53,true,53);
        noiseHit(bed,at(base+beat+.5),rate,"tick",.32,true,78);
        if(beat===score.beatsPerBar-1 && bar%2) noiseHit(bed,at(base+beat+.75),rate,"snare",.30,true,72);
      } else if(scene==="victory") {
        if(beat===0) noiseHit(bed,at(base),rate,"splash",.47,true,97);
        if(beat===score.beatsPerBar-1) {
          noiseHit(bed,at(base+beat),rate,"snare",.50,true,16);
          noiseHit(bed,at(base+beat+.5),rate,"snare",.26,true,17);
        }
      }
    }
  }
  return bed;
}

function mixScene(samples, rate, channels, score, scene) {
  const frames=samples.length/channels;
  const out=new Float32Array(samples.length);
  const drums=scene==="stealth" ? null : drumBed(frames,rate,score,scene);
  const beatFrames=rate*60/score.bpm;
  const delay=Math.min(frames-1,Math.round(beatFrames*(scene==="stealth"?.375:.25)));
  const a=1-Math.exp(-2*Math.PI*(scene==="stealth"?900:1850)/rate);
  const filter=Array(channels).fill(0);
  // Warm up the filter from the end of the source loop.
  for(let t=Math.max(0,frames-Math.round(rate*.04));t<frames;t++)
    for(let c=0;c<channels;c++) filter[c]+=a*(samples[t*channels+c]-filter[c]);
  for(let i=0;i<frames;i++) {
    const echoFrame=(i+frames-delay)%frames;
    const beatFraction=(i%beatFrames)/beatFrames;
    const duck=1-.23*Math.exp(-12*beatFraction);
    for(let c=0;c<channels;c++) {
      const k=i*channels+c, dry=samples[k];
      filter[c]+=a*(dry-filter[c]);
      const opposite=channels===1 ? c : 1-c;
      const echo=samples[echoFrame*channels+opposite];
      if(scene==="stealth") out[k]=.70*filter[c]+.06*dry+.15*echo;
      else if(scene==="chase") out[k]=(.86*dry+.08*(dry-filter[c]))*duck+drums[i];
      else {
        const side=(dry-samples[i*channels+opposite])*.5;
        out[k]=dry*.82+side*.13+.12*(dry-filter[c])+echo*.15+drums[i];
      }
    }
  }
  return renderWave(out,rate,channels,true);
}

function mixCue(rate,channels,bpm,win) {
  const beats=win?4:2, secondsPerBeat=60/bpm;
  const event=win?[[0,"low",.85],[.5,"snare",.44],[1,"snare",.65],[1.5,"snare",.40],
    [1.75,"snare",.55],[2,"low",.87],[2,"splash",.91]]:[[0,"tick",.77],[.5,"tick",.53],[1,"air",.90]];
  const mono=new Float32Array(Math.round(beats*secondsPerBeat*rate));
  for(const [at,kind,gain] of event) noiseHit(mono,Math.round(at*secondsPerBeat*rate),rate,kind,gain,false,399);
  const data=new Float32Array(mono.length*channels);
  for(let i=0;i<mono.length;i++) for(let c=0;c<channels;c++) data[i*channels+c]=mono[i];
  return renderWave(data,rate,channels,false);
}

function adaptMix(buffer, options={}) {
  const src=readWave(buffer);
  const {bpm,beatsPerBar=4,offsetSec=0,title="现成配乐"}=options;
  demand(typeof title==="string"&&title.trim(),"请给素材填写名称。");
  demand(Number.isFinite(bpm)&&bpm>=50&&bpm<=210,"BPM 范围是 50 至 210。");
  demand([3,4].includes(beatsPerBar),"支持 3/4 或 4/4 拍。");
  demand(Number.isFinite(offsetSec)&&offsetSec>=0,"起点秒数应为非负有限值。");
  const offset=Math.round(offsetSec*src.rate), barFrames=src.rate*60*beatsPerBar/bpm;
  const maxBars=Math.min(16,Math.floor((32*src.rate+.499999)/barFrames),
    Math.floor((src.frames-offset+.499999)/barFrames));
  const bars=options.bars===undefined ? maxBars : options.bars;
  demand(Number.isInteger(bars)&&bars>=1&&bars<=maxBars,
    "请从第一拍定位，选择能完整容纳的 1 至 16 小节（最长 32 秒）。本段可用 " + Math.max(0,maxBars) + " 小节。");
  const frames=Math.round(bars*barFrames), loopBeats=bars*beatsPerBar;
  const cut=src.pcm.subarray(offset*src.stride,(offset+frames)*src.stride);
  const samples=new Float32Array(frames*src.channels);
  for(let i=0;i<samples.length;i++) samples[i]=cut.readInt16LE(2*i)/32768;
  const score={title,bpm,beatsPerBar,bars,root:null,mode:null,notes:[],sourceType:"mix"};
  const tracks={original:wave(cut,src.rate,src.channels)};
  for(const scene of ["stealth","chase","victory"])
    tracks[scene]=mixScene(samples,src.rate,src.channels,score,scene);
  const stingers={discover:mixCue(src.rate,src.channels,bpm,false),win:mixCue(src.rate,src.channels,bpm,true)};
  const arrangement={
    title,bpm,beatsPerBar,bars,loopBeats,sourceType:"mix",root:null,key:null,mode:null,leadNotes:[],chords:[],
    source:{offsetSec:offset/src.rate,excerptSec:frames/src.rate,sourceSec:src.frames/src.rate,
      channels:src.channels,sampleRate:src.rate,originalPcmPreserved:true},
    scenes:{stealth:{effects:["低通","短反射"]},chase:{effects:["拍点侧链","切分打击"]},
      victory:{effects:["高频提亮","空间反射","收束鼓组"]}},
    stingers:{discover:{beats:2,notes:[],effects:["双击与气流"]},win:{beats:4,notes:[],effects:["鼓花与镲尾"]}}
  };
  return {score,result:{sampleRate:src.rate,tracks,stingers,midi:{},arrangement}};
}

module.exports={adaptMix,readWave,wave};
