"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { readScore, localAsset } = require("./melody");
const { harmonise } = require("./arrange");
const { readWave, wave } = require("./adapt-mix");
const { renderWav } = require("./score-synth");
const { loadMix } = require("./remix");
const { estimatePulse } = require("./pulse");
const musicImport = require("./music-import");

const LAYERS = ["theme", "bass", "drums", "color"];
const PALETTES = {
  chase: {
    lead: "pluck", roles: {theme:"雨点拨弦", bass:"低音弦脉", drums:"追逐鼓组", color:"回声木管"}
  },
  race: {
    lead: "neon", roles: {theme:"霓虹主奏", bass:"弹跳贝斯", drums:"竞速鼓机", color:"切分琶音"}
  },
  puzzle: {
    lead: "bell", roles: {theme:"玻璃钟音", bass:"弓弦低音", drums:"轻敲鼓点", color:"星图和声"}
  }
};
const defaultRoles = {theme:"主题", bass:"低音", drums:"鼓组", color:"色彩"};

function requireSound(ok, message) {
  if (!ok) throw Error(message);
}

function validateGrid(bpm, meter) {
  requireSound(Number.isFinite(bpm) && bpm >= 50 && bpm <= 210, "BPM 应在 50 至 210 范围内。");
  requireSound(meter === 3 || meter === 4, "请选择 3/4 或 4/4 拍。");
}

function note(beat, duration, pitch, velocity) {
  return {beat,duration,pitch,velocity};
}

function register(pitchClass, lower) {
  return lower + (pitchClass - lower + 120) % 12;
}

function beatKit(style, bars, meter) {
  const notes = [];
  function hit(at, pitch, velocity) { notes.push(note(at,.12,pitch,velocity)); }
  for (let bar = 0; bar < bars; bar++) {
    const down = bar * meter;
    for (let beat = 0; beat < meter; beat++) {
      const at = down + beat;
      if (style === "puzzle") {
        if (!beat) hit(at,45,.65);
        else hit(at+.012,42,beat === 1 ? .54 : .39);
        if (beat === meter-1 && bar % 2) hit(at+.5,46,.43);
      } else {
        if (style === "race" || beat % 2 === 0) hit(at,36,beat === 0 ? .97 : .75);
        if (beat % 2 === 1) hit(at+.014,38,.91);
        hit(at,42,beat % 2 ? .31 : .39);
        hit(at+.5,beat === meter-1 && bar % 2 ? 46 : 42,beat % 2 ? .71 : .52);
        if (beat === meter-2 && bar % 2) hit(at+.75,36,.59);
        if (beat === meter-1 && bar % 2) hit(at+.75,38,.48);
      }
    }
  }
  return {voice:"kit",notes};
}

function backing(score, style) {
  const {beatsPerBar:meter,bars,bpm} = score;
  const bass = [], harmony = [], glints = [];
  const chords = harmonise(score);
  chords.forEach((chord, i) => {
    const start = i * meter;
    const root = register(chord.pitchClass, 35);
    const mid = register(chord.pitchClass, 49);
    const triad = chord.intervals.map(interval => mid + interval);
    const fifth = root + chord.intervals[2];
    if (style === "puzzle") {
      bass.push(note(start,meter-.48,root,.89));
      for (const pitch of [triad[0],triad[1],triad[2]]) harmony.push(note(start+.10,meter-.40,pitch,.47));
      glints.push(note(start+meter-1,.35,triad[(i+1)%3]+12,.65));
    } else if (style === "race") {
      for (let b=0; b<meter; b++) {
        bass.push(note(start+b,.31,b===meter-1 ? fifth : root,b===0 ? .95 : .78));
        bass.push(note(start+b+.5,.21,b%2 ? fifth : root+12,.65));
        harmony.push(note(start+b+.50,.28,triad[(i+b)%3]+12,.78));
      }
      glints.push(note(start+meter-.24,.16,triad[1]+12,.48));
    } else {
      bass.push(note(start,.79,root,.95),note(start+1,.31,root,.71));
      if (meter === 4) bass.push(note(start+1.75,.38,fifth,.75));
      bass.push(note(start+meter-1.5,.87,root,.89),note(start+meter-.5,.32,fifth,.60));
      harmony.push(note(start+.48,1.10,triad[1]+12,.80));
      harmony.push(note(start+meter-1.05,.68,triad[2]+12,.78));
      glints.push(note(start+meter-.58,.33,triad[i%3]+12,.50));
    }
  });
  const durations = bars * meter;
  const lead = {voice:PALETTES[style].lead,notes:score.notes};
  const low = {voice:style === "puzzle" ? "cello" : "bass",notes:bass};
  const upper = {voice:style === "puzzle" ? "horn" : style === "race" ? "pluck" : "flute",notes:harmony};
  const sparkle = {voice:style === "race" ? "neon" : "bell",notes:glints};
  const parts = { theme:[lead], bass:[low], drums:[beatKit(style,bars,meter)], color:[upper,sparkle] };
  const stems = {};
  for (const id of LAYERS) {
    const dry = readWave(renderWav(parts[id],bpm,durations,true));
    stems[id] = stereoRoom(dry,bpm,id,style);
  }
  return {stems,chords:chords.map(c=>c.name)};
}

