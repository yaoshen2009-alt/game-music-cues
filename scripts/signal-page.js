"use strict";

const fs = require("node:fs");
const path = require("node:path");

const kinds = ["original", "fixed", "adaptive"];
const template = path.join(__dirname, "../assets/signal-lab.html");

function writePage(outDir, manifest) {
  const dir = path.resolve(outDir);
  const files = {};
  const audio = {};
  const fileKinds = manifest.files.musicOnly ? [...kinds, "musicOnly"] : kinds;
  for (const kind of fileKinds) {
    const supplied = manifest.files[kind];
    const absolute = path.resolve(dir, supplied);
    const rel = path.relative(dir, absolute);
    if (!rel || rel.startsWith(".." + path.sep) || rel === ".." || path.isAbsolute(rel)) {
      throw Error("试听音频必须位于交付目录内。");
    }
    files[kind] = rel.split(path.sep).map(encodeURIComponent).join("/");
    if (kind !== "musicOnly") audio[kind] = fs.readFileSync(absolute).toString("base64");
  }
  const snapshot = {
    title: manifest.title,
    durationSec: manifest.durationSec,
    voiceAt: manifest.voiceAt,
    voiceEnd: manifest.voiceEnd,
    releaseAt: manifest.releaseAt,
    sources: manifest.sources,
    profile: manifest.profile,
    files, frames: manifest.frames, bands: manifest.bands,
    hotspots: manifest.hotspots, metrics: manifest.metrics, selection: manifest.selection,
    sharedGain: manifest.sharedGain
  };
  const replacements = {
    __SIGNAL_MANIFEST__: JSON.stringify(snapshot).replace(/[<>&\u2028\u2029]/g, ch =>
      "\\u" + ch.charCodeAt(0).toString(16).padStart(4, "0")),
    __SIGNAL_ORIGINAL__: audio.original,
    __SIGNAL_FIXED__: audio.fixed,
    __SIGNAL_ADAPTIVE__: audio.adaptive
  };
  const html = fs.readFileSync(template, "utf8").replace(/__SIGNAL_(?:MANIFEST|ORIGINAL|FIXED|ADAPTIVE)__/g,
    token => replacements[token]);
  const output = path.join(dir, "试听台.html");
  fs.writeFileSync(output, html, {encoding: "utf8", flag: "wx"});
  return output;
}

module.exports = {writePage};
