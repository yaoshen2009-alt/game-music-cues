/* Gain curves used to render, inspect and regression-test a recorded playthrough. */
(function(root,factory) {
  if (typeof module === "object" && module.exports) module.exports=factory();
  else root.GameMixPlan=factory();
})(globalThis,function() {
  "use strict";
  const tracks=["theme","bass","drums","color"];
  function level(segment,t) {
    if (t>=segment.end || segment.end===segment.at) return segment.to;
    if (t<=segment.at) return segment.from;
    return segment.from+(segment.to-segment.from)*(t-segment.at)/(segment.end-segment.at);
  }
  function curves(project,changes) {
    const plan={};
    for (const id of tracks) {
      const value=project.initial[id];
      plan[id]=[{at:0,end:0,from:value,to:value}];
    }
    for (const action of changes) {
      for (const [id,to] of Object.entries(action.layers)) {
        const lane=plan[id], from=level(lane[lane.length-1],action.at);
        lane.push({at:action.at,end:action.at+action.fade*60/project.bpm,from,to});
      }
    }
    return plan;
  }
  function at(lane,t) {
    let lo=0,hi=lane.length-1;
    while(lo<hi) {
      const mid=Math.ceil((lo+hi)/2);
      if(lane[mid].at<=t) lo=mid; else hi=mid-1;
    }
    return level(lane[lo],t);
  }
  // Include both ends of every uninterrupted linear segment inside the interval.
  function maximum(lane,start,end) {
    let max=Math.max(at(lane,start),at(lane,end));
    for(let i=0;i<lane.length;i++) {
      const s=lane[i], left=Math.max(start,s.at),right=Math.min(end,lane[i+1]?.at??end);
      if(right>left) max=Math.max(max,level(s,left),level(s,right));
    }
    return max;
  }
  return {tracks,level,curves,at,maximum};
});
