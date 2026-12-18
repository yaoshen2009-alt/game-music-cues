/* Seeded 24 kHz kit voice shared by composition and imported BGM accents. */
(function(root,factory) {
  if (typeof module === "object" && module.exports) module.exports=factory();
  else root.GamePercussion=factory();
})(globalThis,function() {
  "use strict";
  const SAMPLE_RATE=24000, TABLE_SIZE=2048, TABLE_MASK=TABLE_SIZE-1;
  const TAU=2*Math.PI;
  const sine=Float64Array.from({length:TABLE_SIZE},(_,i)=>Math.sin(i*TAU/TABLE_SIZE));

function putDrum(mix, e, secPerBeat, loop) {
  const kick = e.pitch === 36, snare = e.pitch === 38, open = e.pitch === 46, tom = e.pitch === 45;
  const seconds = kick ? .26 : snare ? .19 : open ? .23 : tom ? .28 : .076;
  const start = Math.round(e.beat * secPerBeat * SAMPLE_RATE);
  const steps = Math.round(seconds * SAMPLE_RATE);
  const length = loop ? steps : Math.min(steps, mix.length - start);
  let seed = (start + e.pitch * 7369 + 1) >>> 0, low = 0, phase = 0;
  let amp = 1, sweep = 1, pos = start % mix.length;
  const decay = Math.exp(-6.5 / steps), pitchDecay = Math.exp(-50 / SAMPLE_RATE);
  for (let i = 0; i < length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const noise = seed / 2147483648 - 1;
    low += .28 * (noise - low);
    const high = noise - low;
    phase += TABLE_SIZE / SAMPLE_RATE * (kick ? 48 + 103 * sweep : tom ? 94 + 56 * sweep : 175);
    const tone = sine[Math.floor(phase) & TABLE_MASK];
    const sample = kick ? .58 * tone + .025 * high * sweep :
      tom ? .40 * tone + .06 * high :
      snare ? .35 * high + .18 * tone : .19 * high;
    mix[pos] += e.velocity * Math.min(1, i / 32) * amp * sample;
    if (++pos === mix.length) pos = 0;
    amp *= decay;
    sweep *= pitchDecay;
  }
}

return {SAMPLE_RATE,putDrum};
});
