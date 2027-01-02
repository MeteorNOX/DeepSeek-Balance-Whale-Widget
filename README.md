<h1 align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/readme/hero-dark.png"><img src="docs/readme/hero-light.png" alt="小鲸鱼余额挂件 · DeepSeek Harness · 查余额，记用量，陪你打字和听歌。" width="1200"></picture></h1>

<p align="center">
  <a href="https://www.npmjs.com/package/dsh-whale-widget"><img src="https://img.shields.io/npm/v/dsh-whale-widget?style=flat-square&amp;label=npm&amp;color=8fd6a0&amp;logo=npm&amp;labelColor=5a544a" alt="npm 最新版本"></a>
  <a href="https://github.com/MeteorNOX/DeepSeek-Balance-Whale-Widget/stargazers"><img src="https://img.shields.io/github/stars/MeteorNOX/DeepSeek-Balance-Whale-Widget?style=flat-square&amp;label=Upstream%20Stars&amp;color=ffd84a" alt="GitHub 星标"></a>
  <a href="https://github.com/MeteorNOX/DeepSeek-Balance-Whale-Widget/releases"><img src="https://img.shields.io/github/v/release/MeteorNOX/DeepSeek-Balance-Whale-Widget?style=flat-square&amp;label=Upstream%20Release&amp;color=8fd6a0" alt="GitHub 最新发布版"></a>
  <a href="https://www.npmjs.com/package/dsh-whale-widget"><img src="https://img.shields.io/npm/dm/dsh-whale-widget?style=flat-square&amp;label=npm%20Downloads&amp;color=8fd6a0" alt="npm 每月下载量"></a>
</p>

<p align="center">
  <a href="https://trendshift.io/repositories/173469"><img src="https://trendshift.io/api/badge/trendshift/repositories/173469/daily?language=JavaScript" alt="Trendshift · JavaScript 日榜" width="250" height="55"></a>
  <a href="https://trendshift.io/repositories/173469"><img src="https://trendshift.io/api/badge/trendshift/repositories/173469/monthly?language=JavaScript" alt="Trendshift · JavaScript 月榜" width="250" height="55"></a>
</p>

<p align="center">
  <a href="MOD-API.md">MOD 文档</a> · <a href="https://github.com/MeteorNOX/DeepSeek-Balance-Whale-Widget/issues">反馈</a> · <a href="#credits">致谢</a>
</p>

<p align="center">
  <a href="#install"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/readme/nav-install-dark.png"><img src="docs/readme/nav-install-light.png" alt="快速开始" width="22%"></picture></a>
  <a href="#bubbles"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/readme/nav-bubbles-dark.png"><img src="docs/readme/nav-bubbles-light.png" alt="自定义泡泡" width="22%"></picture></a>
  <a href="#mods"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/readme/nav-mods-dark.png"><img src="docs/readme/nav-mods-light.png" alt="桌面与 MOD" width="22%"></picture></a>
  <a href="#help"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/readme/nav-help-dark.png"><img src="docs/readme/nav-help-light.png" alt="常见问题" width="22%"></picture></a>
</p>

一只住在 DSH 界面右下角的小鲸鱼娘，QQ弹弹，帮你盯着DeepSeek账户余额，对话结束、提问、授权都可以冒泡提醒你，支持超多自定义以及拓展功能，启用官方MOD后可以拖入桌面

![小鲸鱼依次演示点击查余额、再点抽取「哦鲸鲸...」、每轮结束提醒、进入空闲时段和 DeepSeek 余额预警](docs/whale-preview.png)

<p align="center"><sub>使用默认泡泡模板和示例数据渲染。</sub></p>

