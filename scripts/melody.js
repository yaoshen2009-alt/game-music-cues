"use strict";

const fs = require("node:fs");
const path = require("node:path");

function requireInput(condition, message) {
  if (!condition) throw new Error(message);
}

function validateScore(score) {
  requireInput(typeof score.title === "string" && score.title.trim(), "请填写旋律名 title。");
  requireInput(Number.isFinite(score.bpm) && score.bpm >= 50 && score.bpm <= 210, "BPM 须为 50～210。");
  requireInput([3, 4].includes(score.beatsPerBar), "支持 3/4 或 4/4 拍。");
  requireInput(Number.isInteger(score.bars) && score.bars >= 1 && score.bars <= 16, "支持 1～16 小节。");
  requireInput(score.bars * score.beatsPerBar * 60 / score.bpm <= 60, "旋律示范最长 60 秒。");
  requireInput(Number.isInteger(score.root) && score.root >= 0 && score.root < 12 &&
    ["major", "minor"].includes(score.mode), "请指定主音 root（0=C 至 11=B）与 mode（major 或 minor）。");
}

function normalized(score, notes, source) {
  validateScore(score);
  requireInput(Array.isArray(notes) && notes.length, "没有可用的旋律音符。");
  const endBeat = score.bars * score.beatsPerBar;
  let previousEnd = 0;
  const result = notes.map((note, index) => {
    const label = "第 " + (index + 1) + " 个音符";
    requireInput(note && Number.isFinite(note.beat) && note.beat >= 0 &&
      Number.isFinite(note.duration) && note.duration >= 1 / 32 - 1e-8, label + " 的起拍或时值无效。");
    requireInput(note.beat + 1e-7 >= previousEnd, label + " 与前面的音符重叠或未按起拍排序。请提供单声部旋律。");
    previousEnd = note.beat + note.duration;
    requireInput(previousEnd <= endBeat + 1e-7, label + " 超过指定的小节数。");
    requireInput(Number.isInteger(note.pitch) && note.pitch >= 36 && note.pitch <= 96, label + " 的 MIDI 音高超出 36～96。");
    const velocity = note.velocity === undefined ? 0.8 : note.velocity;
    requireInput(Number.isFinite(velocity) && velocity > 0 && velocity <= 1, label + " 的力度须大于 0 且不超过 1。");
    return { beat: note.beat, duration: note.duration, pitch: note.pitch, velocity };
  });
  return { title: score.title, bpm: score.bpm, beatsPerBar: score.beatsPerBar, bars: score.bars,
    root: score.root, mode: score.mode, notes: result, source };
}

function localAsset(manifestPath, relativePath) {
  requireInput(typeof relativePath === "string" && relativePath.trim() &&
    !path.win32.isAbsolute(relativePath) && !path.posix.isAbsolute(relativePath) &&
    !/^[a-z][a-z0-9+.\-]*:/i.test(relativePath), "旋律文件应使用工程内的相对路径。");
  const root = fs.realpathSync(path.dirname(manifestPath));
  const resolved = fs.realpathSync(path.resolve(root, relativePath));
  const inside = path.relative(root, resolved);
  requireInput(inside && inside !== ".." && !inside.startsWith(".." + path.sep) &&
    !path.isAbsolute(inside), "旋律文件超出工程目录，请复制到工程内再引用。");
  return resolved;
}

