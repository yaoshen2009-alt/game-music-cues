"use strict";

// A deterministic black-box test. Acceptance is measured on output PCM using
// time-domain samples and sinusoidal projections, independently of the DSP's
// activity detector, frequency bands, gain plan and summary statistics.
const { readFileSync } = require("node:fs");
const path = require("node:path");
const { readWave } = require("./adapt-mix");
const { processScene } = require("./signal-dsp");

const rate = 24000;
const duration = 3;
const bassHz = 96;
const clashHz = 1560;
const tau = 2 * Math.PI;
const tests = [];

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function caseOf(name, inspect) {
  const measurements = {};
  try {
    inspect(measurements);
    tests.push({ name, passed: true, measurements });
  } catch (e) {
    tests.push({ name, passed: false, measurements, error: String(e.message ?? e) });
  }
}

function signal(fn, length = rate * duration, sampleRate = rate) {
  return Float32Array.from({ length }, (_, i) => fn(i / sampleRate, i));
}

function tone(hz, t) {
  return Math.sin(tau * hz * t);
}

function voiceLike(t) {
  let inside = -1;
  if (t >= .30 && t < 1.20) inside = t - .30;
  if (t >= 1.85 && t < 2.75) inside = t - 1.85;
  if (inside < 0) return 0;
  const edge = Math.min(1, inside / .02, (.9 - inside) / .02);
  const pulse = .55 + .45 * Math.sin(tau * 3.6 * inside) ** 2;
  return edge * pulse * (.065 * tone(clashHz, t) + .041 * tone(1300, t) + .037 * tone(1820, t));
}

const bass = signal(t => .18 * tone(bassHz, t));
const original = signal(t => .18 * tone(bassHz, t) + .25 * tone(clashHz, t));
const dialogue = signal(voiceLike);
const silence = new Float32Array(original.length);

function render(music, voice, profile = "balanced", sampleRate = rate) {
  const snapshots = [...music, ...voice].map(ch => Buffer.from(new Uint8Array(ch.buffer, ch.byteOffset, ch.byteLength)));
  const result = processScene({ music, voice, profile, rate: sampleRate });
  check(Array.isArray(result.music) && result.music.length === music.length, "Output channel count");
  result.music.forEach((ch, i) => {
    check(ch.length === music[i].length && ch.every(Number.isFinite), "Output shape or non-finite sample");
  });
  [...music, ...voice].forEach((ch, i) => {
    check(snapshots[i].equals(Buffer.from(ch.buffer, ch.byteOffset, ch.byteLength)), "Input PCM altered");
  });
  return result.music;
}

// Hann-weighted sine and cosine projections. Normalisation cancels when
// comparing the same region in two renders.
function amplitude(ch, hz, start, end, sampleRate = rate) {
  const first = Math.round(start * sampleRate), count = Math.round(end * sampleRate) - first;
  let real = 0, imag = 0, weightSum = 0;
  for (let n = 0; n < count; n++) {
    const i = first + n, weight = .5 - .5 * Math.cos(tau * n / (count - 1));
    real += weight * ch[i] * Math.cos(tau * hz * i / sampleRate);
    imag += weight * ch[i] * Math.sin(tau * hz * i / sampleRate);
    weightSum += weight;
  }
  return 2 * Math.hypot(real, imag) / weightSum;
}

function gainDb(input, output, hz, start = .50, end = 1.05) {
  return 20 * Math.log10(Math.max(1e-12, amplitude(output, hz, start, end)) / amplitude(input, hz, start, end));
}

function maxDifference(a, b) {
  let m = 0;
  for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i]));
  return m;
}

function rounded(v) { return Math.round(v * 1000) / 1000; }

caseOf("silence-bypass", m => {
  const [out] = render([original], [silence]);
  m.peakSampleError = maxDifference(original, out);
  check(m.peakSampleError < 2e-6, "Dialogue silence altered music");
});

caseOf("separated-registers", m => {
  const [out] = render([bass], [dialogue]);
  m.bassChangeDb = rounded(gainDb(bass, out, bassHz));
  check(Math.abs(m.bassChangeDb) < 1, "Bass attenuated with speech far from its frequency");
});

caseOf("quiet-stationary-room-tone", m => {
  let seed = 531;
  const roomTone = signal(() => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return .00065 * (seed / 2147483648 - 1);
  });
  const [out] = render([original], [roomTone]);
  m.roomToneRmsDbfs = rounded(20 * Math.log10(Math.sqrt(roomTone.reduce((sum, v) => sum + v*v, 0) / roomTone.length)));
  m.targetChangeDb = rounded(gainDb(original, out, clashHz));
  check(Math.abs(m.targetChangeDb) < 1, "Low-level digital room tone triggered sustained attenuation");
});

caseOf("clear-voice-with-quiet-bed", m => {
  const bed = signal(t => .0005 * tone(clashHz, t));
  const [out] = render([bed], [dialogue]);
  m.changeDb = rounded(gainDb(bed, out, clashHz));
  check(Math.abs(m.changeDb) < 1, "Unnecessarily ducked a bed over 35 dB below voice");
});

