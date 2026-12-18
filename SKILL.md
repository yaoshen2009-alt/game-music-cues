---
name: game-music-cues
description: 游戏配乐与对白复听。导入已有 BGM 和独立配音，定位时间与频带冲突，按音乐保留量和对白频带余量选档，渲染三版供盲听；也可用游戏事件控制对白、追逐和加速的配乐并生成网页接入代码。
---

# 随行配乐

将本文件所在目录解析为技能根。输入取自用户指定文件、当前任务附件或已经授权的项目目录。用参数数组把真实路径传给 Node，在工作区选择新的输出目录，保留原曲、旧规则和原日志。

## 按意图选择入口

| 已收到的任务 | 执行动作 |
|---|---|
| 给了音乐和独立配音，要让对白更突出又尽量保留配乐，或要查频带冲突、比较三版、按目标选档、多语言集中复听 | 优先运行 `scripts/focus.js`。单句给 BGM、干净的对白轨、新目录；批次用 `batch 清单.json 新目录`。保留指定起点、恢复事件和条件，实读 `分析.json` 的 `selection`、`metrics`、`afterRelease`。具体参数和可复制例子见[时频对白调用约定](references/focus.md)。 |
| 有成品 BGM，要求“NPC 开口时音乐轻一点，讲完恢复”，或先听原曲的事件效果 | 调 `scripts/import-bgm.js` 导入**用户给的音乐**。对白按时间淡变，BPM 可省略。有游戏 CSV 或 JSON 就传 `--take`。 |
| 有成品 BGM，要求追逐持续才加鼓、稳定加速才进入强节奏或按小节恢复 | 同一入口选 `--scenario chase|race|puzzle` 中适用的一种，或按实际需求编写工程。采用用户提供的 BPM、拍号、首拍与小节数。 |
| 已有 session、自定义事件组合、四条乐器分轨、MIDI 或哼唱清单 | 调 `scripts/studio.js build`。已有日志的事件名和时间戳须原样使用。见 [自定义规则与验收](references/agent-contract.md)。 |
| 用户给了工作台保存的独立 HTML，要交给开发或继续回归 | 运行 `node "<技能根>/scripts/restore-studio.js" "<保存的工作台.html>" "<新输出目录>"`。工具从内嵌 JSON 还原真实音轨、规则与事件并重新构建，按下节的 JSON 路径和 0/1/3 返回码交接。 |
| 没有音乐并明确要求生成主题 | 以 `examples/director/compose.brief.json` 为结构写用户的音乐意图，运行 `scripts/studio.js compose` 得到可编辑谱面，再交给 build。 |
| 仅需单曲场景变体、旋律 MIDI，或维护含 states 的旧分轨工程 | 分别使用 `scripts/remix.js` 或 `scripts/build.js`。见 [素材工具调用](references/素材试听工作流.md)。 |
| 明确要求运行内置样例 | 用 `scripts/studio.js demo chase|race|puzzle <新目录>`；报告中标记“模拟素材和模拟事件”。 |

如果需求就是整关固定循环一首音乐，游戏播放器已经能完成；给出实现方式即可。当用户要比较“在哪个游戏事件下发生什么变化”、给对白让位、避免反复起鼓或复测接入效果时，再生成配乐工程。用户要求使用自己的音乐、但没有文件且授权目录内无法确定目标时，索取曲名或文件；不要交付样例冒充用户素材。

## 执行时频对白复听

命令在 Windows / macOS / Linux 下参数形状一致，将路径替换为实际文件即可：

```bash
node "<技能根>/scripts/focus.js" "<BGM.wav>" "<对白.wav>" "<新输出目录>" --at 1.2 --seconds 8 --target-margin 2 --min-music 20
node "<技能根>/scripts/focus.js" batch "<清单.json>" "<新输出目录>"
node "<技能根>/scripts/focus.js" scan "<BGM.wav>" "<多语种配音目录>" "<新输出目录>" --at 0.8 --release 4.5 --seconds 8 --target-margin 2 --min-music 20
```