function decodeWave(file) {
  requireInput(fs.statSync(file).size <= 32 * 1024 * 1024, "WAV 过大，请裁出不超过 60 秒的单音旋律。");
  const data = fs.readFileSync(file);
  const tag = (i) => data.toString("ascii", i, i + 4);
  requireInput(data.length >= 12 && tag(0) === "RIFF" && tag(8) === "WAVE", "需要标准 PCM16 WAV 文件。");
  const end = 8 + data.readUInt32LE(4);
  requireInput(end >= 12 && end <= data.length, "WAV 文件不完整。");
  let channels, rate, begin, nbytes;
  for (let pos = 12; pos < end;) {
    requireInput(pos + 8 <= end, "WAV 块头被截断。");
    const type = tag(pos), length = data.readUInt32LE(pos + 4);
    const start = pos + 8;
    requireInput(start + length <= end, "WAV 数据被截断。");
    if (type === "fmt ") {
      requireInput(!channels && length >= 16 && data.readUInt16LE(start) === 1 &&
        data.readUInt16LE(start + 14) === 16, "哼唱输入需要 16 位线性 PCM WAV。");
      channels = data.readUInt16LE(start + 2);
      rate = data.readUInt32LE(start + 4);
      requireInput([1, 2].includes(channels) && rate >= 8000 && rate <= 96000 &&
        data.readUInt16LE(start + 12) === channels * 2, "需要 8～96 kHz 的单声道或双声道 PCM16 WAV。");
    }
    if (type === "data") {
      requireInput(begin === undefined, "需要只有一个音频数据块的 WAV。");
      begin = start;
      nbytes = length;
    }
    pos = start + length + (length % 2);
  }
  requireInput(begin && channels && nbytes && nbytes % (2 * channels) === 0, "WAV 缺少有效音频数据。");
  const nframes = nbytes / (2 * channels);
  requireInput(nframes / rate <= 60.05, "请将素材裁到 60 秒以内。");
  // A modest low-pass average before decimation keeps the detector independent of the recording rate.
  const samples = new Float32Array(Math.floor(nframes * 8000 / rate));
  for (let i = 0; i < samples.length; i++) {
    const left = Math.floor(i * rate / 8000);
    const right = Math.floor((i + 1) * rate / 8000);
    let sum = 0;
    for (let j = left; j < right; j++) {
      for (let c = 0; c < channels; c++) sum += data.readInt16LE(begin + (j * channels + c) * 2);
    }
    samples[i] = sum / ((right - left) * channels * 32768);
  }
  return samples;
}

const ANALYSIS_RATE = 8000;
const HOP = 80;
const FRAME = 384;
const MAX_LAG = 99;

function detectPitch(samples, center) {
  const frame = new Float32Array(FRAME + MAX_LAG);
  const left = center - Math.floor(frame.length / 2);
  let energy = 0;
  for (let i = 0; i < frame.length; i++) {
    frame[i] = samples[left + i] || 0;
    energy += frame[i] * frame[i];
  }
  const rms = Math.sqrt(energy / frame.length);
  if (rms < 0.0015) return { pitch: null, rms, confidence: 0 };
  // YIN cumulative mean normalized difference. Choose the first plausible local minimum.
  const diff = new Float64Array(MAX_LAG + 1);
  diff[0] = 1;
  let cumulative = 0;
  for (let lag = 1; lag <= MAX_LAG; lag++) {
    let value = 0;
    for (let i = 0; i < FRAME; i++) {
      const delta = frame[i] - frame[i + lag];
      value += delta * delta;
    }
    cumulative += value;
    diff[lag] = cumulative ? (value * lag) / cumulative : 1;
  }
  let lag = 7;
  for (; lag < MAX_LAG - 1; lag++) {
    if (diff[lag] < 0.16 && diff[lag] <= diff[lag - 1] && diff[lag] < diff[lag + 1]) break;
  }
  if (lag >= MAX_LAG - 1) return { pitch: null, rms, confidence: 0 };
  const a = diff[lag - 1], b = diff[lag], c = diff[lag + 1];
  const offset = (a - c) / (2 * (a + c - 2 * b));
  const midi = 69 + 12 * Math.log2(ANALYSIS_RATE / (lag + offset) / 440);
  const pitch = Math.round(midi);
  return { pitch: pitch >= 40 && pitch <= 84 ? pitch : null, rms, confidence: 1 - b };
}

