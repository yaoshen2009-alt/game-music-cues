# 随行配乐 · Game Music Cues

网易帝王蟹（ClawHive）长沙站参赛作品。用一首现成的游戏配乐和独立配音，对比对白响起时的三种混音。也可以把追逐、加速、脱险等游戏事件接到音乐上，试听同一段操作在两套配乐规则下的差别。

**[下载可直接导入的 Skill 包](https://github.com/yaoshen2009-alt/game-music-cues/releases/download/v1.0.0/game-music-cues.zip)** · [使用说明](使用说明.md) · [Skill 入口](SKILL.md) · [示例工程](examples/样例说明.md)

## 在帝王蟹里试用

把上方的 `game-music-cues.zip` 加载到 ClawHive 本地任务。也可以解压到工作目录，让助手读取根目录的 `SKILL.md`。安装 Node.js 18 或更高版本后，就能用包内样例试一次。

> 用随行配乐检查 examples/localization 里的六句配音。哪些台词还没说完，背景音乐就恢复了？把需要复听的时间段列出来，给我能在浏览器里打开的试听页。

样例覆盖中、日、英、德四种语言。假设音乐从第 4.5 秒开始恢复，英语和德语两条长句的音频文件还分别剩下约 2.55 秒和 3.21 秒。文件尾部可能有静音，打开试听页就能判断要不要推迟恢复。

## 在终端里试用

在项目根目录执行以下命令。内置 WAV 样例无需安装 npm 依赖。每次运行请指定新的输出目录。

### 1. 对比三种对白混音

```sh
node scripts/focus.js examples/remix/full-mix.wav examples/remix/npc-line.wav ./listen --at 1.2 --seconds 8 --target-margin 2 --min-music 20
```

打开 `listen/试听台.html`，在同一句台词出现时切换原混音、整首音乐压低、仅压低冲突频段三版。换自己的音频时，需要分别提供配乐和对白。16 位 PCM WAV 可直接读取，其他支持的格式需本机安装 FFmpeg。

### 2. 批量检查多语种配音

```sh
node scripts/focus.js batch examples/localization/manifest.json ./check
```

打开 `check/批次.html`，按提示逐句复听。开发人员可以从同目录的 `engine-ducking.csv` 和 `engine-ducking.json` 读取参数，在游戏引擎中接入。

### 3. 试听追逐音乐何时进鼓

```sh
node scripts/studio.js demo chase ./chase
```

打开 `chase/studio.html`，对比 A、B 两套规则。第一次被发现后，玩家很快就躲开了。第二次追逐从第 4.5 秒开始，B 方案等到第 6.5 秒才进鼓。查看 `chase/验收.md` 可以核对触发时间。

## 开发与验证

- [对白分析、批处理与指标](references/focus.md)
- [自定义事件与验收](references/agent-contract.md)
- [游戏接入](references/integration.md)

运行 `node scripts/check-spectral.js` 可复测 11 项信号基准。音频指标用于定位值得复听的片段，仍需在目标设备上确认听感。

## 版本与许可

本仓库采用 [MIT 许可证](LICENSE)。v1.0.0 的 Release 附件保留参赛原版 Skill ZIP，根目录直接包含 `SKILL.md`。仓库额外提供本页和许可证。原版使用说明中提到的评审索引、录屏和预生成演示页属于外层参赛材料，未收录在此。上面的命令可在本地生成试听页和报告。
