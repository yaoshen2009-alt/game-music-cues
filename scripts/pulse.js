"use strict";

const {readWave} = require("./adapt-mix");

// Estimate the regular pulse from low-frequency transients. Bar phase and tempo
// subdivisions remain ambiguous, so report competing candidates to the caller.
function estimatePulse(wav) {
  const {channels, rate, stride:block, pcm:data} = readWave(wav);
  const hop = Math.max(1, Math.round(rate / 200)), hz = rate / hop;
  const frames = Math.min(Math.floor(data.length / block), 32 * rate);
  const onset = [];
  let low = 0, lastBass = 0, lastEnergy = 0;
  const alpha = 1 - Math.exp(-2 * Math.PI * 160 / rate);
  for (let j = 0; j + hop <= frames; j += hop) {
    let bassSum = 0, fullSum = 0;
    for (let i = j; i < j + hop; i++) {
      let mono = data.readInt16LE(i * block) / 32768;
      if (channels === 2) mono = (mono + data.readInt16LE(i * block + 2) / 32768) / 2;
      low += alpha * (mono - low);
      bassSum += low * low; fullSum += mono * mono;
    }
    const bass = Math.sqrt(bassSum / hop), energy = Math.sqrt(fullSum / hop);
    onset.push(Math.max(0, bass - lastBass) + 0.35 * Math.max(0, energy - lastEnergy));
    lastBass = bass; lastEnergy = energy;
  }
  function correlation(lag) {
    let cross = 0, a = 0, b = 0;
    for (let i = lag; i < onset.length; i++) {
      cross += onset[i] * onset[i-lag];
      a += onset[i] ** 2; b += onset[i-lag] ** 2;
    }
    return cross / Math.max(1e-12, Math.sqrt(a*b));
  }
  const candidates = [];
  for (let lag = Math.round(hz * 60 / 180); lag <= Math.round(hz * 60 / 65); lag++) {
    const value = correlation(lag);
    if (value < correlation(lag - 1) || value < correlation(lag + 1)) continue;
    candidates.push({bpm: Math.round(hz*60/lag), score: 0.75*value + 0.25*correlation(lag*2)});
  }
  candidates.sort((a,b) => b.score-a.score);
  const distinct = candidates.filter((v,i) => candidates.slice(0,i).every(x => Math.abs(x.bpm-v.bpm)>3));
  const top=distinct[0], next=distinct[1];
  const reliable=!!top && frames/rate>=4 && top.score>=0.44 && (!next || top.score-next.score>=0.10);
  return {bpm: reliable ? top.bpm : null, candidates: distinct.slice(0,3).filter(v=>v.score>0.12)
    .map(v=>({bpm:v.bpm,periodicity:Number(v.score.toFixed(3))})), seconds:Number((frames/rate).toFixed(2))};
}

module.exports = {estimatePulse};
