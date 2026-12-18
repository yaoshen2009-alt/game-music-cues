"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {execFileSync} = require("node:child_process");
const {readScore} = require("./melody");
const {arrange} = require("./arrange");
const {adaptMix} = require("./adapt-mix");
const {estimatePulse} = require("./pulse");

function fail(message) { throw new Error(message); }
function safeJSON(value) {
  return JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, ch =>
    "\\u" + ch.charCodeAt(0).toString(16).padStart(4, "0"));
}
function sourceText(name) { return fs.readFileSync(path.join(__dirname, "..", name), "utf8"); }
function template(name, replacements) {
  const raw = sourceText("assets/" + name);
  for (const token of Object.keys(replacements)) {
    if (raw.split(token).length !== 2) fail("模板标记缺失或重复 " + token);
  }
  return raw.replace(new RegExp(Object.keys(replacements).join("|"), "g"), key => replacements[key]);
}
function encode(bank) {
  return Object.fromEntries(Object.entries(bank).map(([key,bytes]) => [key,bytes.toString("base64")]));
}
function saveTimingGuide(out, data) {
  const html = template("tap-tempo.html", {__TEMPO_DATA__: safeJSON(data)});
  fs.mkdirSync(path.dirname(out), {recursive:true});
  for (let version = 1; ; version++) {
    const filename = out + "-节拍确认" + (version === 1 ? "" : "-" + version) + ".html";
    try {
      fs.writeFileSync(filename, html, {flag:"wx"});
      return filename;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
  }
}
function readJSON(file) {return JSON.parse(fs.readFileSync(file,"utf8").replace(/^\uFEFF/,""));}
function validSettings(file) {
  const defaults={grid:"beat",fadeBeats:1,intensity:1};
  if(!file) return defaults;
  const v=readJSON(file);
  if(!v||!["beat","bar"].includes(v.grid)||!Number.isFinite(v.fadeBeats)||v.fadeBeats<0||v.fadeBeats>4||
     !Number.isFinite(v.intensity)||v.intensity<0||v.intensity>1) fail("调音参数需要 grid、fadeBeats（0–4）和 intensity（0–1）。");
  return {grid:v.grid,fadeBeats:v.fadeBeats,intensity:v.intensity};
}
const audioFormats = new Set([".wav",".mp3",".ogg",".flac",".m4a"]);
function validateTiming({bpm,meter,bars,offset}) {
  if (bpm !== undefined && (!Number.isFinite(bpm) || bpm < 50 || bpm > 210)) fail("BPM 范围是 50 至 210。");
  if (meter !== undefined && ![3,4].includes(meter)) fail("请选择 3/4 或 4/4 拍。");
  if (bars !== undefined && (!Number.isInteger(bars) || bars < 1 || bars > 16)) fail("请选择 1 至 16 个完整小节。");
  if (offset !== undefined && (!Number.isFinite(offset) || offset < 0)) fail("请用非负秒数指定小节起点。");
}
// Inspect RIFF headers only. A long 24-bit/float original does not have to be
// loaded into memory merely to decide that the local decoder must read it.
function wavEncoding(file, fileSize) {
  const fd=fs.openSync(file,"r"), header=Buffer.alloc(40);
  function read(offset, length) {
    if(fs.readSync(fd,header,0,length,offset)!==length) fail("WAV 文件截断，请重新导出音频。");
  }
  try {
    read(0,12);
    if(header.toString("ascii",0,4)!=="RIFF" || header.toString("ascii",8,12)!=="WAVE")
      fail("请提供 RIFF/WAVE 音频，或重新导出单声道、立体声 PCM WAV。");
    const end=8+header.readUInt32LE(4);
    if(end>fileSize) fail("WAV 文件截断，请重新导出音频。");
    let format,dataSize;
    for(let pos=12;pos<end;){
      if(pos+8>end) fail("WAV 块头不完整。");
      read(pos,8);
      const id=header.toString("ascii",0,4),size=header.readUInt32LE(4),start=pos+8;
      pos=start+size+size%2;
      if(pos>end) fail("WAV 块长度无效。");
      if(id==="data") {
        if(dataSize!==undefined||!size) fail("需要一段非空 WAV 音频。");
        dataSize=size;
      } else if(id==="fmt "){
        if(format||size<16) fail("WAV 格式块不完整或重复。");
        read(start,Math.min(size,40));
        const channels=header.readUInt16LE(2),rate=header.readUInt32LE(4),stride=header.readUInt16LE(12),bits=header.readUInt16LE(14);
        let tag=header.readUInt16LE(0),valid=bits;
        if(tag===65534 && size>=40 && header.readUInt16LE(16)>=22 && header.toString("hex",28,40)==="00001000800000aa00389b71"){
          tag=header.readUInt32LE(24);valid=header.readUInt16LE(18);
        }
        const pcm=tag===1&&[16,24,32].includes(bits)&&valid>0&&valid<=bits;
        const floating=tag===3&&bits===32&&valid===32;
        if(!pcm&&!floating) fail("此 WAV 编码未支持。请导出为 PCM16、PCM24 或 32 位浮点 WAV。");
        if(![1,2].includes(channels)||rate<8000||rate>96000) fail("请导出单声道或立体声、8 至 96 kHz 的 WAV。");
        if(stride!==channels*bits/8||header.readUInt32LE(8)!==rate*stride) fail("WAV 帧宽或采样率不一致。");
        format={name:floating?"float32":"pcm"+valid,direct:pcm&&bits===16&&valid===16,stride};
      }
    }
    if(!format || !dataSize || dataSize%format.stride) fail("WAV 缺少完整的格式或采样帧。");
    return format;
  } finally {fs.closeSync(fd);}
}

function loadMix(file) {
  const stat=fs.statSync(file);
  if (!stat.isFile()) fail("请指定已有音频文件。");
  const ext=path.extname(file).toLowerCase();
  const format=ext===".wav"?wavEncoding(file,stat.size):null;
  if(format?.direct) return {wav:fs.readFileSync(file),source:{inputEncoding:format.name,originalPcmPreserved:true}};
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "game-music-wav-"));
  try {
    const wav = path.join(scratch,"decoded.wav");
    execFileSync("ffmpeg", ["-nostdin","-v","error","-protocol_whitelist","file,pipe",...(format?["-f","wav"]:[]),"-i",file,
      "-map","0:a:0","-vn","-c:a","pcm_s16le","-f","wav",wav], {stdio:"pipe",windowsHide:true});
    return {wav:fs.readFileSync(wav),source:{inputEncoding:format?.name??ext.slice(1),decoder:"ffmpeg",
      decodedPcmPreserved:true,originalPcmPreserved:false}};
  } catch (error) {
    if (error.code === "ENOENT") fail("本机没有 FFmpeg。请将音乐导出为 16 位 PCM WAV 后再试。");
    fail("音频解码失败，请检查文件或改用 16 位 PCM WAV。");
  } finally { fs.rmSync(scratch,{recursive:true,force:true}); }
}
function readMix(file) {return loadMix(file).wav;}
function generate(file, destination, options={}) {
  const input = path.resolve(file), out = path.resolve(destination);
  if (fs.existsSync(out)) fail("交付目录已经存在，请选择新的目录。");
  const ext = path.extname(input).toLowerCase();
  const defaults=validSettings(options.settings);
  const {settings:settingsPath,...timingOptions}=options;
  let score, result;
  if (audioFormats.has(ext)) {
    validateTiming(timingOptions);
    const {wav,source}=loadMix(input);
    let pulse;
    if (options.bpm === undefined || options.calibrate) {
      pulse = estimatePulse(wav);
      if (!pulse.bpm || options.calibrate) {
        const data={title:path.parse(input).name,audio:wav.toString("base64"),candidates:pulse.candidates,meter:options.meter??4};
        const guideFile=saveTimingGuide(out,data);
        return {kind:"timing-required",guideFile,candidates:pulse.candidates};
      }
    }
    ({score,result} = adaptMix(wav,{title:path.parse(input).name,bpm:options.bpm??pulse.bpm,
      beatsPerBar:options.meter??4, bars:options.bars, offsetSec:options.offset??0}));
    Object.assign(result.arrangement.source,source);
    result.arrangement.tempoSource=pulse?"estimated":"provided";
    if (pulse) result.arrangement.tempoEstimate=pulse;
  } else {
    if (![".json",".mid",".midi"].includes(ext)) fail("支持背景音乐、单声部 MIDI 或旋律 JSON。");
    if (Object.keys(timingOptions).length) fail("旋律工程的速度和拍号由输入谱面提供，请将参数写入工程。");
    score=readScore(input);
    result=arrange(score);
  }
  const data={title:score.title,bpm:score.bpm,beatsPerBar:score.beatsPerBar,bars:score.bars,
    notes:score.notes,root:score.root,mode:score.mode,settings:defaults,sourceType:score.sourceType==="mix"?"mix":"melody",
    arrangement:result.arrangement,tracks:encode(result.tracks),stingers:encode(result.stingers),midi:encode(result.midi)};
  const player=sourceText("scripts/player.js");
  const scriptData=safeJSON(data);
  const stage=template("conductor.html",{__REMIX_DATA__:scriptData,__REMIX_PLAYER__:player});
  const pack={...data,midi:{}};
  const gameSource="globalThis.GameMusicScore = "+safeJSON(pack)+";\n";
  const demo=template("harbor.html",{__DEMO_DATA__:gameSource,__DEMO_PLAYER__:player});
  fs.mkdirSync(path.dirname(out),{recursive:true});
  const temp=fs.mkdtempSync(path.join(path.dirname(out),".remix-"));
  const write=(name,contents)=>fs.writeFileSync(path.join(temp,name),contents);
  const writeJSON=(name,contents)=>write(name,JSON.stringify(contents,null,2)+"\n");
  try {
    for (const dir of ["audio","game"]) fs.mkdirSync(path.join(temp,dir));
    if(Object.keys(result.midi).length) fs.mkdirSync(path.join(temp,"midi"));
    for(const [id,bytes] of Object.entries({...result.tracks,...result.stingers})) write("audio/"+id+".wav",bytes);
    for(const [id,bytes] of Object.entries(result.midi)) write("midi/"+id+".mid",bytes);
    write("stage.html",stage); write("game-demo.html",demo);
    write("game/player.js",player); write("game/score.js",gameSource);
    writeJSON("score.json",score); writeJSON("arrangement.json",result.arrangement);
    writeJSON("settings.json",defaults); write("接入游戏.md",sourceText("references/integration.md"));
    if(fs.existsSync(out)) fail("输出目录已被占用，请改用新目录。");
    fs.renameSync(temp,out);
  } finally {if(fs.existsSync(temp)) fs.rmSync(temp,{recursive:true,force:true});}
  return {data,destination:out};
}
if (require.main===module) {
  try {
    const [file,destination,...args]=process.argv.slice(2);
    if (!file||!destination) fail("用法：node remix.js <音乐或旋律> <新的输出目录> [--bpm 120] [--meter 4] [--offset 0] [--bars 4] [--timing 拍点.json] [--calibrate] [--settings 调音.json]");
    const options={};
    for(let i=0;i<args.length;) {
      const flag=args[i++];
      if(flag==="--calibrate"){options.calibrate=true;continue;}
      const value=args[i++];
      if(value === undefined) fail("请为参数提供一个值："+flag);
      if(flag==="--settings"){options.settings=value;continue;}
      if(flag==="--timing"){
        const t=readJSON(value);
        if(!t||!Number.isFinite(t.bpm)||!Number.isFinite(t.offset)||t.offset<0||![3,4].includes(t.meter)) fail("节拍参数应包含 bpm、3或4拍的 meter 和非负 offset。");
        Object.assign(options,{bpm:t.bpm,meter:t.meter,offset:t.offset});continue;
      }
      if(!["--bpm","--meter","--offset","--bars"].includes(flag) || !value.trim() ||
         !Number.isFinite(Number(value))) fail("未知参数或无效数字："+flag);
      options[flag.slice(2)]=Number(value);
    }
    const run=generate(file,destination,options);
    if(run.kind==="timing-required"){
      console.log("请确认音乐节拍。打开 "+run.guideFile+" 听原曲并打拍，保存 timing.json，再使用 --timing <文件路径> 生成。");
      process.exitCode=2;
    }else{
      const {data,destination:out}=run;
      console.log(data.title+" · "+data.bpm+" BPM · "+data.bars+" 小节\n试听："+path.join(out,"stage.html")+"\n游戏："+path.join(out,"game-demo.html"));
    }
  } catch(error){console.error("生成失败："+error.message);process.exitCode=1;}
}
module.exports={generate,estimatePulse,readMix,loadMix,saveTimingGuide};
