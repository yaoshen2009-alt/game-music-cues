"use strict";

const fs=require("node:fs"),path=require("node:path");
function dialogueSettings(project,clock){
  const rest=Object.entries(project.initial).every(([k,v])=>v===(k==="theme"?1:0));
  if(clock!=="seconds"||!rest||project.rules.length!==2)return null;
  const [quiet,normal]=[...project.rules].sort((a,b)=>a.layers.theme-b.layers.theme);
  if(![quiet,normal].every(r=>Object.keys(r.layers).length===1&&Number.isFinite(r.layers.theme)&&
    !(r.after||0)&&(r.grid??"immediate")==="immediate"&&!r.cancelOn?.length))return null;
  if(quiet.event===normal.event||quiet.layers.theme>=1||normal.layers.theme!==1)return null;
  return {enter:quiet.event,exit:normal.event,skip:"dialogue_skip",duck:quiet.layers.theme,fadeMs:Math.round((quiet.fade??0)*60000/project.bpm),
    releaseMs:Math.round((normal.fade??0)*60000/project.bpm),skipMs:90};
}
function writeExistingBinding(folder,project,clock) {
  const s=dialogueSettings(project,clock);
  if(!s)return false;
  const jsString=v=>JSON.stringify(v).replace(/[<>&`\u2028\u2029]/g,c=>"\\u"+c.charCodeAt(0).toString(16).padStart(4,"0"));
  const example=[
    "# 接到游戏里已经播放的背景音乐","",
    "将本目录的 existing-bgm.js 与 dialogue-config.js 复制进网页 / 微信小游戏项目，依次加载后绑定当前 BGM 对象即可。游戏照常播放自己的整首曲子，零第三方依赖（约 3 KB）。","",
    "```js","// 网页 H5（iOS Safari 音量锁死时自动接管 WebAudio GainNode）",
    "const music = ExistingMusic.attach(document.querySelector('#bgm'), GameDialogueSettings);",
    "// 微信小游戏也可直接传入 wx.createInnerAudioContext() 实例",
    "// 在对应的游戏回调中调用（内置多说话人引用计数，叠话不会提前恢复）：",
    "music.emit("+jsString(s.enter)+");",
    "music.emit("+jsString(s.exit)+");",
    "// 玩家狂点跳过对话时，90ms 平滑恢复无爆音：",
    "music.emit("+jsString(s.skip)+"); // 或 music.skip()",
    "// 用户改变音乐音量时：music.setBaseVolume(0.8);",
    "// 离开关卡时：music.detach();","```","",
    "试听 WAV 使用本次选段。以上绑定直接调整游戏原有音乐的音量，保留整首资源、播放进度与循环。降低比例相对于玩家设置的音乐音量。已内置多说话人引用计数（A 与 B 同时开口时，直到最后一位结束才恢复音乐）与跳过打断保护。","",
    "Unity / Godot / Wwise / FMOD 等商业引擎可直接读取 dialogue-config.json 或批量体检导出的 engine-ducking.csv，在已有音频总线上配置相同的衰减与淡变参数。"
  ].join("\n");
  fs.copyFileSync(path.join(__dirname,"existing-bgm.js"),path.join(folder,"existing-bgm.js"));
  fs.writeFileSync(path.join(folder,"dialogue-config.js"),"globalThis.GameDialogueSettings = "+jsString(s)+";\n");
  fs.writeFileSync(path.join(folder,"dialogue-config.json"),JSON.stringify(s,null,2)+"\n");
  fs.writeFileSync(path.join(folder,"用现有配乐接入.md"),example+"\n");
  return true;
}
module.exports={writeExistingBinding};
