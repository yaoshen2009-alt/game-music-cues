"use strict";

const fs=require("node:fs");
const path=require("node:path");
const {localAsset}=require("./melody");
const {buildStems}=require("./director-audio");
const {review,render}=require("./studio-report");
const {readTakeCSV}=require("./event-log");
const {tracks}=require("./mix-plan");
const root=path.join(__dirname,"..");
const json=(file)=>JSON.parse(fs.readFileSync(file,"utf8").replace(/^\uFEFF/,""));
const source=name=>fs.readFileSync(path.join(root,name),"utf8");
function safeJSON(value) {
  return JSON.stringify(value).replace(/[<>&\u2028\u2029]/g,c=>"\\u"+c.charCodeAt(0).toString(16).padStart(4,"0"));
}
function inject(name,parts) {
  const template=source("assets/"+name);
  for(const key of Object.keys(parts)) {
    if(template.split(key).length!==2) throw Error("模板缺少唯一标记 "+key);
  }
  return template.replace(new RegExp(Object.keys(parts).join("|"),"g"),key=>parts[key]);
}
function loadSession(file,overrides={}) {
  file=path.resolve(file);
  const config=json(file);
  if(!config||typeof config.title!=="string"||!config.title.trim())throw Error("session 需要关卡标题 title。");
  const asset=key=>overrides[key]?path.resolve(overrides[key]):localAsset(file,config[key]);
  const baseline=json(asset("baseline")),project=json(asset("project")),takeFile=asset("take");
  const take=path.extname(takeFile).toLowerCase()===".csv"?
    readTakeCSV(fs.readFileSync(takeFile,"utf8"),config.duration,path.parse(takeFile).name):json(takeFile);
  if(!Number.isFinite(take.duration)||take.duration<=0||take.duration>180||!Array.isArray(take.events)||take.events.length>5000)
    throw Error("每个回放支持 0 至 180 秒内的一段正时长记录，最多 5000 个事件。较长关卡请选一段遭遇。");
  if(baseline.bpm!==project.bpm||baseline.meter!==project.meter)throw Error("A/B 使用同一音乐，两个工程的速度和拍号应一致。");
  const checks=overrides.checks?json(path.resolve(overrides.checks)):(config.checks??[]);
  const report={title:config.title,take:take.name,duration:take.duration,events:take.events.length,
    baseline:review(baseline,take,checks),project:review(project,take,checks)};
  return {config,baseline,project,take,takeFile,checks,report,audio:asset("audio")};
}
function formatReport(report) {
  const lines=["# "+report.title+" · 配乐验收","","同一份试玩记录 · "+report.events+" 个游戏事件 · "+report.duration+" 秒。","","| 验收条件 | A 原方案 | B 修改方案 |","|---|---|---|"];
  const display=c=>{
    const unit=c.type==="cue"?" 秒":"%";
    const value=c.reason==="outside-take"?"超出本次回放":c.actual===null?"未触发":Number((c.actual*(unit==="%"?100:1)).toFixed(3))+unit;
    return (c.passed?"通过":"未通过")+" · "+value;
  };
  for(let i=0;i<report.project.total;i++) {
    const current=report.project.checks[i];
    lines.push("| "+current.label.replace(/[|\r\n]/g," ")+" | "+display(report.baseline.checks[i])+" | "+display(current)+" |");
  }
  lines.push("","A 通过 "+report.baseline.passed+"/"+report.baseline.total+"，B 通过 "+report.project.passed+"/"+report.project.total+"。","","百分比是指定声部在检查窗口内的最大轨道推子值。时间是音乐动作开始的时刻；最终听感需由创作者决定。完整事件、取消原因与淡变参数见 report.json。");
  if(report.voiceCoverage){
    const v=report.voiceCoverage,label={covered:"全句在避让窗口内",partial:"仅部分时段在避让窗口内",uncovered:"配音全程缺少避让"}[v.status];
    lines.push("","## 独立对白录音","","配音位于 "+v.startSec+"–"+v.endSec+" 秒，文件时长 "+v.durationSec+" 秒（含静音）。"+label+"。",
      "窗口从 B 方案发出压低动作起，到发出恢复动作时结束，包含起始淡变。时间容差为 1 毫秒。台词清晰度请对听带对白的 A/B 回放。");
    if(v.warning)lines.push("",v.warning);
  }
  return lines.join("\n")+"\n";
}
function build(file,out,opts={}) {
  out=path.resolve(out);
  if(fs.existsSync(out))throw Error("交付目录已存在，请给新版本取一个新目录名。");
  const {config,baseline,project,take,takeFile,checks,report,audio}=loadSession(file,opts);
  const bank=buildStems(audio,{bpm:project.bpm,meter:project.meter,...config.audioOptions});
  if(bank.bpm!==project.bpm||bank.meter!==project.meter)throw Error("素材与规则使用的 BPM 或拍号不一致。");
  const embedded=Object.fromEntries(tracks.map(k=>[k,bank.stems[k].toString("base64")]));
  const clock=bank.clock??bank.source?.clock??config.clock??"beats";
  const origin=["recording","fixed-recording"].includes(bank.source?.type)?bank.source:undefined;
  const data={title:config.title,brief:config.brief??"",baseline,project,take,roles:bank.roles,
    clock,audioTitle:bank.title,audioSource:bank.source,
    eventLabels:config.eventLabels??{},sourceType:origin?"mix":bank.sourceType,masterGain:bank.masterGain,checks,stems:embedded};
  const parent=path.dirname(out);
  fs.mkdirSync(parent,{recursive:true});
  const temp=fs.mkdtempSync(path.join(parent,".studio-"));
  const write=(n,content)=>fs.writeFileSync(path.join(temp,n),content);
  const put=(n,value)=>write(n,JSON.stringify(value,null,2)+"\n");
  try{
    for(const folder of ["audio","game"])fs.mkdirSync(path.join(temp,folder));
    write("studio.html",inject("director.html",{__DIRECTOR_RULES__:["director","mix-plan","studio-assess","drum-voice","music-import"].map(n=>source("scripts/"+n+".js")).join("\n"),__DIRECTOR_DATA__:safeJSON(data)}));
    const files={};
    for(const id of tracks){files[id]="audio/"+id+".wav";write(files[id],bank.stems[id]);}
    for(const [id,pr] of [["A",baseline],["B",project]]) {
      const run=id==="A"?report.baseline:report.project;
      write(id+"-回放.wav",render(pr,take,run.changes,bank));
    }
    put("A.json",baseline); put("B.json",project);put("take.json",take);
    put("audio.stems.json",{title:bank.title,bpm:bank.bpm,meter:bank.meter,clock,origin,roles:bank.roles,stems:files});
    const voiceInput=opts.voice?path.resolve(opts.voice):config.voice?.file?localAsset(file,config.voice.file):null;
    const voicePreview=require("./dialogue-preview");
    const voice=voiceInput?voicePreview.writeVoicePreview(temp,voiceInput,config.voice.at,config.voice.gain):undefined;
    if(voice)report.voiceCoverage=voicePreview.coverage(voice,project,take,report.project.changes);
    put("session.json",{title:data.title,brief:data.brief,clock,audio:"audio.stems.json",baseline:"A.json",project:"B.json",take:"take.json",eventLabels:data.eventLabels,checks,voice});
    put("report.json",report);write("验收.md",formatReport(report));
    const gameData="globalThis.GameCueBank="+safeJSON({project,stems:embedded,masterGain:bank.masterGain,roles:bank.roles,eventLabels:data.eventLabels})+";\n";
    write("game/bank.js",gameData);
    write("game/director.js",source("scripts/director.js"));write("game/runtime.js",source("scripts/game-cue-runtime.js"));
    write("game/index.html",source("assets/game-events.html"));
    require("./dialogue-handoff").writeExistingBinding(path.join(temp,"game"),project,clock);
    require("./studio-handoff").writeHandoff(temp,{audio,takeFile,bank,config,project,checks,voice},source("references/director.md"));
    fs.renameSync(temp,out);
  }finally{if(fs.existsSync(temp))fs.rmSync(temp,{recursive:true,force:true});}
  return {out,report,audio:{title:bank.title,source:bank.source,roles:bank.roles,masterGain:bank.masterGain,bars:bank.bars,clock}};
}
function main(args) {
  const [command,arg,...rest]=args;
  if(command==="compose") {
    if(!arg||rest.length!==1)throw Error("用法：studio.js compose 音乐意图.json 新谱面.json。");
    const score=require("./theme-sketch").compose(json(arg));
    fs.mkdirSync(path.dirname(path.resolve(rest[0])),{recursive:true});
    fs.writeFileSync(rest[0],JSON.stringify(score,null,2)+"\n",{flag:"wx"});
    console.log(score.title+" · "+score.notes.length+" 个可编辑音符 · "+path.resolve(rest[0]));
    return;
  }
  if(!["demo","build","verify"].includes(command)||!arg) throw Error("用法：studio.js demo chase|race|puzzle 新目录，或 build session.json 新目录，或 verify session.json。可加 --project B.json、--take 游戏.csv、--checks 验收.json。");
  if(command==="demo"&&!["chase","race","puzzle"].includes(arg))throw Error("内置样例为 chase、race、puzzle。");
  const file=command==="demo"?path.join(root,"examples","director",arg+".session.json"):arg;
  const out=command==="verify"?null:rest.shift();
  if(command!=="verify"&&!out)throw Error("请填写新的交付目录。");
  const opts={};
  for(let i=0;i<rest.length;i+=2){
    if(!["--audio","--baseline","--project","--take","--checks"].includes(rest[i])||!rest[i+1])throw Error("缺少或不支持的参数 "+rest[i]);
    opts[rest[i].slice(2)]=rest[i+1];
  }
  const run=out?build(file,out,opts):loadSession(file,opts);
  console.log(formatReport(run.report));
  if(out)console.log("打开 "+path.join(run.out,"studio.html")+"\n游戏接入验证 "+path.join(run.out,"game","index.html"));
  if(run.report.project.passed<run.report.project.total)process.exitCode=3;
}
if(require.main===module){try{main(process.argv.slice(2));}catch(e){console.error("配乐工作台："+e.message);process.exitCode=1;}}
module.exports={loadSession,build,formatReport};
