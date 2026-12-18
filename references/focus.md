# 时频对白 · Agent 调用约定

输入是本地成品 BGM 与单独录制的对白。按独立轨的实际响度比较；有导演指定的对白推子时可传 `--voice-gain 0.8`。要求制作下一关的旋律或监听任意游戏实时状态时，回到技能主入口选择对应任务。

### 生成一次可复查的对听

从技能根目录调用以下命令，将两条路径替换为用户授权的音频。下例使用包内原创 BGM 与本机合成的演示台词。

```powershell
node scripts/focus.js examples/remix/full-mix.wav examples/remix/npc-line.wav ./对白对听 --at 1.2 --seconds 8 --target-margin 2 --min-music 20
```

`--at` 是配音在场景内的起点，默认 0.6 秒。`--release` 是参考方案 B 开始恢复的时刻，省略时使用配音文件结束时刻（含静音）。`--offset` 是 BGM 选段从原曲第几秒开始，默认从头。每段 0.05–32 秒，整句配音与恢复事件都要包含在选段内。原曲保持自己的采样率。16 位 WAV 直接读取；高位深及常见压缩格式的命令行导入使用本机已有 FFmpeg。

用真实游戏日志定位时，将 `--at`、`--release` 换为 `--take 试玩.csv --enter-event 报站开始 --exit-event 报站完毕`。CSV 使用 `time_ms,event` 或 `time_s,event`，也支持带 `events: [{at,event}]` 的 JSON。`--occurrence 2` 选原日志中第二次开口，`--log-from 100` 把原日志第 100 秒作为试听零点。音乐从哪一秒播放由 `--offset` 单独确定。若日志记录被强制打断或玩家跳过，复查设计意图，再判断恢复音乐是否合适。

### 目标和三版

- A 保持原混音。B 从开口事件起用 180 毫秒将整轨音量降至 25%，恢复事件起用同样时长淡回。C 分频让位，三版由同一配音、时间轴和公共防削波增益生成。
- 无量化目标时，`--profile light|balanced|strong` 指定方案，默认 balanced。各档带内上限为 5、9、13 dB。
- 用户给出量化目标时，改传 `--target-margin`（−30～30 dB）和可选 `--min-music`（0～100%，默认 0）。实际渲染旁路与轻、中、强各档，选择满足两项目标且音乐能量保留最多者。无解时先守住音乐保留下限，再比较对白频带余量。读回 `selection.outcome`：`met` 达标，`best_effort` 只能折中，`insufficient_evidence` 缺乏可比的输入能量。B 是额外的整轨避让参照，查看 `baselineMeets`。用户只有主观偏好时，不擅自把数字说成制作标准。
- 输出目录内 `试听台.html` 可离线切换三版、盲听和定位热区，`C-仅音乐.wav` 可交给预先编排好时间的同一段过场。它和三个混音文件共享 `sharedGain`，重新叠配音应使用相同增益与起点。实时自由打断的游戏使用原技能事件接入工具；本模式是离线渲染。
- stdout 为单个 JSON。成功代码 0，`outputs` 中的相对文件以 `directory` 为基准；输入错误返回 1 和 message。运行成功也要检查目标是否达成。

### 分批复听与多语种目录一键体检

```bash
node scripts/focus.js batch examples/localization/manifest.json ./多语种体检
node scripts/focus.js scan examples/localization/bgm-harbor.wav examples/localization ./多语种目录体检 --at 0.8 --release 4.5 --seconds 8 --target-margin 2 --min-music 20
```

清单以自身目录为起点，公共 music、targetMargin、minMusic 或 profile 可在顶层给出，最多支持 **200 条**独立台词。`scan` 模式可直接扫描装满多语种配音的文件夹（自动跳过同路径 BGM 并按文件名识别中/英/日/德/韩/西/法语种）。输出的 `批次.html` 体检看板会优先标红提前恢复穿帮与频段余量折中条目，并同步导出供 Unity / Godot / Wwise / FMOD 复用的 `engine-ducking.csv` 与 `engine-ducking.json`。

### 如何解释数值

对齐后的双声道分开计算频谱能量，共用增益，避免反相声道先相加而抵消。短时傅里叶变换使用 75% 重叠，在近似人耳等效矩形带宽（ERB）的邻域估计对白与音乐的能量差。算法用对白能量分位数、谱平坦度和邻近帧估计活动强度，再对每个频带作动态规划，同时惩罚剩余冲突、过度衰减和快速改变增益。保留复数相位，用加窗重叠相加重建音乐。该离线规划可前看后续音频。

效果读数来自另一套时域带通滤波器，按 80 毫秒窗口复测。只统计具备足够人声电平的窗口，音乐能量保留百分比相对 A 原曲；对白频带余量取语音较强频带中两轨能量之比（dB）。这些指标描述本次数字混音。低声、呼吸、歌唱、杂音和播放设备会影响听感；持续乐音及有色噪声可能触发活动检测。没有识别字词、推断剧情、测声压级或从录屏混合音轨中分离对白。用热区和恢复后活动作为复听线索，最后听三版作决定。

用 `node scripts/check-spectral.js` 可重跑独立信号基准，直接对渲染出的 PCM 验证同频抑制、带外保护、声道关系和静音边界。自动消除频谱冲突与外部侧链有既有论文和商业实现，本工具把这些思路用于可重现的游戏事件对听、目标选档和交接。[AES 多轨掩蔽减少研究](https://aes.org/publications/elibrary/elibrary-page/?id=17637) · [FabFilter 频谱动态处理](https://www.fabfilter.com/help/pro-q/using/spectral-dynamics)

