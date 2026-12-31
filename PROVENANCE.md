# 素材来源与许可范围（PROVENANCE）

本项目代码及下表列出的角色图片、切入音效使用 [MIT 许可证](LICENSE)。其他素材沿用各自的许可。

## 一、许可范围

| 范围 | 许可 |
|---|---|
| 插件代码、配置、文档与维护脚本 | **MIT**，另有声明的第三方部分除外 |
| 普通款主图和冒泡表情图 `assets/whale-classic.png`、`assets/whale-classic-bubble.png` | **MIT** |
| 冬装主图和冒泡表情图 `assets/whale-winter.png`、`assets/whale-winter-bubble.png`，以及冬装主图的缩略图 `icon.png` | **MIT** |
| 角色切入音效 `assets/entry-deep.wav`、`assets/entry-snow.wav` | **MIT** |
| 其余图片、动图和音效 | 除另有许可声明外，仅随插件原样分发，供运行本插件使用，不授予再许可。 |

## 二、逐项来源

| 文件 | 来源 / 说明 |
|---|---|
| 两款小鲸鱼主图及冒泡表情图 | 维护者提供。0.5.0 首次安装默认使用冬装，插件图标由冬装主图缩放至 256×256。 |
| `entry-deep.wav` | 由 B 站 UP 主[小加鸽鸽](https://space.bilibili.com/100668783) 提供的音效「Deep」，用于普通款小鲸鱼切入，也是新建角色的默认切入音效。 |
| `DSH2.png`（README 顶部展示图） | 由维护者自行设计与排版（使用在线设计工具），2026-09 替换为清理版（已剥离全部内嵌元数据）。 |
| `rua.gif`、`bubble-petpet.gif` | 内置动图素材。 |
| `bubble-money1.gif` | 内置泡泡图（余额预警和默认随机语句共用）。 |
| `bubble-rice.gif`、`bubble-sdqsz.gif` | 作者提供的默认随机语句配图，随插件分发。 |
| `Ya1.mp3` / `Ya2.mp3`、`D1.mp3` / `D2.mp3` | 内置音效（按压 / 松开）。 |
| `entry-snow.wav` | 公共音效「雪铃轻摇」，用于雪绒旋舞、金桂旋舞、像素故障、流萤旋舞和星尘旋舞，由 OpenAI Sound 生成，已调整音量及首尾淡化。 |
| `entry-ripple.wav`、`entry-sakura.wav`、`entry-maple.wav`、`entry-feather.wav` | 由 OpenAI Sound 生成，按切入动画时长剪辑、混音，分别用于镜水涟漪、樱瓣旋舞、枫叶旋舞和雪羽旋舞。 |
| `minecraft-exp-orb.wav`、`task-end-a.wav` | 内置任务结束音（Minecraft·经验球 / 预设 A）。 |
| `bubble-13432933807881902.gif`、`bubble-eat.gif`、`bubble-money.gif` | 维护者从本机泡泡图库选入的动图。 |
| `pop-press.wav`、`pop-release.wav`、`pet-press.wav`、`pet-release.wav`、`deep-press.wav`、`deep-release.wav` | 维护者从本机音效库选入的泡泡1、pet、deep 按压和松开音效。 |
| `ciallo.wav`、`wula.wav`、`minecraft-burp.wav` | 维护者从本机音效库选入的 ciallo1、乌拉和 Minecraft-打嗝。 |

## 三、元数据清理

0.5.0 的四张角色 PNG 及插件图标只含 `IHDR`、`IDAT`、`IEND`。Deep 和雪铃轻摇两段切入 WAV 在 RIFF/WAVE 容器中只保留音频格式块 `fmt ` 和采样块 `data`，未重新编码。

图片素材曾内嵌过设计工具的 XMP 归属信息（工具名、模板名、账号 id，甚至第三方品牌名）。自 **0.3.1** 起，随包 PNG **一律剥离** `eXIf` / `iTXt` / `tEXt` / `zTXt` 元数据块，只保留渲染必需的 `IHDR` / `sRGB` / `gAMA` / `pHYs` / `IDAT` / `IEND`。

- 复核：解析每个 PNG 的块序列，确认不再有文本 / EXIF 块；
- 剥离：逐块重写，不触碰像素数据（IHDR/IDAT/IEND 原样保留），因此画面完全不变。

## 律动算法来源

感谢 B 站 UP 主[天启SKYLORD](https://space.bilibili.com/329978956) 提供律动 MOD 的实现思路。桌面律动的 `lib/desktop/beat-clock.js` 使用 [SKYLORD 互动壁纸（创意工坊 3855712186）](https://steamcommunity.com/sharedfiles/filedetails/?id=3855712186) 的 `meter.js`、`tempo.js` 和 `score.js` 中的节拍归一化逻辑，适配了 `spectrum.js` 的音频门限、四拍重音和 `song.js` 的首次确认提示。挂件使用自己的系统音频采集、频谱转换与按压通道。原作者保留相关代码的权利。

## 四、权利主张 / Takedown

如果你认为 `assets/` 中有素材侵犯了你的权利，请在本仓库开一条 issue，说明**文件名**与**依据**，我们会在核实后**立即替换或移除**，不附加其它条件。我们也欢迎直接提供可自由再分发的替代素材。
