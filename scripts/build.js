"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { simulate } = require("./engine.js");

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function record(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function identifier(value, field) {
  check(typeof value === "string" && value.trim() === value && value.length > 0 &&
    !/[\x00-\x1f\x7f]/.test(value) && !["*", "__proto__", "constructor", "prototype"].includes(value),
    field + " 需要一个非空名称。");
}

function number(value, field, positive = false) {
  check(Number.isFinite(value) && (positive ? value > 0 : value >= 0), field + " 数值无效。");
}

function array(value, name, allowEmpty = false) {
  check(Array.isArray(value) && (allowEmpty || value.length > 0), name + " 需要一个有效数组。");
  for (const row of value) check(record(row), name + " 中的条目需要是对象。");
}

function uniqueIds(rows, field) {
  const ids = new Set();
  for (const row of rows) {
    identifier(row.id, field + ".id");
    check(!ids.has(row.id), field + " 的编号重复：" + row.id);
    ids.add(row.id);
  }
  return ids;
}

function validateProject(p) {
  check(record(p), "项目需要是 JSON 对象。");
  check(typeof p.title === "string" && p.title.trim(), "请填写 title。");
  number(p.bpm, "bpm", true);
  for (const key of ["beatsPerBar", "loopBeats"]) {
    check(Number.isSafeInteger(p[key]) && p[key] > 0, key + " 需要是正整数。");
  }
  number(p.firstBeatSec, "firstBeatSec");
  const secondsPerLoop = p.loopBeats * 60 / p.bpm;
  check(Number.isFinite(secondsPerLoop) && p.firstBeatSec < secondsPerLoop,
    "firstBeatSec 必须在一个循环内。");
  array(p.stems, "stems");
  array(p.states, "states");
  array(p.rules, "rules");
  array(p.events, "events", true);
  const stems = uniqueIds(p.stems, "stems");
  const states = uniqueIds(p.states, "states");
  check(states.has(p.initial), "initial 未对应到已有状态。");
  for (const stem of p.stems) {
    check(typeof stem.file === "string" && stem.file.trim() && !/[\x00-\x1f]/.test(stem.file) &&
      !path.win32.isAbsolute(stem.file) && !path.posix.isAbsolute(stem.file) &&
      !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(stem.file),
      stem.id + " 的 file 应为相对项目文件的本地 WAV 路径。");
  }
  for (const state of p.states) {
    check(typeof state.label === "string" && state.label.trim(), state.id + " 缺少 label。");
    check(record(state.gains), state.id + " 缺少 gains。");
    for (const [id, gain] of Object.entries(state.gains)) {
      check(stems.has(id), state.id + " 使用了未知分轨：" + id);
      check(Number.isFinite(gain) && gain >= 0 && gain <= 1, state.id + " 的音量必须在 0～1 之间。");
    }
    for (const stem of stems) check(Object.hasOwn(state.gains, stem), state.id + " 缺少分轨音量：" + stem);
  }
  const triggers = new Set();
  for (const rule of p.rules) {
    identifier(rule.event, "rule.event");
    check(states.has(rule.from) || rule.from === "*", rule.event + " 的 from 未对应到已有状态。");
    check(states.has(rule.to), rule.event + " 的 to 未对应到已有状态。");
    check(["beat", "bar", "now"].includes(rule.grid), rule.event + " 的 grid 需要是 beat、bar 或 now。");
    number(rule.delayBeats, rule.event + ".delayBeats");
    number(rule.fadeBeats, rule.event + ".fadeBeats");
    const key = JSON.stringify([rule.from, rule.event]);
    check(!triggers.has(key), "同一来源和事件有重复规则：" + rule.from + " / " + rule.event);
    triggers.add(key);
  }
  let previous = -1;
  for (const item of p.events) {
    identifier(item.event, "events.event");
    number(item.at, "events.at");
    check(item.at >= previous, "events 必须依触发时间升序排列。");
    previous = item.at;
  }
}

function inspectWave(bytes, name) {
  function valid(ok, detail) {
    check(ok, name + "：" + detail);
  }
  valid(bytes.length >= 12 && bytes.toString("ascii", 0, 4) === "RIFF" &&
    bytes.toString("ascii", 8, 12) === "WAVE", "需要未压缩的 PCM16 WAV。");
  const boundary = bytes.readUInt32LE(4) + 8;
  valid(boundary >= 12 && boundary <= bytes.length, "RIFF 长度不完整。");
  let fmt, dataLength;
  for (let p = 12; p < boundary;) {
    valid(p + 8 <= boundary, "WAV 块头不完整。");
    const kind = bytes.toString("ascii", p, p + 4);
    const length = bytes.readUInt32LE(p + 4);
    const start = p + 8;
    valid(start + length <= boundary, "WAV 音频块被截断。");
    if (kind === "fmt ") {
      valid(!fmt && length >= 16, "WAV 格式块重复或不完整。");
      const tag = bytes.readUInt16LE(start);
      const channels = bytes.readUInt16LE(start + 2);
      const rate = bytes.readUInt32LE(start + 4);
      const byteRate = bytes.readUInt32LE(start + 8);
      const align = bytes.readUInt16LE(start + 12);
      const bits = bytes.readUInt16LE(start + 14);
      const extensiblePcm = tag === 0xfffe && length >= 40 &&
        bytes.readUInt16LE(start + 16) >= 22 && bytes.readUInt16LE(start + 18) === 16 &&
        bytes.subarray(start + 24, start + 40).toString("hex") === "0100000000001000800000aa00389b71";
      valid((tag === 1 || extensiblePcm) && bits === 16 && (channels === 1 || channels === 2),
        "仅支持单声道或双声道 PCM16。");
      valid(rate > 0 && align === channels * 2 && byteRate === rate * align,
        "WAV 采样率或帧宽度有误。");
      fmt = { rate, align };
    }
    if (kind === "data") {
      valid(dataLength === undefined && length > 0, "WAV 数据为空或包含多段 data。");
      dataLength = length;
    }
    p = start + length + length % 2;
    valid(p <= boundary, "WAV 填充字节不完整。");
  }
  valid(fmt && dataLength && dataLength % fmt.align === 0, "WAV 缺少有效 fmt 或 data。");
  return { rate: fmt.rate, frames: dataLength / fmt.align };
}

function readStems(project, sourceFolder) {
  const root = fs.realpathSync(sourceFolder);
  let first;
  return project.stems.map((stem, index) => {
    let data;
    try {
      const source = fs.realpathSync(path.resolve(root, stem.file));
      const relative = path.relative(root, source);
      check(relative && relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative),
        stem.id + " 的分轨位于工程目录之外。请先将指定的 WAV 复制到工程目录内。");
      data = fs.readFileSync(source);
    } catch (err) {
      if (!err.code) throw err;
      throw new Error("读取分轨失败：" + stem.id + " (" + stem.file + ")：" + err.code);
    }
    const wave = inspectWave(data, stem.id);
    if (!first) first = wave;
    check(wave.rate === first.rate && wave.frames === first.frames,
      stem.id + " 与首条分轨的采样率或采样帧数不同。请导出同一起止位置的音轨。");
    const expected = project.loopBeats * 60 / project.bpm * wave.rate;
    check(Math.abs(wave.frames - expected) <= 1.000001,
      stem.id + " 的时长与 loopBeats、bpm 不符。实际 " + wave.frames +
      " 帧，期望约 " + Math.round(expected) + " 帧。");
    return { id: stem.id, file: "stems/" + String(index + 1).padStart(2, "0") + ".wav", data };
  });
}

