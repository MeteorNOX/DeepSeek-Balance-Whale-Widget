# 订阅额度（OpenCode Go）改造设计

> 状态：设计基线（v0.6.1）
> 适用：dsh-whale-widget 个人 fork，位于 `<repo>`
> 用户环境：DSH 以 provider=opencode-go / model=deepseek-v4.1-flash 运行，无 DeepSeek 官方余额接口，额度来自 OpenCode Go 订阅的 `/zen/go/v1/usage`。

## 0. 现状（为什么用户看不到 5h/月额度）

1. `lib/index.js:292-306` 已有 `opencode_go` 模板：`kind:'quota'`，`quota.url='https://opencode.ai/zen/go/v1/usage'`，`json.windows=[rolling(5h) / weekly(周) / monthly(月)]`。
2. `fetchModelQuota()`（`lib/index.js:2490`）会把 `tpl.quota` 与 `model.quota` 合并，所以即使 `.dshw-api.json` 里的模型条目没有 quota 字段，额度**依然取得到**。
3. `/dsh-whale/api-models.json` 会把 `entry.plan` 下发给前端（`lib/index.js:3059-3064`）。
4. **缺口**：额度只出现在「模型菜单 / 模型面板」里；点角色走的是泡泡序列（`whaleClick()` `assets/whale-widget.js:18704`），默认泡泡里没有额度项，于是用户点开只看到余额「—」。

实测接口（2026-10-28）：

```
GET https://opencode.ai/zen/go/v1/usage
Authorization: Bearer <OPENCODE_GO_API_KEY>
→ 200
{"usage":{"rolling":{"status":"ok","percent":2,"resetsAt":"2026-10-28T11:50:09.000Z"},
          "weekly":{"status":"ok","percent":7,"resetsAt":"2026-11-02T00:00:00.000Z"},
          "monthly":{"status":"ok","percent":3,"resetsAt":"2026-11-27T12:57:32.000Z"}}}
```

注意：Windows 上直接 `curl` 复现时必须加 `--ssl-no-revoke`，否则报 `CRYPT_E_REVOCATION_OFFLINE (0x80092013)`；插件走 Node `fetch`，不受影响。

## 1. 目标特性

| 编号 | 特性 | 归属 |
| --- | --- | --- |
| F1 | 点角色首屏在**语音气泡里**画额度卡：左圆环（时间弧 + 额度弧 + 百分比 + 倒计时）+ 右侧周/月两条进度条（条上带时间刻度） | 前端 |
| F2 | 每轮对话结束的提示里带上「本轮额度消耗 Δ%」 | 宿主 + 前端 |
| F3 | 窗口用量过阈值（默认 80% / 95%）冒泡提醒，每个重置周期只提醒一次 | 前端 |
| F4 | 宿主自动识别「当前活跃的订阅模型」并下发，前端不用手工绑定 | 宿主 |
| F5 | 菜单新增「查看额度」，随时手点查看 | 前端 |
| F6 | 订阅模式下把「花了多少钱」降级为「用了多少额度」，避免假账误导 | 前端（展示层） |

## 2. 宿主 ↔ 前端 契约（硬约定，两边必须一致）

### 2.1 新增路由 `GET /dsh-whale/plan.json`

```jsonc
{
  "ok": true,
  "ts": 1793185630250,
  "active": {                     // 当前活跃的订阅额度模型；没有则为 null
    "id": "api_mvrytn3y_n5aef",
    "name": "OpenCode Go（订阅）",
    "provider": "opencode_go",
    "currency": "USD",
    "kind": "quota",
    "usedPct": 2,                 // 主窗口（windows[0]）已用百分比
    "resetAt": "2026-10-28T11:50:09.000Z",
    "resetMs": 1793188209000,     // 宿主解析好的 epoch ms，解析不出为 null
    "windows": [
      { "key": "rolling", "label": "5h",  "usedPct": 2, "remainPct": 98, "resetAt": "2026-10-28T11:50:09.000Z", "resetMs": 1793188209000 },
      { "key": "weekly",  "label": "周",  "usedPct": 7, "remainPct": 93, "resetAt": "2026-11-02T00:00:00.000Z", "resetMs": 1793596800000 },
      { "key": "monthly", "label": "月",  "usedPct": 3, "remainPct": 97, "resetAt": "2026-11-27T12:57:32.000Z", "resetMs": 1795784252000 }
    ]
  },
  "models": [ /* 所有 kind==='quota' 的模型，结构同上；active 也在这里出现一次 */ ],
  "error": null                   // active 取不到时的原因（字符串），可为 null
}
```

