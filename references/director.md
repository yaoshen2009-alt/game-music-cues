# 把关卡配乐接到游戏

<!-- 本工程事件清单 -->

先在 `studio.html` 修改一条规则，保存 B 方案。回到技能里用相同素材和事件重新构建，项目指定刚保存的文件。听过的乐器、规则与初始音量会写进交付目录。试玩时按项目里的事件名发送消息，播放器会使用同一套等待、取消和对拍规则。

## 网页游戏

生成的 `game/index.html` 是可直接双击的接入示例。点击「启动配乐」，先后发送游戏事件，在结束前点「保存本轮事件」。将下载的 JSON 导入工作台，针对这段真实操作比较 A 和 B。浏览器需在前台，音频播放由玩家点击启动。

把整个 `game` 文件夹复制到自己的网页工程，按下列顺序载入文件。在游戏的状态变化回调中调用 `onLevelEvent(eventId)`。构建后的说明会列出本工程接受的实际事件 ID，包括用于撤销等待的事件。请逐字保留 ID，界面显示名可以另外翻译。

```html
<button id="startMusic">开始游戏</button>
<script src="game/director.js"></script>
<script src="game/runtime.js"></script>
<script src="game/bank.js"></script>
<script>
  const music = new GameCueAudio(GameCueBank);
  document.querySelector("#startMusic").onclick = async () => {
    await music.start();
    // 此时开始本关的游戏计时与事件上报。
  };
  function onLevelEvent(eventId) { music.emit(eventId); }
  // 对应的游戏状态发生变化时调用：
  // 本工程调用示例
  function finishLevel() {
    const take = music.recording("关卡实测");
    music.stop();
    return take;
  }
</script>
```

事件传入时使用浏览器的音频时钟记时。播放器预留 80 毫秒安排声音。蓝牙、系统输出和页面切到后台会影响实际听感。验收时间以关卡事件时钟为准。同一时刻先处理外部事件，再处理音乐动作。重复上报同一触发事件不会推迟已排定的拍点。可撤销的规则由对应的取消事件重新启用。

## 从游戏日志重放

既有项目可以导出 UTF-8 CSV 或 JSON。CSV 包含 `event` 和一个时间列，毫秒写 `time_ms`，秒写 `time_s` 或 `at`。时刻从本次遭遇开始计，可添加其他列。默认在最后一个事件后再听四秒，在 session 里填写 `duration` 可以指定总长。超过三分钟的关卡日志应先截取要复测的一段。JSON 的可运行样本见交付根目录的 `take.json`。

## 保留创作源文件

交接时保留原始事件文件及其时间单位。交付目录的 `source/events/` 含本次实际传入的 CSV 或 JSON。若提供了乐谱、MIDI 或哼唱清单，`source/music/` 含可继续编辑的音乐材料及引用的录音或 MIDI。由 compose 生成的主题另附 `source/compose.brief.json`，保留初始选用的 seed、速度、拍号与音色。使用完整录音或既有四轨时，生成的 `audio.stems.json` 和 `audio/` 可直接复用。

修改音符或原始日志后，用 `studio.js build` 读取交付根目录的 `source.session.json`，指定一个新输出目录。只想沿用已经听过的四条分轨时可读取 `session.json`。

## 改规则与验收

一个 session 指向音频、A 和 B 两个工程以及一份回放。工程和采样素材在同一项目目录内，路径相对 session 或分轨清单。可将导出的新文件通过 `--project` 或 `--take` 明确传入。每条规则设置触发事件、可撤销它的事件、等待秒数、对齐位置、淡变拍数和目标声部。省略的声部继续原有的音量变化。音量 0–1；`immediate`/ `beat`/ `bar` 对应立即、拍点、小节。

验收条件随项目一起交付。`ceiling` 检查某轨在一段时间内的最大推子值，`cue` 检查分轨开始朝目标音量变化的时刻。用 CLI 的 `verify` 只运行逻辑，不渲染音频；`build` 同时生成 A、B 的回放 WAV、工作台、接入示例和可读报告。返回码 0 表示已通过给定条件，3 表示 B 有条件失败，1 表示输入或构建出错。自由试听工程可以没有验收项，报告显示 0/0。调整音乐意图后，应先按新的验收目标填写条件。

## 其他引擎

Unity、Godot 和中间件项目可以重用同起点的四条 WAV、规则和事件回放。此次随包的实时接入器运行于 HTML5/Web Audio。其他引擎需要自行接入事件和音频包络，再用同一日志与 `report.json` 的音乐动作时间对照。
