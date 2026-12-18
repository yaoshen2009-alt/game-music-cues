"use strict";

const {makeFFT} = require("./signal-fft");

const profiles = {
  light:    {limit: 5,  margin: 0, preserve: 0.37},
  balanced: {limit: 9,  margin: 3, preserve: 0.18},
  strong:   {limit: 13, margin: 6, preserve: 0.11},
};
const boundaries = [0, 150, 320, 640, 1250, 2500, 5000, 8500];
const relevance = [0.12, 0.62, 0.9, 1, 1, 1, 0.72, 0.24];
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const dbPower = p => 10 * Math.log10(Math.max(p, 1e-16));
function fade(x, lo, hi) {
  const w = clamp((x - lo) / (hi - lo), 0, 1);
  return w * w * (3 - 2 * w);
}
function quantile(sorted, p) { return sorted[Math.floor((sorted.length - 1) * p)]; }

function checkInputs(music, voice, rate, profile) {
  if (!Object.hasOwn(profiles, profile)) throw Error("频带让位强度应为 light、balanced 或 strong。");
  if (!Number.isInteger(rate) || rate < 8000 || rate > 96000) throw Error("采样率应在 8–96 kHz。");
  if (!Array.isArray(music) || !Array.isArray(voice) || ![1, 2].includes(music.length) ||
      music.length !== voice.length || !(music[0] instanceof Float32Array))
    throw Error("音乐与独立对白需先对齐到相同的单声道或立体声浮点轨道。");
  const length = music[0].length;
  if (!length || length > 180 * rate) throw Error("频谱回放应为大于零、最长 180 秒的一段场景。");
  for (const track of [...music, ...voice]) {
    if (!(track instanceof Float32Array) || track.length !== length) throw Error("音乐和对白的采样长度不一致。");
    for (let i = 0; i < length; i++) if (!Number.isFinite(track[i])) throw Error("存在无效的音频采样。");
  }
}

function layout(rate, size) {
  const nyquist = rate / 2;
  const cuts = boundaries.filter(f => f < nyquist / 1.04);
  const bands = cuts.map((lowHz, b) => {
    const highHz = cuts[b + 1] ?? nyquist;
    return {lowHz, highHz, label: lowHz + "–" + highHz + " Hz"};
  });
  const half = size / 2, spacing = rate / size;
  const bandIndex = new Uint8Array(half + 1), nextBand = new Uint8Array(half + 1);
  const interp = new Float32Array(half + 1), lo = new Uint16Array(half + 1), hi = new Uint16Array(half + 1);
  for (let k = 0; k <= half; k++) {
    const hz = k * spacing;
    let b = 0;
    while (b + 1 < cuts.length && hz >= cuts[b + 1]) b++;
    bandIndex[k] = b;
    // Smooth the gain across a small crossover region, instead of a brick-wall boundary.
    let left = b, right = b, blend = 0;
    for (let j = Math.max(1, b); j <= Math.min(cuts.length - 1, b + 1); j++) {
      const octaves = hz > 0 ? Math.log2(hz / cuts[j]) : -Infinity;
      if (Math.abs(octaves) < 0.14) {
        left = j - 1; right = j; blend = fade(octaves, -0.14, 0.14); break;
      }
    }
    nextBand[k] = right;
    // Left is either the same as right or its immediate predecessor.
    interp[k] = left === right ? 1 : blend;
    // Rectangular approximation to one equivalent rectangular bandwidth around this bin.
    const radius = Math.max(1, Math.round((24.7 + 0.108 * hz) / (2 * spacing)));
    lo[k] = Math.max(0, k - radius); hi[k] = Math.min(half + 1, k + radius + 1);
  }
  return {bands, bandIndex, nextBand, interp, lo, hi};
}

function windowed(track, center, window, fft, real, imag) {
  const offset = center - window.length / 2;
  const first = Math.max(0, -offset), last = Math.min(window.length, track.length - offset);
  real.fill(0); imag.fill(0);
  for (let j = first; j < last; j++) real[j] = track[offset + j] * window[j];
  fft(real, imag);
}

function powerSpectrum(tracks, center, tool, power) {
  const {real, imag, window, fft} = tool, half = window.length / 2;
  // Parseval, with sqrt-Hann window power N/2. Average L/R *power*, never first sum L/R.
  const normalizer = 2 / (window.length ** 2 * tracks.length);
  power.fill(0);
  for (const track of tracks) {
    windowed(track, center, window, fft, real, imag);
    for (let k = 0; k <= half; k++) {
      const copies = k === 0 || k === half ? 1 : 2;
      power[k] += copies * normalizer * (real[k] ** 2 + imag[k] ** 2);
    }
  }
}