规则：
- 只列 `apiTemplateOf(provider).quota` 存在的模型；没有 key 的模型跳过并记 `error`。
- 两次请求之间做 **30 秒内存缓存**（`planCache = { at, payload }`），避免轮询打爆厂商接口。
- 单个模型失败不影响其他模型（各自带 `error` 字段亦可，但顶层 `ok` 保持 true）。
- 沿用 `registerRoute()`（`lib/index.js:876`）以自动套上信任栅栏。

### 2.2 `GET /dsh-whale/last-turn.json` 扩展

在原字段基础上追加两个字段，**不得删除/重命名原有字段**（`seq/turn/amount/tokens/ts`）：

```jsonc
{
  "ok": true, "seq": 7, "turn": 3, "amount": 0.2518, "tokens": 2670704, "ts": 1793185630250,
  "activeModelId": "api_mvrytn3y_n5aef",
  "planDelta": {
    "modelId": "api_mvrytn3y_n5aef",
    "modelName": "OpenCode Go（订阅）",
    "sampledAt": 1793185631200,
    "spanMs": 184000,                                // 本轮从开始采样到结束采样的间隔
    "before": [ { "key":"rolling","label":"5h","usedPct":2,"resetAt":"..." } ],
    "after":  [ { "key":"rolling","label":"5h","usedPct":3,"resetAt":"..." } ],
    "delta":  [ { "key":"rolling","label":"5h","deltaPct":1,"usedPct":3,"wrapped":false } ]
  }
}
```

规则：
- `planDelta` 为 `null` 的场景必须优雅：本轮没有配额模型、取数失败、超时、或前后快照窗口重置。
- **`wrapped:true`**：`after.resetAt` 与 `before.resetAt` 不同 ⇒ 期间窗口重置过，`deltaPct` 不可比，前端应显示「已重置」而不是负数。
- `deltaPct` 允许为负（理论上不该有，前端按 `Math.max(0, x)` 兜底）。
- **时序要求**：`seq` 的递增必须发生在 `planDelta` 就绪之后（或超时兜底之后），否则前端 1 秒轮询会拿不到 delta 就消费掉这一轮。超时上限 **2500ms**，超时则 `planDelta:null` 照常递增。

### 2.3 采样时机（宿主）

- **开始快照**：本轮第一个 `assistant/message` 创建聚合桶时（`lib/index.js:957-962`）触发一次异步 `sampleQuotaWindows(model)`，结果存 `agg.planStart`。**不要** await，不能阻塞事件循环。
- **结束快照**：`finalizeTurn` 内对同一模型再采一次，与 `agg.planStart` 做差。
- 同一轮内模型可能变化（子智能体）；以**最后一个** `assistant/message` 的模型为准，且只有它是 quota 型才采样。

### 2.4 活跃模型识别（F4）

- 复用 `apiAttributeEvent`（`lib/index.js:2700`）里的 matchIds 子串匹配逻辑：抽成 `function apiModelForEventName(name)` 返回命中的模型对象或 null，`apiAttributeEvent` 改为调用它（**行为不变**，仍写 usage）。
- 在 `handleSessionEvent` 里记住 `activeModelId = 命中模型 && 模板 kind==='quota' ? 命中模型.id : null`，过期策略：记住最后一次命中的 quota 模型，重启后从 `.dshw-api.json` 里第一个 quota 模型兜底。

## 3. 前端改造点（assets/whale-widget.js）

### 3.1 F1 额度卡（点角色首屏，画在气泡里）

