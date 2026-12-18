"use strict";

const fs=require("node:fs"),path=require("node:path");
const {readTakeCSV}=require("./event-log");
const {localAsset}=require("./melody");
const {decode,excerpt,alignVoice,fixedDuck,writeTakes}=require("./focus-audio");
const {plan,profiles}=require("./focus-plan");
const {writePage}=require("./signal-page");

const files={original:"A-原混音.wav",fixed:"B-全曲避让.wav",adaptive:"C-频段避让.wav",musicOnly:"C-仅音乐.wav"};
const readJSON=f=>JSON.parse(fs.readFileSync(f,"utf8").replace(/^\uFEFF/,""));
const writeJSON=(f,obj)=>fs.writeFileSync(f,JSON.stringify(obj,null,2)+"\n");
const ms=n=>Math.round(n*1000)/1000;
function check(ok,message){if(!ok)throw Error(message);}
function bounded(n,min,max,label){check(Number.isFinite(n)&&n>=min&&n<=max,label+" 超出范围。");return n;}
function eventTimes(o) {
  if(!o.take) {
    check(!o.enter&&!o.exit&&o.logFrom===undefined,"指定日志起点或事件名还需提供试玩日志。");
    return {at:o.at??.6,release:o.release,timingSource:o.release!==undefined?"specified-interval":"voice-file-duration"};
  }
  check(o.at===undefined&&o.release===undefined,"使用日志时请只指定事件名，不另填起止秒数。");
  check(typeof o.enter==="string"&&typeof o.exit==="string"&&o.enter&&o.exit&&o.enter!==o.exit,"请给出日志里的两个不同事件名。");
  const ext=path.extname(o.take).toLowerCase();
  check([".csv",".json"].includes(ext),"日志格式应为 CSV 或包含 events 的 JSON。");
  const log=ext===".csv"?readTakeCSV(fs.readFileSync(o.take,"utf8")):readJSON(o.take);
  check(Array.isArray(log.events)&&log.events.length<=5000&&log.events.every(e=>e&&Number.isFinite(e.at)&&e.at>=0&&typeof e.event==="string"),"无效事件记录。");
  const events=[...log.events].sort((a,b)=>a.at-b.at),starts=events.filter(e=>e.event===o.enter);
  const ordinal=o.occurrence??1;
  check(Number.isInteger(ordinal)&&ordinal>=1&&ordinal<=starts.length,"日志没有请求的第 "+ordinal+" 次开始事件。");
  const start=starts[ordinal-1], stop=events.slice(events.indexOf(start)+1).find(e=>e.event===o.exit||e.event===o.enter);
  check(stop&&stop.event===o.exit&&stop.at>start.at,"这句对白缺少可唯一配对的结束事件，请提供本次遭遇的起止时间。");
  const base=bounded(o.logFrom??0,0,start.at,"日志选段起点");
  return {at:start.at-base,release:stop.at-base,timingSource:"game-log",
    events:{enter:o.enter,exit:o.exit,occurrence:ordinal,logFrom:base,absoluteStartSec:start.at,absoluteReleaseSec:stop.at,file:path.basename(o.take)}};
}
function intervals(frames,duration,hop,predicate) {
  const groups=[];let span=null;
  for(const f of frames){
    if(!predicate(f)){span=null;continue;}
    const start=Math.max(0,f.t-hop/2),end=Math.min(duration,f.t+hop/2);
    if(end<=start)continue;
    if(!span){span={startSec:ms(start),endSec:ms(end),peakConflict:0,maxCutDb:0};groups.push(span);}
    span.endSec=ms(end);
    span.peakConflict=Math.max(span.peakConflict,f.conflict);
    span.maxCutDb=Math.max(span.maxCutDb,...f.cutDb);
  }
  return groups.map(s=>({...s,peakConflict:ms(s.peakConflict),maxCutDb:Math.round(10*s.maxCutDb)/10}));
}
function buildScene(dir,o) {
  check(profiles.includes(o.profile??"balanced"),"档位为 light、balanced 或 strong。");
  if(o.targetMargin!==undefined){
    bounded(o.targetMargin,-30,30,"目标频带余量（dB）");
    check(o.profile===undefined,"目标选档与手动 --profile 只能选一种。");
  }
  if(o.minMusic!==undefined){bounded(o.minMusic,0,100,"保留音乐能量百分比");check(o.targetMargin!==undefined,"最低音乐能量需和目标频带余量一起给出。");}
  if(o.occurrence!==undefined)check(o.take,"指定对白次数需要事件日志。");
  const {at,release,timingSource,events}=eventTimes(o);
  const offset=bounded(o.offset??0,0,86400,"BGM 摘录起点"),voiceAt=bounded(at,0,32,"对白起点");
  const voiceGain=bounded(o.voiceGain??1,.01,4,"人声增益");
  const song=decode(o.music),line=decode(o.voice),rate=song.rate;
  const n=Math.max(song.channels,line.channels),first=Math.round(voiceAt*rate),srcStart=Math.round(offset*rate);
  const voiceFrames=Math.round(line.frames*rate/line.rate);
  const voiceEnd=(first+voiceFrames)/rate,releaseAt=release??voiceEnd;
  bounded(releaseAt,voiceAt,32,"恢复事件");
  check(releaseAt>voiceAt,"结束时间须晚于开始时间。");
  const available=(song.frames-srcStart)/rate;
  const seconds=o.seconds??Math.min(32,available,Math.max(voiceEnd,releaseAt)+1);
  bounded(seconds,.05,32,"场景长度（0.05–32 秒）");
  const length=Math.round(seconds*rate),duration=length/rate;
  check(srcStart+length<=song.frames&&first+voiceFrames<=length&&releaseAt<=duration+.5/rate,
        "BGM 选段须覆盖整句配音和恢复事件。请选择更长素材或调整起点；一次最长 32 秒。");
  const original=excerpt(song,srcStart,length,n);
  const voice=alignVoice(line,rate,n,length,first,voiceGain);
  const fixed=fixedDuck(original,rate,first/rate,releaseAt);
  const {dsp:adaptive,metrics,profile,selection}=plan(original,voice,fixed,rate,o);
  const tracks={original,fixed,adaptive:adaptive.music};
  const sharedGain=writeTakes(dir,tracks,voice,rate,files);
  const hop=adaptive.report.hopSamples/rate;
  const hotspots=intervals(adaptive.frames,duration,hop,f=>f.active>=.4&&f.conflict>=.2)
    .filter(s=>s.endSec-s.startSec>=.04).sort((a,b)=>b.peakConflict-a.peakConflict||a.startSec-b.startSec);
  const afterRelease=intervals(adaptive.frames,duration,hop,f=>f.t>=releaseAt&&f.active>=.5)
    .map(s=>({...s,startSec:Math.max(ms(releaseAt),s.startSec),endSec:Math.min(ms(voiceEnd),s.endSec)}))
    .filter(s=>s.endSec-s.startSec>=.06);
  const report={version:1,title:o.title??(path.parse(o.music).name+" · "+path.parse(o.voice).name),language:o.language??"",
    profile,sources:{music:path.basename(o.music),voice:path.basename(o.voice)},encoding:{music:song.source,voice:line.source},
    voiceAt:first/rate,voiceEnd,releaseAt,timingSource,events,offsetSec:srcStart/rate,sampleRate:rate,channels:n,durationSec:duration,
    voiceGain,sharedGain,files,bands:adaptive.bands,analysis:adaptive.report,frames:adaptive.frames,hotspots,afterRelease,metrics,selection};
  writeJSON(path.join(dir,"分析.json"),report);
  writePage(dir,report);
  return {title:report.title,language:report.language,voiceFile:path.basename(o.voice),voiceAt:ms(first/rate),voiceEnd:ms(voiceEnd),releaseAt:ms(releaseAt),
    profile,maxCutDb:adaptive.report.maxCutDb,timingSource,metrics,selection,afterRelease,hotspots:hotspots.slice(0,3),
    outputs:{page:"试听台.html",report:"分析.json",...files}};
}
const esc=s=>String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const csvCell=v=>{const s=String(v??"");return /[",\r\n]/.test(s)?'"'+s.replace(/"/g,'""')+'"':s;};
const AUDIO_EXTS=new Set([".wav",".mp3",".ogg",".flac",".m4a"]);
function detectLanguage(name){
  const lower=name.toLowerCase();
  if(/(^|[_\-. ])(zh|cn|chs|cht)([_\-. ]|$)|中文/.test(lower))return "中文 (zh-CN)";
  if(/(^|[_\-. ])(en|us|gb|uk)([_\-. ]|$)|英文|英语/.test(lower))return "English (en-US)";
  if(/(^|[_\-. ])(ja|jp)([_\-. ]|$)|日文|日语/.test(lower))return "日本語 (ja-JP)";
  if(/(^|[_\-. ])(de|ger)([_\-. ]|$)|德文|德语/.test(lower))return "Deutsch (de-DE)";
  if(/(^|[_\-. ])(ko|kr)([_\-. ]|$)|韩文|韩语/.test(lower))return "한국어 (ko-KR)";
  if(/(^|[_\-. ])(es|spa)([_\-. ]|$)|西语/.test(lower))return "Español (es-ES)";
  if(/(^|[_\-. ])(fr|fra)([_\-. ]|$)|法语/.test(lower))return "Français (fr-FR)";
  return "未标注";
}
function classifyCase(c){
  const leakSec=c.afterRelease.length?ms(Math.max(0,c.voiceEnd-c.releaseAt)):0;
  const unmet=c.selection&&c.selection.outcome&&c.selection.outcome!=="met";
  if(leakSec>0)return {code:"leak",label:"提前恢复穿帮",priority:2,leakSec};
  if(unmet)return {code:"review",label:"余量折中·需复听",priority:1,leakSec:0};
  return {code:"pass",label:"达标放行",priority:0,leakSec:0};
}
function renderBatchOutputs(dir,cases){
  const enriched=cases.map(c=>({...c,qa:classifyCase(c)}));
  const review=[...enriched].sort((a,b)=>b.qa.priority-a.qa.priority||b.qa.leakSec-a.qa.leakSec||
    (b.hotspots[0]?.peakConflict??0)-(a.hotspots[0]?.peakConflict??0));
  const leakCount=review.filter(c=>c.qa.code==="leak").length;
  const reviewCount=review.filter(c=>c.qa.code==="review").length;
  const passCount=review.filter(c=>c.qa.code==="pass").length;
  const savedPct=review.length?Math.round((passCount/review.length)*100):0;

  const engineRows=review.map(c=>{
    const recRelease=ms(Math.max(c.releaseAt,c.voiceEnd+0.15));
    return {
      cue_id:c.folder,
      title:c.title,
      language:c.language||"未标注",
      voice_file:c.voiceFile||"",
      voice_start_s:c.voiceAt,
      voice_end_s:c.voiceEnd,
      current_release_s:c.releaseAt,
      recommended_release_s:recRelease,
      leak_duration_s:c.qa.leakSec,
      selected_profile:c.profile,
      max_cut_db:c.maxCutDb,
      voice_band_margin_db:c.metrics?.adaptive?.voiceBandMarginDb??"",
      music_retention_pct:c.metrics?.adaptive?.musicEnergyPct??"",
      qa_status:c.qa.code,
      adaptive_music_wav:c.folder+"/C-仅音乐.wav"
    };
  });
  const csvCols=["cue_id","title","language","voice_file","voice_start_s","voice_end_s","current_release_s","recommended_release_s","leak_duration_s","selected_profile","max_cut_db","voice_band_margin_db","music_retention_pct","qa_status","adaptive_music_wav"];
  const csvLines=[csvCols.join(","),...engineRows.map(r=>csvCols.map(k=>csvCell(r[k])).join(","))];
  fs.writeFileSync(path.join(dir,"engine-ducking.csv"),"\uFEFF"+csvLines.join("\n")+"\n");
  writeJSON(path.join(dir,"engine-ducking.json"),{summary:{total:review.length,leak:leakCount,review:reviewCount,pass:passCount,savedBlindListenPct:savedPct},cues:engineRows});
  writeJSON(path.join(dir,"批次.json"),{summary:{total:review.length,leak:leakCount,review:reviewCount,pass:passCount,savedBlindListenPct:savedPct},cases:review});

  const rows=review.map(c=>{
    const badgeCls=c.qa.code==="leak"?"b-leak":(c.qa.code==="review"?"b-warn":"b-pass");
    const leakText=c.afterRelease.length
      ?'<span class="t-leak">'+c.afterRelease.map(s=>s.startSec+'–'+s.endSec+' s').join('，')+'（缺口 '+c.qa.leakSec.toFixed(2)+' s）</span>'
      :'<span class="t-ok">完整覆盖</span>';
    const margin=c.metrics?.adaptive?.voiceBandMarginDb;
    const retain=c.metrics?.adaptive?.musicEnergyPct;
    const metricText=(margin!==undefined&&retain!==undefined)?((margin>=0?'+':'')+margin.toFixed(2)+' dB / '+retain.toFixed(1)+'%'):"—";
    const profMap={original:"旁路",light:"轻度 (5dB)",balanced:"平衡 (9dB)",strong:"强力 (13dB)"};
    const recRelease=ms(Math.max(c.releaseAt,c.voiceEnd+0.15));
    const timingNote=c.voiceAt.toFixed(2)+'–'+c.voiceEnd.toFixed(2)+' s <span class="muted">vs 恢复 '+c.releaseAt.toFixed(2)+' s'+(c.qa.code==="leak"?' → 建议 '+recRelease.toFixed(2)+' s':'')+'</span>';
    return '<tr><td><strong>'+esc(c.title)+'</strong><div class="sub">'+esc(c.voiceFile||c.folder)+'</div></td>'+
      '<td><span class="lang">'+esc(c.language||"—")+'</span></td>'+
      '<td>'+timingNote+'</td>'+
      '<td>'+leakText+'</td>'+
      '<td>'+esc(profMap[c.profile]||c.profile)+'</td>'+
      '<td class="mono">'+metricText+'</td>'+
      '<td><span class="badge '+badgeCls+'">'+esc(c.qa.label)+'</span> <a class="open" href="'+c.folder+'/试听台.html">三版盲听 ↗</a></td></tr>';
  }).join('');

  const html='<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
    '<title>出海多语种配音发版体检看板 · 随行配乐</title>'+
    '<style>:root{--paper:#f4f2e8;--ink:#18291f;--soft:#536451;--line:#c4cebe;--card:#fbfaf2;--red:#b43a24;--redbg:#fceae5;--amber:#9a5b13;--amberbg:#fdf4df;--green:#176644;--greenbg:#e4f5ec}'+
    '*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink);font:15px/1.6 "PingFang SC","Microsoft YaHei",system-ui,sans-serif}'+
    '.wrap{max-width:1240px;margin:0 auto;padding:34px 28px 56px}header{display:flex;justify-content:space-between;align-items:flex-end;gap:16px;flex-wrap:wrap;border-bottom:1px solid var(--line);padding-bottom:18px}'+
    'h1{margin:0;font-size:32px;letter-spacing:-.02em}.lead{margin:6px 0 0;color:var(--soft);font-size:15px}'+
    '.actions{display:flex;gap:10px;flex-wrap:wrap}.btn{display:inline-block;padding:8px 14px;border-radius:7px;border:1px solid #6c7f6a;color:var(--ink);text-decoration:none;font-size:14px;font-weight:600;background:#fff}'+
    '.btn.dark{background:var(--ink);color:var(--paper);border-color:var(--ink)}'+
    '.kpis{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:14px;margin:22px 0 24px}'+
    '.kpi{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:16px 18px}.kpi .n{font-size:32px;font-weight:800;line-height:1.15;font-family:Consolas,monospace}'+
    '.kpi .l{font-size:13px;color:var(--soft);margin-top:4px}.kpi.k-leak .n{color:var(--red)}.kpi.k-warn .n{color:var(--amber)}.kpi.k-pass .n{color:var(--green)}'+
    '.tbl-wrap{background:var(--card);border:1px solid var(--line);border-radius:12px;overflow-x:auto}'+
    'table{width:100%;border-collapse:collapse;font-size:14px}th{text-align:left;padding:13px 14px;background:#eceee3;color:#2e4134;font-weight:700;border-bottom:1px solid var(--line)}'+
    'td{padding:13px 14px;border-bottom:1px solid #dde3d7;vertical-align:middle}tr:last-child td{border-bottom:0}'+
    '.sub{font-size:12px;color:var(--soft);font-family:Consolas,monospace;margin-top:2px}.muted{display:block;font-size:12px;color:var(--soft)}'+
    '.lang{display:inline-block;padding:2px 9px;border-radius:999px;background:#e7ece1;color:#273a2d;font-size:12px;font-weight:600;white-space:nowrap}'+
    '.mono{font-family:Consolas,monospace;white-space:nowrap}.t-leak{color:var(--red);font-weight:700}.t-ok{color:var(--green);font-weight:600}'+
    '.badge{display:inline-block;padding:3px 9px;border-radius:999px;font-size:12px;font-weight:700;white-space:nowrap}'+
    '.b-leak{background:var(--redbg);color:var(--red)}.b-warn{background:var(--amberbg);color:var(--amber)}.b-pass{background:var(--greenbg);color:var(--green)}'+
    '.open{margin-left:8px;color:#145c44;font-weight:700;text-decoration:none;white-space:nowrap}.open:hover{text-decoration:underline}'+
    '@media(max-width:860px){.kpis{grid-template-columns:repeat(2,minmax(0,1fr))}}</style></head><body><div class="wrap">'+
    '<header><div><h1>出海多语种配音发版体检看板</h1><p class="lead">按风险自动排序：优先标红提前恢复穿帮与频段掩蔽台词，QA 仅需复听异常项；同步导出 Unity / Wwise 通用参数表。</p></div>'+
    '<div class="actions"><a class="btn dark" href="engine-ducking.csv" download>下载引擎参数表 (CSV)</a><a class="btn" href="engine-ducking.json">查看 JSON 交接</a><a class="btn" href="批次.json">完整批次报告</a></div></header>'+
    '<section class="kpis">'+
    '<div class="kpi"><div class="n">'+review.length+'</div><div class="l">本次巡检多语种台词总数</div></div>'+
    '<div class="kpi k-leak"><div class="n">'+leakCount+'</div><div class="l">🔴 提前恢复穿帮（需延后恢复点）</div></div>'+
    '<div class="kpi k-warn"><div class="n">'+reviewCount+'</div><div class="l">🟡 频段余量折中（建议人工复听）</div></div>'+
    '<div class="kpi k-pass"><div class="n">'+passCount+' <span style="font-size:16px;font-weight:600">('+savedPct+'% 免盲听)</span></div><div class="l">🟢 量化达标 · 可直接放行</div></div>'+
    '</section>'+
    '<section class="tbl-wrap"><table><thead><tr><th>台词条目</th><th>语种</th><th>配音区间 vs 当前恢复点</th><th>恢复后穿帮检测</th><th>自动选档</th><th>对白余量 / 音乐保留</th><th>体检结论与盲听</th></tr></thead><tbody>'+rows+'</tbody></table></section>'+
    '</div></body></html>';

  fs.writeFileSync(path.join(dir,"批次.html"),html);
  return {
    count:cases.length,
    summary:{total:review.length,leak:leakCount,review:reviewCount,pass:passCount,savedBlindListenPct:savedPct},
    outputs:{page:"批次.html",report:"批次.json",engineCsv:"engine-ducking.csv",engineJson:"engine-ducking.json"},
    cases:review.map(c=>({title:c.title,language:c.language,folder:c.folder,qaStatus:c.qa.code,leakSec:c.qa.leakSec,profile:c.profile,review:c.qa.code!=="pass"}))
  };
}
function batch(dir,manifestFile) {
  const spec=readJSON(manifestFile);
  check(spec&&Array.isArray(spec.cases)&&spec.cases.length>=1&&spec.cases.length<=200,"批次需有 1–200 条独立台词。");
  const cases=[];
  for(const [i,c] of spec.cases.entries()){
    check(c&&typeof c==="object"&&!Array.isArray(c),"批次条目格式错误。");
    const folder="cue-"+String(i+1).padStart(2,"0");
    const dest=path.join(dir,folder);fs.mkdirSync(dest);
    const opts={...c,music:localAsset(manifestFile,c.music??spec.music),voice:localAsset(manifestFile,c.voice),
      profile:c.profile??spec.profile,targetMargin:c.targetMargin??spec.targetMargin,minMusic:c.minMusic??spec.minMusic,
      take:c.take?localAsset(manifestFile,c.take):undefined};
    const row=buildScene(dest,opts);
    cases.push({folder,...row});
  }
  return renderBatchOutputs(dir,cases);
}
function scanDirectory(dir,musicFile,voiceDir,sharedOpts){
  check(fs.existsSync(voiceDir)&&fs.statSync(voiceDir).isDirectory(),"配音目录不存在。");
  const absMusic=path.resolve(musicFile);
  const audioFiles=fs.readdirSync(voiceDir)
    .filter(f=>!f.startsWith(".")&&AUDIO_EXTS.has(path.extname(f).toLowerCase())&&path.resolve(voiceDir,f)!==absMusic)
    .sort((a,b)=>a.localeCompare(b,"en"));
  check(audioFiles.length>=1&&audioFiles.length<=200,"配音目录需包含 1–200 个音频文件（WAV/MP3/OGG/FLAC/M4A）。");
  const cases=[];
  const manifestCases=[];
  for(const [i,fn] of audioFiles.entries()){
    const voicePath=path.join(voiceDir,fn);
    const stem=path.parse(fn).name;
    const language=detectLanguage(stem);
    const folder="cue-"+String(i+1).padStart(2,"0");
    const dest=path.join(dir,folder);fs.mkdirSync(dest);
    const opts={...sharedOpts,title:stem,language,music:musicFile,voice:voicePath};
    const row=buildScene(dest,opts);
    cases.push({folder,...row});
    manifestCases.push({title:stem,language,voice:fn,at:opts.at,release:opts.release,seconds:opts.seconds});
  }
  writeJSON(path.join(dir,"scan-manifest.json"),{music:path.basename(musicFile),voiceDir:path.basename(voiceDir),cases:manifestCases});
  return renderBatchOutputs(dir,cases);
}
const options={"--at":"at","--voice-at":"at","--release":"release","--offset":"offset","--seconds":"seconds","--duration":"seconds","--voice-gain":"voiceGain",
  "--profile":"profile","--take":"take","--enter-event":"enter","--exit-event":"exit","--occurrence":"occurrence",
  "--target-margin":"targetMargin","--target-margin-db":"targetMargin","--min-music":"minMusic","--log-from":"logFrom"};
function discardDraft(dir) {
  for(const entry of fs.readdirSync(dir,{withFileTypes:true})){
    const file=path.join(dir,entry.name);
    if(entry.isDirectory()&&!entry.isSymbolicLink())discardDraft(file);
    else fs.unlinkSync(file);
  }
  fs.rmdirSync(dir);
}
function parseFlags(args,startIndex,init){
  const opts={...init};
  for(let i=startIndex;i<args.length;i+=2) {
    const k=options[args[i]],v=args[i+1];
    check(Object.hasOwn(options,args[i])&&typeof v==="string"&&v.trim()!==""&&!Object.hasOwn(opts,k),"无效或重复参数："+args[i]);
    opts[k]=["profile","take","enter","exit"].includes(k)?v:Number(v);
  }
  return opts;
}
function run(args) {
  const mode=args[0]==="batch"?"batch":(args[0]==="scan"?"scan":"single");
  const minArgs=mode==="scan"?4:3;
  check(args.length>=minArgs,"用法：node scripts/focus.js BGM.wav 对白.wav 新目录 [...]；批处理用 batch 清单.json 新目录；目录体检用 scan BGM.wav 配音目录 新目录 [...]");
  const out=path.resolve(mode==="scan"?args[3]:args[2]);
  check(!fs.existsSync(out),"交付目录已经存在，请使用新目录。");
  let opts;
  if(mode==="batch"){check(args.length===3,"批次参数请写入清单。");}
  else if(mode==="scan"){opts=parseFlags(args,4,{});}
  else {opts=parseFlags(args,3,{music:path.resolve(args[0]),voice:path.resolve(args[1])});}
  const parent=path.dirname(out);
  fs.mkdirSync(parent,{recursive:true});
  const temp=fs.mkdtempSync(path.join(parent,".focus-"));
  try {
    const summary=mode==="batch"?batch(temp,path.resolve(args[1])):
      (mode==="scan"?scanDirectory(temp,path.resolve(args[1]),path.resolve(args[2]),opts):buildScene(temp,opts));
    // Recheck before publishing; a concurrent successful run must retain ownership.
    check(!fs.existsSync(out),"交付目录已存在。");fs.renameSync(temp,out);
    return {status:"ready",directory:out,...summary};
  } finally {if(fs.existsSync(temp))discardDraft(temp);}
}
if(require.main===module){
  try {console.log(JSON.stringify(run(process.argv.slice(2))));}
  catch(e){console.log(JSON.stringify({status:"error",message:e.message}));process.exitCode=1;}
}
module.exports={run};