caseOf("conflict-and-music-retention", m => {
  const [out] = render([original], [dialogue]);
  m.targetChangeDb = rounded(gainDb(original, out, clashHz));
  m.bassChangeDb = rounded(gainDb(original, out, bassHz));
  // A fixed 25% gain changes every frequency by -12.04 dB.
  m.fixedBassChangeDb = rounded(20 * Math.log10(.25));
  // Fairer control: match the achieved cut at the contested frequency, then
  // measure bass under a broadband attenuator calibrated to that same cut.
  const matchedGain = 10 ** (m.targetChangeDb / 20);
  const matched = original.map(x => x * matchedGain);
  m.matchedBroadbandBassChangeDb = rounded(gainDb(original, matched, bassHz));
  m.bassAdvantageAtEqualTargetCutDb = rounded(m.bassChangeDb - m.matchedBroadbandBassChangeDb);
  check(m.targetChangeDb <= -3 && Math.abs(m.bassChangeDb) < 1, "Failed selective attenuation at known frequencies");
});

caseOf("speech-pause-and-return", m => {
  const [out] = render([original], [dialogue]);
  m.pauseGainDb = rounded(gainDb(original, out, clashHz, 1.48, 1.66));
  m.resumedSpeechGainDb = rounded(gainDb(original, out, clashHz, 2.10, 2.57));
  check(Math.abs(m.pauseGainDb) < 1 && m.resumedSpeechGainDb <= -3, "Did not recover through a pause and respond to resumed speech");
});

caseOf("opposite-polarity-stereo", m => {
  const inverse = x => x.map(s => -s);
  const [left, right] = render([original, inverse(original)], [dialogue, inverse(dialogue)]);
  m.targetChangeDb = rounded(gainDb(original, left, clashHz));
  m.stereoNullPeak = maxDifference(left, inverse(right));
  check(m.targetChangeDb <= -3 && m.stereoNullPeak < 2e-5, "Lost antiphase speech detection or stereo relationship");
});

caseOf("profile-strength-order", m => {
  for (const p of ["light", "balanced", "strong"]) {
    const [out] = render([original], [dialogue], p);
    m[p] = rounded(gainDb(original, out, clashHz));
  }
  check(m.strong <= m.balanced + .2 && m.balanced <= m.light + .2 && m.light - m.strong >= 1, "Profile strengths are not distinguishable in contested band");
});

caseOf("other-registers-and-rates", m => {
  for (const [sampleRate, hz] of [[16000, 940], [44100, 2190], [48000, 3100]]) {
    const length = Math.round(sampleRate * 1.5);
    const scene = fn => signal(fn, length, sampleRate);
    const bed = scene(t => .2 * tone(hz, t) + .12 * tone(101, t));
    const speech = scene(t => (t < .28 || t > 1.2) ? 0 :
      (.8 + .2 * Math.cos(tau * 4 * t)) * (.05 * tone(hz, t) + .03 * tone(hz * .95, t)));
    const [out] = render([bed], [speech], "balanced", sampleRate);
    const measure = frequency => 20 * Math.log10(
      amplitude(out, frequency, .55, 1.05, sampleRate) / amplitude(bed, frequency, .55, 1.05, sampleRate));
    const target = measure(hz), bassChange = measure(101);
    m[sampleRate + "Hz"] = { toneHz: hz, targetChangeDb: rounded(target), bassChangeDb: rounded(bassChange) };
    check(target <= -2 && Math.abs(bassChange) < 1, "Frequency selectivity across other registers or sample rates");
  }
});

caseOf("short-and-edge-lengths", m => {
  for (const [n, sampleRate] of [[1, 8000], [37, 44100], [127, 96000], [337, 16000]]) {
    const ch = signal(t => .25 * tone(800, t) + .05, n, sampleRate);
    const [out] = render([ch], [new Float32Array(n)], "balanced", sampleRate);
    check(maxDifference(ch, out) < 2e-6, "Short or boundary frame leaked samples");
    render([ch], [ch.slice()], "balanced", sampleRate);
  }
  m.sampleCounts = [1, 37, 127, 337];
});

function readChannel(file, channel) {
  const w = readWave(readFileSync(file));
  const data = new Float32Array(w.frames);
  for (let i = 0; i < w.frames; i++) data[i] = w.pcm.readInt16LE(i * w.stride + 2 * Math.min(channel, w.channels - 1)) / 32768;
  return { rate: w.rate, data };
}

caseOf("bundled-npc-and-stereo-music", m => {
  const folder = path.resolve(__dirname, "../examples/remix");
  const left = readChannel(path.join(folder, "full-mix.wav"), 0);
  const right = readChannel(path.join(folder, "full-mix.wav"), 1);
  const voice = readChannel(path.join(folder, "npc-line.wav"), 0);
  const aligned = signal(t => {
    const source = (t - .65) * voice.rate;
    const i = Math.floor(source), f = source - i;
    return i < 0 || i + 1 >= voice.data.length ? 0 : (1 - f) * voice.data[i] + f * voice.data[i + 1];
  }, left.data.length, left.rate);
  const [out] = render([left.data, right.data], [aligned, aligned], "balanced", left.rate);
  m.seconds = rounded(left.data.length / left.rate);
  m.peakSampleChange = maxDifference(left.data, out);
  const prefix = Math.floor(.32 * left.rate);
  m.leadingSilencePeakError = maxDifference(left.data.subarray(0, prefix), out.subarray(0, prefix));
  check(m.leadingSilencePeakError < 2e-5, "Music changed far before NPC onset");
});

const passed = tests.filter(t => t.passed).length;
process.stdout.write(JSON.stringify({ passed, total: tests.length, tests }, null, 2) + "\n");
process.exitCode = passed === tests.length ? 0 : 1;
