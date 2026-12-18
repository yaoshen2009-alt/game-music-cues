/* Local PCM input for both the Windows CLI and an offline Web Audio workbench. */
(function(root,factory) {
  if (typeof module === "object" && module.exports) module.exports=factory(require("./drum-voice"));
  else root.GameMusicImport=factory(root.GamePercussion);
})(globalThis,function(kit) {
  "use strict";
  const ids=["theme","bass","drums","color"];
  const limitSeconds=32;
  function need(ok,message) { if(!ok) throw Error(message); }
  function readPCM16(input) {
    const bytes=ArrayBuffer.isView(input)?new Uint8Array(input.buffer,input.byteOffset,input.byteLength):new Uint8Array(input);
    const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    const str=(pos,n)=>String.fromCharCode(...bytes.subarray(pos,pos+n));
    need(bytes.length>=12 && str(0,4)==="RIFF" && str(8,4)==="WAVE","文件不是 16 位 PCM WAV。");
    const limit=view.getUint32(4,true)+8;
    need(limit<=bytes.length,"WAV 文件被截断。");
    let rate,channels,pcm;
    for(let i=12;i<limit;){
      need(i+8<=limit,"WAV 块头不完整。");
      const name=str(i,4),size=view.getUint32(i+4,true),p=i+8;
      need(p+size<=limit,"WAV 数据块不完整。");
      if(name==="fmt "){
        need(!rate && size>=16,"WAV 格式块缺失或重复。");
        channels=view.getUint16(p+2,true);rate=view.getUint32(p+4,true);
        const tag=view.getUint16(p,true);
        const guid=[1,0,0,0,0,0,16,0,128,0,0,170,0,56,155,113];
        const extended=tag===65534 && size>=40 && view.getUint16(p+16,true)>=22 &&
          view.getUint16(p+18,true)===16 && guid.every((v,j)=>bytes[p+24+j]===v);
        need((tag===1||extended)&&view.getUint16(p+14,true)===16,"WAV 编码需要解码后导入。");
        need((channels===1||channels===2)&&rate>=8000&&rate<=96000,"支持 8–96 kHz 的单声道或立体声。");
        need(view.getUint16(p+12,true)===channels*2 && view.getUint32(p+8,true)===rate*channels*2,"WAV 采样帧宽度无效。");
      }else if(name==="data"){
        need(!pcm && size>0,"需要一段非空的 WAV 数据。");
        pcm=bytes.subarray(p,p+size);
      }
      i=p+size+(size%2);
      need(i<=limit,"WAV 缺少块填充。");
    }
    need(rate && pcm && pcm.length%(channels*2)===0,"WAV 缺少有效的完整采样帧。");
    const length=pcm.length/(channels*2);
    return {sampleRate:rate,numberOfChannels:channels,length,duration:length/rate,pcm};
  }
  function validateSource(input) {
    need(input && Number.isSafeInteger(input.length)&&input.length>0,"请选择含有声音采样的文件。");
    need(Number.isInteger(input.sampleRate)&&input.sampleRate>=8000&&input.sampleRate<=96000 &&
      [1,2].includes(input.numberOfChannels),"支持 8–96 kHz 的单声道或立体声。");
  }
  function startFrame(input,offset) {
    validateSource(input);
    need(Number.isFinite(offset)&&offset>=0,"起点需要非负秒数。");
    return Math.round(offset*input.sampleRate);
  }
  function excerptInfo(input,{bpm,meter,offset=0,bars}={}) {
    const first=startFrame(input,offset),rate=input.sampleRate;
    need(Number.isFinite(bpm)&&bpm>=50&&bpm<=210,"BPM 应在 50 至 210 范围内。");
    need(meter===3||meter===4,"请选择 3/4 或 4/4 拍。");
    const barFrames=rate*60*meter/bpm;
    const maxBars=Math.max(0,Math.min(16,Math.floor((limitSeconds*rate+.499999)/barFrames),
      Math.floor((input.length-first+.499999)/barFrames)));
    const count=bars??maxBars;
    need(Number.isInteger(count)&&count>=1&&count<=maxBars,"请选定小节第一拍。当前位置可用 "+maxBars+" 个完整小节，最长 32 秒。");
    const frames=Math.round(barFrames*count);
    return {maxBars,bars:count,firstFrame:first,frames,sampleRate:rate,channels:input.numberOfChannels,
      offsetSec:first/rate,excerptSec:frames/rate};
  }
  function fixedInfo(input,{offset=0,seconds}={}) {
    const first=startFrame(input,offset),rate=input.sampleRate;
    const available=Math.min(limitSeconds*rate,input.length-first);
    const frames=seconds===undefined?available:Math.round(seconds*rate);
    need((seconds===undefined||Number.isFinite(seconds)) && frames>=Math.ceil(rate*.05) && frames<=available,
      "所选起点后需要 0.05 至 32 秒且不超出原曲的声音片段。");
    return {firstFrame:first,frames,sampleRate:rate,channels:input.numberOfChannels,offsetSec:first/rate,excerptSec:frames/rate};
  }
  function newWave(frames,rate,channels) {
    const bytes=new Uint8Array(44+frames*channels*2),view=new DataView(bytes.buffer);
    for(const [p,s] of [[0,"RIFF"],[8,"WAVEfmt "],[36,"data"]]) {
      for(let i=0;i<s.length;i++)bytes[p+i]=s.charCodeAt(i);
    }
    view.setUint32(4,bytes.length-8,true);view.setUint32(16,16,true);
    view.setUint16(20,1,true);view.setUint16(22,channels,true);
    view.setUint32(24,rate,true);view.setUint32(28,rate*channels*2,true);
    view.setUint16(32,channels*2,true);view.setUint16(34,16,true);view.setUint32(40,bytes.length-44,true);
    return {bytes,pcm:new DataView(bytes.buffer,44)};
  }
  const sample16=n=>Math.max(-32768,Math.min(32767,Math.round(n)));
  function copyExcerpt(input,info,wav) {
    const {channels,firstFrame,frames}=info;
    if(input.pcm && ArrayBuffer.isView(input.pcm)){
      need(input.pcm.byteLength===input.length*channels*2,"原曲 PCM 长度与声道数不匹配。");
      const original=new Uint8Array(input.pcm.buffer,input.pcm.byteOffset+firstFrame*channels*2,frames*channels*2);
      wav.bytes.set(original,44);
      return true;
    }
    need(typeof input.getChannelData==="function","请提供解码后的 AudioBuffer 或 PCM16 WAV。");
    for(let channel=0;channel<channels;channel++){
      const values=input.getChannelData(channel);
      need(values && values.length===input.length,"音频声道数据不完整。");
      for(let i=0;i<frames;i++){
        const v=values[firstFrame+i];
        need(Number.isFinite(v),"音频包含无效的采样值。");
        wav.pcm.setInt16(2*(i*channels+channel),sample16(v*32768),true);
      }
    }
    return false;
  }
  function headroom(stems) {
    const views=ids.map(id=>{
      const {pcm}=readPCM16(stems[id]);
      return new DataView(pcm.buffer,pcm.byteOffset,pcm.byteLength);
    });
    need(views.every(v=>v.byteLength===views[0].byteLength),"分轨长度须一致。");
    let peak=0;
    for(let p=0;p<views[0].byteLength;p+=2){
      let positive=0,negative=0;
      for(let i=0;i<4;i++){
        const v=views[i].getInt16(p,true);
        if(v>0)positive+=v;else negative-=v;
      }
      peak=Math.max(peak,positive,negative);
    }
    return Math.min(1,32767*Math.pow(10,-1/20)/Math.max(1,peak));
  }
  function drums(info,bpm,meter,low) {
    const count=Math.round(info.bars*meter*(60/bpm)*kit.SAMPLE_RATE);
    const sound=new Float32Array(count);
    function hit(beat,pitch,velocity){kit.putDrum(sound,{beat,pitch,velocity},60/bpm,true);}
    for(let bar=0;bar<info.bars;bar++){
      const start=bar*meter;
      if(low){hit(start,36,.95);hit(start+meter-.75,36,.63);continue;}
      for(let b=0;b<meter;b++){
        if(b%2===1)hit(start+b,38,.85);
        hit(start+b+.5,b===meter-1?46:42,b%2?.65:.85);
        if(b===meter-1&&bar%2)hit(start+b+.75,38,.45);
      }
    }
    let peak=0;
    for(const value of sound)peak=Math.max(peak,Math.abs(value));
    const trim=Math.min(1,.88/Math.max(peak,.001));
    const pcm=new Int16Array(count);
    for(let i=0;i<count;i++)pcm[i]=Math.round(sound[i]*trim*32767);
    const wav=newWave(info.frames,info.sampleRate,info.channels),volume=low?.59:.60;
    for(let i=0;i<info.frames;i++){
      const pos=i*count/info.frames,at=Math.floor(pos),current=pcm[at],next=pcm[(at+1)%count];
      const sample=sample16(volume*(current+(pos-at)*(next-current)));
      for(let ch=0;ch<info.channels;ch++)wav.pcm.setInt16((i*info.channels+ch)*2,sample,true);
    }
    return wav.bytes;
  }
  function reflections(theme,info,bpm) {
    const {frames,sampleRate:rate,channels}=info;
    const wav=newWave(frames,rate,channels);
    const da=Math.round(rate*60/bpm*.375)%frames,db=Math.round(rate*60/bpm*.625)%frames;
    for(let i=0;i<frames;i++){
      const a=(i-da+frames)%frames,b=(i-db+frames)%frames;
      for(let ch=0;ch<channels;ch++){
        const other=channels===2?1-ch:ch;
        const v=.22*theme.getInt16(2*(a*channels+other),true)+.11*theme.getInt16(2*(b*channels+ch),true);
        wav.pcm.setInt16(2*(i*channels+ch),sample16(v),true);
      }
    }
    return wav.bytes;
  }
  function build(input,options={}) {
    const {bpm,meter=4,title="我的背景音乐"}=options;
    const info=excerptInfo(input,{...options,meter});
    const theme=newWave(info.frames,info.sampleRate,info.channels);
    const exact=copyExcerpt(input,info,theme);
    const stems={theme:theme.bytes,bass:drums(info,bpm,meter,true),drums:drums(info,bpm,meter,false),
      color:reflections(theme.pcm,info,bpm)};
    return {title,bpm,meter,bars:info.bars,sampleRate:info.sampleRate,channels:info.channels,sourceType:"mix",
      source:{type:"recording",tempoSource:"provided",offsetSec:info.offsetSec,excerptSec:info.excerptSec,originalPcmPreserved:exact},
      roles:{theme:"原曲循环",bass:"低鼓脉冲",drums:"切分打击",color:"空间回声"},stems,masterGain:headroom(stems)};
  }
  function fixed(input,options={}) {
    const info=fixedInfo(input,options);
    const create=()=>newWave(info.frames,info.sampleRate,info.channels);
    const theme=create(),exact=copyExcerpt(input,info,theme);
    // The workbench has four independently mutable audio buffers; keep its silent lanes independent.
    const stems={theme:theme.bytes,bass:create().bytes,drums:create().bytes,color:create().bytes};
    return {title:options.title??"我的背景音乐",bpm:60,meter:4,bars:null,clock:"seconds",sourceType:"mix",
      sampleRate:info.sampleRate,channels:info.channels,roles:{theme:"原曲",bass:"空轨 2",drums:"空轨 3",color:"空轨 4"},
      source:{type:"fixed-recording",clock:"seconds",offsetSec:info.offsetSec,excerptSec:info.excerptSec,originalPcmPreserved:exact},
      stems,masterGain:1};
  }
  function toBase64(bytes) {
    if(typeof bytes.toBase64==="function")return bytes.toBase64();
    if(typeof Buffer!=="undefined")return Buffer.from(bytes.buffer,bytes.byteOffset,bytes.byteLength).toString("base64");
    const chunks=[];
    // Whole triples allow concatenation; keep buffers small enough for browser call stacks.
    for(let i=0;i<bytes.length;i+=24576)chunks.push(btoa(String.fromCharCode(...bytes.subarray(i,i+24576))));
    return chunks.join("");
  }
  return {readPCM16,excerptInfo,fixedInfo,build,fixed,headroom,toBase64};
});
