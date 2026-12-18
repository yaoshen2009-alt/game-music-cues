"use strict";

const {SAMPLE_RATE,putDrum} = require("./drum-voice");
const TABLE_SIZE = 2048;
const TABLE_MASK = TABLE_SIZE - 1;
const TAU = 2 * Math.PI;
const sine = Float64Array.from({length: TABLE_SIZE}, (_, i) => Math.sin(i * TAU / TABLE_SIZE));

// An oscillator bank per voice. Higher octaves use fewer partials to avoid aliasing.
const voices = {
  felt:   {wave: [1, .30, .14, .045, .015], attack: .006, decay: 3.1, sustain: .15, release: .17, level: .35},
  pluck:  {wave: [1, .42, .02, .22, .11, .03, .04], attack: .004, decay: 6.8, sustain: .08, release: .12, level: .41},
  flute:  {wave: [1, .08, .16, .025], attack: .055, decay: 1.0, sustain: .76, release: .15, level: .20, vibrato: .0018},
  cello:  {wave: [1, .32, .21, .10, .06, .028], attack: .065, decay: 1.3, sustain: .68, release: .24, level: .23, vibrato: .001},
  neon:   {wave: [1, .31, .22, .16, .10, .08, .045, .035], attack: .009, decay: 2.2, sustain: .62, release: .095, level: .29},
  bass:   {wave: [1, .42, .15, .05], attack: .006, decay: 5.0, sustain: .46, release: .04, level: .36},
  brass:  {wave: [.76, 1, .38, .22, .12, .063, .025], attack: .032, decay: 1.4, sustain: .77, release: .13, level: .315, vibrato: .0017},
  horn:   {wave: [1, .62, .28, .135, .055], attack: .054, decay: 1.1, sustain: .76, release: .19, level: .205, vibrato: .0012},
  bell:   {wave: [1, .19, .03, .30, .11, 0, .095], attack: .004, decay: 4.5, sustain: .06, release: .23, level: .31}
};
const tables = new Map();

function wavetable(key, frequency) {
  const harmonics = voices[key].wave;
  const count = Math.max(1, Math.min(harmonics.length, Math.floor(SAMPLE_RATE * .45 / frequency)));
  const id = key + count;
  if (tables.has(id)) return tables.get(id);
  const table = new Float64Array(TABLE_SIZE);
  let max = 0;
  for (let i = 0; i < TABLE_SIZE; i++) {
    for (let h = 0; h < count; h++) table[i] += harmonics[h] * sine[(i * (h + 1)) & TABLE_MASK];
    max = Math.max(max, Math.abs(table[i]));
  }
  for (let i = 0; i < TABLE_SIZE; i++) table[i] /= max;
  tables.set(id, table);
  return table;
}

function putTone(mix, e, instrument, secPerBeat, loop) {
  const v = voices[instrument], frequency = 440 * 2 ** ((e.pitch - 69) / 12);
  const table = wavetable(instrument, frequency);
  const start = Math.round(e.beat * secPerBeat * SAMPLE_RATE);
  const gate = Math.max(1, Math.round(e.duration * secPerBeat * SAMPLE_RATE));
  const release = Math.max(1, Math.round(v.release * SAMPLE_RATE));
  const length = loop ? gate + release : Math.min(gate + release, mix.length - start);
  const attack = Math.max(1, Math.min(gate, Math.round(v.attack * SAMPLE_RATE)));
  const inc = frequency * TABLE_SIZE / SAMPLE_RATE;
  const decayStep = Math.exp(-v.decay / SAMPLE_RATE), releaseStep = Math.exp(-7 / release);
  let phase = 0, oscSlow = .3, decay = 1, releaseGain = 1;
  let pos = start % mix.length;
  for (let i = 0; i < length; i++) {
    const attackGain = Math.min(1, i / attack);
    const env = attackGain * (v.sustain + (1 - v.sustain) * decay) * releaseGain;
    const ip = Math.floor(phase), f = phase - ip;
    const sample = table[ip] + f * (table[(ip + 1) & TABLE_MASK] - table[ip]);
    mix[pos] += sample * env * e.velocity * v.level;
    if (++pos === mix.length) pos = 0;
    const vib = v.vibrato ? v.vibrato * sine[Math.floor(oscSlow) & TABLE_MASK] : 0;
    phase += inc * (1 + vib);
    if (phase >= TABLE_SIZE) phase -= TABLE_SIZE;
    oscSlow += 5.2 * TABLE_SIZE / SAMPLE_RATE;
    decay *= decayStep;
    if (i >= gate - 1) releaseGain *= releaseStep;
  }
}