// Circular reflections wrap the previous loop into the downbeat, including after a seek.
// Keep kick/bass centred, float the response phrase across the stereo field.
function stereoRoom(src,bpm,id,style) {
  const pcm = Buffer.alloc(src.frames * 4);
  const beatFrames = src.rate * 60 / bpm;
  const wide = id==="color", lead = id==="theme";
  const leftDelay = Math.round(beatFrames * (wide ? .375 : .25)) % src.frames;
  const rightDelay = Math.round(beatFrames * (wide ? .625 : .375)) % src.frames;
  const space = wide ? .26 : lead ? (style==="race" ? .16 : .22) : id==="drums" ? .045 : .012;
  const dryLeft = wide ? .81 : .91, dryRight = wide ? .95 : .91;
  for (let i=0; i<src.frames; i++) {
    const sample = src.pcm.readInt16LE(i*2);
    const left = src.pcm.readInt16LE(2*((i-leftDelay+src.frames)%src.frames));
    const right = src.pcm.readInt16LE(2*((i-rightDelay+src.frames)%src.frames));
    setSample(pcm,4*i,dryLeft*sample+space*left);
    setSample(pcm,4*i+2,dryRight*sample+space*right);
  }
  return wave(pcm,src.rate,2);
}

function setSample(pcm, byte, value) {
  pcm.writeInt16LE(Math.max(-32768,Math.min(32767,Math.round(value))),byte);
}

function fromMelody(file, style) {
  const score = readScore(file);
  const palette = style ?? (score.beatsPerBar === 3 ? "puzzle" : score.bpm >= 136 ? "race" : "chase");
  requireSound(Object.hasOwn(PALETTES,palette), "可选编配音色为 chase、race、puzzle。");
  const {stems,chords} = backing(score,palette);
  return {title:score.title,bpm:score.bpm,meter:score.beatsPerBar,bars:score.bars,
    sourceType:"melody",roles:{...PALETTES[palette].roles},stems,notes:score.notes,
    source:{type:score.source.type,palette,chords,root:score.root,mode:score.mode}};
}

function fromMix(file,opts) {
  const {wav:bytes,source}=loadMix(file);
  const input=musicImport.readPCM16(bytes);
  const title=path.parse(file).name;
  let bank;
  if (opts.fixed) {
    bank=musicImport.fixed(input,{title,offset:opts.offset,seconds:opts.seconds});
  } else {
    const bpm=opts.bpm??estimatePulse(bytes).bpm;
    requireSound(bpm,"原曲的拍速有歧义。请提供 BPM，或用 remix.js --calibrate 的确认页跟拍、读取 BPM 和起点。");
    bank=musicImport.build(input,{...opts,title,bpm});
    bank.source.tempoSource=opts.bpm===undefined ? "estimated" : "provided";
  }
  Object.assign(bank.source,source);
  // Adapt the portable WAV views to existing Node consumers without copying their audio data.
  for (const id of LAYERS) {
    const wav=bank.stems[id];
    bank.stems[id]=Buffer.from(wav.buffer,wav.byteOffset,wav.byteLength);
  }
  return bank;
}

function expandMono(src) {
  const out = Buffer.alloc(src.frames*4);
  for(let i=0;i<src.frames;i++) {
    const s = src.pcm.readInt16LE(2*i);
    out.writeInt16LE(s,4*i);out.writeInt16LE(s,4*i+2);
  }
  return out;
}

// An exported stem manifest can retain the selected recording's audition range.
// Copy only descriptive scalars. Its four local, validated WAVs still supply all audio.
function recordingOrigin(origin, timedBySeconds, pcm) {
  if (origin===undefined) return {type:"user-stems",originalPcmPreserved:true};
  const expected=timedBySeconds?"fixed-recording":"recording";
  requireSound(origin && origin.type===expected && Number.isFinite(origin.offsetSec) && origin.offsetSec>=0 &&
    Number.isFinite(origin.excerptSec) && Math.abs(origin.excerptSec-pcm.frames/pcm.rate)<=1/pcm.rate,
    "录音来源的计时方式、起点或片段时长与已保存音轨不符。");
  const source={type:expected,offsetSec:origin.offsetSec,excerptSec:pcm.frames/pcm.rate};
  for(const key of ["originalPcmPreserved","decodedPcmPreserved"]) {
    if(typeof origin[key]==="boolean")source[key]=origin[key];
  }
  if(["provided","estimated"].includes(origin.tempoSource))source.tempoSource=origin.tempoSource;
  if(origin.decoder==="ffmpeg")source.decoder=origin.decoder;
  if(typeof origin.inputEncoding==="string" && /^(?:pcm\d{1,2}|float32|mp3|m4a|ogg|flac)$/.test(origin.inputEncoding))
    source.inputEncoding=origin.inputEncoding;
  return source;
}

