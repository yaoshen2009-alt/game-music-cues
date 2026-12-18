(function(root,factory) {
  if(typeof module==="object" && module.exports) module.exports=factory(require("./mix-plan"));
  else root.StudioAssessment=factory(root.GameMixPlan);
})(globalThis,function(mix) {
"use strict";
const {curves,tracks,maximum}=mix;
function evaluate(project,take,checks,simulation) {
  const lanes=curves(project,simulation.changes);
  if (!Array.isArray(checks)) throw Error("checks 应为验收条件列表。");
  const time=t=>Number.isFinite(t)&&t>=0;
  const gain=n=>Number.isFinite(n)&&n>=0&&n<=1;
  const results=checks.map(c=>{
    if (!c || !tracks.includes(c.track) || typeof c.label!=="string" || !c.label.trim()) throw Error("验收项需要轨道和名称。");
    if(c.type==="ceiling"){
      if(!time(c.from)||!time(c.to)||c.to<c.from||!gain(c.max)) throw Error("检查时间区间或音量上限无效："+c.label);
      if(c.to>take.duration) return {...c,actual:null,passed:false,reason:"outside-take"};
      const actual=maximum(lanes[c.track],c.from,c.to);
      return {...c,actual,passed:actual<=c.max+1e-8};
    }
    if(c.type==="cue"){
      const tolerance=c.tolerance??.002;
      if(!time(c.at)||!gain(c.target)||!Number.isFinite(tolerance)||tolerance<0) throw Error("检查目标时刻或音量无效："+c.label);
      if(c.at>take.duration) return {...c,tolerance,actual:null,passed:false,reason:"outside-take"};
      const candidates=simulation.changes.filter(a=>Object.hasOwn(a.layers,c.track)&&Math.abs(a.layers[c.track]-c.target)<1e-8);
      const best=candidates.reduce((v,n)=>v===null||Math.abs(v.at-c.at)>Math.abs(n.at-c.at)?n:v,null);
      return {...c,tolerance,actual:best?.at??null,passed:!!best&&Math.abs(best.at-c.at)<=tolerance+1e-8};
    }
    throw Error("未知验收类型："+c.type);
  });
  return {checks:results,passed:results.filter(c=>c.passed).length,total:results.length};
}

return {evaluate};
});