function renderWav(parts, bpm, lengthBeats, loop) {
  const secPerBeat = 60 / bpm;
  const count = Math.round(lengthBeats * secPerBeat * SAMPLE_RATE);
  const mix = new Float32Array(count);
  for (const part of parts) {
    if (part.voice !== "kit" && !voices[part.voice]) throw Error("未知音色 " + part.voice);
    for (const e of part.notes) {
      if (part.voice === "kit") putDrum(mix, e, secPerBeat, loop);
      else putTone(mix, e, part.voice, secPerBeat, loop);
    }
  }
  // A single headroom trim preserves dynamics and avoids clipping.
  let peak = 0;
  for (const v of mix) peak = Math.max(peak, Math.abs(v));
  const trim = Math.min(1, .88 / Math.max(peak, .001));
  const wav = Buffer.alloc(44 + 2 * count);
  wav.write("RIFF", 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(SAMPLE_RATE, 24); wav.writeUInt32LE(SAMPLE_RATE * 2, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write("data", 36);
  wav.writeUInt32LE(2 * count, 40);
  for (let i = 0; i < count; i++) {
    const edge = loop ? 1 : Math.min(1, (count - 1 - i) / (SAMPLE_RATE * .012));
    wav.writeInt16LE(Math.round(mix[i] * trim * edge * 32767), 44 + 2 * i);
  }
  return wav;
}

function vlq(n) {
  const bytes = [n & 127];
  while ((n = Math.floor(n / 128)) > 0) bytes.unshift(128 | (n & 127));
  return bytes;
}

function midiChunk(id, bytes) {
  const head = Buffer.alloc(8);
  head.write(id, 0); head.writeUInt32BE(bytes.length, 4);
  return Buffer.concat([head, Buffer.from(bytes)]);
}

function midiFile(parts, score) {
  const ppq = 960, endTick = Math.round(score.beatsPerBar * score.bars * ppq);
  const tempo = Math.round(60000000 / score.bpm);
  const tempoTrack = [0, 255, 81, 3, tempo >> 16, (tempo >> 8) & 255, tempo & 255,
    0, 255, 88, 4, score.beatsPerBar, 2, 24, 8, ...vlq(endTick), 255, 47, 0];
  const tracks = [midiChunk("MTrk", tempoTrack)];
  parts.forEach((part, index) => {
    const channel = part.voice === "kit" ? 9 : index;
    const name = Buffer.from(part.name, "utf8");
    const bytes = [0, 255, 3, ...vlq(name.length), ...name];
    if (part.voice !== "kit") bytes.push(0, 192 | channel, part.program);
    const events = [];
    for (const note of part.notes) {
      const start = Math.min(endTick - 1, Math.round(note.beat * ppq));
      const stop = Math.min(endTick, Math.max(start + 1, Math.round((note.beat + note.duration) * ppq)));
      events.push({at:start, on:1, pitch:note.pitch, vel:Math.max(1, Math.round(note.velocity * 127))},
        {at:stop, on:0, pitch:note.pitch, vel:0});
    }
    events.sort((a,b) => a.at - b.at || a.on - b.on || a.pitch - b.pitch);
    let prev = 0;
    for (const e of events) {
      bytes.push(...vlq(e.at - prev), (e.on ? 144 : 128) | channel, e.pitch, e.vel);
      prev = e.at;
    }
    bytes.push(...vlq(endTick - prev), 255, 47, 0);
    tracks.push(midiChunk("MTrk", bytes));
  });
  const header = Buffer.from([0, 1, 0, tracks.length, ppq >> 8, ppq & 255]);
  return Buffer.concat([midiChunk("MThd", header), ...tracks]);
}

module.exports = {SAMPLE_RATE, renderWav, midiFile};
