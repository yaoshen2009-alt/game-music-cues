"use strict";

const fs=require("node:fs"),path=require("node:path"),os=require("node:os");
const crypto=require("node:crypto");
const {build}=require("./studio");
const {readMix,estimatePulse,saveTimingGuide}=require("./remix");
const {readWave}=require("./adapt-mix");
const {readTakeCSV}=require("./event-log");
const {validate}=require("./director");
const examples=path.join(__dirname,"../examples/director");
const json=file=>JSON.parse(fs.readFileSync(file,"utf8").replace(/^\uFEFF/,""));
const readText=file=>fs.readFileSync(file,"utf8");
const original={theme:1,bass:0,drums:0,color:0};
const scenarios=["dialogue","chase","race","puzzle"];

function getOptions(args){
  const o={scenario:"dialogue",duck:.25,fadeMs:180};
  const names={"--scenario":"scenario","--take":"take","--bpm":"bpm","--meter":"meter","--bars":"bars","--offset":"offset",
    "--seconds":"seconds","--timing":"timing","--duck":"duck","--fade-ms":"fadeMs","--enter-event":"enter","--exit-event":"exit","--voice":"voice","--voice-at":"voiceAt"};
  const numeric=new Set(["bpm","meter","bars","offset","seconds","duck","fadeMs","voiceAt"]);
  for(let i=0;i<args.length;i+=2){
    const key=names[args[i]],value=args[i+1];
    if(!key||value===undefined||!value.trim())throw Error("参数缺值或不受支持："+args[i]);
    o[key]=numeric.has(key)?Number(value):value;
    if(numeric.has(key)&&!Number.isFinite(o[key]))throw Error("参数需要有效数字："+args[i]);
  }
  if(o.timing){
    const t=json(o.timing);
    if(!t||!Number.isFinite(t.bpm)||!Number.isFinite(t.offset)||![3,4].includes(t.meter))throw Error("timing 文件应含 bpm、meter、offset。");
    for(const k of ["bpm","meter","offset"])o[k]??=t[k];
  }
  if(!scenarios.includes(o.scenario))throw Error("可选场景为 "+scenarios.join("、")+"。");
  if((o.bpm!==undefined&&(o.bpm<50||o.bpm>210))||(o.meter!==undefined&&![3,4].includes(o.meter)))throw Error("拍速范围为 50–210 BPM，拍号为 3/4 或 4/4。");
  if((o.offset??0)<0||(o.seconds!==undefined&&(o.seconds<.05||o.seconds>32))||
    (o.bars!==undefined&&(!Number.isInteger(o.bars)||o.bars<1||o.bars>16)))throw Error("摘录起点、小节数或时长无效。");
  if(o.duck<0||o.duck>=1||o.fadeMs<0||o.fadeMs>4000)throw Error("对白音量为 0 到小于 1，淡变为 0–4000 毫秒。");
  if(o.scenario!=="dialogue"&&(o.enter||o.exit||o.seconds!==undefined))throw Error("按拍场景请指定 --bars；自定义对白事件仅用于 dialogue。");
  if(o.voice&&o.scenario!=="dialogue"||o.voiceAt!==undefined&&(!o.voice||o.voiceAt<0))throw Error("--voice 适用于对白模式，--voice-at 需同时提供音频及非负秒数。");
  if(o.scenario==="dialogue"&&o.bars!==undefined&&(!o.bpm||o.seconds!==undefined))throw Error("按秒的对白选段可给 --seconds；按小节需同时提供 BPM 且不指定 --seconds。");
  return o;
}
function takeFrom(file){
  const ext=path.extname(file).toLowerCase();
  if(ext===".json")return json(file);
  if(ext===".csv")return readTakeCSV(readText(file),undefined,path.parse(file).name);
  throw Error("事件记录需为 UTF-8 CSV 或 JSON。");
}
function dialogueEvents(events,o){
  const pairs=[["dialogue_start","dialogue_end"],["lineStart","lineEnd"],["对白开始","对白结束"],["台词开始","台词结束"],["NPC开口","NPC收声"]];
  if((o.enter&&!o.exit)||(!o.enter&&o.exit)||o.enter&&o.enter===o.exit)throw Error("--enter-event 和 --exit-event 需同时提供两个不同的原始事件名。");
  if(o.enter){
    if(o.take&&!events.has(o.enter)&&!o.voice)throw Error("试玩记录没有对白开始事件 "+o.enter+"，请核对实际 ID。");
    return [o.enter,o.exit];
  }
  if(!o.take)return pairs[0];
  const matching=pairs.filter(([a])=>events.has(a));
  if(o.voice&&!matching.length){
    const endings=pairs.filter(([,b])=>events.has(b));
    if(endings.length===1)return endings[0];
    if(!events.size)return pairs[0];
  }
  if(matching.length!==1)throw Error("请用 --enter-event 和 --exit-event 指定日志中的一对对白事件。实际 ID："+[...events].slice(0,12).join("、"));
  return matching[0];
}
function cue(label,track,at,target){return {label,type:"cue",track,at,target,tolerance:.002};}
function ceiling(label,track,from,to,max){return {label,type:"ceiling",track,from,to,max};}
function snap(seconds,bpm,meter,grid){
  if(grid==="immediate")return seconds;
  const step=60/bpm*(grid==="bar"?meter:1);
  return Math.round(Math.ceil(seconds/step-1e-9)*step*1e6)/1e6;
}
function episodes(take,start,ends){
  const out=[];let open=null;
  for(const e of [...take.events].sort((a,b)=>a.at-b.at)){
    if(e.event===start&&open===null)open=e.at;
    if(ends.includes(e.event)&&open!==null){out.push({start:open,stop:e.at,closed:true});open=null;}
  }
  if(open!==null)out.push({start:open,stop:take.duration,closed:false});
  return out;
}
function scenarioPlan(o,audioName){
  let take=o.take?takeFrom(o.take):null;
  if(take&&(!Array.isArray(take.events)||take.events.length>5000||take.events.some(e=>!e||typeof e.event!=="string")))throw Error("游戏记录需要有效的 events 事件列表，最多 5000 项。");
  const baseline={name:"A · 原游戏固定循环",bpm:o.scenario==="dialogue"?60:o.bpm,meter:o.scenario==="dialogue"?4:o.meter??4,initial:{...original},rules:[]};
  let project,labels,checks=[],brief;
  if(o.scenario==="dialogue"){
    const [enter,exit]=dialogueEvents(new Set(take?.events.map(e=>e.event)),o),fade=o.fadeMs/1000;
    labels=Object.fromEntries([[enter,"对白开始"],[exit,"对白结束"]]);
    if(!take){
      const start=o.voiceAt??1.2;
      const end=start+(o.voiceDuration??3);
      take={name:"模拟对白记录",duration:Math.max(8,Math.ceil(end+1)),events:[{at:start,event:enter},{at:end,event:exit}]};
    }
    project={...baseline,name:"B · 对白期间音乐让位",rules:[
      {id:"duck",label:"对白开始时压低原曲",event:enter,grid:"immediate",after:0,fade,layers:{theme:o.duck}},
      {id:"return",label:"对白结束时恢复原曲",event:exit,grid:"immediate",after:0,fade,layers:{theme:1}}]};
    validate(project,take);
    for(const e of episodes(take,enter,[exit])){
      if(e.stop<=e.start)continue;
      checks.push(cue(e.start+" 秒开始让位","theme",e.start,o.duck));
      if(e.start+fade<e.stop-.001)checks.push(ceiling("对白中原曲保持在 "+Math.round(o.duck*100)+"% 以内","theme",e.start+fade,Math.max(e.start+fade,e.stop-.001),o.duck));
      if(e.closed)checks.push(cue(e.stop+" 秒开始恢复","theme",e.stop,1));
    }
    brief="同一首 BGM 全程继续播放。A 保留原音量，B 在对白期间降到 "+Math.round(o.duck*100)+"%，结束后恢复。";
  }else{
    const ref=json(path.join(examples,o.scenario+".session.json"));
    project={...json(path.join(examples,ref.project)),initial:{...original},bpm:baseline.bpm,meter:baseline.meter};
    labels=ref.eventLabels;take??=json(path.join(examples,ref.take));brief=ref.brief;
    validate(project,take);
    const logged=new Set(take.events.map(e=>e.event));
    if(!project.rules.some(r=>logged.has(r.event)))throw Error("记录没有匹配此场景的事件。需要 "+project.rules.map(r=>r.event).join("、")+"；自定义多个事件请建立 session。");
    if(o.scenario==="puzzle"){
      for(const e of episodes(take,"lineStart",["lineEnd"])){
        const ducked=e.start+60/baseline.bpm*.25;
        if(ducked<e.stop)checks.push(ceiling("对白时原曲让位","theme",ducked,e.stop-.000001,.25));
        const due=snap(e.stop,baseline.bpm,baseline.meter,"bar");
        if(e.closed&&due<=take.duration)checks.push(cue("对白后主题在小节恢复","theme",due,.78));
      }
    }else{
      const r=project.rules.find(x=>x.id===(o.scenario==="chase"?"chase":"boost"));
      for(const e of episodes(take,r.event,r.cancelOn)){
        const due=snap(e.start+r.after,project.bpm,project.meter,r.grid);
        if(e.stop>due)checks.push(cue("持续触发后踩拍进鼓","drums",due,r.layers.drums));
        else if(e.stop>e.start)checks.push(ceiling("短暂触发时保持附加鼓静音","drums",e.start,e.stop-.000001,.001));
      }
    }
  }
  return {baseline,project,take,checks,labels,brief,title:audioName+" · "+({dialogue:"对白避让",chase:"追逐",race:"竞速",puzzle:"解谜"})[o.scenario]};
}
function run(file,out,o) {
  file=path.resolve(file);out=path.resolve(out);
  if(fs.existsSync(out))throw Error("目标目录已存在，请给新版本指定新目录。");
  if(!fs.statSync(file).isFile()||![".wav",".mp3",".m4a",".ogg",".flac"].includes(path.extname(file).toLowerCase()))throw Error("请提供 WAV、MP3、M4A、OGG 或 FLAC 音乐文件。");
  const name=path.parse(file).name,fixed=o.scenario==="dialogue";let estimated=false;
  if(!fixed&&!o.bpm){
    const wav=readMix(file),p=estimatePulse(wav);
    if(!p.bpm){
      const guide=saveTimingGuide(out,{title:name,audio:wav.toString("base64"),candidates:p.candidates,meter:o.meter??4});
      return {status:"needs_timing",paths:{timingGuide:guide},candidates:p.candidates};
    }
    o.bpm=p.bpm;estimated=true;
  }
  if(o.voice){
    const speech=readWave(readMix(path.resolve(o.voice)));
    o.voiceDuration=speech.frames/speech.rate;
  }
  const plan=scenarioPlan(o,name);
  let voice;
  if(o.voice){
    const enter=plan.project.rules[0].event;
    const firstStart=plan.take.events.filter(e=>e.event===enter).reduce((n,e)=>Math.min(n,e.at),Infinity);
    const at=o.voiceAt??firstStart, durationSec=o.voiceDuration;
    const failVoice=(message,status,start,end)=>{
      const error=Error(message);
      error.voiceCoverage={status,basis:"decoded-file-duration-including-silence",durationSec,startSec:start,endSec:end,takeDurationSec:plan.take.duration};
      throw error;
    };
    if(!Number.isFinite(at))failVoice("记录没有对白开始事件 "+enter+"，无法定位配音。请提供 --voice-at 秒数，再检查实际覆盖。","needs_alignment",null,null);
    const end=at+durationSec;
    if(o.take&&path.extname(o.take).toLowerCase()===".csv")plan.take.duration=Math.max(plan.take.duration,Math.ceil(end));
    if(end>plan.take.duration+.001)failVoice("配音 "+at+"–"+end+" 秒超出回放范围 0–"+plan.take.duration+" 秒，请核对起点或补足回放。","outside_take",at,end);
    voice={at,gain:1};
  }
  const scratch=fs.mkdtempSync(path.join(os.tmpdir(),"import-bgm-"));
  try{
    const put=(n,v)=>fs.writeFileSync(path.join(scratch,n),JSON.stringify(v,null,2));
    put("a.json",plan.baseline);put("b.json",plan.project);put("take.json",plan.take);
    const audioOptions=fixed?{fixed:true,offset:o.offset??0,seconds:o.seconds??(o.bars?o.bars*(o.meter??4)*60/o.bpm:undefined)}:{offset:o.offset??0,bars:o.bars};
    put("session.json",{title:plan.title,brief:plan.brief,baseline:"a.json",project:"b.json",take:"take.json",audioOptions,voice,
      eventLabels:plan.labels,checks:plan.checks,duration:plan.take.duration});
    const result=build(path.join(scratch,"session.json"),out,{audio:file,...(o.take?{take:path.resolve(o.take)}:{}),...(o.voice?{voice:path.resolve(o.voice)}:{})});
    const at=n=>path.join(out,n);
    const paths={studio:at("studio.html"),report:at("report.json"),originalLoop:at("audio/theme.wav"),baselineWav:at("A-回放.wav"),
      adaptiveWav:at("B-回放.wav"),session:at("session.json"),integration:at("接入游戏.md")};
    if(fixed){paths.runtime=at("game/existing-bgm.js");paths.binding=at("game/用现有配乐接入.md");paths.config=at("game/dialogue-config.json");}
    else paths.runtime=at("game/runtime.js");
    if(o.voice){
      paths.baselineWithVoice=at("A-带对白试听.wav");paths.adaptiveWithVoice=at("B-带对白试听.wav");
      paths.voiceSource=at(result.report.voiceCoverage.file);
    }
    const decoded=readWave(fs.readFileSync(paths.originalLoop)),report=result.report;
    return {status:report.project.passed===report.project.total?"ready":"checks_failed",paths,
      audio:{input:path.basename(file),clock:result.audio.clock,bpm:fixed?null:o.bpm,tempoSource:fixed?"unused":estimated?"estimated":"provided",
        offsetSec:result.audio.source.offsetSec,excerptSec:result.audio.source.excerptSec,channels:decoded.channels,sampleRate:decoded.rate,
        inputEncoding:result.audio.source.inputEncoding,decoder:result.audio.source.decoder,
        originalPcmPreserved:result.audio.source.originalPcmPreserved,decodedPcmPreserved:result.audio.source.decodedPcmPreserved,
        excerptPcmSha256:crypto.createHash("sha256").update(decoded.pcm).digest("hex")},
      events:{source:o.take?"user":"simulated",count:plan.take.events.length},
      checks:{baseline:report.baseline.passed,adaptive:report.project.passed,total:report.project.total},voiceCoverage:report.voiceCoverage};
  }finally{fs.rmSync(scratch,{recursive:true,force:true});}
}
if(require.main===module){
  let result;
  try{const [file,out,...args]=process.argv.slice(2);if(!file||!out)throw Error("用法：node import-bgm.js 音乐文件 新目录 [--scenario dialogue|chase|race|puzzle] [--take 试玩.csv]");
    result=run(file,out,getOptions(args));}
  catch(e){result={status:"error",message:e.message,voiceCoverage:e.voiceCoverage};}
  console.log(JSON.stringify(result));process.exitCode={ready:0,error:1,needs_timing:2,checks_failed:3}[result.status];
}
module.exports={run,getOptions};
