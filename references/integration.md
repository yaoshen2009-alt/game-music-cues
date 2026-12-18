# 把试听结果接到游戏

先打开 `stage.html`，播放原曲，切换潜行、追逐和凯旋，调节编配强度、切换边界与淡变拍数。选择“保存调音参数”得到 JSON。打开 `game-demo.html` 选择“载入调音参数”，开船驶入风暴航道再离开，听同一组设置在真实事件下的效果。这两份 HTML 都可以在本机直接打开，音乐已内嵌。

## HTML5 项目接入

把交付目录中的 `game` 文件夹复制到网页项目，依次加载 `game/player.js` 和 `game/score.js`。这就是试听台使用的播放器。下面的事件绑定是一个最小例子，按项目实际函数名称接入。第一次启动应来自玩家主动点击或触摸。

```html
<button id="start">开始游戏</button>
<script src="game/player.js"></script>
<script src="game/score.js"></script>
<script>
  const music = new GameMusicPlayer(GameMusicScore, GameMusicScore.settings);
  document.getElementById("start").onclick = () => music.start("stealth");
  function onEnemySpotted() { music.setScene("chase"); }
  function onDangerEnded() { music.setScene("stealth"); }
  function onClueFound() { music.trigger("discover"); }
  function onLevelWon() { music.setScene("victory"); music.trigger("win"); }
  function onLevelClosed() { music.stop(); }
</script>
```

调用 `music.configure(settings)` 可在播放过程中使用试听台导出的参数。等到游戏状态改变时再调用 `setScene`。同一时刻反复进出区域时，播放器保留最近目标，继续从当前播放位置过渡。按拍或小节对齐分别写作 `beat`、`bar`。淡变 0–4 拍；强度 0 为原曲，1 为完整场景版。短提示音独立叠加。程序可读取 `music.snapshot()` 的 scene、pending、nextAt 和 time 来显示即将发生的转换。

## 其他引擎

`audio` 中四条场景 WAV 的起点、速度、循环长度相同，另有两个短提示音。Unity、Godot、Wwise 等项目可把 WAV 导入自己的音频系统，按 `settings.json` 与 `arrangement.json` 配置事件。可编辑旋律输入还会生成三份多轨 MIDI，供作曲者继续调整。随包的即插播放器适用于支持 Web Audio 的页面。