function escapedJSON(value) {
  const chars = { "<": "\\u003c", ">": "\\u003e", "&": "\\u0026", "\u2028": "\\u2028", "\u2029": "\\u2029" };
  return JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, c => chars[c]);
}

function build(projectFile, outputFolder) {
  const input = path.resolve(projectFile);
  const target = path.resolve(outputFolder);
  check(!fs.existsSync(target), "输出目录已存在，请另选一个新版本目录：" + target);
  const project = JSON.parse(fs.readFileSync(input, "utf8").replace(/^\uFEFF/, ""));
  validateProject(project);
  const assets = readStems(project, path.dirname(input));
  const config = { ...project, stems: assets.map(({ id, file }) => ({ id, file })) };
  const timeline = simulate(config, config.events);
  check(timeline.every(row => row.start === null || (Number.isFinite(row.start) && Number.isFinite(row.end))),
    "时间参数超过可表示范围。");
  const audio = Object.fromEntries(assets.map(item => [item.id, item.data.toString("base64")]));
  const data = escapedJSON({ project: config, audio, timeline });
  const engine = fs.readFileSync(path.join(__dirname, "engine.js"), "utf8");
  const template = fs.readFileSync(path.join(__dirname, "..", "assets", "preview.html"), "utf8");
  for (const token of ["__MUSIC_DATA__", "__MUSIC_ENGINE__"]) {
    check(template.split(token).length === 2, "试听模板标记缺失或重复：" + token);
  }
  const html = template.replace(/__MUSIC_DATA__|__MUSIC_ENGINE__/g,
    marker => marker === "__MUSIC_DATA__" ? data : engine);
  const parent = path.dirname(target);
  fs.mkdirSync(parent, { recursive: true });
  const staging = fs.mkdtempSync(path.join(parent, ".music-cues-"));
  try {
    fs.mkdirSync(path.join(staging, "stems"));
    for (const item of assets) fs.writeFileSync(path.join(staging, item.file), item.data);
    fs.writeFileSync(path.join(staging, "preview.html"), html);
    fs.writeFileSync(path.join(staging, "music-config.json"), JSON.stringify(config, null, 2) + "\n");
    fs.writeFileSync(path.join(staging, "timeline.json"), JSON.stringify(timeline, null, 2) + "\n");
    check(!fs.existsSync(target), "目标已被其他操作创建，请另选目录。");
    fs.renameSync(staging, target);
  } finally {
    if (fs.existsSync(staging)) fs.rmSync(staging, { recursive: true, force: true });
  }
  return { target, timeline };
}

if (require.main === module) {
  try {
    check(process.argv.length === 4, "用法：node build.js <项目.json> <新输出目录>");
    const { target, timeline } = build(process.argv[2], process.argv[3]);
    console.log("已生成试听与可移植配置：" + target);
    console.log("事件 " + timeline.length + " 条，生效转场 " + timeline.filter(r => r.status === "applied").length + " 条。");
  } catch (err) {
    console.error("生成失败：" + err.message);
    process.exitCode = 1;
  }
}

module.exports = { build, validateProject, inspectWave };
