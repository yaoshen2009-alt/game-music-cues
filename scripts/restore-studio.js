"use strict";

const fs = require("node:fs");
const path = require("node:path");
const {validate} = require("./director");
const {tracks} = require("./mix-plan");
const {readWave} = require("./adapt-mix");
const {headroom} = require("./music-import");
const {build} = require("./studio");

const MiB = 1024*1024;
const maxPageBytes = 140*MiB;
const maxTrackBytes = 32*MiB;
function ensure(condition, message) { if (!condition) throw Error(message); }
function object(value) { return value !== null && typeof value === "object" && !Array.isArray(value); }
function label(value, field) {
  ensure(typeof value === "string" && value.trim() && value.length<=1024, field+"需要有效名称。");
  return value;
}

// Only the inert JSON data island is read. Skip comments and other raw-text
// elements, so strings inside another script cannot stand in for the data tag.
function readIsland(html) {
  const open = /<!--|<(script|style|title|textarea)(?=[\s>])/gi;
  const closers = Object.fromEntries(["script","style","title","textarea"].map(
    name=>[name,new RegExp("</"+name+"\\s*>","gi")]));
  let found, match;
  while ((match=open.exec(html))) {
    if (!match[1]) {
      const end=html.indexOf("-->",open.lastIndex);
      ensure(end>=0,"工作台 HTML 注释不完整。");
      open.lastIndex=end+3;
      continue;
    }
    const tag=match[1].toLowerCase(), start=open.lastIndex;
    let quote="",pos=start;
    for(;pos<html.length&&pos-start<=8192;pos++) {
      const char=html[pos];
      if(quote){if(char===quote)quote="";}
      else if(char==="'"||char==='"')quote=char;
      else if(char===">")break;
    }
    ensure(html[pos]===">"&&pos-start<=8192,"工作台标签过长或未闭合。");
    const closer=closers[tag];
    closer.lastIndex=pos+1;
    const close=closer.exec(html);
    ensure(close,"工作台中的 "+tag+" 标签缺少结束位置。");
    open.lastIndex=closer.lastIndex;
    if(tag!=="script")continue;
    const attrs=Object.create(null);
    for(const a of html.slice(start,pos).matchAll(/([^\s"'=<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)){
      const key=a[1].toLowerCase();
      if(key!=="id"&&key!=="type"&&key!=="src")continue;
      ensure(!Object.hasOwn(attrs,key),"工作台 script 中出现重复属性 "+key+"。");
      attrs[key]=a[2]??a[3]??a[4]??"";
    }
    if(attrs.id!=="data"||attrs.type?.trim().toLowerCase()!=="application/json")continue;
    ensure(!Object.hasOwn(attrs,"src"),"工作台数据需要内嵌在此 HTML 文件中。");
    ensure(found===undefined,"发现多个工作台数据块，请选择从工作台导出的原文件。");
    found=html.slice(pos+1,close.index);
  }
  ensure(found!==undefined,"未找到工作台导出的 JSON 数据。请选择“保存可再次打开的工作台”生成的 HTML。");
  return found;
}

function embeddedWave(s,id) {
  ensure(typeof s==="string" && s.length>=60 && s.length<=4*Math.ceil(maxTrackBytes/3) &&
    s.length%4===0 && !/[^A-Za-z0-9+/=]/.test(s), id+" 的音频编码无效或超过限制。");
  const padding=s.indexOf("=");
  if(padding!==-1) ensure(padding>=s.length-2 && /^={1,2}$/.test(s.slice(padding)),id+" 的 Base64 填充无效。");
  const bytes=Buffer.from(s,"base64");
  ensure(bytes.length<=maxTrackBytes && bytes.length===8+bytes.readUInt32LE(4),id+" 的 WAV 长度不一致。");
  const pcm=readWave(bytes);
  return {bytes,pcm};
}

function restore(input,destination) {
  const file=path.resolve(input), out=path.resolve(destination);
  ensure(!fs.existsSync(out),"交付目录已存在，请使用新目录。");
  const stat=fs.statSync(file);
  ensure(stat.isFile()&&stat.size>0&&stat.size<=maxPageBytes,"请选择不超过 140 MiB 的独立工作台 HTML。");
  const raw=readIsland(fs.readFileSync(file,"utf8"));
  const d=JSON.parse(raw);
  ensure(object(d)&&object(d.stems)&&Object.keys(d.stems).length===tracks.length &&
    tracks.every(k=>Object.hasOwn(d.stems,k)&&typeof d.stems[k]==="string"),"工作台需要完整内嵌四条音轨。");
  ensure(raw.length-tracks.reduce((sum,k)=>sum+d.stems[k].length,0)<=4*MiB,"工作台规则和事件数据过大。");
  const title=label(d.title,"关卡"), audioTitle=label(d.audioTitle??title,"音乐");
  const clock=d.clock??"beats";
  ensure(clock==="seconds"||clock==="beats","工作台 clock 需要是 seconds 或 beats。");
  ensure(object(d.take)&&Array.isArray(d.take.events)&&d.take.events.length<=5000&&
    Number.isFinite(d.take.duration)&&d.take.duration>0&&d.take.duration<=180,"回放最多 180 秒和 5000 个事件。");
  ensure(Array.isArray(d.checks??[])&&(d.checks??[]).length<=1024,"工作台检查清单无效或过长。");
  for(const p of [d.baseline,d.project]){
    ensure(object(p)&&Array.isArray(p.rules)&&p.rules.length<=1024,"工作台规则清单无效或过长。");
    validate(p,d.take);
  }
  ensure(d.baseline.bpm===d.project.bpm&&d.baseline.meter===d.project.meter,"两版工程的速度和拍号不一致。");
  if(clock==="seconds")ensure(d.project.bpm===60&&d.project.meter===4,"按秒计时的工作台网格无效。");
  const buffers={};
  let format;
  for(const id of tracks) {
    const {bytes,pcm}=embeddedWave(d.stems[id],id);
    if(!format)format=pcm;
    ensure(pcm.rate===format.rate&&pcm.channels===format.channels&&pcm.frames===format.frames,"四条轨的时长、声道或采样率不一致。");
    buffers[id]=bytes;
  }
  ensure(format.frames/format.rate<=60,"工作台循环最多 60 秒，请选择需要的音乐片段。");
  const gain=clock==="seconds"?1:headroom(buffers);
  ensure(d.masterGain===undefined || Number.isFinite(d.masterGain)&&Math.abs(d.masterGain-gain)<1e-8,
    "工作台总线增益与所保存的音轨不匹配，请重新保存。");
  const parent=path.dirname(out);
  fs.mkdirSync(parent,{recursive:true});
  const tmp=fs.mkdtempSync(path.join(parent,".restore-input-"));
  const json=(name,data)=>fs.writeFileSync(path.join(tmp,name),JSON.stringify(data),"utf8");
  try{
    const names={};
    for(const id of tracks) {names[id]=id+".wav";fs.writeFileSync(path.join(tmp,names[id]),buffers[id]);}
    const origin=["recording","fixed-recording"].includes(d.audioSource?.type)?d.audioSource:undefined;
    json("audio.stems.json",{title:audioTitle,clock,bpm:d.project.bpm,meter:d.project.meter,roles:d.roles??{},stems:names,origin});
    json("A.json",d.baseline);json("B.json",d.project);json("take.json",d.take);
    ensure(d.brief===undefined||typeof d.brief==="string","关卡说明应为文本。");
    ensure(d.eventLabels===undefined||object(d.eventLabels)&&Object.values(d.eventLabels).every(v=>typeof v==="string"),"游戏事件显示名应为文本。");
    json("session.json",{title,brief:d.brief??"",clock,eventLabels:d.eventLabels??{},baseline:"A.json",project:"B.json",
      take:"take.json",audio:"audio.stems.json",checks:d.checks??[]});
    return build(path.join(tmp,"session.json"),out);
  }finally{fs.rmSync(tmp,{recursive:true,force:true});}
}

if(require.main===module) {
  try{
    const args=process.argv.slice(2);
    ensure(args.length===2,"用法：node restore-studio.js <保存的工作台.html> <新的交付目录>");
    const {out,report,audio}=restore(...args);
    const passed=report.project.passed===report.project.total;
    const paths={studio:path.join(out,"studio.html"),
      report:path.join(out,"report.json"),runtime:path.join(out,"game/runtime.js"),integration:path.join(out,"接入游戏.md"),
      originalLoop:path.join(out,"audio/theme.wav"),baselineWav:path.join(out,"A-回放.wav"),adaptiveWav:path.join(out,"B-回放.wav"),
      session:path.join(out,"session.json"),game:path.join(out,"game/index.html")};
    if(fs.existsSync(path.join(out,"game/existing-bgm.js"))){
      paths.runtime=path.join(out,"game/existing-bgm.js");paths.binding=path.join(out,"game/用现有配乐接入.md");
      paths.config=path.join(out,"game/dialogue-config.json");
    }
    console.log(JSON.stringify({status:passed?"ready":"checks_failed",paths,
      checks:{baseline:report.baseline.passed,adaptive:report.project.passed,total:report.project.total},audio}));
    if(!passed)process.exitCode=3;
  }catch(error){console.log(JSON.stringify({status:"error",message:error.message}));process.exitCode=1;}
}
module.exports={restore};