> **改版史（两次真机反馈推翻了两次实现，留下教训）**
> 1) 初版：塞进系统泡泡（kind `'plan'` + `sceneOpen`）—— 真机溢出：椭圆语音框可用宽度随 y 变化
>    （竖中约 734u，安全区上沿只有约 548u），四下布局的表格必被曲线裁掉，字号压到 `planU(21)` 仍看不清。
> 2) 二版：改成模态窗口（`.dshwv-usage-mask`/`.dshwv-usage-card`）—— 用户明确否决：「不是谁让你改成弹出页面的？我就要气泡」。
> 3) **现行（0.6.1）**：仍画在气泡里，但按气泡的几何重新排版，并用 `--dshw-u` + 宽度自适应兜住缩放。
>    视觉稿与可调参数见 `docs/mockups/bubble-variants.png` 与 `docs/mockups/plan-tuner.html`（用户从 4 个变体里选了 C）。

- 布局（C 变体）：**左环 + 右两行**。
  - 左：SVG 圆环（`createElementNS` + `<circle stroke-dasharray>` 画弧，**不用** conic-gradient —— headless Chrome 里 `mask` 挖孔失效会画成实心圆）。外圈细弧 = 时间进度（固定蓝 `#5b7cff`），内圈粗弧 = 额度已用（`planBarColor` 上色），环心三行 = 窗口名 / 大字百分比 / 重置倒计时。
  - 右：其余窗口各一行 —— 标签 + 右对齐大数字 + 固定宽 `/30` 槽位 + 圆角进度条；条上叠一根**蓝色竖刻度** = 时间进度 ⇒ **条在刻度左侧 = 花得比时间慢**，一眼看出节奏。同一条上两个信息正是用户要的「一个颜色表示过期天数、一个表示额度消耗」。
  - 主环固定取 `key === 'rolling'` 的窗口（取不到退首个），其余按接口顺序排右列；只有 1 个窗口时纯环、无右列。
- 尺寸：全部 `calc(var(--dshw-u) * N)`（`planU()`），默认值即 `PLAN_VIS`（`{ring:286,thick:36,numf:74,timeThick:10,tick:3,barh:40,labf:46,valf:48,rowgap:11,colgap:38,pad:-13,scale:98,shiftX:-16}`），
  可用 `localStorage['dshw-plan-vis']` 局部覆盖（`planVis()` 只认数字字段，坏 JSON 回落默认）。
- 自适应：画完 `planFitRoot()` 量一次 `getBoundingClientRect().width`，超过 `container.clientWidth * 0.98` 就 `transform: ... scale(f)` 整体缩（挂件宽度是用户可调的，不能写死）。
- 入口：`whaleClick()` 在 `if (!bubbleOn) return` **之前**（`showPlanCard()` 自己要 `bubbleOn`，打不开就返回 false，让点击落回原逻辑）：
  - 条件：`planActive()` && `planCfg().tapOn !== false` && **当前没有任何泡泡在显示**（`!bubbleShown && !costBubbleActive && !waitShown`）—— 否则会踩掉「点按角色关闭提示气泡」与「点按角色推进泡泡队列」两条既有语义。
  - 行为：`if (showPlanCard(false)) return`；打开走 `sceneOpen('plan', planRenderScene, PLAN_BUBBLE_TTL=8000)`（0.6.1：用户实测 30s 太长，改成 8s；点泡泡/再点角色/Esc 仍立即收）。
