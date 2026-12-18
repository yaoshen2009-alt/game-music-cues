# 关卡配乐的 Agent 调用约定

## 先确定比较对象

解析用户选中的音频和关卡事件。完整混音中的主题、人声和原有鼓点共用一个底轨。对白避让只需让整条底轨降低再恢复。如果要求“只静音原曲里的鼓”，需要独立鼓轨；如果要求“追逐时额外进鼓”，可保留录音并添加打击层。需要新乐器声部或新主题时才走分轨或作曲入口。

`import-bgm.js` 是成品音乐直达入口。有自己的日志时先读取列名和具体事件 ID。对于一对对白触发器，可以传入项目自己的拼写：

```powershell
node "$skill/scripts/import-bgm.js" "$audio" "$out" --scenario dialogue --take "$events" --enter-event "NPC开口" --exit-event "NPC收声" --duck 0.25 --fade-ms 100
```

记录 stdout 和返回码；只使用脚本本次返回的路径。返回 ready 或 checks_failed 时，按需取 paths.studio、paths.report、paths.originalLoop、paths.baselineWav、paths.adaptiveWav 和可用的 paths.runtime。返回 needs_timing 时取 paths.timingGuide，先处理音乐网格。返回 error 时根据消息区分文件、格式、校准与事件映射问题，修正并重新执行。WAV 是最便携的输入；压缩格式解码取决于本机工具。

## 编写自定义规则

用户要求多个事件、单独一个乐器、下一小节恢复、短暴露要撤鼓等组合时，读取其已有 session，或根据以下格式创建。A 表示项目当下的音乐行为，B 表示这次改动。复用同一份音乐、同一起点、同一份事件和同一组业务约定。用户有具体事件 ID 时，规则的 event 和 cancelOn 必须逐字匹配。界面显示名可通过 eventLabels 翻译。

以下是一组可运行的小任务。音乐负责人提供四拍、120 BPM 的循环录音，明确要在下一小节恢复。输入文件夹内含团队选出的 `level.wav`。示范日志只用来解释字段，执行真实任务时替换为团队记录。

`take.csv`

```csv
time_ms,event
1000,NPC开口
2700,NPC收声
```

`A.json` 是固定循环的现状；主题为原录音，额外三轨的初始推子归零。

```json
{"name":"当前循环","bpm":120,"meter":4,"initial":{"theme":1,"bass":0,"drums":0,"color":0},"rules":[]}
```

`B.json`

```json
{
  "name":"对白避让后踩小节恢复",
  "bpm":120,"meter":4,
  "initial":{"theme":1,"bass":0,"drums":0,"color":0},
  "rules":[
    {"id":"duck","label":"对白让位","event":"NPC开口","after":0,"grid":"immediate","fade":0.2,"layers":{"theme":0.25}},
    {"id":"back","label":"对白后恢复","event":"NPC收声","after":0,"grid":"bar","fade":0.5,"layers":{"theme":1},"cancelOn":["NPC开口"]}
  ]
}
```

`session.json` 的路径相对本文件。input 类型由 audio 文件决定。若沿用先前生成的工程，`session.json` 保持已试听的分轨，`source.session.json` 保留可编辑谱面与原始事件来源。

```json
{
  "title":"关卡对白回归","audio":"level.wav","baseline":"A.json","project":"B.json","take":"take.csv","duration":6,
  "audioOptions":{"offset":0,"bars":2},
  "checks":[
    {"type":"ceiling","label":"对白中主题最高25%","track":"theme","from":1.1,"to":2.7,"max":0.25},
    {"type":"cue","label":"第4秒开始恢复","track":"theme","at":4,"target":1,"tolerance":0.002}
  ]
}
```

```powershell
node "$skill/scripts/studio.js" verify "$project/session.json"
node "$skill/scripts/studio.js" build "$project/session.json" "$out"
```

每条规则的 after 以秒计，fade 以拍计；0.2 拍在 120 BPM 下是 100 毫秒。grid 可填 immediate、beat、bar。等待与踩拍之间若遇到 cancelOn 中的事件，该动作撤销。回放时长应能看到约定的退出或恢复；短日志会把落在范围外的验收标为未覆盖。若只需普通对白压低/恢复且不知道 BPM，直接选用上节的成品导入入口。

## 读取与交接

1. 对 `studio.js build`，读取构建目录的 `report.json`，比较 `baseline.checks`、`project.checks` 里的 `passed`、`actual` 以及 `log` 中的取消。检查值是轨道推子或音乐开始变化的秒数。已有 QA 约定可用 `--checks <JSON>`，新录制的事件可用 `--take <CSV或JSON>`。verify 仅调度和评估规则，完整出声还需 build。
2. Agent 间需要结构化交接时，原样传递 import-bgm 的 JSON 结果与进程退出码。自定义 build 根据实际生成的 `studio.html`、`A-回放.wav`、`B-回放.wav`、`report.json`、`接入游戏.md` 返回绝对路径。把真实输入的标识、模拟数据标记及未通过的检查一起传给下一位 Agent。
3. 游戏开发调用方收到的可用接口写在本次生成的《接入游戏.md》里。复用其中的实际事件名，并用同一日志回放比较；网页游戏使用随包的浏览器接入器。需要改项目文件时按调用方给定的引擎、文件和范围执行。