| 想先试试什么 | 从这里开始 |
| --- | --- |
| 区分不同账户的花费，查看订阅还剩多少额度 | [小鲸鱼记账](#accounts) |
| 把用量和金额排在同一行 | [分栏泡泡](#bubbles) |
| 只在提问、授权或任务结束时提醒 | [提示与音效](#notifications) |
| 换上自己的角色，调整泡泡位置和按压手感 | [角色与表情](#roles) |
| 把小鲸鱼带到桌面，让她跟着音乐踩点 | [桌面模式与律动](#mods) |

<a id="install"></a>

<h2><picture><source media="(prefers-color-scheme: dark)" srcset="docs/readme/install-dark.png"><img src="docs/readme/install-light.png" alt="快速开始" width="1200"></picture></h2>

在 DSH 的插件页搜索 `dsh-whale-widget`。如果使用 DSH 命令行，按自己的使用环境选一条安装命令。

| 使用环境 | 安装命令 |
| --- | --- |
| 浏览器里的 DSH | `dsh plugin --profile web add dsh-whale-widget` |
| DSH 桌面客户端 | `dsh plugin --profile desktop add dsh-whale-widget` |

桌面客户端请先启动一次，让 DSH 创建桌面配置。安装后重新打开对应的 DSH，初次使用会见到穿冬装的小鲸鱼。

- **点一下**，查看 DeepSeek 余额、今日已用和峰谷时段倒计时。默认 5 秒后收起。
- **再点一下**，从随机池里抽一条语句或图片。每次点击的内容和停留时间都可以改。
- **按住拖动**，把小鲸鱼放到顺手的位置。想让她靠近边缘时换个朝向，可以打开「吸附与翻转」。
- **点角色旁的按钮**，打开挂件菜单。即使隐藏了按钮，电脑上也可以右键点击角色，触屏上可以长按。

> 从 0.4.x 升级到 0.5.0，建议先备份 DSH 数据目录。旧 Web 配置目录里的迁移范围仅含用量记录及其归档，角色、泡泡和其他偏好可能需要重新设置。已经有新账本时，插件不会直接拼接两份来源不同的记录。

<a id="accounts"></a>

<h2><picture><source media="(prefers-color-scheme: dark)" srcset="docs/readme/accounts-dark.png"><img src="docs/readme/accounts-light.png" alt="小鲸鱼记账" width="1200"></picture></h2>

打开主菜单底部的 **小鲸鱼记账**，可以查看每一天的用量，再展开「每日与逐条明细」核对某一轮对话。

| 你用的是什么 | 在哪里设置 | 可以看到什么 |
| --- | --- | --- |
| DeepSeek | 打开内置账户的设置，检查余额是否能刷新 | 账户余额、今日已用、余额预警 |
| 另一把 DeepSeek 密钥 | 「新增模型」选 DeepSeek，给账户和凭据分别取名 | 两个账户分开查看，按事件匹配规则归账 |
| 按周期重置额度的订阅 | 选择对应厂商模板，在模型设置里开启额度显示 | 接口提供的用量比例、进度条和重置时间 |
| 本地模型 | 「新增模型」选「本地模型」，填写 DSH 中使用的模型 ID 和参考单价 | 余额显示为 ∞，按参考价格估算「今日已省」 |
| 自建网关 | 选择「自定义 HTTP」，填写查询地址和响应字段 | 按接口返回值显示余额或用量 |

**同一个厂商有多个账户时**，先给每个账户取一个能认出来的名称，再检查「事件匹配」。保存后发起一轮短对话，到明细里确认记到了预期的账户。点击表单左边的字段名就能固定查看说明。

**看账时注意区分数据来源。** 余额来自账户查询，Token 用量来自 DSH 记录的事件。使用同一把密钥的其他应用也可能消耗余额。按单价估算的花费和本地模型的节省金额仅供参考，实际扣款以厂商账单为准。

<a id="bubbles"></a>

<h2><picture><source media="(prefers-color-scheme: dark)" srcset="docs/readme/bubbles-dark.png"><img src="docs/readme/bubbles-light.png" alt="自定义泡泡" width="1200"></picture></h2>

### 点角色时显示什么

进入 **按压泡泡设置**。列表从上到下对应第几次点击，拖动可以调整顺序。选中一项后，把模块拖进「泡泡内容预览」，再点模块里的编辑按钮调整字体、颜色或内容。

想把今日用量和花费放在同一个泡泡里，可以这样设置分栏。

1. 准备两条点击内容。一条放「token以及用量」，范围选「今日」，另一条放「今日已用」。
2. 把其中一条拖到另一条的左边缘或右边缘，松手后两条内容就会并排显示。
3. 点开合并后的泡泡，切换「左侧」和「右侧」分别编辑。拖动预览里的分隔线分配宽度，双击分隔线恢复均分。
4. 设置整个泡泡的自动关闭时间，保存。想加第三栏，再拖入一条内容即可。

<details>
<summary><strong>再试试随机图文和订阅进度条</strong></summary>

- **随机语句/图片**　使用全局语句时，权重越大，抽到的机会越高。点虚线加号插入文本、图片或换行，一条里可以混排，也可以拖动排序。打开逐条表情后，还能给不同台词配上不同表情。
- **额度订阅**　先选择模型，再选接口支持的额度周期和显示方式。把进度条放在文字旁边，它会使用这一行剩下的宽度。
- **token以及用量**　可在本轮、今日、累计之间切换。点击内容旁的问号，按当前范围选择占位符，自己决定显示总量还是输入、输出等明细。

</details>

### 让台词跟着角色切换

在 **角色** 菜单选好角色，打开 **按压泡泡设置 → 当前角色台词**，每行写一句，勾选「启用角色台词」并保存。开关对所有角色生效，台词按角色分别保存。

编辑 **随机语句/图片** 模块，把「语句来源」设为「当前角色」，保存模块和泡泡配置。已有模块默认沿用全局语句，新加的模块默认选「当前角色」。

有可用的角色台词时，挂件会把它们和模块原有条目一起抽取。相同的纯文本只算一次，每条机会相同，一整条图文也算一次。关闭开关、角色没有台词或选择「全局语句」时，继续使用原列表的权重。详见[角色台词配置与抽取规则](ROLE-LINES.md)。

<a id="notifications"></a>

### 提示与音效

从 **音效/提示泡泡设置** 打开「提示与音效设置」。每轮消耗、提问、授权和时段切换都可以分别设置冒泡、声音和系统通知。

角色的**按压音效组**默认是「小黄鸭」，按下和松开各有一声。想保留任务提醒、关掉点击声，只需关闭按压音效。

| 想要的效果 | 怎么设置 |
| --- | --- |
| 每轮结束只看花费和耗时 | 打开「每轮消耗提示」里的「编辑提示内容」，保留金额，添加「上轮用时」 |
| 只在需要自己操作时收到通知 | 为提问、授权开启「系统提示」，关闭每轮消耗的系统提示 |
| 后台照常刷新，平时少冒泡 | 取消勾选「自动刷新提示」 |
| 使用本地模型时显示节省金额 | 在该模型的设置里单独编辑「每轮消耗提示」，匹配的对话使用这份提示 |

<a id="roles"></a>

<h2><picture><source media="(prefers-color-scheme: dark)" srcset="docs/readme/roles-dark.png"><img src="docs/readme/roles-light.png" alt="角色与表情" width="1200"></picture></h2>

在主菜单的 **角色 → 编辑** 里，可以切换普通款和冬装小鲸鱼，也可以点「新建」导入自己的角色。

![角色编辑菜单，右侧展开泡泡位置与大小，青色框标出自定义碰撞区域](docs/readme/role-editor.png)

<p align="center"><sub>从「预览/调整泡泡相对位置」进入。橙色框标出泡泡范围，绿色边线可以逐边拖动。</sub></p>

- **摆好位置**　展开「预览/调整泡泡相对位置」，拖动泡泡，或把泡泡框缩放到 50%～150%。
- **让角色贴边**　勾选「自定义碰撞体积箱」，拖动边线或输入内缩百分比。比如右边内缩 13%，贴到窗口右边时，这部分素材可以伸出窗口，菜单按钮会留在碰撞箱内。角色翻转时，按钮会从右上角移到左上角。菜单优先在角色上方展开，上方空间不足时先试左右两侧，最后再试下方。
- **配上表情**　打开「状态表情/粒子」，为不同状态选择表情。比如让小鲸鱼在对话结束时张嘴，提示收起后再恢复。
- **选一段出场动画**　在「角色切入效果」里挑选十种动画之一，或选择「无」。新角色默认使用果冻弹跳，切入音效默认关闭。打开后可试听推荐配音，也能从公共音效库另选。
- **调按压手感**　保留「经典」，或切换到「自定义」调节 Q 弹程度。桌面模式有单独的全局设置。

<a id="mods"></a>

<h2><picture><source media="(prefers-color-scheme: dark)" srcset="docs/readme/mods-dark.png"><img src="docs/readme/mods-light.png" alt="桌面与 MOD" width="1200"></picture></h2>

打开 **MOD 管理**，点击各项旁的编辑按钮即可调整。首次安装时，手手打字和桌面模式已开启，律动需要手动开启。

| MOD | 可以怎么玩 |
| --- | --- |
| 手手打字 | 在 DSH 打字时，左右手跟着敲。拖动预览里的把手调整间距和下压距离，还可以单独开关敲击声与本体轻按。 |
| 桌面模式 | 把角色拖出 DSH，贴在其他窗口边缘。重启后回到上次的模式和位置。 |
| 律动 | 依赖桌面模式。播放音乐，第一次确认节拍时会冒出音符和感叹号。想一边听歌一边打字，可以开启「律动时打字只动手手」。 |

**第一次拖出去**　打开桌面模式的设置。若提示缺少 Electron，先点「安装桌面组件」。准备好后点「进入桌面」，也可以把小鲸鱼拖到 DSH 窗口左下角或右下角，停留约半秒。

**带她回来**　点击桌面菜单标题栏的「回到 DSH」，或拖到 DSH 输入框上方的回归点，停留约半秒。

**键盘和音频**　Windows 上若要在其他应用中触发手手动作，需在桌面模式设置里开启「响应系统键盘」。律动使用系统播放的声音，在本机分析节拍。返回 DSH 或关闭律动即可停止采集。

<a id="help"></a>

<h2><picture><source media="(prefers-color-scheme: dark)" srcset="docs/readme/help-dark.png"><img src="docs/readme/help-light.png" alt="常见问题" width="1200"></picture></h2>

<details>
<summary><strong>换电脑时，如何带走账本和自定义角色？</strong></summary>

0.5.0 已按 [dsh.dataDirs v2](https://github.com/xiajiajun516/dsh-data-dirs) 声明数据位置。在兼容的备份工具里，选择小鲸鱼的配置和资源两类数据，就能一起备份用量账本及归档、角色、泡泡图片、音效和偏好设置。

手动迁移时，先退出 DSH，再备份 `$DSH_HOME/whale-widget/`。模型设置中保存的凭据名不能代替密钥，迁移后请检查新环境中的 DSH 凭据。

</details>

<details>
<summary><strong>装好了，为什么看不到小鲸鱼？</strong></summary>

先检查安装时选的是 Web 还是桌面客户端。两个环境各自管理插件。重启对应的 DSH 后仍没看到，检查角色是否留在系统桌面上。

</details>

<details>
<summary><strong>为什么继续调大字号，数字却没有变大？</strong></summary>

内容快碰到泡泡边缘时，挂件会自动缩小显示。试着缩短同一行的文字、拆成两行，或在角色编辑里放大泡泡框。

</details>

<details>
<summary><strong>如何反馈问题或自己写 MOD？</strong></summary>

[提交问题](https://github.com/MeteorNOX/DeepSeek-Balance-Whale-Widget/issues/new) 时，请附上操作系统、DSH 和挂件版本、出现问题的模式，以及从哪一步开始出现异常。截图和日志请遮住密钥、账户信息及私人对话。

想自己写 MOD，可以从 [MOD 目录说明](assets/mods/README.txt) 和 [接口文档](MOD-API.md) 开始。仓库里也有 [手手打字的实现](assets/mods/typing-hands/index.js) 可供参考。

</details>

<a id="credits"></a>

<h2><picture><source media="(prefers-color-scheme: dark)" srcset="docs/readme/credits-dark.png"><img src="docs/readme/credits-light.png" alt="致谢" width="1200"></picture></h2>

感谢 [小加鸽鸽](https://space.bilibili.com/100668783) 提供 **Deep** 音效，感谢 [天启SKYLORD](https://space.bilibili.com/329978956) 分享让角色跟着音乐踩点的实现思路，帮助我们做出了 **律动 MOD**。

### 已合并的 PR 与贡献者

以下 20 个 PR 横跨多个版本，涵盖 DSH 插件、独立桌面端、Codex 移植和发布工具。部分功能在 0.5.0 中已重新实现。

| 贡献者 | 主要工作 | PR |
| --- | --- | --- |
| [@ztzpro](https://github.com/ztzpro) | 将小鲸鱼整理为标准 DSH 插件包 | [#1](https://github.com/MeteorNOX/DeepSeek-Balance-Whale-Widget/pull/1) |
| [@under-the-ocean](https://github.com/under-the-ocean) | 接入 npm 自动发布，并更新发布环境以支持可信发布 | [#6](https://github.com/MeteorNOX/DeepSeek-Balance-Whale-Widget/pull/6) [#7](https://github.com/MeteorNOX/DeepSeek-Balance-Whale-Widget/pull/7) |
| [@fangbm](https://github.com/fangbm) | 修复多币种余额、记账币种和每轮消耗泡泡，更新周末计价与发布流程 | [#15](https://github.com/MeteorNOX/DeepSeek-Balance-Whale-Widget/pull/15) [#19](https://github.com/MeteorNOX/DeepSeek-Balance-Whale-Widget/pull/19) [#31](https://github.com/MeteorNOX/DeepSeek-Balance-Whale-Widget/pull/31) [#33](https://github.com/MeteorNOX/DeepSeek-Balance-Whale-Widget/pull/33) [#46](https://github.com/MeteorNOX/DeepSeek-Balance-Whale-Widget/pull/46) |
| [@21253soursweetlemon](https://github.com/21253soursweetlemon) | 为动图加载失败加入文字回退，优化滚动条避让与吸附位置记忆 | [#16](https://github.com/MeteorNOX/DeepSeek-Balance-Whale-Widget/pull/16) [#18](https://github.com/MeteorNOX/DeepSeek-Balance-Whale-Widget/pull/18) |
| [@xiaolinnnnnnn](https://github.com/xiaolinnnnnnn) | 重构 Windows 独立桌面端，并同步新版挂件功能 | [#26](https://github.com/MeteorNOX/DeepSeek-Balance-Whale-Widget/pull/26) [#130](https://github.com/MeteorNOX/DeepSeek-Balance-Whale-Widget/pull/130) |
| [@ELFsay](https://github.com/ELFsay) | 接入 OpenCode Go 多个周期的订阅额度 | [#99](https://github.com/MeteorNOX/DeepSeek-Balance-Whale-Widget/pull/99) |
| [@anupamme](https://github.com/anupamme) | 增加请求地址校验 | [#104](https://github.com/MeteorNOX/DeepSeek-Balance-Whale-Widget/pull/104) |
| [@1llysviel](https://github.com/1llysviel) | 为 Codex 的 macOS 版本适配窗口跟随、命令菜单和生命周期管理 | [#128](https://github.com/MeteorNOX/DeepSeek-Balance-Whale-Widget/pull/128) |
| [@CoirRaincoat](https://github.com/CoirRaincoat) | 修复 Windows 独立桌面版在不同机器上构建时的安装器路径问题 | [#182](https://github.com/MeteorNOX/DeepSeek-Balance-Whale-Widget/pull/182) |
| [@Yang-huai406](https://github.com/Yang-huai406) | 补充桌面端安装、升级、顶部吸附与故障排查说明 | [#207](https://github.com/MeteorNOX/DeepSeek-Balance-Whale-Widget/pull/207) |
| [@DenseFLoe](https://github.com/DenseFLoe) | 修复 macOS 触控板轻点和连续点击时的按压与回弹 | [#234](https://github.com/MeteorNOX/DeepSeek-Balance-Whale-Widget/pull/234) [#243](https://github.com/MeteorNOX/DeepSeek-Balance-Whale-Widget/pull/243) |
| [@yuran123345678](https://github.com/yuran123345678) | 为旧版加入多周期额度仪表和今日 Token 统计，为新版额度展示提供参考 | [#319](https://github.com/MeteorNOX/DeepSeek-Balance-Whale-Widget/pull/319) |

### 方案、测试与维护

- [@xiajiajun516](https://github.com/xiajiajun516) 在 [#386](https://github.com/MeteorNOX/DeepSeek-Balance-Whale-Widget/issues/386) 提议声明挂件的数据目录，让兼容的备份工具能够识别账本、配置与自定义素材。
- [@Yang-huai406](https://github.com/Yang-huai406) 设计并实现了充值记账的修复方案，也接手了 [Codex 版小鲸鱼](https://github.com/Yang-huai406/Codex-Whale-Public) 的迁移与维护。该仓库保留了月匠（MeteorNOX）和 [@1llysviel](https://github.com/1llysviel) 等人的贡献历史。
- [@yybai25](https://github.com/yybai25) 在 [#157](https://github.com/MeteorNOX/DeepSeek-Balance-Whale-Widget/issues/157) 分享了使用 DSH 登录账户读取余额的方案和验证结果。
- [@Jy-EggRoll](https://github.com/Jy-EggRoll) 在 [#160](https://github.com/MeteorNOX/DeepSeek-Balance-Whale-Widget/issues/160) 和 [#161](https://github.com/MeteorNOX/DeepSeek-Balance-Whale-Widget/pull/161) 提出并尝试实现任务状态提示与音效。
- [@0Sakura721](https://github.com/0Sakura721) 帮助定位[更换密钥后历史账本不可见](https://github.com/MeteorNOX/DeepSeek-Balance-Whale-Widget/issues/163)的问题，[@VaeKaras](https://github.com/VaeKaras) 复现了[下载管理器拦截音效请求](https://github.com/MeteorNOX/DeepSeek-Balance-Whale-Widget/issues/158)，[@MengLs1620](https://github.com/MengLs1620) 验证了[桌面客户端安装后的重启问题](https://github.com/MeteorNOX/DeepSeek-Balance-Whale-Widget/issues/162)。
- 感谢 B 站用户 **星丶白羽莲** 负责任地报告凭据安全问题，也感谢那位没有留下 GitHub 账号的 QQ 群友，帮忙定位提示音量和冒泡开关失效的原因，并提供测试补丁。

---

### 许可

插件代码采用 [MIT 许可证](LICENSE)。角色、图片、音效及第三方代码的来源与授权范围见 [素材与代码来源说明](PROVENANCE.md)。