- 生命周期：`bubbleAutoClose()` / `bubbleNext()` 各有 `kind === 'plan'` 分支（自动收 / 点泡泡收，收前先 `whaleSysSwapNext()` 让队列接着走）；`whaleSysTick()` 的占用守卫用 `planBubbleIsOpen()`（模态时代的 `planPanelIsOpen()` 已删除，`visibleTopZ()` 的 `planMaskEl` 候选也一并删掉 —— 名字不存在就别登记，这正是 0.3.8 那条教训）。
- 渲染内容：全程 `createElement` + `textContent`（`planEl` / `planFont` / `planSvgEl`），**不用 innerHTML**（模型名来自宿主与网络）。`planFont` 把 fontSize/fontWeight/lineHeight/fontFamily **分开写**：`font` 简写里塞 `calc()` 会被整条丢掉。
- **月额度按 30 分制显示**（用户要求）：`planIsMonthWin(w)` 判 `key === 'monthly' || label === '月'`，`planMonthScoreText(pct)` 做 `pct * 30 / 100` 保留一位小数；面板「已用 26.1 / 30 分」、气泡增量「月 +0.6 分」、阈值提醒「月 额度已用 26.1 / 30 分（87%）」。进度条宽度仍按百分比，常量 `PLAN_MONTH_SCALE = 30`。
  数字与 `/30` 分了**固定宽槽位**（`width: planU(valf * 1.35)`），所以「31%」和「26.1」的右边界对齐（用户 m00603 点名）。
- `resetAt` 缺失时环心必须写「重置未知」，**不能**落到 `apiPlanCountdownText` 的"已过期 ⇒ 即将重置"分支（那会误导）；同样 `planElapsedPct()` 返回 null ⇒ 不画时间弧/不画刻度（宁可不画也别瞎猜）。
- 数据来源：`planCache`，由 `pollPlan()` 每 60 秒（页面可见时）拉一次 `/dsh-whale/plan.json`；打开卡片时若缓存超过 `PLAN_STALE_MS`(60s) 或 `force` 则补拉，拉到后 `planRepaint()` 就地重画（卡开着才重画）。
- 必须处理"没有额度模型"：`active=null` 时点角色**零变化**（不进 plan 分支）；从菜单「查看额度」进来则气泡里把原因写清楚（两行提示去哪儿配模板）。
- 场景框：`sceneOpen()` 里 `kind === 'plan'` 固定 `applyDefaultFrame()` —— 排版按默认椭圆的可用宽度调过，不提供自定义框。

### 3.2 F2 每轮消耗气泡增强

**0.6.1 起的第一形态：每轮结束直接弹额度卡。** `showCostBubble()` 先把这一轮的 `planDelta/tokens/amount` 记进 `planTurnDelta/planTurnTok/planTurnCost/planTurnAt`，然后判：`planTurnCardOn()`（菜单开关 `turnCard`，默认 true）&& `planActive()` && 当前完全空闲（`!waitShown && !whaleSysItem && !costBubbleActive` 且没有 alert 泡在显示）⇒ `showPlanCard(true)` 并 return，**不再推纯文字消耗泡**。有别的泡泡在响时落回文字形态（下面的旧行为），保证不抢层、不丢信息。
额度卡底部因此多一段脚注（`planTurnFootEl()`，挂在右侧列里而不是整张卡下面 —— 那条试过：横跨整卡会撞上椭圆下沿被裁）：`本轮 12.3k tok` 一行 + **每个变化窗口一行**（`5h ▲ +0.6%` / `月 ▲ +0.6 分`），颜色取该窗口 `after.usedPct` 的用量色（绿/琥珀/红），块宽 240u 右对齐到进度条右边界。只认 10 分钟内的那一轮（`PLAN_TURN_FOOT_MS`）。

**门控拆分（0.6.1 修补）**：`showCostBubble()` 顶部原来只有 `if (!bubbleOn || !turnCostOn) return`，其中 `turnCostOn` 是音效面板里的「每轮消耗提示」总开关（`.dshw-size.json`）。真机上它常常是 `false`，于是额度卡被一起掐掉 —— 用户实测「轮末什么都不弹」。现在拆成三道门：① `!bubbleOn` 一律不弹；② 额度卡只看 `turnCard` + `planActive()` + 空闲；③ 纯文字泡才看 `turnCostOn` 与 `events.turnCost.bubbleOn`。

**降级形态（关掉 turnCard、或有别的泡泡在响时）：纯文字。**

- `pollLastTurn()`（:22281）拿到 `d.planDelta` 后传给 `showCostBubble(amount, planDelta)`。
- 气泡文案：有 planDelta 时显示
  `本轮 12.3k tok` 一行 + `5h +0.6% · 周 +0.1%` 一行（只列 `deltaPct > 0` 的窗口，最多 3 个；`wrapped` 的窗口显示 `已重置`）；没有 planDelta 时保持原样。
