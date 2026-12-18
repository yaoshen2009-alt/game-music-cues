/* Shared Web Audio transport used by the audition page and an HTML5 game. */
(function (global) {
  "use strict";

  const scenes = ["original", "stealth", "chase", "victory"];
  const cueNames = ["discover", "win"];
  const defaults = { grid: "beat", fadeBeats: 1, intensity: 1 };
  const position = (id) => scenes.map(scene => Number(scene === id));
  function weightsAt(change, t) {
    if (t <= change.at) return change.from;
    if (t >= change.end) return change.to;
    const ratio = (t - change.at) / (change.end - change.at);
    return change.from.map((value, i) => value + (change.to[i] - value) * ratio);
  }

  function unpack(base64) {
    const s = atob(base64);
    const array = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) array[i] = s.charCodeAt(i);
    return array.buffer;
  }

  class GameMusicPlayer {
    constructor(score, settings = {}) {
      this.score = score;
      this.settings = { ...defaults };
      this.beatSeconds = 60 / score.bpm;
      this.generation = 0;
      this.ctx = null;
      this.loads = null;
      this.session = null;
      this.configure(settings);
    }

    getSettings() { return { ...this.settings }; }

    configure(changes) {
      const updated = { ...this.settings };
      if (changes.grid !== undefined) {
        if (!["beat", "bar"].includes(changes.grid)) throw Error("grid 只接受 beat 或 bar");
        updated.grid = changes.grid;
      }
      for (const [name, max] of [["fadeBeats", 4], ["intensity", 1]]) {
        if (changes[name] === undefined) continue;
        if (!Number.isFinite(changes[name]) || changes[name] < 0 || changes[name] > max) {
          throw Error(name + " 超出可用范围");
        }
        updated[name] = changes[name];
      }
      const reschedule = updated.grid !== this.settings.grid || updated.fadeBeats !== this.settings.fadeBeats;
      const changeLevel = updated.intensity !== this.settings.intensity;
      this.settings = updated;
      const s = this.session;
      if (!s) return;
      if (changeLevel) {
        const t = this.ctx.currentTime;
        for (const [node, target] of [[s.dry, 1 - updated.intensity], [s.wet, updated.intensity]]) {
          node.gain.setTargetAtTime(target, t, 0.015);
        }
      }
      const pending = this.snapshot().pending;
      if (reschedule && pending) this.setScene(pending, true);
    }

    async load() {
      if (!this.loads) {
        const entries = Object.entries({ ...this.score.tracks, ...this.score.stingers });
        this.loads = Promise.all(entries.map(async ([id, data]) => {
          try { return [id, await this.ctx.decodeAudioData(unpack(data))]; }
          catch { throw Error("无法解码音轨 " + id); }
        })).then(Object.fromEntries).catch(error => { this.loads = null; throw error; });
      }
      return this.loads;
    }

    async start(initialScene = "original") {
      if (!scenes.includes(initialScene)) throw Error("未知场景 " + initialScene);
      this.stop();
      const token = this.generation;
      if (!this.ctx) this.ctx = new (global.AudioContext || global.webkitAudioContext)();
      await this.ctx.resume();
      const buffers = await this.load();
      if (token !== this.generation) return;
      const ctx = this.ctx;
      const bus = ctx.createGain();
      bus.gain.value = 0.72;
      bus.connect(ctx.destination);
      const dry = ctx.createGain();
      const wet = ctx.createGain();
      dry.gain.value = 1 - this.settings.intensity;
      wet.gain.value = this.settings.intensity;
      dry.connect(bus); wet.connect(bus);

      const origin = ctx.currentTime + 0.06;
      const sources = [], gains = [];
      const s = { origin, buffers, bus, dry, wet, gains, sources, voices: new Set(), initialScene,
        recent: [], cue: null };
      this.session = s;
      try {
        for (const id of scenes) {
          const source = ctx.createBufferSource(), mixer = ctx.createGain();
          source.buffer = buffers[id];
          if (!source.buffer) throw Error("缺少音轨 " + id);
          source.loop = true;
          source.loopEnd = source.buffer.duration;
          mixer.gain.value = Number(id === initialScene);
          source.connect(mixer); mixer.connect(wet);
          if (id === "original") source.connect(dry);
          source.start(origin);
          gains.push(mixer); sources.push(source);
        }
      } catch (error) { this.stop(); throw error; }
    }

    stop() {
      this.generation++;
      const s = this.session;
      this.session = null;
      if (!s) return;
      for (const source of [...s.sources, ...Array.from(s.voices, v => v.source)]) {
        try { source.stop(); } catch {}
        source.disconnect();
      }
      s.bus.disconnect();
    }

    boundary(grid) {
      const now = this.ctx.currentTime, s = this.session;
      const interval = this.beatSeconds * (grid === "bar" ? this.score.beatsPerBar : 1);
      return s.origin + Math.max(0, Math.ceil((now + 0.006 - s.origin) / interval)) * interval;
    }

    setScene(id, reschedule = false) {
      if (!scenes.includes(id)) throw Error("未知场景 " + id);
      const s = this.session;
      if (!s) return false;
      const now = this.ctx.currentTime;
      // A game's update loop may send the same state every frame. Preserve its original cue point.
      if (!reschedule && s.recent.some(change => change.at > now && change.id === id)) return true;
      const active = s.recent.filter(change => change.at <= now).at(-1);
      const from = active ? weightsAt(active, now) : position(s.initialScene);
      const at = this.boundary(this.settings.grid);
      const initial = active ? weightsAt(active, at) : from;
      const end = at + Math.max(0.006, this.beatSeconds * this.settings.fadeBeats);
      const to = position(id);
      const currentScene = active ? active.id : s.initialScene;
      for (let i = 0; i < scenes.length; i++) {
        const param = s.gains[i].gain;
        param.cancelScheduledValues(now);
        param.setValueAtTime(from[i], now);
        if (active && active.end > now) {
          const until = id === currentScene ? active.end : Math.min(at, active.end);
          param.linearRampToValueAtTime(weightsAt(active, until)[i], until);
        }
        if (id !== currentScene) {
          param.setValueAtTime(initial[i], at);
          param.linearRampToValueAtTime(to[i], end);
        }
      }
      s.recent = active ? [active] : [];
      if (id !== currentScene) s.recent.push({ id, at, end, from: initial, to });
      return true;
    }

    trigger(id) {
      if (!cueNames.includes(id)) throw Error("未知提示音 " + id);
      const s = this.session;
      if (!s) return false;
      const at = this.boundary("beat");
      for (const old of s.voices) {
        if (old.at >= at - 0.001) { old.gain.gain.value = 0; old.source.stop(at); }
        else if (old.end > at) {
          old.gain.gain.cancelScheduledValues(at);
          old.gain.gain.setValueAtTime(0.30, at);
          old.gain.gain.linearRampToValueAtTime(0, at + 0.025);
          old.source.stop(at + 0.025);
        }
      }
      const source = this.ctx.createBufferSource(), gain = this.ctx.createGain();
      source.buffer = s.buffers[id];
      gain.gain.value = 0.30;
      source.connect(gain); gain.connect(s.bus);
      const voice = { source, gain, at, end:at + source.buffer.duration };
      s.voices.add(voice); s.cue = { id, at, end:voice.end };
      source.onended = () => { source.disconnect(); gain.disconnect(); s.voices.delete(voice); };
      source.start(at);
      return true;
    }

    snapshot() {
      const s = this.session;
      if (!s) return {playing:false,time:0,beat:0,scene:"original",pending:null,nextAt:null,stinger:null,weights:position("original")};
      const t = this.ctx.currentTime, elapsed = Math.max(0, t - s.origin);
      const active = s.recent.filter(change => change.at <= t).at(-1);
      const pending = s.recent.find(change => change.at > t);
      const cue = s.cue && t < s.cue.end ? { id:s.cue.id, at:s.cue.at-s.origin, audible:t >= s.cue.at } : null;
      const weights = active ? weightsAt(active, t) : position(s.initialScene);
      return { playing:true, time:elapsed, beat:elapsed/this.beatSeconds, scene:active?.id || s.initialScene,
        pending:pending?.id || null, nextAt:pending ? pending.at-s.origin : null, stinger:cue,
        weights:weights.map((v,i) => i === 0 ? 1-this.settings.intensity + this.settings.intensity*v : this.settings.intensity*v) };
    }
  }
  global.GameMusicPlayer = GameMusicPlayer;
})(globalThis);
