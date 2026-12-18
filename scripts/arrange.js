"use strict";

const {SAMPLE_RATE, renderWav, midiFile} = require("./score-synth.js");
const NAMES = ["C", "D♭", "D", "E♭", "E", "F", "F♯", "G", "A♭", "A", "B♭", "B"];
const MODES = {major: [0,2,4,5,7,9,11], minor: [0,2,3,5,7,8,10]};
const ROMAN = {major: ["I","ii","iii","IV","V","vi","vii°"], minor: ["i","ii°","III","iv","v","VI","VII"]};
const EPS = 1e-8;

function requireValue(ok, message) {
  if (!ok) throw new Error(message);
}

function normalise(score) {
  requireValue(score && typeof score === "object", "请提供旋律工程。");
  const {bpm, beatsPerBar, bars, root, mode} = score;
  requireValue(typeof score.title === "string" && score.title.trim(), "旋律需要标题。");
  requireValue(Number.isFinite(bpm) && bpm >= 50 && bpm <= 210, "BPM 范围是 50 至 210。");
  requireValue([3,4].includes(beatsPerBar) && Number.isInteger(bars) && bars >= 1 && bars <= 16,
    "支持 3/4 或 4/4 拍、1 至 16 小节。");
  const beats = bars * beatsPerBar;
  requireValue(beats * 60 / bpm <= 60, "每个旋律循环最长 60 秒。");
  requireValue(Number.isInteger(root) && root >= 0 && root < 12 && ["major","minor"].includes(mode),
    "root 应为 0 至 11 的主音，mode 填 major 或 minor。");
  requireValue(Array.isArray(score.notes) && score.notes.length > 0 && score.notes.length <= 1024, "请提供 1 至 1024 个旋律音。");
  let end = 0;
  const notes = score.notes.map((n, i) => {
    requireValue(n && typeof n === "object", "旋律音需要 beat、duration 和 pitch。");
    const {beat, duration, pitch, velocity = .82} = n;
    requireValue(Number.isFinite(beat) && beat >= 0 && beat >= end - EPS &&
      Number.isFinite(duration) && duration >= 1/32 && beat + duration <= beats + EPS,
      "第 " + (i+1) + " 个音的位置、时值或重叠有误。");
    requireValue(Number.isInteger(pitch) && pitch >= 36 && pitch <= 96 &&
      Number.isFinite(velocity) && velocity > 0 && velocity <= 1, "音高范围 36 至 96，力度大于 0 且不超过 1。");
    end = beat + duration;
    return {beat, duration, pitch, velocity};
  });
  return {title:score.title, bpm, beatsPerBar, bars, root, mode, notes};
}

function chordOptions(score) {
  const scale = MODES[score.mode];
  return scale.map((offset, index) => {
    const pitchClass = (score.root + offset) % 12;
    const third = (scale[(index+2)%7] - offset + 12) % 12;
    const fifth = (scale[(index+4)%7] - offset + 12) % 12;
    const quality = fifth === 6 ? "dim" : third === 3 ? "m" : "";
    return {index, name:NAMES[pitchClass] + quality, roman:ROMAN[score.mode][index],
      pitchClass, intervals:[0, third, fifth]};
  });
}

// Score the notes actually sounding in each bar. A sustained or accented note
// has more say than a short chromatic approach note.
function melodyFit(score, bar, chord) {
  const start = bar * score.beatsPerBar, stop = start + score.beatsPerBar;
  let cost = chord.intervals[2] === 6 ? -.7 : 0;
  for (const note of score.notes) {
    const overlap = Math.min(stop, note.beat + note.duration) - Math.max(start, note.beat);
    if (overlap <= 0) continue;
    const interval = (note.pitch - chord.pitchClass + 120) % 12;
    const consonance = chord.intervals.includes(interval) ? 1.6 : [2, 5, 9].includes(interval) ? .12 : -.42;
    const accent = Math.abs(note.beat - start) < .01 ? 1.45 : 1;
    cost += overlap * consonance * accent * (.55 + .45 * note.velocity);
  }
  if ((bar === 0 || bar === score.bars-1) && chord.index === 0) cost += 1.5;
  return cost;
}

function voiceLeading(previous, next) {
  if (previous.index === next.index) return -.32;
  const rootMotion = (next.pitchClass - previous.pitchClass + 12) % 12;
  if (rootMotion === 5) return .73;
  if (rootMotion === 7) return .42;
  const shared = next.intervals.filter(n => previous.intervals.includes((next.pitchClass+n-previous.pitchClass+12)%12)).length;
  return .10 + .12 * shared;
}

function harmonise(score) {
  const chords = chordOptions(score);
  const parents = [];
  let best = chords.map(chord => melodyFit(score, 0, chord));
  for (let bar=1; bar<score.bars; bar++) {
    const next = [], row = [];
    for (const chord of chords) {
      let maximum = -Infinity, parent = 0;
      for (const prev of chords) {
        const value = best[prev.index] + voiceLeading(prev, chord);
        if (value > maximum) { maximum = value; parent = prev.index; }
      }
      next.push(maximum + melodyFit(score, bar, chord));
      row.push(parent);
    }
    parents.push(row);
    best = next;
  }
  let tail = best.indexOf(Math.max(...best));
  const path = [];
  for (let bar=score.bars-1; bar>=0; bar--) {
    path.unshift(chords[tail]);
    if (bar > 0) tail = parents[bar-1][tail];
  }
  return path;
}

function part(name, voice, program, notes = []) {
  return {name, voice, program, notes};
}