function prefix(power, sums) {
  sums[0] = 0;
  for (let k = 0; k < power.length; k++) sums[k + 1] = sums[k] + power[k];
}

function inspectFrame(grid, tool, margin) {
  const {v, m, vp, mp, speechFirst, speechLast} = tool;
  prefix(v, vp); prefix(m, mp);
  const bandCount = grid.bands.length;
  const voicePower = new Float64Array(bandCount), target = new Float64Array(bandCount);
  const salience = new Float64Array(bandCount);
  let riskSum = 0, weightSum = 0, logs = 0, peakBin = 0;
  for (let k = speechFirst; k <= speechLast; k++) {
    peakBin = Math.max(peakBin, v[k]); logs += Math.log(v[k] + 1e-18);
  }
  const speechEnergy = vp[speechLast + 1] - vp[speechFirst];
  const binCount = speechLast - speechFirst + 1;
  const flatness = Math.exp(logs / binCount) / (speechEnergy / binCount + 1e-18);
  for (let k = 1; k < v.length; k++) {
    const weight = v[k], b = grid.bandIndex[k];
    if (weight < Math.max(peakBin * 1e-5, 1e-15)) continue;
    const left = grid.lo[k], right = grid.hi[k];
    const ve = vp[right] - vp[left], me = mp[right] - mp[left];
    const snr = dbPower(ve) - dbPower(me);
    // Per-cell shortfall in speech/music ratio. A loud bass note cannot trigger a distant high band.
    target[b] += weight * clamp(margin - snr, 0, 22);
    voicePower[b] += weight;
    riskSum += weight * relevance[b] * fade(3 - snr, 0, 12);
    weightSum += weight * relevance[b];
  }
  const peakBand = Math.max(1e-14, ...voicePower);
  for (let b = 0; b < bandCount; b++) {
    if (voicePower[b] > 0) target[b] /= voicePower[b];
    // Mask scarcely audible speech-band leakage. Otherwise one voice harmonic could duck the entire mix.
    salience[b] = relevance[b] * fade(dbPower(voicePower[b] / peakBand), -29, -14);
  }
  return {levelDb: dbPower(speechEnergy), flatness, target, salience, risk: weightSum > 0 ? riskSum / weightSum : 0};
}

function activity(frames, hopSec) {
  const levels = frames.map(f => f.levelDb).sort((a,b) => a-b);
  const upper = quantile(levels, .96);
  let floor = Math.max(-68, Math.min(quantile(levels, .18) + 5, upper - 25));
  const nonSilent = frames.filter(f => f.levelDb > -80);
  if (nonSilent.length > 3) {
    const nonzeroDb = nonSilent.map(f=>f.levelDb).sort((a,b)=>a-b);
    const flat = nonSilent.map(f=>f.flatness).sort((a,b)=>a-b);
    // A stationary broadband bed in a VO file is not a speaking actor.
    if (quantile(nonzeroDb,.85) - quantile(nonzeroDb,.20) < 5 && quantile(flat,.35) > .43)
      floor = Math.max(floor, quantile(nonzeroDb,.90) + 2);
  }
  const strength = frames.map(f => fade(f.levelDb, floor, floor + 10));
  const seeds = frames.map((f,i) => strength[i] * (1 - fade(f.flatness,.26,.61)));
  const reach = Math.min(16, Math.ceil(.07 / hopSec));
  for (let i = 0; i < frames.length; i++) {
    // Keep breathy consonants around voiced syllables, but do not bridge an actual quiet pause.
    let nearby = seeds[i];
    for (let j = Math.max(0,i-reach); j <= Math.min(frames.length-1,i+reach); j++)
      nearby = Math.max(nearby, seeds[j] * (1 - .48 * Math.abs(i-j)/(reach+1)));
    frames[i].active = strength[i] * nearby;
  }
  return floor;
}

// Exact minimizer of a finite-state path for one band: residual shortfall, removed music,
// and squared slew. Backtracking over the whole scene lets a short syllable differ from a sustained one.
function planBand(frames, b, settings, hopSec) {
  const count = settings.limit + 1, len = frames.length;
  const back = new Uint8Array(count * len);
  let prev = new Float64Array(count), curr = new Float64Array(count);
  prev.fill(Infinity); prev[0] = 0;
  const speed = (.010 / hopSec) ** 2;
  const attack = 1.05 * speed, release = 2.0 * speed;
  for (let i = 0; i < len; i++) {
    const frame = frames[i], weight = frame.salience[b] * frame.active;
    const need = frame.target[b];
    for (let state = 0; state < count; state++) {
      // A pre-/post-echo guard forbids attenuation during unvoiced silence.
      if (state && frame.active < .035) { curr[state] = Infinity; continue; }
      let best = Infinity, predecessor = 0;
      for (let old = 0; old < count; old++) {
        const step = state - old;
        const cost = prev[old] + step * step * (step >= 0 ? attack : release);
        if (cost < best) { best = cost; predecessor = old; }
      }
      const deficit = Math.max(0, need-state);
      curr[state] = best + weight * deficit * deficit + settings.preserve * state * state;
      back[i*count+state] = predecessor;
    }
    [prev, curr] = [curr, prev];
  }
  let state = 0;
  for (let j=1;j<count;j++) if (prev[j] < prev[state]) state = j;
  for (let i=len-1;i>=0;i--) {
    frames[i].cutDb[b] = state;
    state = back[i*count+state];
  }
}

