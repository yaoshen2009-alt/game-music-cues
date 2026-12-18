/* Web Audio adapter for actual game events. Clock starts with the first audio frame. */
(function(root) {
  "use strict";
  class GameCueAudio {
    constructor(bank,onLog=()=>{}) {
      root.MusicDirector.validate(bank.project);
      this.bank=bank;this.onLog=onLog;this.ctx=null;this.session=null;this.generation=0;
    }
    async start() {
      this.stop();
      const token=this.generation,ctx=new (root.AudioContext||root.webkitAudioContext)();
      this.ctx=ctx;
      try{
        await ctx.resume();
        const decoded=await Promise.all(Object.entries(this.bank.stems).map(async([id,s])=>{
          const bytes=Uint8Array.from(atob(s),c=>c.charCodeAt(0));
          return [id,await ctx.decodeAudioData(bytes.buffer)];
        }));
        if(token!==this.generation)return;
        const bus=ctx.createGain();bus.gain.value=this.bank.masterGain;bus.connect(ctx.destination);
        const start=ctx.currentTime,latency=.08, nodes={}, curves={},sources=[],events=[];
        const run={ctx,start,latency,bus,nodes,curves,sources,events,queue:[],engine:null,interval:null,active:true};
        this.session=run;
        for(const [id,buffer] of decoded) {
          const src=ctx.createBufferSource(), gain=ctx.createGain(), initial=this.bank.project.initial[id];
          gain.gain.value=initial;src.buffer=buffer;src.loop=true;
          src.connect(gain);gain.connect(bus);src.start(start+latency);
          sources.push(src);nodes[id]=gain.gain;curves[id]={at:0,end:0,from:initial,to:initial};
        }
        const get=(seg,t)=>t>=seg.end?seg.to:t<=seg.at?seg.from:seg.from+(seg.to-seg.from)*(t-seg.at)/(seg.end-seg.at);
        run.engine=root.MusicDirector.createLive(this.bank.project,change=>{
          for(const [id,target] of Object.entries(change.layers)){
            const at=change.at,audioTime=Math.max(ctx.currentTime,start+latency+at);
            const duration=change.fade*60/this.bank.project.bpm,old=curves[id],from=get(old,at),param=nodes[id];
            // cancelAndHold preserves the active ramp up to its interruption point.
            if(typeof param.cancelAndHoldAtTime==="function") param.cancelAndHoldAtTime(audioTime);
            else {param.cancelScheduledValues(audioTime);if(old.end>at)param.linearRampToValueAtTime(from,audioTime);}
            param.setValueAtTime(from,audioTime);
            if(duration) param.linearRampToValueAtTime(target,audioTime+duration);
            else param.setValueAtTime(target,audioTime);
            curves[id]={at,end:at+duration,from,to:target};
          }
        },this.onLog);
        run.flush=t=>{
          const cutoff=Math.floor(t*1000000)-1;
          if(cutoff<0)return;
          while(run.queue.length&&Math.round(run.queue[0].at*1000000)<=cutoff) {
            const e=run.queue.shift();run.engine.push(e.event,e.at);
          }
          run.engine.advance(cutoff/1000000);
        };
        run.interval=setInterval(()=>{if(run.active)run.flush(this.elapsed());},15);
      }catch(error){if(token===this.generation)this.stop();throw error;}
    }
    elapsed(){return this.session?Math.max(0,this.session.ctx.currentTime-this.session.start):0;}
    emit(event) {
      if(!this.session)throw Error("请先从用户点击启动配乐。");
      if(typeof event!=="string"||!event.trim()||event.trim()!==event||/[\x00-\x1f\x7f]/.test(event))throw Error("事件名无效。");
      const e={event,at:Math.round(this.elapsed()*1e6)/1e6};
      this.session.events.push(e);this.session.queue.push(e);
    }
    recording(name="游戏实录") {
      if(!this.session)throw Error("请在结束本轮前保存事件记录。");
      return {name,duration:Math.max(.001,this.elapsed()),events:this.session.events.map(e=>({...e}))};
    }
    stop() {
      this.generation++;
      const run=this.session;this.session=null;
      if(run){run.active=false;clearInterval(run.interval);
        for(const node of run.sources){try{node.stop();}catch{}node.disconnect();}
        run.bus.disconnect();
      }
      if(this.ctx){if(this.ctx.state!=="closed")this.ctx.close().catch(()=>{});this.ctx=null;}
    }
  }
  root.GameCueAudio=GameCueAudio;
})(globalThis);