function fromUserStems(file,manifest) {
  const {title,stems:files,roles={}} = manifest;
  requireSound(manifest.clock===undefined || manifest.clock==="seconds" || manifest.clock==="beats","clock 应为 seconds 或 beats。");
  const timedBySeconds=manifest.clock==="seconds";
  const bpm=timedBySeconds?60:manifest.bpm,meter=timedBySeconds?4:manifest.meter;
  validateGrid(bpm,meter);
  requireSound(typeof title==="string" && title.trim(),"四轨清单需要 title。");
  requireSound(files && typeof files==="object" && !Array.isArray(files) &&
    Object.keys(files).length===4 && LAYERS.every(id=>Object.hasOwn(files,id)),
    "stems 中应指定 theme、bass、drums、color 四份工程内 WAV。");
  requireSound(roles && typeof roles==="object" && !Array.isArray(roles) &&
    Object.keys(roles).every(id=>LAYERS.includes(id) && typeof roles[id]==="string" && roles[id].trim().length>0 && roles[id].length<=32),
    "roles 可为每轨填写 1 至 32 字的音色名称。");
  const assets = {}, pathsSeen = new Set();
  for (const id of LAYERS) {
    const fp = localAsset(file,files[id]);
    requireSound(path.extname(fp).toLowerCase()===".wav" && fs.statSync(fp).isFile() &&
      fs.statSync(fp).size <= 32*1024*1024,"每条分轨应为不超过 60 秒的本地 PCM16 WAV。");
    requireSound(!pathsSeen.has(fp),"每个音乐角色应提供自己的分轨文件。");
    pathsSeen.add(fp);
    assets[id] = readWave(fs.readFileSync(fp));
  }
  const first = assets.theme;
  const all = Object.values(assets);
  requireSound(all.every(s=>s.rate===first.rate && s.frames===first.frames),"四轨须从同一拍导出，并且采样率、采样帧数相同。");
  let bars=null;
  if(timedBySeconds) {
    requireSound(first.frames/first.rate>=.05 && first.frames/first.rate<=32,"按秒编辑的原曲片段须在 0.05 至 32 秒内。");
    requireSound(["bass","drums","color"].every(id=>!assets[id].pcm.some(byte=>byte!==0)),
      "固定 BGM 的额外三轨必须静音。需要多个声部时请选按拍编配。");
  } else {
    const framesPerBar=first.rate*60*meter/bpm;
    bars=Math.round(first.frames/framesPerBar);
    requireSound(bars>=1 && bars<=16 && first.frames/first.rate<=60 &&
      Math.abs(first.frames-Math.round(bars*framesPerBar))<=1,"录音长度须匹配填写的 BPM 和拍号，1 至 16 个完整小节，最长 60 秒。");
  }
  const channels = Math.max(...all.map(track=>track.channels));
  const stems = {};
  for (const id of LAYERS) {
    const src = assets[id];
    stems[id]=wave(src.channels===channels ? src.pcm : expandMono(src),src.rate,channels);
  }
  const bank={title,bpm,meter,bars,stems,roles:{...defaultRoles,...roles},sourceType:"stems",
    source:recordingOrigin(manifest.origin,timedBySeconds,first)};
  if(timedBySeconds) {
    bank.clock="seconds";bank.masterGain=1;
    bank.source.clock="seconds";
    bank.source.excerptSec=first.frames/first.rate;
  }
  return bank;
}

function buildStems(inputFile, options={}) {
  const file = path.resolve(inputFile), ext = path.extname(file).toLowerCase();
  let bank;
  if ([".wav",".mp3",".m4a",".ogg",".flac"].includes(ext)) bank = fromMix(file,options);
  else {
    requireSound([".json",".mid",".midi"].includes(ext),"请选择成品音乐、旋律谱面/MIDI 或四轨 JSON 清单。");
    const manifest = ext===".json" ? JSON.parse(fs.readFileSync(file,"utf8").replace(/^\uFEFF/,"")) : {};
    requireSound(manifest && typeof manifest==="object" && !Array.isArray(manifest),"请提供有效的音乐工程。");
    bank = Object.hasOwn(manifest,"stems") ? fromUserStems(file,manifest) : fromMelody(file,options.style??manifest.palette);
  }
  return {...bank,masterGain:bank.masterGain??musicImport.headroom(bank.stems)};
}

module.exports = {buildStems};
