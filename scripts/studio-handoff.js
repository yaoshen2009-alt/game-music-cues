"use strict";

const fs = require("node:fs");
const path = require("node:path");
const {localAsset} = require("./melody");

function writeJSON(file, value) {
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + "\n");
}

function keepInput(out, group, file) {
  const folder = path.join(out, "source", group);
  fs.mkdirSync(folder, {recursive:true});
  const relative = path.posix.join("source", group, path.basename(file));
  fs.copyFileSync(file, path.join(out, relative));
  return relative;
}

function keepMelody(out, audio) {
  const original = keepInput(out, "music", audio);
  if (path.extname(audio).toLowerCase() !== ".json") return original;
  const score = JSON.parse(fs.readFileSync(audio, "utf8").replace(/^\uFEFF/, ""));
  const key = Object.hasOwn(score, "melodyWav") ? "melodyWav" :
    Object.hasOwn(score, "melodyMidi") ? "melodyMidi" : null;
  if (key) {
    const referenced = localAsset(audio, score[key]);
    const segments = score[key].split("/");
    if (segments.every(s => s && s !== "." && s !== ".." && !/[\\:\x00-\x1f]/.test(s))) {
      const copy = path.join(out, "source", "music", ...segments);
      fs.mkdirSync(path.dirname(copy), {recursive:true});
      fs.copyFileSync(referenced, copy);
      return original;
    }
    // A portable manifest also handles legacy Windows separators and relative aliases.
    const assetName = key === "melodyWav" ? "melody.wav" : "melody.mid";
    const assetDir = path.join(out, "source", "music", "linked");
    fs.mkdirSync(assetDir);
    fs.copyFileSync(referenced, path.join(assetDir, assetName));
    const portable = "source/music/linked/manifest.json";
    writeJSON(path.join(out, portable), {...score, [key]:assetName});
    return portable;
  }
  if (typeof score.composition?.seed === "string") {
    const {title, bpm, beatsPerBar:meter, bars, root, mode, palette} = score;
    const {seed, density} = score.composition;
    writeJSON(path.join(out,"source","compose.brief.json"), {title,seed,bpm,meter,bars,root,mode,palette,density});
  }
  return original;
}

function displayString(s) {
  return JSON.stringify(s).replace(/[<>&`\u2028\u2029]/g, c =>
    "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
}

function writeHandoff(out, {audio,takeFile,bank,config,project,checks,voice}, guide) {
  const take = keepInput(out, "events", takeFile);
  const fromMelody = bank.sourceType === "melody";
  const sourceAudio = fromMelody ? keepMelody(out, audio) : "audio.stems.json";
  const editable = {
    title:config.title, brief:config.brief ?? "", baseline:"A.json", project:"B.json",
    take, audio:sourceAudio, eventLabels:config.eventLabels ?? {}, checks,voice
  };
  if (config.duration !== undefined) editable.duration = config.duration;
  if (fromMelody && config.audioOptions?.style) editable.audioOptions = {style:config.audioOptions.style};
  writeJSON(path.join(out, "source.session.json"), editable);

  const ids = [...new Set(project.rules.flatMap(r => [r.event, ...(r.cancelOn ?? [])]))];
  const lines = ids.map(id => {
    const label = Object.hasOwn(editable.eventLabels, id) ? editable.eventLabels[id] : null;
    const description = typeof label === "string" && label !== id ? " 对应显示名 `"+displayString(label)+"`" : "";
    return "- `"+displayString(id)+"`"+description;
  });
  const catalog = "## 当前 B 方案接收的事件\n\n" +
    (lines.length ? lines.join("\n") : "本方案仅播放开场混音，未配置事件规则。");
  const calls = ids.map(id => "  // onLevelEvent("+displayString(id)+");");
  const text = guide.replace("<!-- 本工程事件清单 -->", () => catalog)
    .replace("  // 本工程调用示例", () => calls.join("\n"));
  fs.writeFileSync(path.join(out, "接入游戏.md"), text);
}

module.exports = {writeHandoff};