function add(part, beat, duration, pitch, velocity) {
  part.notes.push({beat, duration, pitch, velocity});
}

function inRegister(pc, bottom) {
  return bottom + (pc - bottom + 120) % 12;
}

function scoreParts(scene, score, chords) {
  const stealth = scene === "stealth", chase = scene === "chase";
  const lead = part("Theme", stealth ? "pluck" : chase ? "neon" : "brass", stealth ? 107 : chase ? 81 : 61, score.notes);
  const bass = part("Bass", stealth ? "cello" : chase ? "bass" : "horn", stealth ? 42 : chase ? 38 : 58);
  const color = part("Harmony", stealth ? "flute" : chase ? "pluck" : "horn", stealth ? 73 : chase ? 84 : 60);
  const rhythm = part("Percussion", "kit", 0);
  const meter = score.beatsPerBar;
  chords.forEach((chord, index) => {
    const bar = index * meter, r = inRegister(chord.pitchClass, 36);
    const triad = chord.intervals.map(n => inRegister(chord.pitchClass, 48)+n);
    if (stealth) {
      add(bass, bar, meter * .84, r, .51);
      // Gaps and answering flute tones leave space around the main motif.
      add(color, bar + 1.5, .68, triad[2]+12, .31);
      if (index % 2) add(color, bar + meter-.5, .32, triad[1]+12, .27);
      add(rhythm, bar + meter - .75, .10, 42, .19);
    } else if (chase) {
      for (let b=0; b<meter; b++) {
        add(bass, bar+b, .30, b===meter-1 ? r+7 : r, .9);
        add(bass, bar+b+.5, .22, b%2 ? r+7 : r+12, .64);
        add(color, bar+b+.5, .23, triad[(b+index)%3]+12, .49);
        add(rhythm, bar+b, .12, b%2 ? 38 : 36, b===0 ? .94 : .82);
        add(rhythm, bar+b, .09, 42, .36);
        add(rhythm, bar+b+.5, .11, b===meter-1 ? 46 : 42, .70);
      }
      if (index%2) add(rhythm, bar+meter-.25, .09, 38, .48);
    } else {
      add(bass, bar, meter-.20, r, .70);
      for (const pitch of triad) {
        add(color, bar, .78, pitch, .58);
        add(color, bar+1.5, meter-1.65, pitch, .68);
      }
      add(rhythm, bar, .15, 45, .91);
      add(rhythm, bar + meter-1, .13, 38, .60);
      if (index === score.bars-1) add(rhythm, bar+meter-.5, .11, 45, .73);
    }
  });
  return [lead, bass, color, rhythm];
}

function nearestInScale(pitch, score) {
  const scale = MODES[score.mode];
  for (const shift of [0,1,-1,2,-2]) {
    if (scale.includes((pitch + shift - score.root + 120)%12)) return pitch + shift;
  }
  return pitch;
}

function makeStingers(score) {
  // Quote the first three notes' interval contour, then give the win cue its
  // own tonic resolution. They remain short enough to lay over a running loop.
  const shape = score.notes.slice(0, 3).map(n => n.pitch);
  while (shape.length < 3) shape.push(shape[shape.length-1]);
  let shift = inRegister(shape[0]%12, 65) - shape[0];
  while (Math.max(...shape)+shift > 101) shift -= 12;
  while (Math.min(...shape)+shift < 35) shift += 12;
  const motif = shape.map(n => nearestInScale(n + shift, score));
  const ending = inRegister(score.root, 68);
  const discover = part("Discover", "bell", 10);
  const win = part("Win", "brass", 61), support = part("Resolution", "horn", 60);
  motif.forEach((p,i) => add(discover, [0,.35,1.0][i], [.21,.27,.53][i], p, [.83,.66,.91][i]));
  motif.forEach((p,i) => add(win, [0,.5,1][i], [.36,.37,.63][i], p, [.74,.81,.91][i]));
  add(win, 2, 1.48, ending, .95);
  for (const pitch of [ending-12,ending-12+(score.mode === "major"?4:3),ending-5]) add(support,2,1.53,pitch,.58);
  return {discover:[discover], win:[win,support]};
}

function arrange(input) {
  const score = normalise(input);
  const chords = harmonise(score);
  const beats = score.beatsPerBar*score.bars;
  const original = part("Theme", "felt", 0, score.notes);
  const tracks = {original:renderWav([original],score.bpm,beats,true)}, midi = {};
  const scenes = {};
  for (const id of ["stealth","chase","victory"]) {
    const parts = scoreParts(id,score,chords);
    tracks[id] = renderWav(parts,score.bpm,beats,true);
    midi[id] = midiFile(parts,score);
    scenes[id] = {voices:parts.map(p=>p.voice), noteCount:parts.reduce((n,p)=>n+p.notes.length,0)};
  }
  const phrases = makeStingers(score);
  const stingers = {
    discover:renderWav(phrases.discover,score.bpm,2,false),
    win:renderWav(phrases.win,score.bpm,4,false)
  };
  const arrangement = {
    title:score.title, bpm:score.bpm, beatsPerBar:score.beatsPerBar, bars:score.bars, loopBeats:beats,
    root:score.root, key:NAMES[score.root], mode:score.mode,
    leadNotes:score.notes, chords:chords.map((c,i)=>({bar:i+1,name:c.name,roman:c.roman})), scenes,
    stingers:{discover:{beats:2,notes:phrases.discover[0].notes},win:{beats:4,notes:phrases.win[0].notes}}
  };
  return {sampleRate:SAMPLE_RATE, tracks, stingers, midi, arrangement};
}

module.exports = {arrange,harmonise};
