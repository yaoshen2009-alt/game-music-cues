/* Shared by the Windows command line compiler and the offline listening page. */
(function (root) {
  "use strict";

  const EPSILON = 1e-9;

  function transitionStart(project, rule, at) {
    const beat = 60 / project.bpm;
    let anchor = at;
    if (rule.grid !== "now") {
      const spacing = (rule.grid === "bar" ? project.beatsPerBar : 1) * beat;
      const steps = Math.max(0, Math.ceil((at - project.firstBeatSec - EPSILON) / spacing));
      anchor = Math.max(at, project.firstBeatSec + steps * spacing);
    }
    return anchor + rule.delayBeats * beat;
  }

  function simulate(project, events) {
    const result = [];
    let current = project.initial;
    let pending = null;
    let previous = -1;
    for (const item of events) {
      if (!Number.isFinite(item.at) || item.at < 0 || item.at < previous) {
        throw new Error("事件时间必须是按升序排列的非负秒数。");
      }
      previous = item.at;
      // A transition that starts exactly at this event has already changed state.
      if (pending && pending.start <= item.at + EPSILON) {
        current = pending.to;
        pending = null;
      }
      const row = {
        at: item.at, event: item.event, from: current, to: null,
        start: null, end: null, status: "ignored", reason: "no-matching-rule"
      };
      result.push(row);
      const matches = project.rules.filter(rule => rule.event === item.event);
      const rule = matches.find(rule => rule.from === current) || matches.find(rule => rule.from === "*");
      if (!rule) continue;
      row.to = rule.to;
      if (pending && pending.to === rule.to) {
        row.reason = "already-pending";
        continue;
      }
      if (pending) {
        pending.status = "cancelled";
        pending.reason = "superseded";
        pending = null;
        row.reason = "withdrew-pending";
      }
      if (rule.to === current) {
        if (row.reason !== "withdrew-pending") row.reason = "already-in-state";
        continue;
      }
      row.start = transitionStart(project, rule, item.at);
      row.end = row.start + rule.fadeBeats * 60 / project.bpm;
      row.status = "applied";
      row.reason = "scheduled";
      if (row.start <= item.at + EPSILON) current = rule.to;
      else pending = row;
    }
    return result;
  }

  const api = { simulate };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.MusicCues = api;
})(globalThis);
