/* Event-to-music scheduling shared by the editor, the offline renderer and a game. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.MusicDirector = factory();
})(globalThis, function () {
  "use strict";

  const layerNames = ["theme", "bass", "drums", "color"];
  const ticksPerSecond = 1000000;
  const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
  const check = (condition, message) => { if (!condition) throw new Error(message); };

  function text(value, field) {
    check(typeof value === "string" && value.length > 0 && value.trim() === value &&
      !/[\x00-\x1f\x7f]/.test(value), field + " 需要填写名称，前后请勿留空格。");
  }

  function ticks(value, field) {
    const n = Math.round(value * ticksPerSecond);
    check(Number.isFinite(value) && value >= 0 && Number.isSafeInteger(n), field + " 需要是有效的非负秒数。");
    return n;
  }

  function levels(mapping, field, all) {
    check(record(mapping), field + " 需要填写分轨音量。");
    const keys = Object.keys(mapping);
    check(keys.length > 0 && (!all || layerNames.every(name => Object.hasOwn(mapping, name))),
      field + (all ? " 需要 theme、bass、drums、color 四个初始音量。" : " 需要至少一条分轨。"));
    for (const key of keys) {
      check(layerNames.includes(key), field + " 包含未知分轨：" + key);
      check(Number.isFinite(mapping[key]) && mapping[key] >= 0 && mapping[key] <= 1,
        field + "." + key + " 的音量范围是 0 到 1。");
    }
  }

  function validate(project, take) {
    check(record(project), "请提供音乐工程。");
    text(project.name, "工程名");
    check(Number.isFinite(project.bpm) && project.bpm > 0 && Number.isFinite(60 / project.bpm),
      "bpm 需要是有效的正数。");
    check(Number.isSafeInteger(project.meter) && project.meter > 0, "meter 需要是每小节的正整数拍数。");
    levels(project.initial, "initial", true);
    check(Array.isArray(project.rules), "rules 需要是音乐规则列表。");
    const ids = new Set();
    for (const rule of project.rules) {
      check(record(rule), "每条规则需要是对象。");
      text(rule.id, "规则 id");
      check(!ids.has(rule.id), "重复规则 id：" + rule.id);
      ids.add(rule.id);
      if (rule.label !== undefined) text(rule.label, rule.id + ".label");
      text(rule.event, rule.id + ".event");
      if (rule.after !== undefined) ticks(rule.after, rule.id + ".after");
      if (rule.grid !== undefined) check(["immediate","beat","bar"].includes(rule.grid),
        rule.id + ".grid 支持 immediate、beat、bar。");
      if (rule.fade !== undefined) check(Number.isFinite(rule.fade) && rule.fade >= 0,
        rule.id + ".fade 需要是非负拍数。");
      levels(rule.layers, rule.id + ".layers", false);
      if (rule.cancelOn !== undefined) {
        check(Array.isArray(rule.cancelOn), rule.id + ".cancelOn 需要是事件名列表。");
        for (const event of rule.cancelOn) {
          text(event, rule.id + ".cancelOn");
          check(event !== rule.event, rule.id + " 不能同时由同一个事件触发和取消。");
        }
      }
    }
    if (take === undefined) return true;
    check(record(take), "请提供要回放的游戏事件。");
    text(take.name, "回放名");
    const end = ticks(take.duration, "duration");
    check(end > 0, "回放总时长必须大于零。");
    check(Array.isArray(take.events), "events 需要是游戏事件列表。");
    for (const entry of take.events) {
      check(record(entry), "每个游戏事件需要是对象。");
      text(entry.event, "游戏事件名");
      check(ticks(entry.at, "事件 at") <= end, "游戏事件超出回放时长：" + entry.event);
    }
    return true;
  }

  // The clock uses integer microseconds to make exact-boundary cancellations stable.
  // Wait in real seconds first, then quantize to the first permitted musical boundary.
  function dueTick(t, rule, beatTicks, meter) {
    const ready = t + rule.wait;
    check(Number.isSafeInteger(ready), "规则等待时间超出支持范围：" + rule.id);
    if (rule.grid === "immediate") return ready;
    const unit = beatTicks * (rule.grid === "bar" ? meter : 1);
    const boundary = Math.max(0, Math.ceil((ready - 0.5) / unit));
    const due = Math.round(boundary * unit);
    check(Number.isSafeInteger(due), "拍点超出支持范围：" + rule.id);
    return Math.max(ready, due);
  }

  // push all external events for a game tick, then advance(t) to commit it.
  // onChange receives {at,fade,layers,ruleId}; at is seconds, fade is beats.
  // onLog is optional. Live play keeps only pending rules and current target levels.
  function createLive(project, onChange = () => {}, onLog = () => {}) {
    validate(project);
    check(typeof onChange === "function" && typeof onLog === "function", "需要有效的音乐变更回调。");
    const initial = {...project.initial};
    const meter = project.meter, beatTicks = 60 * ticksPerSecond / project.bpm;
    const rules = project.rules.map(rule => ({
      id:rule.id, event:rule.event, wait:ticks(rule.after ?? 0, "after"),
      grid:rule.grid ?? "immediate", fade:rule.fade ?? 0,
      layers:{...rule.layers}, cancelOn:new Set(rule.cancelOn ?? [])
    }));
    const pending = new Map();
    const armedEvents = new Set(); // Active episodes release on the rule's cancelOn events.
    let cursor, committedChange, targets;
    const seconds = t => t / ticksPerSecond;
    const log = (status, at, event, extra) => onLog({at:seconds(at), event, status, ...extra});

    function reset() {
      pending.clear();
      armedEvents.clear();
      targets = {...initial};
      cursor = -1;
      committedChange = -1;
    }

    function flush(t, inclusive) {
      // Map preserves input order when several actions land on the same beat.
      const ready = Array.from(pending.values()).filter(p => inclusive ? p.due <= t : p.due < t);
      ready.sort((a,b) => a.due - b.due);
      for (const {rule,due} of ready) {
        pending.delete(rule.id);
        const layers = {};
        for (const [key,value] of Object.entries(rule.layers)) {
          if (targets[key] !== value) layers[key] = value;
        }
        if (Object.keys(layers).length === 0) {
          log("ignored", due, rule.event, {ruleId:rule.id, reason:"already-at-target"});
          continue;
        }
        Object.assign(targets, layers);
        committedChange = due;
        onChange({at:seconds(due), fade:rule.fade, layers, ruleId:rule.id});
        log("applied", due, rule.event, {ruleId:rule.id});
      }
    }

    function time(at) {
      const t = ticks(at, "游戏时钟");
      check(t >= cursor, "游戏事件时间不能倒退；重新播放请先 reset()。");
      return t;
    }

    function push(event, at) {
      text(event, "游戏事件名");
      const t = time(at);
      check(committedChange !== t, "同一时刻先 push 全部游戏事件，再调用 advance。");
      flush(t, false);
      cursor = t;
      log("event", t, event);
      let matched = false;
      for (const rule of rules) {
        if (!rule.cancelOn.has(event)) continue;
        matched = true;
        armedEvents.delete(rule.id);
        const job = pending.get(rule.id);
        if (job) {
          pending.delete(rule.id);
          log("cancelled", t, event, {ruleId:rule.id, due:seconds(job.due)});
        }
      }
      for (const rule of rules) {
        if (rule.event !== event) continue;
        matched = true;
        if (pending.has(rule.id) || armedEvents.has(rule.id)) {
          log("ignored", t, event, {ruleId:rule.id, reason:"repeat"});
          continue;
        }
        const due = dueTick(t, rule, beatTicks, meter);
        pending.set(rule.id, {rule,due});
        if (rule.cancelOn.size) armedEvents.add(rule.id);
        log("scheduled", t, event, {ruleId:rule.id, due:seconds(due)});
      }
      if (!matched) log("ignored", t, event, {reason:"unmatched-event"});
    }

    function advance(at) {
      const t = time(at);
      flush(t, true);
      cursor = t;
    }

    function finish(at) {
      advance(at);
      for (const {rule,due} of pending.values()) {
        log("expired", cursor, rule.event, {ruleId:rule.id, due:seconds(due)});
      }
      reset();
    }

    reset();
    return {push,advance,reset,finish};
  }

  function simulate(project, take) {
    validate(project, take);
    check(take !== undefined, "请提供要回放的游戏事件。");
    const changes = [], log = [];
    const live = createLive(project, item => changes.push(item), item => log.push(item));
    // Stable sort allows an exported game log to arrive out of chronological order.
    const entries = [...take.events].sort((a,b) => ticks(a.at, "at") - ticks(b.at, "at"));
    for (const {event,at} of entries) live.push(event,at);
    live.finish(take.duration);
    return {changes,log};
  }

  return {validate,simulate,createLive};
});