function transcribe(file, manifest) {
  validateScore(manifest);
  const samples = decodeWave(file);
  const loopBeats = manifest.bars * manifest.beatsPerBar;
  requireInput(samples.length / ANALYSIS_RATE <= loopBeats * 60 / manifest.bpm + 0.05,
    "录音超过声明的小节。请调整 bars 或从首拍裁切素材。");
  const frames = [];
  for (let center = 0; center < samples.length; center += HOP) frames.push(detectPitch(samples, center));
  const energies = frames.map(f => f.rms).sort((a, b) => a - b);
  const reference = energies[Math.floor(energies.length * 0.95)] || 0;
  const gate = Math.max(0.002, reference * 0.075);
  const active = frames.filter(f => f.rms >= gate);
  const voiced = active.filter(f => f.pitch !== null);
  requireInput(voiced.length >= 10 && voiced.length / active.length >= 0.67,
    "未识别出足够稳定的单音音高。请提供清晰的独唱、独奏或旋律 MIDI。");
  const raw = frames.map(f => f.rms >= gate ? f.pitch : null);
  const stable = raw.map((pitch, i) => i > 0 && i + 1 < raw.length && raw[i - 1] === raw[i + 1] ? raw[i - 1] : pitch);
  const snap = value => Math.round(value * 4) / 4;
  const notes = [];
  const beatsPerFrame = HOP / ANALYSIS_RATE * manifest.bpm / 60;
  let usedFrames = 0;
  for (let i = 0; i < stable.length;) {
    const start = i, pitch = stable[i++];
    while (i < stable.length && stable[i] === pitch) i++;
    if (pitch === null || i - start < 5) continue;
    const beat = Math.max(0, snap(start * beatsPerFrame));
    const end = Math.min(loopBeats, snap(i * beatsPerFrame));
    if (end <= beat) continue;
    let energy = 0;
    for (let j = start; j < i; j++) energy += frames[j].rms;
    const velocity = Math.min(1, Math.max(0.3, 0.35 + 0.58 * energy / ((i - start) * reference)));
    notes.push({ beat, duration: end - beat, pitch, velocity: Math.round(velocity * 100) / 100 });
    usedFrames += i - start;
  }
  requireInput(notes.length && usedFrames >= voiced.length * 0.65,
    "音高变化太碎，无法稳定对齐十六分音符。请放慢旋律或使用音符清单。");
  return normalized(manifest, notes, { type: "wav", gridBeats: 0.25,
    voicedFraction: Number((voiced.length / active.length).toFixed(3)),
    meanPeriodicity: Number((voiced.reduce((s, f) => s + f.confidence, 0) / voiced.length).toFixed(3)) });
}

function parseTrack(data, trackNumber, shared) {
  const output = [];
  let pos = 0, tick = 0, running = 0, trackName = "";
  function bytes(count) {
    requireInput(pos + count <= data.length, "MIDI 轨道被截断。");
    pos += count;
    return data.subarray(pos - count, pos);
  }
  function variable() {
    let value = 0;
    for (let i = 0; i < 4; i++) {
      const octet = bytes(1)[0];
      value = value * 128 + (octet & 127);
      if (octet < 128) return value;
    }
    throw new Error("MIDI 可变长度字段无效。");
  }
  while (pos < data.length) {
    tick += variable();
    let status = data[pos];
    if (status >= 128) {
      bytes(1);
      running = status < 240 ? status : 0;
    } else {
      requireInput(running, "MIDI running status 缺少前置状态。");
      status = running;
    }
    if (status === 255) {
      const kind = bytes(1)[0];
      const meta = bytes(variable());
      if (kind === 47) break;
      if (kind === 3) trackName = meta.toString("utf8").slice(0, 100);
      if (kind === 81) {
        requireInput(meta.length === 3 && meta.readUIntBE(0, 3) > 0, "MIDI 速度标记不完整。");
        shared.tempos.push({ tick, value: meta.readUIntBE(0, 3) });
      }
      if (kind === 88) {
        requireInput(meta.length === 4 && meta[1] === 2 && [3, 4].includes(meta[0]), "MIDI 仅支持 3/4 或 4/4 拍。");
        shared.meters.push({ tick, value: meta[0] });
      }
      if (kind === 89) {
        requireInput(meta.length === 2 && Math.abs(meta.readInt8(0)) <= 7 && meta[1] <= 1, "MIDI 调号无效。");
        const minor = meta[1] === 1;
        const root = (120 + 7 * meta.readInt8(0) + (minor ? 9 : 0)) % 12;
        shared.keys.push({ root, mode: minor ? "minor" : "major" });
      }
    } else if (status === 240 || status === 247) {
      bytes(variable());
    } else {
      requireInput(status >= 128 && status < 240, "不支持该 MIDI 系统消息。");
      const type = status >> 4, channel = (status & 15) + 1;
      const body = bytes(type === 12 || type === 13 ? 1 : 2);
      requireInput(body.every(byte => byte < 128), "MIDI 音符事件损坏。");
      if (type === 8 || type === 9) output.push({ tick, channel, pitch: body[0], velocity: body[1],
        on: type === 9 && body[1] > 0 });
    }
  }
  return { trackNumber, trackName, events: output };
}