- `--at`（兼容 `--voice-at`）指定对白起点秒数，`--seconds`（兼容 `--duration`）指定选段时长（0.05–32 秒）。
- `--target-margin`（兼容 `--target-margin-db`）为对白频带余量目标（dB），`--min-music` 为音乐能量保留下限（0–100 百分比）。也可改用 `--profile light|balanced|strong` 手动选档。
- `batch` 与 `scan` 支持最多 **200 条**多语种台词批量发版体检，自动识别语种、按提前恢复穿帮与频段掩蔽排序生成 `批次.html` 看板，并同步导出供 Unity / Wwise / FMOD 复用的 `engine-ducking.csv` 与 `engine-ducking.json`。详细参数见[时频对白调用约定](references/focus.md)。
- **自然口语默认规则（不要向用户索要 dB / 百分比 / 毫秒参数）**：
  - **目录自动探测**：用户给出多语种配音目录（如 `examples/localization`）且未逐条写参数时，先检查目录中是否存在 `manifest.json`；**存在则直接执行 `node "<技能根>/scripts/focus.js" batch "<目录>/manifest.json" "<新输出目录>"`**；不存在则识别目录内 BGM 文件（文件名含 `bgm`、`music` 或 `mix`）执行 `scan`，并自动套用推荐默认 `--target-margin 2 --min-music 20`（若用户提到“原来 X 秒恢复”，补充 `--release X`）。
  - **单句对白口语默认**：用户表达“人声听不清 / 音乐太干 / 保住低音氛围 / 做三版盲听”而未报数值时，默认使用 `--target-margin 2 --min-music 20`（无需反问用户 dB 或保留比例；若未给起点和时长则直接交由脚本默认值自动计算）。

## 执行成品音乐导入

命令在 Windows / macOS / Linux 下参数形状一致，将 `<技能根>`、`<音频>`、`<新输出目录>`、`<事件日志>` 替换为实际路径即可，只传任务实际具备或需要的参数：

```bash
node "<技能根>/scripts/import-bgm.js" "<音频>" "<新输出目录>" --scenario dialogue --take "<事件日志>"
```

- 普通对白可直接按毫秒淡变。将用户的音量与淡变意图传给 `--duck`（0 至小于 1）和 `--fade-ms`。用户仅说“NPC 开口音乐轻一点、说完恢复”且未报具体数值时，默认按压低至 `0.25`、`180ms` 淡变直接执行，仅在用户显式指定数值时覆盖。对话使用一对开始/结束事件，日志采用自定义 ID 时明确传 `--enter-event`、`--exit-event`。仅做探索且无日志时，可以使用模拟回放并告知来源。
- 有实际台词录音时传 `--voice <录音文件>`。用 `--voice-at <秒>` 指定该句的开始时刻，省略时对齐日志中第一次对白开始。返回 `paths.baselineWithVoice` 和 `paths.adaptiveWithVoice` 供对听。
- 需要踩拍时可传 `--bpm`、`--meter`（3 或 4）、`--offset`（秒）、`--bars`。退出 2 时从返回值取得 `paths.timingGuide`，交付校拍页；获得实际的 `timing.json` 后加 `--timing` 重跑。一次明确的定速与起点足够时直接继续。
- 捕获退出码和 stdout 的单个 JSON。0 / `ready` 表示成功。3 / `checks_failed` 表示产物有效但有验收项失败。1 / `error` 时按错误修正输入、事件映射或目录，再重试。2 / `needs_timing` 仍待校拍。保留原验收目标，除非用户明确更改音乐设计。

## 交付给调用方

根据返回的 `paths` 核验实际文件。打开 `paths.report` 回读用户关心的检查；核对工作台、A/B 回放以及任务需要的接入文件均存在且非空。说明取用了哪首音乐、哪个片段、事件来自游戏还是模拟。输出一次能复现的听点或差异，如“角色说话区间主题推子为 25%”。没有验收项时只报告已生成试听。网页工程交付当前事件的代码和绑定位置；其他引擎交付 WAV、事件规则及时间表，注明需要引擎侧接入。导出的推子值、实际人声清晰度和人工节省时间分别陈述。

若有录音，同时读 `voiceCoverage`。它用解码文件时长（含静音）核对 B 方案发出压低动作至发出恢复动作的区间，包含起始淡变。`partial` 或 `uncovered` 时，即使事件检查全部通过也要单列 `uncovered` 中的具体秒段。需要用原录音继续复测时交付完整工程和 `paths.session`。遇 `needs_alignment` 时先确定该句实际起点。

说明素材保真度时读取 `audio.inputEncoding` 和 PCM 标记。`originalPcmPreserved` 为真表示选段保留原始采样。`decodedPcmPreserved` 为真表示选段保留经解码或位深转换的 PCM16。

如果目标是已经在播放音乐的网页游戏或微信小游戏，并且返回了 `paths.binding`、`paths.config` 和 `paths.runtime`，优先交给开发这三项；随包的 `existing-bgm.js`（约 3.2 KB 零依赖）已内置多说话人引用计数防提前恢复、`dialogue_skip` 90ms 平滑打断、iOS H5 WebAudio `GainNode` 自动接管以及微信小游戏 `InnerAudioContext` 适配。实际游戏继续播放原来的整首音乐，本地 A/B 回放 WAV 用于试听取样区间。
