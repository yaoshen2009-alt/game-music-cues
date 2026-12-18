/* Attach to an already-playing BGM (HTMLMediaElement, WeChat MiniGame InnerAudioContext, or custom adapter).
 * Features: multi-speaker reference counting, smooth skip interrupt, and iOS H5 WebAudio GainNode auto-fallback.
 */
(function(root,factory){
  if(typeof module==="object"&&module.exports)module.exports=factory();
  else root.ExistingMusic=factory();
})(globalThis,function(){
  "use strict";
  const webAudioCache=typeof WeakMap==="function"?new WeakMap():null;
  const clamp=(v,lo,hi)=>Math.max(lo,Math.min(hi,v));
  const now=()=>typeof performance!=="undefined"&&typeof performance.now==="function"?performance.now():Date.now();

  function isMediaElement(el){
    return !!(el&&typeof el==="object"&&typeof el.tagName==="string"&&/^(AUDIO|VIDEO)$/i.test(el.tagName));
  }
  function probeVolumeLocked(el){
    if(typeof el.volume!=="number")return true;
    try{
      const prev=el.volume;
      const probe=prev>0.5?Math.max(0,prev-0.01):Math.min(1,prev+0.01);
      el.volume=probe;
      const locked=Math.abs(el.volume-prev)<1e-4;
      el.volume=prev;
      return locked;
    }catch{return true;}
  }
  function createDriver(target,settings){
    const hasCustom=target&&typeof target.setVolume==="function";
    const hasVol=target&&typeof target.volume==="number";
    if(!hasCustom&&!hasVol)throw Error("需要游戏当前的音频对象（audio 元素、小游戏 InnerAudioContext 或含 setVolume 的适配器）。");

    const AudioCtx=typeof globalThis.AudioContext==="function"?globalThis.AudioContext:
      (typeof globalThis.webkitAudioContext==="function"?globalThis.webkitAudioContext:null);
    const wantWebAudio=isMediaElement(target)&&settings.useWebAudio!==false&&(
      settings.useWebAudio===true||!!settings.audioContext||probeVolumeLocked(target)
    );

    if(wantWebAudio&&AudioCtx){
      try{
        let node=webAudioCache?webAudioCache.get(target):null;
        if(!node){
          const ctx=settings.audioContext||new AudioCtx();
          const source=ctx.createMediaElementSource(target);
          const gainNode=ctx.createGain();
          source.connect(gainNode);
          gainNode.connect(ctx.destination);
          node={ctx,source,gainNode};
          if(webAudioCache)webAudioCache.set(target,node);
        }
        const initial=clamp(typeof target.volume==="number"?target.volume:1,0,1);
        return {
          name:"webaudio",
          getBase:()=>initial,
          resume:()=>{if(node.ctx&&node.ctx.state==="suspended"&&typeof node.ctx.resume==="function")node.ctx.resume().catch(()=>{});},
          apply:(v)=>{
            const val=clamp(v,0,1);
            if(node.ctx&&typeof node.gainNode.gain.setTargetAtTime==="function"){
              node.gainNode.gain.setValueAtTime(val,node.ctx.currentTime);
            }else{
              node.gainNode.gain.value=val;
            }
          }
        };
      }catch{/* Fallback to direct volume control if WebAudio cannot attach (e.g. restricted file:// context). */}
    }
    if(hasCustom){
      const init=typeof target.getVolume==="function"?clamp(target.getVolume(),0,1):1;
      return {name:"adapter",getBase:()=>init,resume:()=>{},apply:(v)=>target.setVolume(clamp(v,0,1))};
    }
    return {name:"volume",getBase:()=>clamp(target.volume,0,1),resume:()=>{},apply:(v)=>{target.volume=clamp(v,0,1);}};
  }

  function attach(element,settings){
    if(!settings||typeof settings!=="object")throw Error("缺少对白避让配置。");
    const {enter,exit,duck,fadeMs,releaseMs=fadeMs,skip="dialogue_skip",skipMs=90}=settings;
    if(typeof enter!=="string"||!enter||typeof exit!=="string"||!exit||enter===exit||
      !Number.isFinite(duck)||duck<0||duck>1||![fadeMs,releaseMs,skipMs].every(n=>Number.isFinite(n)&&n>=0)){
      throw Error("对白事件或淡变参数无效。");
    }
    const driver=createDriver(element,settings);
    let base=driver.getBase(),from=1,target=1,start=0,length=0,timer=null,closed=false,speakers=0;

    function gain(t){return length===0?target:from+(target-from)*clamp((t-start)/length,0,1);}
    function tick(){
      if(closed)return;
      const t=now();
      driver.apply(base*gain(t));
      timer=t<start+length?setTimeout(tick,12):null;
    }
    function rampTo(next,ms){
      const t=now();
      from=gain(t);start=t;target=next;length=ms;
      clearTimeout(timer);
      tick();
    }
    function emit(event){
      if(closed)return false;
      if(event===enter){
        driver.resume();
        speakers+=1;
        if(target!==duck)rampTo(duck,fadeMs);
        return true;
      }
      if(event===exit){
        speakers=Math.max(0,speakers-1);
        if(speakers===0&&target!==1)rampTo(1,releaseMs);
        return true;
      }
      if(skip&&event===skip){
        speakers=0;
        if(target!==1)rampTo(1,skipMs);
        return true;
      }
      return false;
    }
    function doSkip(){return emit(skip||"dialogue_skip");}
    function setBaseVolume(volume){
      if(closed)return;
      if(!Number.isFinite(volume)||volume<0||volume>1)throw Error("音量应在 0–1 之间。");
      base=volume;
      driver.apply(base*gain(now()));
    }
    function getState(){
      const t=now();
      return {speakers,gain:gain(t),target,baseVolume:base,driver:driver.name};
    }
    function detach(){
      if(closed)return;
      closed=true;speakers=0;clearTimeout(timer);
      driver.apply(base);
    }
    return {emit,skip:doSkip,setBaseVolume,getState,detach};
  }
  return {attach};
});