- 金额（`amount`）在订阅模型下**不再作为主信息**（F6），降级成灰色小字或直接省略；是否显示由 `planTapOn` 同级的 `planHideMoney` 控制（默认 true）。

### 3.3 F3 阈值提醒

- 每次 `pollPlan()` 后检查每个窗口：`usedPct >= 95` → 危险；`usedPct >= 80` → 警告。
- 去重键：`dshw-plan-alert:" + windowKey + ":" + resetAt`，存 localStorage，**同一周期只提醒一次**。
- 提醒形式：复用已有预警泡泡（`showUsageAlertBubble` 或 `whaleSysPush({kind:'alert'})`），文案如 `5h 额度已用 82%，3h 后重置`。

### 3.4 F5 菜单入口

- `menuBtn`（:1356）/ `toggleMenu()`（:19874）的菜单里加一项「查看额度」，点击走 `planMenuOpen()`（关菜单 → `showPlanCard(true)` 强制刷新）。
- 若无 quota 模型，该菜单项置灰并提示「当前模型没有订阅额度接口」。

### 3.5 复用工具（已存在，不要重复实现）

`apiPlanOf`(:17616)、`apiPlanSupport`(:17620)、`apiPlanPctText`(:17627)、`BUBBLE_PLAN_WIN_OPTS`(:17634)、`apiPlanWinList`(:17670)、`apiPlanPctWinText`(:17675)、`apiPlanResetWinText`(:17693)、`apiPlanResetMs`(:17725)、`apiPlanCountdownText`(:17732)、`apiPlanCountdownShortText`(:17743)、`apiPlanSummary`(:17764)。

## 4. 设置项

新增三项，**存 localStorage `dshw-plan-cfg`**（不写 `.dshw-size.json`，避免碰上 #97 那类"PUT 缺字段被洗成默认"的历史坑）：

```jsonc
{ "tapOn": true, "alertOn": true, "alertPct": 80, "alertPct2": 95, "hideMoney": true }
```

读取统一走 `planCfg()`，缺字段回落默认值。

**补充（实施期调整）**：其中 `tapOn` / `alertOn` / `hideMoney` 三个布尔项已在挂件菜单里各摆一个勾选框（`assets/whale-widget.js:2242-2286`，写回仍走 `planCfgSave()` 只合并不覆盖），所以用户不必开控制台。两档阈值数字 `alertPct`/`alertPct2` 仍只在 localStorage 里改 —— 菜单样板是"一行一个勾选框"，塞数字输入框会把这一屏撑长；它们的当前生效值写在 `alertOn` 那个勾选框的 tooltip 里。

## 5. 明确不做（范围外）

- 不改 `lib/accounting.mjs` 的记账口径（金额账本继续按 DSH 定价写，F6 只在展示层降级）。
- 不改 `.dshw-api.json` 用户配置的落盘内容（不写回、不自动加字段）。
- 不做余额预测、不做多账号、不做跨设备同步。
- 不引入任何新依赖（仓库零依赖）。

## 6. 验收

1. `node --check assets/whale-widget.js`、`node --check lib/index.js` 通过。
2. `node tools/ci-audit.mjs` 与 `node tools/check-dead-settings.mjs` 通过（或新增项进 allowlist 并说明原因）。
3. `curl` 或 `node` 脚本直接调 `/dsh-whale/plan.json` 能拿到三窗口结构（需带宿主鉴权，见 README/路由栅栏）。
4. 真机：点角色 → 气泡里出现额度卡（左环 + 周/月两条，含时间刻度；点泡泡/再点角色/30 秒后收起）；问一句话 → 结束后气泡出现「5h +x%」。
   气泡宽度从 240px 到 560px 各试一次：内容不许溢出椭圆、不许被曲线裁掉（`plan-tuner.html` 可离线复现这三个宽度）。
5. 没有 quota 模型时，点击行为与改前**完全一致**（回归零变化）。