function resynth(music, frames, grid, tool, hop) {
  const {window, real, imag, fft} = tool;
  const size = window.length, half = size/2, length = music[0].length;
  const output = music.map(channel => new Float32Array(channel));
  if (frames.every(f => f.cutDb.every(cut => cut === 0))) return output;
  const norm = new Float32Array(length), weights = new Float64Array(half+1);
  for (let i=0;i<frames.length;i++) {
    const center=i*hop, offset=center-half;
    const first=Math.max(0,-offset), last=Math.min(size,length-offset);
    for (let j=first;j<last;j++) norm[offset+j] += window[j] * window[j];
  }
  // Add only the difference from unity, so inactive regions stay sample-identical.
  for (let i=0;i<frames.length;i++) {
    const center=i*hop, offset=center-half, cuts=frames[i].cutDb;
    if (cuts.every(cut=>cut === 0)) continue;
    for (let k=0;k<=half;k++) {
      const right=grid.nextBand[k], blend=grid.interp[k];
      const db=blend === 1 ? cuts[right] : (1-blend)*cuts[right-1]+blend*cuts[right];
      weights[k] = 10**(-db/20)-1;
    }
    const first=Math.max(0,-offset), last=Math.min(size,length-offset);
    for (let ch=0;ch<music.length;ch++) {
      windowed(music[ch],center,window,fft,real,imag);
      for (let k=0;k<size;k++) {
        const g = weights[k <= half ? k : size-k];
        real[k] *= g; imag[k] *= g;
      }
      fft(real,imag,true);
      for (let j=first;j<last;j++) output[ch][offset+j] += real[j]*window[j]/norm[offset+j];
    }
  }
  return output;
}

function processScene({music, voice, rate, profile = "balanced"}) {
  checkInputs(music, voice, rate, profile);
  const size = 2 ** Math.ceil(Math.log2(rate * .032)), hop = size / 4, half=size/2;
  const length = music[0].length, hopSec=hop/rate, settings=profiles[profile];
  const durationSec = length/rate, grid=layout(rate,size);
  const window = Float64Array.from({length:size},(_,j)=>Math.sin(Math.PI*(j+.5)/size));
  const tool = {window,fft:makeFFT(size),real:new Float64Array(size),imag:new Float64Array(size),
    v:new Float64Array(half+1),m:new Float64Array(half+1),vp:new Float64Array(half+2),mp:new Float64Array(half+2),
    speechFirst:Math.max(1,Math.ceil(100*size/rate)),speechLast:Math.min(half,Math.floor(7000*size/rate))};
  const analysis=[];
  for (let center=0;center<length;center+=hop) {
    powerSpectrum(voice,center,tool,tool.v); powerSpectrum(music,center,tool,tool.m);
    const f=inspectFrame(grid,tool,settings.margin);
    f.cutDb=new Array(grid.bands.length).fill(0); analysis.push(f);
  }
  const activityFloorDbfs=activity(analysis,hopSec);
  for (let b=0;b<grid.bands.length;b++) planBand(analysis,b,settings,hopSec);
  let maxCutDb=0, activeSec=0, conflictSec=0, affectedSec=0;
  const frames=analysis.map((f,i)=>{
    const t=i*hopSec, span=Math.min(hopSec,durationSec-t);
    const conflict=f.active*f.risk, peak=Math.max(...f.cutDb);
    maxCutDb=Math.max(maxCutDb,peak);
    if(f.active>=.5) activeSec+=span;
    if(conflict>=.25) conflictSec+=span;
    if(peak>0) affectedSec+=span;
    return {t,active:f.active,conflict,cutDb:f.cutDb};
  });
  const output=resynth(music,frames,grid,tool,hop);
  const report={profile,fftSize:size,hopSamples:hop,durationSec,activityFloorDbfs,activeSec,conflictSec,affectedSec,
    targetMarginDb:settings.margin,limitDb:settings.limit,maxCutDb,method:"stft-erb-band-path-v1"};
  return {music:output,report,frames,bands:grid.bands};
}

module.exports={processScene};