function fixedTiming(entries, defaultValue, message) {
  const start = entries.find(entry => entry.tick === 0)?.value ?? defaultValue;
  requireInput(entries.every(entry => entry.value === start), message);
  return start;
}

function estimateKey(notes) {
  // Major/minor key profiles, weighted by the sounding duration, with a modest final-note preference.
  const profiles = {
    major: [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88],
    minor: [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17]
  };
  let best = { score: -Infinity };
  const last = notes[notes.length - 1].pitch % 12;
  for (const [mode, weights] of Object.entries(profiles)) {
    const mean = weights.reduce((a, b) => a + b, 0) / 12;
    const spread = Math.sqrt(weights.reduce((a, b) => a + (b - mean) ** 2, 0));
    for (let root = 0; root < 12; root++) {
      const score = notes.reduce((sum, n) => sum + n.duration * (weights[(n.pitch - root + 12) % 12] - mean) / spread, 0)
        + (last === root ? 0.5 : 0);
      if (score > best.score) best = { score, mode, root };
    }
  }
  return best;
}

function readMidi(file, manifest) {
  requireInput(fs.statSync(file).size <= 4 * 1024 * 1024, "MIDI 过大，请导出旋律段。");
  const buffer = fs.readFileSync(file);
  requireInput(buffer.length >= 14 && buffer.toString("ascii", 0, 4) === "MThd" &&
    buffer.readUInt32BE(4) === 6, "MIDI 文件头无效。");
  const format = buffer.readUInt16BE(8), count = buffer.readUInt16BE(10), ppq = buffer.readUInt16BE(12);
  requireInput([0, 1].includes(format) && count >= 1 && (format !== 0 || count === 1) &&
    ppq > 0 && ppq < 32768, "只支持 PPQ 时间基准的标准 MIDI 0/1。");
  const shared = { tempos: [], meters: [], keys: [] };
  const tracks = [];
  let cursor = 14;
  for (let trackNumber = 0; trackNumber < count; trackNumber++) {
    requireInput(cursor + 8 <= buffer.length && buffer.toString("ascii", cursor, cursor + 4) === "MTrk",
      "MIDI 缺少音轨头。");
    const end = cursor + 8 + buffer.readUInt32BE(cursor + 4);
    requireInput(end <= buffer.length, "MIDI 轨道长度超出文件。");
    tracks.push(parseTrack(buffer.subarray(cursor + 8, end), trackNumber, shared));
    cursor = end;
  }
  const tempo = fixedTiming(shared.tempos, 500000, "首版只支持固定 BPM，请导出恒速片段。");
  let bpm = 60e6 / tempo;
  if (Math.abs(bpm - Math.round(bpm)) < 0.001) bpm = Math.round(bpm);
  const meter = fixedTiming(shared.meters, 4, "首版只支持单一拍号，请导出固定拍号片段。");
  if (manifest.midiTrack !== undefined)
    requireInput(Number.isInteger(manifest.midiTrack) && manifest.midiTrack >= 0 && manifest.midiTrack < count,
      "midiTrack 应为从 0 开始的轨道编号。");
  if (manifest.midiChannel !== undefined)
    requireInput(Number.isInteger(manifest.midiChannel) && manifest.midiChannel >= 1 && manifest.midiChannel <= 16,
      "midiChannel 应为从 1 开始的通道编号。");
  const choices = [];
  for (const track of tracks) {
    if (manifest.midiTrack !== undefined && manifest.midiTrack !== track.trackNumber) continue;
    const channels = new Set(track.events.filter(ev => ev.on && ev.channel !== 10).map(ev => ev.channel));
    for (const channel of channels) {
      if (manifest.midiChannel === undefined || manifest.midiChannel === channel) choices.push({ track, channel });
    }
  }
  requireInput(choices.length, "MIDI 没有可用的旋律音轨或所选轨道为空。");
  requireInput(choices.length === 1, "MIDI 含多个乐器，请在 JSON 中指定 midiTrack、midiChannel：" +
    choices.map(x => `轨${x.track.trackNumber} / 通道${x.channel}`).join("；"));
  const { track, channel } = choices[0];
  const notes = [], active = new Map();
  for (const ev of track.events) {
    if (ev.channel !== channel) continue;
    if (ev.on) {
      requireInput(!active.has(ev.pitch), "同音高旋律音符重叠，请导出单旋律 MIDI。");
      active.set(ev.pitch, ev);
    } else if (active.has(ev.pitch)) {
      const first = active.get(ev.pitch);
      notes.push({ beat: first.tick / ppq, duration: (ev.tick - first.tick) / ppq,
        pitch: ev.pitch, velocity: first.velocity / 127 });
      active.delete(ev.pitch);
    }
  }
  requireInput(!active.size && notes.length, "MIDI 有音符缺少终点，或旋律为空。");
  notes.sort((a, b) => a.beat - b.beat);
  const lastBeat = notes.reduce((end, note) => Math.max(end, note.beat + note.duration), 0);
  const bars = Math.ceil(lastBeat / (manifest.beatsPerBar ?? meter) - 1e-9);
  const key = shared.keys[0] || estimateKey(notes);
  requireInput(shared.keys.every(k => k.root === key.root && k.mode === key.mode), "暂不支持变调 MIDI。");
  const info = { title: manifest.title ?? path.parse(file).name, bpm: manifest.bpm ?? bpm,
    beatsPerBar: manifest.beatsPerBar ?? meter, bars: manifest.bars ?? bars,
    root: manifest.root ?? key.root, mode: manifest.mode ?? key.mode };
  return normalized(info, notes, { type: "midi", track: track.trackNumber, channel,
    keySource: manifest.root !== undefined || manifest.mode !== undefined ? "manifest" : shared.keys.length ? "midi" : "estimated" });
}

function readScore(inputFile) {
  const ext = path.extname(inputFile).toLowerCase();
  if (ext === ".mid" || ext === ".midi") return readMidi(inputFile, {});
  requireInput(ext === ".json", "请输入旋律 JSON 或单旋律 MIDI。WAV 通过含节拍与调性的 JSON 引用。");
  const manifest = JSON.parse(fs.readFileSync(inputFile, "utf8").replace(/^\uFEFF/, ""));
  requireInput(manifest && typeof manifest === "object" && !Array.isArray(manifest), "旋律 JSON 必须是对象。");
  const choices = ["notes", "melodyWav", "melodyMidi"].filter(key => Object.hasOwn(manifest, key));
  requireInput(choices.length === 1, "请只提供 notes、melodyWav 或 melodyMidi 其中一项。");
  if (choices[0] === "notes") return normalized(manifest, manifest.notes, { type: "notes" });
  const file = localAsset(inputFile, manifest[choices[0]]);
  return choices[0] === "melodyWav" ? transcribe(file, manifest) : readMidi(file, manifest);
}

module.exports = { readScore,localAsset };
