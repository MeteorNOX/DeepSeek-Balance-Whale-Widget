# MOD-API —— 小鲸鱼挂件 MOD 运行时契约

本文档是小鲸鱼余额挂件（dsh-whale-widget）MOD 体系的开发契约：MOD 文件夹与 `mod.json` 格式、宿主扫描与 `GET /dsh-whale/mods.json`、`runtime.define` / `setup(ctx)` 接口、`ctx` 能力表、事件表、`size.json` 持久化 schema、能力与平台可用性、生命周期与异常隔离、设置页集成约定（`mountSettings` / `updateSetting`）、刷新（`refresh()`）、新增 MOD 的步骤、示例代码与演示 MOD，以及桌面/律动/打字三类未来 MOD 的预留接口与本期不实现声明。

> 版本：运行时 `0.5.1`（`window.__DSHWhaleMods.version`）；适用于重构版资源包。行为以 `assets/whale-mods.js` 与 `lib/index.js`（`/dsh-whale/mods.json`）当前实现为准。2026-12-15 增补：清单可选 `image` 头像与 `clearSettings(id)`。2026-12-16 增补（用户 m02761）：MOD 文件夹化（`assets/mods/<id>/mod.json` + 入口脚本）、宿主扫描并新增 `GET /dsh-whale/mods.json` 路由、`refresh()` 刷新清单、自动表单支持 `range`/`text`（`number` 带 `min`+`max` 自动渲染为滑块）、5 个演示 MOD、加载圈淡出与无配置项提示（运行时契约 `0.5.1`，见 §16）。

## 1. 概览

- **无构建、经典脚本**：`assets/whale-mods.js` 是手写经典脚本，加载后只定义一个工厂：
  ```js
  window.__DSHWhaleModsFactory = function (deps) { ... return runtime; };
  ```
  由客户端模块 `assets/whale-client.js` 调用：先加载 `whale-mods.js`，再执行工厂并调用 `runtime.init()`。MOD 运行时**不依赖打包器、不依赖 JSX、不直接访问宿主 Node 能力**。
- **默认全关**：所有 MOD 默认关闭（`mod.json` 里的 `defaultEnabled` 缺省 `false`）；开关即时生效并持久化到 `size.json` 的 `mods` 字段。
- **文件夹 + 清单 + 按需加载**：每个 MOD 占用 `assets/mods/<id>/` 一个文件夹，内含 `mod.json`（元数据与设置 schema）与入口脚本（默认 `index.js`）。宿主扫描 `assets/mods/` 第一层文件夹的 `mod.json`，由 `GET /dsh-whale/mods.json` 返回 `{ok:true, mods:[...]}`；`init()` 拉取清单 → 只加载「已启用且能力/平台可用」的 MOD 脚本（URL 为 `base + 'asset/mods/' + file`，`file` 形如 `<id>/index.js`）→ MOD 脚本通过 `runtime.define(id, def)` 自行注册 → 运行时调用 `setup(ctx)`。测试/离线可用 `window.__DSHWhaleModsManifest = [...]` 数组覆盖（设了就不再请求 `mods.json`）。
- **异常隔离**：单个 MOD 的脚本加载失败、`setup` 抛错、事件处理器抛错、设置 UI 抛错、清理回调抛错都被运行时捕获并记日志，不会传播给内核/客户端/其他 MOD；`setup` 抛错或返回的清理函数异常时该 MOD 自动禁用（`status: 'error'`）。
- **受控能力**：MOD 拿到的 `ctx` 是运行时构造的受限门面（widget 代理、事件订阅、设置、`/dsh-whale/` 相对路径请求、UI 辅助、受控 AudioContext、命名空间存储、日志与自动清理），不能直接碰宿主或任意网络。
- **本版范围**包括手手打字、桌面模式和律动，详见 §12。

### 文件布局

```
assets/
├─ whale-mods.js              # MOD 运行时（window.__DSHWhaleModsFactory）
└─ mods/
   ├─ README.txt              # 面向 MOD 作者的制作规范与指导（随包发布）
   ├─ typing-hands/         # 手手打字
   ├─ desktop-mode/         # 桌面模式
   └─ audio-beat/           # 律动
```

- 脚本 URL 约定：`deps.base + 'asset/mods/' + file`（`deps.base` 由客户端传入，例如 `/dsh-whale/` 或插件子路径前缀）。`file` 由宿主按 `<id>/<entry>` 生成；运行时校验 `^[A-Za-z0-9][A-Za-z0-9._/-]*\.js$`，且拒绝 `..`、反斜杠。旧写法兼容：运行时仍会剥掉 `./`、`asset/mods/`、`mods/` 前缀（用于旧清单/测试覆盖），正常文件夹化清单不需要写这些前缀。
- 旧的扁平清单 `assets/mods/index.js` 与 `assets/mods/sample-pulse.js` 已**删除**，不再由宿主或运行时加载。

## 2. 文件夹与 `mod.json`

### 2.1 目录约定

- 每个 MOD 占用 `assets/mods/<id>/` 一个文件夹；`assets/mods/` 第一层下只认文件夹（文件与 `README.txt` 被忽略），**不递归**。
- 文件夹名即 MOD 的 `id`，需满足 `/^[A-Za-z0-9][A-Za-z0-9._-]*$/`；不满足的文件夹被宿主跳过。
- 文件夹内至少需要 `mod.json`；入口脚本默认 `index.js`（可由 `mod.json` 的 `entry` 指定，相对文件夹的 `.js` 路径，允许子目录如 `sub/app.js`，不含 `..`、`\`、空段、`.` 段）。
- `mod.json` 必须是合法 JSON 对象（不是数组）；缺失、非法 JSON、非对象、`entry` 非法、文件夹名非法时宿主跳过该文件夹（不报错、不影响其他 MOD）。
- 可选文件：图标（如 `icon.svg`，由 `mod.json` 的 `image` 相对路径引用）、其他脚本/样式；子目录可放脚本。
- 宿主不监听文件系统：新增/删除文件夹或修改 `mod.json` 后，需要再次请求 `mods.json`（外壳「刷新 MOD 列表」按钮或硬刷新页面）才会生效；新增/修改的**脚本内容**需要硬刷新页面（`refresh()` 不重新下载/执行已加载脚本，见 §4、§8、§15）。

### 2.2 `mod.json` 字段

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `id` | string | 否 | 建议与文件夹名一致；**宿主以文件夹名为准**（`mod.json` 的 `id` 会被文件夹名覆盖，最终 `meta.id` 为文件夹名）。 |
| `name` | string | 否 | 显示名，缺省为文件夹名（id）。 |
| `description` | string | 否 | 说明，缺省空串；卡片只显示第一行，可写多行。 |
| `version` | string | 否 | 版本字符串，缺省空串。 |
| `author` | string | 否 | 作者，缺省空串。 |
| `defaultEnabled` | boolean | 否 | 默认是否启用；缺省 `false`（默认全关）。仅当 `size.json` 中没有该 id 的显式记录时生效。 |
| `order` | number | 否 | 列表排序，数字小在前；缺省 `100`；相同 order 按 id 字典序（宿主 `mods.json`）；`__DSHWhaleModsManifest` 覆盖时保持数组顺序。 |
| `capabilities` | string[] | 否 | 需要的能力，见 §9；缺省 `[]`（无特殊能力要求）。任一能力不受支持 → 该 MOD 不可用。 |
| `platforms` | string[] | 否 | 允许的平台：`'web'`、`'desktop'`；缺省 `['web','desktop']`。 |
| `hasCustomUi` | boolean | 否 | 可选**提示**：该 MOD 实现自定义 `renderSettings`，设置页在 MOD 脚本尚未加载时也可据此决定是否尝试 `mountSettings`。运行时最终以 `hasCustomUi = 清单提示 === true \|\| typeof def.renderSettings === 'function'` 为准（`def` 注册后更新）。 |
| `image` | string | 否 | 可选头像（MOD 管理弹窗等外壳使用）。三种写法：① `data:image/(png\|jpeg\|jpg\|gif\|webp\|svg+xml)` DataURL（推荐 base64；payload 不含空白/引号/尖括号/反斜杠）；② `http(s)://` 绝对 URL；③ **相对本 MOD 文件夹**的图片路径（如 `icon.svg`、`img/icon.png`；不含 `..`、`\`、前导 `/`、`:`、空白；扩展名限 `.png/.jpg/.jpeg/.gif/.webp/.svg`）。**宿主在 `mods.json` 中**：①、② 原样保留（不校验长度/细节）；③ 合法则改写为 `<id>/<image>`；非法/缺失则删除该字段。**运行时**再校验：trim 后最长 512 字符、协议/相对路径/扩展名合法；非法/超长置 `''` 并 warn（`清单「<id>」image 非法或超过 512 字符，已忽略`）；`image` 始终出现在 `list()`/`get()` 的 Entry 中（缺省 `''`）。运行时只做校验与透传，不加载图片：`data:` 直接使用、相对路径（形如 `<id>/icon.svg`）由外壳拼 `asset/mods/`、`http(s)` 直接使用；无图/加载失败时外壳回退为名称首字。详见 §10。 |
| `settingsSchema` | object | 否 | 设置项 schema，见 §6.3；缺省 `{}`。 |
| `settingsDefaults` | object | 否 | 设置默认值覆盖/补充（优先于 schema 项的 `default`）；缺省 `{}`。 |
| `entry` | string | 否 | 入口脚本相对文件夹的路径，缺省 `index.js`；规则 `^[A-Za-z0-9][A-Za-z0-9._/-]*\.js$`，不允许 `..`、`.`、空段、反斜杠。宿主删掉该字段，只把 `<id>/<entry>` 作为 `file` 放入清单。 |

> 其他未知字段：宿主 `mods.json` 原样保留；运行时 `normalizeManifest` 只采纳上表字段，其余保留在 `entry.meta` 中。

### 2.3 宿主扫描与校验规则（`GET /dsh-whale/mods.json`，`lib/index.js`）

- 路由：`/dsh-whale/mods.json`，**仅 GET**；其他方法 → `405 {ok:false, error:'method not allowed'}`；内部异常 → `500 {ok:false, error:'<message>'}`（截断 200 字符）。
- 扫描目录：`<仓库根>/assets/mods`（`PACKAGE_ROOT`）。`readdirSync` 失败视为空列表（200 `{ok:true, mods:[]}`）。
- 逐项（仅 `isDirectory()`，先按文件夹名 `localeCompare` 升序）：
  1. 文件夹名匹配 id 正则，否则跳过；
  2. 读 `<dir>/mod.json`（必须是文件、合法 JSON 对象非数组），否则跳过；
  3. `entry`：字符串则用之，否则 `index.js`；匹配入口正则且无 `\`、无 `..`/`.`/空段，否则跳过；
  4. 生成条目：复制 `mod.json` 全部字段；`id = 文件夹名`；`file = '<id>/<entry>'`；删除 `entry`；
  5. 解析 `image`（仅当为非空字符串）：`data:image/` 或 `http(s)://` 开头 → 原样保留；否则若为安全的相对路径（正则 `^[A-Za-z0-9][A-Za-z0-9._/-]*$`，不含 `\`、`..`，各段非空且非 `.`/`..`）→ `image = '<id>/<image>'`；否则删除 `image` 字段（非字符串值不做处理、原样保留，由运行时 `sanitizeModImage` 置 `''`）。
- 排序：`order` 为有限数字用其值，否则按 100；升序；相同按 `id` 的 `localeCompare` 升序。
- 响应：`200 {ok:true, mods:[{ id, name?, description?, version?, author?, order?, defaultEnabled?, capabilities?, platforms?, hasCustomUi?, image?, settingsSchema?, settingsDefaults?, file, ...未知字段 }]}`。缺省字段不会被宿主补全（由运行时 `normalizeManifest` 补默认值），因此 `mods` 条目可能缺 `name`/`order`/`platforms` 等。

### 2.4 运行时清单归一化（`normalizeManifest`）

- 非数组 → 空清单；逐项必须是对象（否则 warn `清单第 N 项不是对象，已忽略` 并跳过）；`id` trim 后须匹配 `MOD_ID_RE`（否则 warn `清单第 N 项 id 非法，已忽略：...`）；重复 id 保留第一个、后一项 warn `清单存在重复 id「x」，已忽略后一项`。
- `file` trim，剥 `./`、`asset/mods/`、`mods/` 前缀；`capabilities`/`platforms` 去重（仅字符串）；`platforms` 为空时回退 `['web','desktop']`；`order` 非有限数字回退 `100`；`image` 经 `sanitizeModImage`（≤512；`data:image` 协议/`http(s)`/相对路径+图片扩展名校验；非法且原值非空时 warn `清单「<id>」image 非法或超过 512 字符，已忽略`）；`name` 缺省 id；`description`/`version`/`author` 缺省 `''`；`defaultEnabled`/`hasCustomUi` 仅严格 `true` 生效；`settingsSchema`/`settingsDefaults` 仅纯对象，深拷贝。
- 条目结构：`{id, file, fileValid, image, name, description, version, author, order, defaultEnabled, capabilities, platforms, settingsSchema, settingsDefaults, hasCustomUi, meta, index}`；`meta` = 原对象拷贝 + 归一化字段；`list()`/`get()` 暴露的 Entry 字段见 §4。
- 列表顺序：`buildEntries()` 按 `order` 升序、相同 order 保持清单下标顺序；宿主 `mods.json` 已按 `order` + id 排序，运行时通常保持之。**注意**：用 `__DSHWhaleModsManifest` 覆盖时，相同 order 的顺序为数组顺序。
- 清单获取失败：`init()` 记录 warn `MOD 清单加载失败，list 将为空：...`，以空清单继续（不抛错；`manifestLoaded` 保持 `false`，再次 `init()` 会重试）；`refresh()` 则记录 warn `刷新 MOD 清单失败：...` 并 reject（旧条目保持不变，见 §4、§8）。`__DSHWhaleModsManifest` 覆盖时 `ensureManifest` 直接归一化该数组，不请求路由。

## 3. MOD 脚本：`runtime.define(id, def)`

MOD 脚本在 `runtime.init()` 按需注入（经典 `<script>`，执行完即移除；同一运行时内同一 URL 只成功加载一次，失败按策略重试）。脚本内：

```js
(function (root) {
  root.__DSHWhaleMods.define('sample-pulse', {
    setup: function (ctx) { /* 初始化，返回清理函数或 { dispose() } 均可 */ },
    renderSettings: function (container, ctx) { /* 可选：自定义设置 UI；返回清理函数 */ }
  });
})(window);
```

- `define(id, def)`：
  - `id` 必须符合 id 正则，且**必须存在于当前清单**（清单已加载时；不在清单中的 `define` 被忽略并 `log.error('define「<id>」：清单中不存在该 MOD，已忽略')`）。`def.setup` 必须为函数。
  - 允许在清单加载前调用（例如测试直接 `define`）；清单加载后按 id 关联。
  - 重复 `define` 同一 id 会覆盖该条目的 `def`（若该 MOD 已激活，不会自动重启；需要重载由 `setEnabled(false)`→`setEnabled(true)` 或重新 `init()` 触发）。
  - 返回 `true` 表示已接受，否则 `false`。
- `def.setup(ctx)`：
  - 在 MOD 被启用且脚本加载后调用（`init()` 时对已启用条目调用，或 `setEnabled(id, true)` 时调用）。
  - 可同步或返回 Promise；可返回清理函数或 `{ dispose() }` 对象，运行时在其后自动执行。
  - `ctx` 只在该次激活（session）内有效；禁用后运行时执行全部登记清理（`onDispose`、定时器、事件监听、audio、UI 实例），`ctx` 内调用会抛错或安全 no-op。
  - 抛错或返回 rejected Promise：`status = 'error'`、`lastError` 记录错误消息、`log.error('MOD 初始化失败，已自动禁用：...')`、内存中自动置 `enabled=false` 并尽力持久化 `false`、派发 `dshw:mods-changed`（`type:'status', status:'error'`）；异常不向外传播。
- `def.renderSettings(container, ctx)`（可选）：
  - 设置页调用 `runtime.mountSettings(id, container)` 时执行；`container` 是设置页提供的 DOM 元素（`appendChild` 可用）；`ctx` 是与活跃 session 同形状的上下文（即使 MOD 未启用也可用于读写设置、订阅设置、注册清理；`ctx.widget` 无 kernel 时安全 no-op）。
  - 可直接操作 DOM；也可以使用 `ctx.ui.schemaForm(container)` 生成自动表单；返回值可为清理函数或 `{ dispose() }`。
  - 运行时会在 `mountSettings` 返回的 `dispose` 中自动执行 `renderSettings` 的清理、释放 `onDispose`/监听/定时器、移除 `container` 中挂载后新增的直接子节点（以调用 `mountSettings` 时的子节点为基线），并解除 `uiSession`。
  - 若 MOD 未实现 `renderSettings` 但 `settingsSchema` 非空，`mountSettings` **自动回退**到 `schemaForm` 表单（见 §6.4），设置页无需自行判断。

## 4. 运行时 API（`window.__DSHWhaleMods`）

工厂与 `deps`：

```js
var runtime = window.__DSHWhaleModsFactory({
  base: '/dsh-whale/',          // 必需：静态资源前缀
  api: function (path, opts) {}, // 必需：bridge.api；path 为去掉 'dsh-whale/' 前缀的相对路径（如 'size.json'、'mods.json'）
  eventBus: window.__dshWhaleEventBus, // 建议：客户端事件总线 { on(name,fn)->off, emit(name,data) }
  platform: 'web' | 'desktop',  // 可选；缺省按 location.protocol（dsh-app* → desktop，否则 web）
  storage: null,                // 可选；覆盖 localStorage（不可用自动降级内存）
  loadScript: null,             // 可选；测试注入用 (url)=>Promise
  scriptTimeoutMs: 8000         // 可选；脚本加载超时
});
```

工厂返回（也是 `window.__DSHWhaleMods` 的最终值；客户端负责在加载后设置并调用 `init()`，若 `window.__DSHWhaleMods` 尚不存在则工厂自动先赋上）：

| 成员 | 签名 | 说明 |
| --- | --- | --- |
| `version` | `string` | 运行时版本（`'0.5.1'`）。 |
| `init()` | `() => Promise<Entry[]>` | 幂等初始化：拉取清单（`GET mods.json`，或 `window.__DSHWhaleModsManifest` 覆盖）→ 读取 `size.json` 的 `mods` → 构建条目 → 启动已启用且可用的 MOD → 派发 `init` 通知 → 返回 `list()`。并发调用复用同一 Promise。清单加载失败不抛错（空列表 + warn `MOD 清单加载失败，list 将为空：...`；`manifestLoaded` 保持 `false`，再次 `init()` 会重试清单）。`dispose()` 后再次 `init()` 会重建（新运行时对象内部状态重置）。 |
| `refresh()` | `() => Promise<Entry[]>` | 重新拉取清单并重建条目（**新增**，见 §8）。流程：等持久化队列空闲 → 拉取 `mods.json`（失败：warn `刷新 MOD 清单失败：...` 并 reject，旧条目/旧状态保留）→ 重读 `size.json` → 停止全部条目（`status:'disabled'`）→ 丢弃新清单中已不存在的 `defs` 注册 → 归一化新清单 → 重建条目 → 启动「启用且可用」的条目 → 派发 `refresh` 通知 → 返回 `list()`。并发/防重入（复用同一 Promise）；已 `dispose()` 时直接返回 `list()`。**已加载脚本不重新下载/执行**（脚本内容改动需硬刷新页面）；新增 MOD 的脚本在启用/挂载时按需加载。`refresh` 通知在成功与失败时都会派发（`finally` 中，若本次刷新未被后续操作作废；失败时 `snapshot` 为旧列表）。 |
| `list()` | `() => Entry[]` | 当前条目快照（按 `order` 排序；未 `init` 或已 `dispose` 返回 `[]`）。 |
| `get(id)` | `(id) => Entry \| null` | 单条快照；未知/未初始化返回 `null`。 |
| `isEnabled(id)` | `(id) => boolean` | 期望启用态（`defaultEnabled` 或持久化值；不包含 `available`/`status` 判断）。未知 id 返回 `false`。 |
| `setEnabled(id, bool)` | `(id, boolean) => Promise<Result>` | 设置开关；幂等、立即生效并持久化。返回 `{ok, id, enabled, active, status, changed?, error?, rolledBack?, autoDisabled?}`。 |
| `emit(event, payload)` | `(string, any) => boolean` | 通过事件总线向所有订阅者（含 MOD 的 `ctx.on`）派发事件；空事件名返回 `false`。 |
| `subscribe(fn)` | `(fn) => off` | 订阅运行时通知；`fn(snapshot, data)`，`data.type ∈ init/enabled/status/settings/rollback/refresh/dispose`；返回退订函数。`settings` 通知：`updateSetting` 为 `{type:'settings', id, key, value}`，`clearSettings` 为 `{type:'settings', id, cleared:true, keys, settings}`（`settings` 为全量新值）；`refresh` 通知为 `{type:'refresh', snapshot}`（成功与失败均派发）。处理器异常被捕获，不影响其他订阅者。 |
| `mountSettings(id, container)` | `(id, Element) => cleanup \| null` | 挂载设置 UI（自定义 `renderSettings`，否则按 `settingsSchema` 自动表单）；返回 `dispose()` 清理函数（幂等）；未知 id、容器非法或已 `dispose` 返回 `null`。会按需懒加载该 MOD 脚本。无 `renderSettings` 且 `settingsSchema` 为空时不变更 DOM，但仍返回可安全调用的 cleanup（外壳据加载圈超时逻辑显示「无配置项」提示，见 §10）。 |
| `updateSetting(id, key, value)` | `(id, key, value) => Promise<Result>` | 校验并更新设置项（持久化 + 通知 + 回滚）；返回 `{ok, id, key, value, changed?, error?, rolledBack?}`。 |
| `clearSettings(id)` | `(id) => Promise<Result>` | 清空该 MOD 的全部持久化设置覆盖，恢复默认值（`enabled` 不变、不重启 MOD、不改变 `status`/`active`）；成功后通知订阅者并持久化，返回 `{ok, id, changed, cleared:true, keys, settings}`；未知 id 安全返回 `{ok:false, error:'未知 MOD：<id>'}`（不抛错、不写盘）；已无覆盖时 `{ok:true, changed:false, cleared:true, keys:[], ...}`（不写盘、不通知）；持久化失败回滚并返回 `{ok:false, ..., rolledBack:true, error}`。**「禁用 MOD」（外壳文案；早期称「删除」）= `setEnabled(id, false)` + `clearSettings(id)`**（见 §7、§10）。 |
| `define(id, def)` | `(id, {setup, renderSettings?}) => boolean` | 供 MOD 脚本注册（见 §3）；通常只由 MOD 脚本调用。 |
| `dispose()` | `() => void` | 幂等销毁：清理所有 MOD、设置 UI、订阅者、条目；撤销 `window.__DSHWhaleMods`（若仍指向自身）；派发 `dispose` 通知。之后可重新 `init()`。 |

`Entry`（`list()` 元素）字段：

```ts
{
  id, file, image, name, description, version, author,
  order, defaultEnabled,
  enabled: boolean,       // 期望态（同 isEnabled）
  active: boolean,        // 当前是否已激活
  starting: boolean,      // 正在启动（脚本/ setup 进行中）
  available: boolean,     // 能力/平台/文件合法
  unavailableReason: string | null,   // 不可用时的中文原因（第一条）
  unavailableReasons: string[],       // 全部中文原因
  status: 'disabled' | 'starting' | 'active' | 'error' | 'unavailable',
  lastError: string | null,
  hasCustomUi: boolean,
  capabilities: string[],
  platforms: string[],
  capabilityDetails: [{ id, supported, reason? }],
  settingsSchema: object,
  settingsDefaults: object, // 计算后的默认值（schema default + settingsDefaults）
  settings: object,         // 当前生效值（默认值 + 覆盖值）
  meta: object              // 清单原始对象副本（含未知字段）
}
```

`file` 形如 `<id>/index.js`（宿主生成）。`image` 始终为字符串：来自清单 `image`（校验通过）或 `''`（缺省/非法/超长）；相对路径在宿主 `mods.json` 中已改写为 `<id>/<image>`，运行时原样保留。`hasCustomUi`、`image` 等清单派生字段在脚本懒加载后可能更新，建议重新 `get(id)`/`list()` 读取。

**开关结果** `setEnabled`：

- 未知 id → `{ok:false, error:'未知 MOD：<id>'}`（不抛错）。
- 不可用（能力/平台）→ `{ok:false, enabled, available:false, status:'unavailable', error:'中文原因'}`；不会持久化或下载脚本。
- 无变化 → `{ok:true, id, enabled, active, status, changed:false}`。
- 启用失败（脚本加载失败/重试后仍失败）→ `{ok:false, error, autoDisabled:true, ...}`，`status:'error'`、`lastError` 记录，内存 `enabled=false`；尽力持久化 `false`。
- `setup` 抛错 → 同上（`autoDisabled:true`），`error` 为异常消息。
- 持久化失败 → 回滚内存（`enabled`/`active` 恢复）并返回 `{ok:false, rolledBack:true, error}`，同时派发 `rollback` 通知。

**设置结果** `updateSetting`：

- 未知 id → `{ok:false, error:'未知 MOD：<id>'}`。
- 校验失败 → `{ok:false, id, key, value, error:'中文原因'}`（明细见 §6.3；不持久化、不通知）。
- 同值 → `{ok:true, id, key, value, changed:false}`。
- 成功 → `{ok:true, id, key, value, changed:true}`，更新 `entry.settings` 与覆盖表，异步/串行持久化到 `size.json`（`mods.settings[id][key]`），并向 MOD 的 `ctx.settings.subscribe` 订阅者、事件总线 `settings`、window `dshw:settings`、运行时 `subscribe` 观察者广播。
- 持久化失败 → 回滚内存值并返回 `{ok:false, id, key, value(旧值), rolledBack:true, error}`，派发 `rollback` 通知；MOD 的 `ctx.settings.set` Promise 同样得到该结果对象（不 reject）。

**清空结果** `clearSettings`：

- 未知 id → `{ok:false, id, error:'未知 MOD：<id>'}`（不抛错；未 `init`/已 `dispose` 同样按未知 id 处理）。
- 无覆盖（`entry.overrides` 为空）→ `{ok:true, id, changed:false, cleared:true, keys:[], settings:<当前全量>}`；不写盘、不通知。
- 成功 → `{ok:true, id, changed:true, cleared:true, keys:[<被清空的 key>], settings:<恢复默认后的全量>}`；`entry.overrides = {}`、`entry.settings = 默认值全量`；写入 `size.json` 时把 `mods.settings[id]` 置为 `null` 墓碑（见 §7），清空该 id 的覆盖；通知形状为**聚合**一次：`ctx.settings.subscribe` 收到 `(全量新值, {id, key:null, value:<全量>, source:'clear'})`；window `dshw:settings` 与事件总线 `settings` 的 detail 为 `{scope:'mods', id, key:null, value:<全量>, source:'clear'}`；运行时 `subscribe` 收到 `{type:'settings', id, cleared:true, keys, settings}`；同时触发 `dshw:mods-changed`/`mods-changed`（`type:'settings'`）。
- 持久化失败 → 恢复原覆盖与 `entry.settings`，重新通知（`source:'rollback'`，`key:null` + 全量原值；运行时 `subscribe` 收到 `{type:'settings', id, cleared:false, rolledBack:true, key:null, value:<全量>, settings:<全量>}` 与 `rollback` 通知），返回 `{ok:false, id, changed:true, cleared:true, keys, rolledBack:true, error}`。
- 幂等/并发：连续调用按串行持久化队列合并；清空后再次调用返回 `changed:false`。清空不影响启用态，也不重启已激活 MOD——MOD 若缓存了初始设置值，需订阅 `ctx.settings.subscribe` 或每次读取 `ctx.settings.get(key)`；`sample-pulse` 每次按压实时读取，无需额外处理。

**刷新** `refresh`：

- 成功：返回新 `list()`；`subscribe` 订阅者收到 `(snapshot, {type:'refresh', snapshot})`；window/事件总线收到 `dshw:mods-changed`/`mods-changed`（`type:'refresh'`）。
- 清单拉取失败（网络/超时/格式非法）或并发中的持久化/重读失败：`Promise` reject（英文/中文 `Error`，消息如 `刷新 MOD 清单失败：...`、`refresh 失败：...`）；旧条目与旧状态保持不变（失败发生在停止条目前，或启动/重读失败不破坏旧状态；已停止条目会在后续成功刷新/启用时重建）；`refresh` 通知仍会派发（`type:'refresh'`，`snapshot` 为当前列表）。
- 防重入：刷新进行中再次调用返回同一个 Promise。
- 脚本缓存：已加载脚本不会重新下载/执行；新清单中消失的 MOD 的 `defs` 注册被删除（其脚本已产生的全局副作用不会回滚）；重新出现的 MOD 若脚本此前加载过则直接复用 `defs`。
- 重新启用/启动：新清单中「启用且可用」的条目都会重启（重新 `setup`）；若此前已启用并被刷新停止，则按持久化/内存启用态恢复。
- 新增/删除/修改 `mod.json` 后：刷新即可见（宿主实时扫描）；新增/修改脚本文件本身仍需硬刷新页面。

## 5. 事件表

运行时通过 `deps.eventBus`（缺省 `window.__dshWhaleEventBus`，再缺省为内置 bus）订阅/派发。`ctx.on(event, handler)` 用 `eventBus.on(event, wrapped)` 登记；`runtime.emit(event, payload)` 走 `eventBus.emit`。`handler` 在独立 try/catch 中调用（含 Promise rejection），异常只记录 `log.error('事件「<event>」处理器异常：...')`，不影响其他处理器/内核。

| 事件 | 来源 | payload（以实际派发方为准） | 说明 |
| --- | --- | --- | --- |
| `press` | 内核（事件桥） | 按压信息（如 `{pressed:true, ...}`） | 按压开始（按压动画/交互触发）。 |
| `release` | 内核 | 释放信息 | 按压结束。 |
| `turnEnd` | 内核 | `{turn, amount, tokens, ts}` | 每轮用量结算结束。 |
| `cost` | 内核 | 消耗相关 | 每轮消耗展示/记账事件。 |
| `balance` | 内核 | `{balance, today, ...}` 或当前状态 | 余额刷新后。 |
| `theme` | 内核（可选） | 主题信息 | 主题变化。 |
| `settings` | 内核 / 运行时 | `{scope}` 或 `{id, key, value, source}` | 配置变更；运行时 `updateSetting` 以 `{id, key, value, source}`（`source:'ctx'|'runtime'|'rollback'`）派发；`clearSettings` 以聚合形状 `{id, key:null, value:<全量设置>, source:'clear'}` 派发一次；清空回滚为 `{id, key:null, value:<全量原值>, source:'rollback'}`。 |
| `bubble` | 内核 | `{kind}` | 气泡展示。 |
| `typing` | 预留（外部输入源接入后） | 输入事件 | 打字 MOD 预留；本版无输入事件源。 |
| `beat` | 预留（外部律动/音频源接入后） | 节拍信息 | 内置律动使用桌面组件内部的节拍回调。 |
| `mods-changed` | 运行时（运行时自身） | `{type, ...}` | 开关/状态/设置/清空/回滚/初始化/**刷新**/销毁时派发（`type ∈ init/enabled/status/settings/rollback/refresh/dispose`）；同时以 window `CustomEvent('dshw:mods-changed')` 广播（detail 为 `data`，含 `snapshot` 的 `list()` 结果：`subscribe` 通知的 `data` 带 `snapshot` 字段）。`refresh` 通知在刷新结束（成功或失败，若未被后续操作作废）时派发。 |
| `settings`（window 事件） | 运行时 | `dshw:settings`，detail `{scope:'mods', id, key, value, source}` | 设置变更的 DOM 事件镜像（与事件总线 `settings` 并行）；`updateSetting` 为单 key，`clearSettings` 为 `key:null` + 全量 `value`（`source:'clear'`），回滚为 `source:'rollback'`。`ctx.ui.schemaForm` 已自动监听并按需同步（清空时按全量重绘）。 |

> `ctx.on` 不限制事件名；以上为公开契约事件。MOD 也可通过 `runtime.emit` 自定义事件（仅影响通过 `ctx.on`/`subscribe` 订阅的消费者）——但**不要**依赖内核私有事件名。

## 6. `ctx` 能力（`setup(ctx)` / `renderSettings(container, ctx)`）

### 6.1 `ctx` 总览

| 成员 | 说明 |
| --- | --- |
| `ctx.id` | 当前 MOD id。 |
| `ctx.meta` | 清单元数据副本（含 `name/version/author/...` 与未知字段）。 |
| `ctx.platform` | `'desktop'` 或 `'web'`。 |
| `ctx.widget` | 受控 widget 代理，见 §6.2。 |
| `ctx.on(event, handler)` | 订阅事件（见 §5），自动登记清理；返回退订函数。 |
| `ctx.host.request(path, {method?, body?})` | 仅允许 `/dsh-whale/` 下的相对路径（有无前导 `/` 均可），经 `deps.api` 调用；返回 Promise（拒绝时 reason 为中文 Error）。 |
| `ctx.settings` | 设置读写，见 §6.3。 |
| `ctx.ui` | 设置/覆盖层 UI 辅助，见 §6.4。 |
| `ctx.audio` | 受控 AudioContext 工厂，见 §6.5。 |
| `ctx.storage` | 命名空间存储，见 §6.6。 |
| `ctx.log` | `{debug, info, warn, error}`，自动加前缀 `[dsh-whale:mods] [<id>]`。 |
| `ctx.onDispose(fn)` | 登记清理回调（逆序执行），返回 remove 函数；若 session 已销毁则立即执行 `fn`。 |
| `ctx.setTimeout / clearTimeout` | 自动登记，禁用/销毁时自动清理。 |
| `ctx.setInterval / clearInterval` | 同上。 |
| `ctx.requestAnimationFrame / cancelAnimationFrame` | 同上。 |
| `ctx.listen(target, type, handler, options?)` | 给任意 `addEventListener` 目标注册监听并自动移除；返回 remove。 |
| `ctx.onWindow(type, handler, options?)` / `ctx.onDocument(type, handler, options?)` | `ctx.listen(window/…document, …)` 的快捷方式。 |

> 清理为逆序执行；清理回调异常被捕获并记录 `清理回调异常：...`。禁用或 `dispose` 时：定时器/interval/rAF 取消 → 全部 audio 关闭 → 清理回调倒序执行 → session 标记销毁（`ctx` 失效）。

### 6.2 `ctx.widget`

转发到 `window.__dshWhaleKernel.widget`（无 `widget` 对象时回退到 `window.__dshWhaleKernel` 同名方法）；**无 kernel 时安全 no-op**，不抛错：

| 方法 | 返回 | 无 kernel 时 |
| --- | --- | --- |
| `triggerPress(opts?)` | 支持 `light` 轻按、`silent` 静音和 `source` 来源。成功 `true`（内核方法返回 `undefined` 视为成功） | `false` |
| `triggerRelease(opts?)` | 可传与按下相同的 `source`，避免释放其他来源的按压 | `false` |
| `playSound(opts)` | `sel` 选择片段或组，`vol` 为 0–2。`warmOnly` 仅预热，`polyphonic` 使用四路轮播和混音峰值保护，`preview` 用于试听 | `false` |
| `triggerBeat(opts?)` | 同上；外部节拍/律动触发的轻量脉冲/缩放 | `false` |
| `triggerTyping(opts?)` | 同上；`{angle, side}` 映射到按压/倾斜（打字 MOD 预留） | `false` |
| `setText(text)` | 同上；安全更新泡泡文本，不写核心变量，仅当前显示文本模块时生效 | `false` |
| `getState()` | 只读快照（如 `{mounted, scale, opacity, balance, bubbleShown, position, theme}`）；无 kernel 返回 `null` | `null` |
| `getRoot()` | root 元素只读引用（受控挂载点）；无 kernel 返回 `null` | `null` |

调用异常被捕获，`log.warn('widget.<method> 调用失败：...')` 并返回 `false`/`null`。

无 kernel 或 kernel 尚未暴露 `widget` 时，**每个运行时首次**调用 `ctx.widget.*` 会 `log.warn('kernel.widget 未就绪（<method> 请求已安全忽略；后续同类告警不再重复）')` 一次，之后静默返回安全默认值（`false`/`null`），不抛错。内核 `widget` 就绪后直接可用（每次调用实时读取 `window.__dshWhaleKernel`，不缓存缺失结果）。

### 6.3 `ctx.settings` 与 schema

| 成员 | 说明 |
| --- | --- |
| `get(key?)` | 无参返回全部设置（副本）；有参返回单个值（未知 key → `undefined`）。 |
| `set(key, value)` | 经 `updateSetting` 应用（来源 `source:'ctx'`）；返回 `Promise<Result>`（校验失败/回滚为 `ok:false`，不 reject）。 |
| `all()` | 同 `get()`（全部副本）。 |
| `subscribe(fn)` | `fn(settings, meta)`，`meta = {id, key, value, source}`，`source ∈ 'ctx'|'runtime'|'rollback'|'clear'`；**注册时不立即回调**（初值请先 `ctx.settings.get()`/`all()`）；返回退订函数（自动登记清理）。`updateSetting` 回调 `meta = {id, key, value, source}`；`clearSettings` 回调一次 `meta = {id, key:null, value:<全量新值>, source:'clear'}`；清空回滚回调 `meta = {id, key:null, value:<全量原值>, source:'rollback'}`。 |

设置值解析顺序：`settingsSchema[key].default` ← `settingsDefaults[key]` ← 持久化覆盖值（`size.json` 的 `mods.settings[id][key]`，读取时逐项校验，无效则丢弃并 warn）。**持久化只写覆盖值**（用户/运行时显式设置过的项），默认值不落盘，因此修改 schema 默认值对未覆盖的用户生效。

清空（`clearSettings`）会丢弃该 MOD 的全部覆盖值并重新按上述顺序解析（回到 schema/`settingsDefaults` 默认值）；`entry.overrides` 变成 `{}`，`entry.settings` 变成默认值全量。清空**不**修改 `mods.enabled`，也**不**重启 MOD。

`settingsSchema` 项（支持的类型与校验，`updateSetting` / `ctx.settings.set` / 自动表单共用 `validateSettingValue`）：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `type` | `'number' \| 'range' \| 'boolean' \| 'string' \| 'text' \| 'textarea' \| 'select' \| 'enum'` | 缺省按值的类型推断（字符串按文本、布尔、数字）。`'range'` 与 `'number'` 校验/取值相同（数字 + `min`/`max` 夹取），区别只在自动表单控件（见 §6.4）；`number` 同时带数字 `min` 与 `max` 时自动表单也会渲染为滑块。 |
| `label` | string | 表单项标题；缺省 key。 |
| `description` | string | 表单项说明；缺省空。 |
| `default` | any | 默认值。 |
| `min` / `max` / `step` | number | `number`/`range` 类型：`min`/`max` 为**夹取**（越界自动夹到边界），`step` 用于自动表单 `input[step]`。 |
| `multiline` | boolean | 文字类（`string`/`text`/`textarea` 或未标类型）自动表单：`true` 时渲染多行 `<textarea>`；`type:'textarea'` 亦为多行。 |
| `options` / `values` / `enum` | `(string\|{value,label})[]` | `select`/`enum` 的允许值集合；也兼容 `schema.enum`。 |

校验规则（`validateSettingValue`，失败返回 `ok:false`，不抛错）：

- `number`/`range`：接受有限数字或可转数字的非空字符串；NaN/Infinity/非数字 → `需要数字`；随后夹取到 `[min, max]`（若提供；夹取不报错）。
- `boolean`：接受 `boolean`、`'true'/'false'/'1'/'0'`、`1/0`；其余 → `需要布尔值`。
- `select`/`enum`（或带 `options`/`values`/`enum` 且不是 `string`/`text`/`textarea`）：值必须命中允许集合（数字/字符串做等价比较）；否则 → `不在可选值中：<允许值>`（允许值以 ` / ` 连接）。
- `string`/`text`/`textarea`/缺省：接受字符串；数字/布尔转成字符串；对象/数组/函数等 → `需要字符串`。
- 无 schema 定义的 key：允许任意值（不校验，直接保存）——但自动表单不会渲染它。

> 校验错误文案由运行时 `validateSettingValue` 直接返回（如 `需要数字`、`需要布尔值`、`不在可选值中：a / b`、`需要字符串`）；`updateSetting` 结果的 `error` 即这些文案（不再包含 key 前缀）。

### 6.4 `ctx.ui`

| 成员 | 说明 |
| --- | --- |
| `renderSettings(container)` | 调用当前 MOD 的 `renderSettings(container, ctx)`（若存在）；返回其清理函数或 `{dispose}` 归一化后的函数；自动登记到 session。`mountSettings` 内部使用；自定义 UI 也可在 `setup` 中自行调用。 |
| `schemaForm(container, opts?)` | 按 `settingsSchema` 自动生成表单并返回清理函数（无 schema 返回 `null`）。表单根 `.dshw-mod-schema-form[data-dshw-mod-form="<id>"]`，每行 `.dshw-mod-schema-row[data-dshw-setting="<key>"]`，控件带 `data-dshw-setting-input`。**控件映射**：`boolean` → checkbox（`change`）；`number`/`range` → 单个输入：`type === 'range'` 或 `number` 同时带数字 `min` 与 `max` → `<input type="range">` 滑块（`input` 事件实时保存，拖动即写），否则 `<input type="number">`（`change` 保存）；`select`/`enum`/带 `options`/`values`/`enum` 数组 → `<select>`（选项支持字符串或 `{value,label}`）；`textarea` 或 `multiline:true` → `<textarea>`；其余（`string`/`text`/缺省）→ `<input type="text">` 单行输入。修改即写 `ctx.settings.set`；订阅 `settings` 事件（含 window `dshw:settings`）做双向同步（跳过当前聚焦控件）；清空/回滚时按全量重绘；`opts` 当前为空对象（保留扩展位）。 |
| `mountOverlay(element, opts?)` | 把元素追加到覆盖层容器。候选顺序：`window.__dshWhaleOverlay.getContainer()`（或函数/元素/`getRoot()`）→ `window.__dshWhaleKernel.widget.getRoot().parentElement`（或 `getRoot()`）。**零尺寸且 `position:static` 的容器（客户端 overlay 宿主 div 即如此）会被跳过**，优先选可见容器（如 kernel root 的父节点）；若均无可用布局信息（测试/非浏览器）则用第一个候选。追加后设置 `data-dshw-mod`、`data-dshw-mod-layer`（`opts.layer`，默认 `'overlay'`）；若元素的计算 `position` 为 `static`（或无法取得计算样式且未设内联 position），运行时会把它内联设为 `position:fixed`，保证在 0×0 宿主里可见。返回 dispose（移除元素）；找不到容器时 `log.warn('mountOverlay 不可用：未找到挂载容器（__dshWhaleOverlay.getContainer() 与 kernel getRoot().parentElement 均不可用）')` 并返回 `null`。**仅 overlay 容器内，不能创建独立窗口**；建议 MOD 自设 `position:fixed` 与足够大的 `z-index`（挂件根为 9999，菜单 10000+，建议 ≥10001）。 |

### 6.5 `ctx.audio`（受控 AudioContext 工厂）

| 成员 | 说明 |
| --- | --- |
| `isAvailable()` | 当前环境是否有 `AudioContext`/`webkitAudioContext`。 |
| `create()` | 新建 AudioContext 并登记到 session（禁用时自动 `close()`）；不可用时 `warn` 并返回 `null`。 |
| `get()` | 复用 session 内未关闭的实例，否则新建；失败返回 `null`。 |
| `close(ac?)` | 关闭指定实例；无参关闭当前 session 全部。 |
| `closeAll()` | 关闭当前 session 全部 AudioContext。 |

MOD 禁止自行 `new AudioContext()` 而不经 `ctx.audio`（否则运行时无法清理）；同理，其他全局资源请用 `ctx.onDispose`/`ctx.listen` 登记。

### 6.6 `ctx.storage`（命名空间存储）

键前缀 `dsh-whale:mods:<id>:`（彼此隔离）；值以 JSON 存储，读取自动 `JSON.parse`（解析失败回退原始字符串），缺失返回 `fallback`。

| 成员 | 说明 |
| --- | --- |
| `get(key, fallback?)` | 读取；不存在/异常返回 `fallback`。 |
| `set(key, value)` | 写入（JSON 序列化），返回 `value`（存储失败返回 `false` 并 warn）。 |
| `remove(key)` | 删除。 |
| `clear()` | 清除本 MOD 命名空间全部键。 |
| `keys()` | 列出本 MOD 命名空间下的键（去掉前缀）。 |

后端优先 `deps.storage`，否则 `window.localStorage`（启动时写读探针校验）；不可用（隐私模式/配额/拒绝访问）时降级为内存 Map 并记录日志（`localStorage 不可用，MOD 存储使用内存降级` 或 warn）；降级后的数据不跨刷新保留。

## 7. 持久化 schema：`size.json` 的 `mods` 字段

```json
{
  "scale": 1,
  "opacity": 1,
  "mods": {
    "enabled": { "sample-pulse": true },
    "settings": {
      "sample-pulse": { "intensity": 0.4 },
      "cleared-mod": null
    }
  }
}
```

- `size.json` 其余字段由宿主/内核维护；MOD 运行时**只读写 `mods`**。
- `mods.settings[id]` 对每个 MOD 是**覆盖值对象**（仅显式设置过的 key；无覆盖时通常不出现）；`null` 是清空标记（墓碑）——`clearSettings` 后写入 `"<id>": null`，读取时忽略非对象值并按默认值解析；之后 `updateSetting` 会以新对象覆盖该 `null`。
- 读取：`GET /dsh-whale/size.json`（经 `deps.api('size.json')`）。`extractSize` 兼容扁平响应、`{ok:true, ...}`（去掉 `ok`）、`{size:{...}}`、`{data:{...}}` 包裹。读取失败：`loadPersisted` 记录 warn 并以空状态继续（默认全关；不阻塞 init）。
- 写入：**串行队列**（多次快速开关/改设置合并成一批：先快照当前内存状态，再写最新状态）；每次写入流程为：`GET size.json`（获取当前完整 size，尽量保留未知字段/其他设置）→ 将 `body.mods` 合并进 `size` 的 `mods`（保留 `mods` 中未知 id 与未知字段；已知 id 用当前状态覆盖；`enabled` 只写已知 id；`settings` 对已知 id：有覆盖写覆盖对象、无覆盖写 `null` 墓碑或省略）→ `PUT /dsh-whale/size.json` 提交完整 `size` 对象。
- 禁用仅更新启用状态。`clearSettings(id)` 独立恢复默认值，保留启用状态。宿主对 `mods` 采用**深合并**（`lib/config.mjs` 的 `deepMerge`），省略 key 不会删除旧值，因此清空必须写 `null` 墓碑；`null` 只含在 `settings[id]` 层级，`enabled` 永远写布尔值。
- **移除文件夹后的状态**：从 `assets/mods/` 删掉某 MOD 后，`size.json` 中该 id 的 `mods.enabled`/`mods.settings` 记录不会自动清除（运行时保留 `mods` 中未知 id；重新放回同名文件夹时沿用原开关与覆盖值，直到用户明确清空）。
- 失败回滚：PUT/GET 失败时，把这一批涉及的变更回滚到内存（开关：恢复 `enabled`/`active` 并重启/停止对应 session；设置：恢复原值并重新通知；清空：恢复原覆盖与全量设置并重新通知），派发 `rollback` 通知（`{type:'rollback', error, count}`），并记录 warn 日志 `持久化失败，回滚 N 项内存变更：...`；`setEnabled`/`updateSetting`/`clearSettings` 的结果带 `rolledBack:true` 与错误消息。
- 兼容已知限制：当前宿主若仍要求 `PUT size.json` 必须携带 `scale`，则 GET 成功时提交完整 size 可正常工作；只有当 `GET size.json` 失败、运行时退化为只提交 `{mods}` 时，旧宿主会 400（运行时按失败回滚）。新宿主（`lib/config.mjs` 归一化 + 部分 PUT 合并保留未知字段）下两种路径都可用；旧宿主若不支持 `null` 墓碑，清空可能只保留 `null` 或旧值（读取侧忽略非对象，不影响默认值展示，但重新启用后旧覆盖可能被读到——以宿主合并实现为准）。

## 8. 生命周期与异常隔离

1. **加载**：客户端加载 `whale-mods.js` → `window.__DSHWhaleModsFactory({base, api, eventBus, platform})` → 赋给 `window.__DSHWhaleMods` → `runtime.init()`。
2. **init**：加载清单（`GET /dsh-whale/mods.json` 或 `__DSHWhaleModsManifest` 覆盖；失败 warn `MOD 清单加载失败，list 将为空：...`，空清单继续不抛错）→ 读取持久化 → 构建条目（能力/平台/文件合法性判定；读取已存设置并校验）→ 对每个 `enabled && available` 条目启动：懒加载脚本（URL `base + 'asset/mods/' + file`；失败重试一次，超时默认 8000ms）→ `define` 注册 → 创建 session + `ctx` → `setup(ctx)`（支持 async）→ `status:'active'`；结束后 `notify('init')` 一次（期间中间状态通知被抑制；`subscribe` 订阅者收到最终快照与 `dshw:mods-changed`）。
3. **开关**：`setEnabled(id,true/false)` 立即改变期望态并排队持久化；启用时按上述启动流程（脚本已加载则直接 `setup`），禁用时销毁 session（见 §6.1 清理顺序）。
4. **刷新**：`refresh()` 重新拉取清单并重建条目（见 §4）；与 `init` 的差异：停止全部条目后按新清单重启「启用且可用」者、丢弃已从清单消失的 `defs`、不重新下载/执行已加载脚本；失败时保留旧条目/旧状态并 reject；结束时派发 `refresh` 通知（成功与失败均派发，若未被作废）。并发调用复用同一 Promise。
5. **设置**：`updateSetting` 校验→更新→通知（MOD 订阅者 / `dshw:settings` / 事件总线 `settings` / 运行时 `subscribe` / `dshw:mods-changed`）→ 持久化（失败回滚并再次通知 `source:'rollback'`）。`clearSettings` 清空覆盖→恢复默认→聚合通知（`key:null` + 全量，`source:'clear'`）→持久化（失败回滚并再次以 `source:'rollback'` 通知）；不改变启用态、不重启 MOD。
6. **错误隔离**：
   - 脚本加载失败：重试一次后仍失败 → `status:'error'`、`lastError`、`log.error`、自动禁用（不传播）。
   - `setup` 抛错/reject：同上；其他已启用 MOD 不受影响，`init` 不失败。
   - 事件处理器抛错：`log.error`，不影响其他处理器与内核。
   - `renderSettings` 抛错：`log.error`，`mountSettings` 仍返回可用清理函数。
   - 清理回调/定时器清理由运行时统一捕获并记录 `清理回调异常：...`。
   - 持久化失败：回滚并通知（`rollback`），不使开关/设置 Promise reject。
   - 刷新失败：`refresh()` reject（`init` 类的清单失败不抛错）；旧列表保留；不使已运行 MOD 崩溃。
7. **dispose**：幂等；按序：`runtimeGen++`（作废进行中的启动/刷新）→ 派发 `dispose` 通知（空快照）并清空订阅者 → 清理全部 `mountSettings` 挂载 → 逐个销毁 session（逆序清理）→ 清空条目、`initialized=false`、撤销 `window.__DSHWhaleMods`（若仍是自身）→ 派发 window `dshw:mods-changed`（`type:'dispose'`）与事件总线 `mods-changed`。之后可重新 `init()`。
8. **幂等性**：`init()` 并发安全；`refresh()` 并发安全（复用 Promise）；`setEnabled` 同值返回 `changed:false`；`updateSetting` 同值返回 `changed:false`；`clearSettings` 无覆盖返回 `changed:false`、重复调用安全且不写盘；`mountSettings` 返回的 cleanup 多次调用安全；`dispose` 多次调用安全；禁用未启用 MOD 安全。

## 9. 能力与平台

`capabilities` 声明 MOD 所需能力；运行时逐项检查并给出中文原因（`unavailableReasons` / `unavailableReason` / `capabilityDetails`）：

| 能力 id | 本版 | 说明 / 不可用原因 |
| --- | --- | --- |
| `window` | 支持 | 浏览器 `window` 级 API（受控使用）。 |
| `dom` | 支持 | DOM 操作（受控使用，建议挂载到 `ctx.ui.mountOverlay` 提供的容器）。 |
| `host-routes` | 支持 | 经 `ctx.host.request` 访问 `/dsh-whale/*` 路由。 |
| `storage` | 支持 | `ctx.storage`（localStorage 或内存降级）。 |
| `audio` | 支持（需环境有 AudioContext） | `ctx.audio` 受控 AudioContext。 |
| `electron` | **不支持** | `通用 MOD 接口不提供 Electron 原生桥` |
| `native` | **不支持** | `通用 MOD 接口不提供原生组件访问` |
| `global-input` | **不支持** | `通用 MOD 接口不提供全局键盘输入事件` |
| `system-audio` | **不支持** | `通用 MOD 接口不提供系统音频采集` |
| `desktop-window` | **不支持** | `通用 MOD 接口不提供独立桌面窗口` |

- 任一能力不在支持集合 → `available=false` 且不可启用/不会加载脚本；`setEnabled(id,true)` 被拒绝并返回中文原因；仍在 `list()` 中可见、可在设置里看到不可用原因。各能力在运行时的不可用原因（如 `缺少 window 全局对象`、`当前环境缺少 DOM（document.createElement 不可用）`、`宿主路由 API 不可用（deps.api 缺失）`、`当前环境不支持 AudioContext（音频能力不可用）`、未知能力 `未知能力「x」（本版不支持）`）。
- 平台：`desktop`（`location.protocol` 以 `dsh-app` 开头或 `deps.platform==='desktop'`）与 `web`；清单 `platforms` 不含当前平台 → 不可用，原因如 `当前平台（web）不在该 MOD 支持的平台列表（desktop）中`（多个平台以 ` / ` 连接）。
- 文件非法（`file` 不匹配 `.js` 相对路径规则）→ 不可用原因 `清单 file 字段非法（应为 MOD 文件夹内的入口脚本，例如 typing-hands/index.js）`；文件夹化后实际 `file` 为 `<id>/<entry>.js`。

## 10. 外壳集成约定（MOD 管理弹窗 / 设置页）

外壳（当前为内核的 MOD 管理弹窗）对每个 MOD 条目调用 `runtime.mountSettings(id, container)` 渲染编辑 UI，用 `entry.image` 渲染头像，用 `runtime.clearSettings(id)` + `runtime.setEnabled(id, false)` 实现「禁用 MOD」，用标题栏「刷新 MOD 列表」调用 `runtime.refresh()`。外壳对可选能力缺失时按下列降级处理，不要因缺失阻塞页面。

- **头像**：`entry.image`（始终为字符串，可能为 `''`）→ 规则：`data:` 直接用作 `<img src>`；`http(s)://` 直接用作 `src`；其余（相对路径，宿主已改写为 `<id>/icon.svg`）拼 `dshwUrl('asset/mods/' + image)`（或等价 base 拼接）；`''`、加载 `onerror` 或渲染失败时回退为名称首字（`entry.name` 首字符）的色块/文字头像。不要自行 `fetch`/`new Function` 处理 `image`；运行时已校验（长度/协议/相对路径/扩展名）。
- **刷新 MOD 列表**：标题栏按钮 `.dshwv-modrefresh`（刷新图标，`title`/`aria-label="刷新 MOD 列表"`，位于标题与「打开文件夹」之间）；点击调用 `runtime.refresh()`：按钮加 `.dshwv-modrefresh-spin`（svg 旋转动画 `dshwvModSpin` 0.9s linear infinite）并 `disabled` 防重入，结束后恢复；成功 → 关闭编辑视图（若打开）并重绘抽屉列表（重新 `list()` 渲染）、toast「MOD 列表已刷新」；失败 → toast「⚠ 刷新 MOD 列表失败」（旧列表保留）；用户手动点击刷新不自动硬刷新页面。编辑视图打开时隐藏刷新按钮与「打开文件夹」按钮，返回列表后恢复。
- **编辑**：对每个条目调用 `runtime.mountSettings(id, container)`，保存返回的 `cleanup`（`useEffect`/重渲染前/关闭弹窗时调用 `cleanup()`）；`mountSettings` 会按需懒加载脚本（自定义 `renderSettings` 或自动 `schemaForm`）。若返回 `null`：id 未知、容器非法或运行时已销毁——不显示表单即可。
- **加载圈与空态**：进入编辑设置后先显示 `.dshwv-modempty.dshwv-modloading` 加载指示（转圈 spinner，`animation:dshwvModSpin .9s linear infinite`；容器含 `role="status"`、`aria-label="正在加载 MOD 设置"`，初始文案「正在加载…」）。内容出现（容器内出现实际内容/自定义面板）→ 加 `.dshwv-modloading-out` 平滑淡出（opacity → 0、`max-height`/`padding` 归零；过渡 `opacity .26s`、`max-height .32s`、`padding .32s`），约 360ms 后移除加载节点；若 900ms 内仍无内容（无 `settingsSchema` 且无 `renderSettings`，如 `demo-empty`）→ 加 `.dshwv-modloading-out` 淡出，约 280ms 后替换文案为「该 MOD 没有可配置项，启用后即可直接使用。」（`.dshwv-modempty.dshwv-modloading.dshwv-modloading-text`，移除 out 类）。`MutationObserver` 监听容器内容变化；`mountSettings` 的 cleanup 会断开监听/清理计时器。
- **自动渲染**：MOD 只有 `settingsSchema` 而没写 `renderSettings` 时，`mountSettings` 自动生成 `schemaForm`；有 `renderSettings` 时以自定义 UI 为准（自定义 UI 内也可调 `ctx.ui.schemaForm(container)` 或自己建表单）。
- **禁用 MOD** 时调用 `rt.setEnabled(id, false)`，保留磁盘文件和已保存的设置。
- **打开 MOD 文件夹**：MOD 管理弹窗标题栏右侧有「打开文件夹」按钮（文件夹图标 + 文案），POST `/dsh-whale/mods-folder.json` 让宿主用系统文件管理器打开 `assets/mods/`；该路由只接受 POST、仅本机（写请求栅栏）、返回 `{ok, path, opened}`，`DSHW_NO_OPEN=1` 时只返回路径不真正打开（测试用）。`assets/mods/README.txt` 是随包发布的 MOD 制作规范。
- **设置 UI 默认样式**：当 MOD 未自带样式时，内核在 MOD 设置面板作用域内提供挂件风格的默认样式（零特异性 `:where()`，MOD 自定义样式可直接覆盖）：自动表单 `.dshw-mod-schema-form/-row/-label/-control`、输入框/下拉/文本域/range/checkbox/button/label，以及示例 MOD 的 `.dshw-mod-sample-pulse`；配色沿用挂件主色 `#203170`、浅底 `#f8fafd`、辅助灰蓝 `#9fb0d9`。默认样式同时隐藏原生 `number` 上下微调箭头、用 `color-scheme:light` 固定浅色原生控件配色（避免暗色模式下 select/滚动条/箭头发黑），并把 `:focus`/`:focus-visible` 外框改为挂件配色的蓝色边框 + 蓝色半透明 focus ring（不再出现黑色外框）。MOD 自定义 UI 建议直接复用这些类名。
- **清空**：若外壳只提供「恢复默认」按钮，直接 `await rt.clearSettings(id)` 并处理 `{ok, error, rolledBack}`；不要直接写 `size.json` 的 `mods`。
- **自定义 UI** 可直接用 `ctx.settings.get/set/subscribe`，或调 `window.__DSHWhaleMods.updateSetting(id, key, value)` 并处理返回的 `{ok, error, rolledBack}`；设置变更会自动同步到 `schemaForm`（监听 `dshw:settings`），外壳做全局刷新时可监听 `dshw:mods-changed` 或 `runtime.subscribe(fn)`。
- **`mountSettings` 的清理保证**：执行 `renderSettings` 返回的清理、session 的 `onDispose`/监听/定时器/audio、移除 `container` 中挂载后新增的直接子节点（不改动调用前已存在的子节点）。
- **开关**：直接用 `runtime.setEnabled(id, bool)`，或通过 `dshw:mods-changed` 感知变化并刷新 `runtime.list()`；`runtime.subscribe(fn)` 可拿到完整快照。MOD 管理弹窗监听 `dshw:mods-changed`，弹窗打开时自动重绘（刷新/设置/开关/清空/外部 `emit` 均会触发）。
- **可用性展示**：使用 `entry.available`、`entry.unavailableReasons`（中文）、`entry.capabilityDetails`；不可用条目禁用开关并显示原因；`entry.hasCustomUi` 可提示设置入口（但直接调用 `mountSettings` 即可，运行时按需懒加载脚本）。
- 外壳**不要**直接读写 `size.json` 的 `mods` 字段（由运行时统一串行写入与合并，避免竞态/丢字段；清空/删除走 `clearSettings`/`setEnabled`）；`size.json` 其他字段按原有逻辑读写。

## 11. 新增 MOD 的步骤

1. 在 `assets/mods/` 下新建文件夹，例如 `assets/mods/my-mod/`，放入 `mod.json` 与入口脚本 `index.js`：
   ```json
   {
     "id": "my-mod",
     "name": "我的 MOD",
     "description": "一句话说明这个 MOD 做什么。",
     "version": "0.1.0",
     "author": "your-name",
     "defaultEnabled": false,
     "order": 70,
     "capabilities": ["window"],
     "platforms": ["web", "desktop"],
     "hasCustomUi": false,
     "image": "icon.svg",
     "settingsSchema": {
       "intensity": { "type": "range", "min": 0, "max": 1, "step": 0.05, "default": 0.25, "label": "强度" },
       "note": { "type": "text", "default": "", "label": "备注" }
     },
     "settingsDefaults": { "intensity": 0.25, "note": "" }
   }
   ```
   `image` 可选：相对本 MOD 文件夹的图片（如 `icon.svg`，随 `mod.json` 一起放在文件夹内）、`data:image/...` DataURL 或 `http(s)` URL（≤512 字符，建议 32×32）；不写则卡片回退为名称首字。
   `index.js`：
   ```js
   (function (root) {
     root.__DSHWhaleMods.define('my-mod', {
       setup: function (ctx) {
         var local = 0;
         var off = ctx.on('press', function (payload) {
           local += 1;
           ctx.widget.triggerBeat({ intensity: ctx.settings.get('intensity') });
         });
         ctx.onDispose(function () { off(); });
         return function () { /* 可选的停止逻辑 */ };
       },
       renderSettings: function (container, ctx) {
         // 可选；省略则自动按 settingsSchema 生成表单
         var btn = document.createElement('button');
         btn.textContent = '重置';
         btn.addEventListener('click', function () { ctx.settings.set('intensity', 0.25); });
         container.appendChild(btn);
         return function () { if (btn.parentNode) btn.parentNode.removeChild(btn); };
       }
     });
   })(window);
   ```
   `define` 的 id 必须与文件夹名一致（`mod.json` 的 `id` 仅作提示，宿主以文件夹名为准）；`defaultEnabled` 保持 `false`，除非确需默认启用；自定义设置 UI 时加 `hasCustomUi: true` 提示。可在 `mod.json` 用 `"entry": "sub/app.js"` 指定入口脚本（相对文件夹的 `.js` 路径）。
2. 运行 `node --check assets/whale-mods.js` 及 `node --check assets/mods/my-mod/index.js`；按 `tests/mod-runtime.test.mjs` 风格补充/运行自测。
3. **硬刷新**页面（Ctrl+F5）；打开 MOD 管理弹窗（小鲸鱼挂件主菜单「MOD 管理」）开启；确认头像/名称显示正确（无图时首字回退）、`size.json` 的 `mods.enabled` 写入正确、应用/禁用作用可观察、`list()` 中 `status`/`available`/`image`/`file` 符合预期；禁用后重新开启仍使用已保存的设置。已经打开弹窗时，新增/删除/修改 `mod.json` 后可点标题栏「刷新 MOD 列表」重新扫描（修改脚本内容仍需硬刷新）。
4. 若需新增能力或事件源，先更新本文档与 `refactor-notes/mod-notes.md`，并与 host/kernel/settings 的 owner 对齐契约（不要私自定义宿主未提供的路由或内核私有字段）。

## 12. 内置 MOD

手手打字和桌面模式可以分别启用。律动清单声明 `requiresDesktop: true`，桌面模式未启用时，管理界面显示原因，运行时拒绝启用。禁用桌面模式会同步禁用依赖它的 MOD，并保留设置。

律动使用 `audioBeat` 控制桌面音频开关，`audioBeatLead` 表示提前的毫秒数，范围为 -100 到 150，步长为 5。`typingHandsOnly` 是布尔值，默认关闭。开启后，仅在检测到节拍时暂停打字触发的本体轻按，按住键也不会打断本体律动。此项不修改手手打字的 `typingBodyPress` 设置。进入桌面时，宿主会核对启用状态。返回 DSH 后，桌面菜单中修改的值会同步给设置页。

## 13. 安全与边界

- **清单来源**：宿主只扫描 `assets/mods/` 第一层文件夹的 `mod.json`，不递归、不跟随外部路径；`entry`/`file` 限制为 `<id>/<entry>.js`（无 `..`、`\`、空段、`:`）；`mod.json` 中 `image` 的相对路径由宿主改写为 `<id>/<image>`（安全相对路径），`data:`/`http(s)` 原样保留，运行时再校验长度/协议/扩展名。`mod.json` 随包发布、可被读取，不要写入凭据/敏感信息。
- `ctx.host.request` 只允许 `/dsh-whale/` 相对路径；拒绝 `http(s)://`、`//`、`..`、反斜杠、空路径。客户端可据此访问 `size.json`、`bubble.json`、`usage-records.json`、`mods.json` 等 `/dsh-whale/*` 数据路由。
- MOD 不应直接 `fetch` 外部网络、读写宿主文件、使用 Node/Electron API（运行时未提供任何此类能力；本版能力集合见 §9）。
- MOD 应假定运行在非受信代码边界：不修改 `window.__dshWhaleKernel`/`window.__dshWhaleEventBus` 等内核对象；不使用 `eval`/动态远程脚本。
- `ctx.storage` 仅存本 MOD 命名空间；不存敏感信息（凭据/密钥不在 MOD 存储范围）。
- 所有 DOM 写入注意转义用户文本（`textContent` 优先）；自定义 UI 的异常不影响设置页其他部分（运行时捕获 `renderSettings` 异常）。
- `image` 只由运行时做字符串级校验（协议/相对路径/扩展名/长度），**不**由运行时加载或请求；外壳渲染时应使用 `<img>`（`data:`/http(s) 直接，相对路径 `asset/mods/<id>/<file>`），不要 `eval`/`innerHTML` 拼接未转义 URL；非法图片（如非图片 MIME、`javascript:`、超长）已被运行时置空，外壳仍应以首字回退兜底。`http(s)` 图片由浏览器直接加载，涉及外网请求，离线环境会触发 `onerror` 回退。
- 运行时**不**自动清理 MOD 自己创建的全局变量/全局事件监听（未用 `ctx.listen`/`ctx.on`/`ctx.onDispose` 登记的）；请在禁用/销毁时自行释放，否则重新启用会叠加。`refresh()` 只删除已从清单消失的 `defs` 注册，不会回滚脚本已产生的全局副作用——MOD 同样应遵守本条。

## 14. 桌面组件

内置桌面模式通过宿主路由启动独立组件。律动在该组件中使用系统播放音频，节拍检测在本地 Worker 中运行。内置组件的权限不会开放给第三方 MOD。手手打字不依赖律动。

## 15. 已知限制

- **单实例**：一个页面只应有一个运行时实例（`window.__DSHWhaleMods`）；重新 apply 时由客户端 `dispose()` 旧实例后再 `init()`；不在 `dispose()` 后使用旧 `runtime` 引用（除再次 `init()`）。`dispose()` 不会移除清单覆盖全局量 `window.__DSHWhaleModsManifest`，也不会撤销 MOD 自行注册且未登记的全局监听。
- **设置 UI 生命周期独立于 MOD 启用态**：禁用 MOD 不会自动卸载外壳已 `mountSettings` 的 UI（由外壳在关闭弹窗/重渲染时调 `cleanup()`，或运行时 `dispose()` 统一清理）；`renderSettings` 中的 `ctx.settings` 在 MOD 未启用时仍可用。
- **`mountOverlay` 仅限 overlay 容器**：候选为 `window.__dshWhaleOverlay.getContainer()`/`getRoot()` 与 `kernel.widget.getRoot().parentElement`（或 `kernel.getRoot()`）；0×0 且 `position:static` 的容器被跳过；均不可用时返回 `null` 并告警；追加后对计算 `position:static` 的元素内联设 `position:fixed`（建议 MOD 仍自设 `z-index` ≥ 10001）。不支持独立桌面窗口/浏览器弹窗；若将来客户端改为暴露真实可见 layer，运行时无需改动即可自动优先选用（容器可用性判定基于布局）。
- **无网络直连**：不提供 fetch/WebSocket；仅 `ctx.host.request` 访问 `/dsh-whale/*`；MOD 无法自行访问外部 URL（除非自行使用全局 fetch——不推荐且不受支持，契约不保证）。
- **无远程脚本/代码加载**：MOD 脚本必须随资源包放在 `assets/mods/<id>/` 文件夹内并由 `mod.json` 声明入口；不从远程 URL 加载；`entry` 只接受相对文件夹的 `.js` 相对路径。
- **持久化写入依赖宿主**：写入走 GET→merge→PUT 完整 `size.json`；若宿主拒绝（如旧版要求 `scale` 而 GET 失败），运行时回滚并通知；`size.json` 中 `mods` 以外的字段能否原样保留取决于宿主归一化实现（新宿主应保留未知字段）。清空依赖宿主对 `mods` 的**深合并**语义与 `null` 墓碑（`lib/config.mjs`）；若宿主改为替换式合并或丢弃 `null`，清空可能无法删除旧覆盖（读取侧忽略非对象值，但旧值可能在新宿主上重新出现——升级宿主合并逻辑时需回归本项）。
- **设置默认值不落盘**：`size.json` 只存覆盖值；清空浏览器/`size.json` 后回到 schema 默认值。清空（`clearSettings`）写入 `mods.settings[id] = null` 墓碑而非删除 key，因此 `size.json` 可能残留 `"<id>": null`；后续设置会覆盖为对象，读取侧忽略 `null`。
- **`clearSettings` 不重启 MOD**：仅恢复默认值并通知；若 MOD 在 `setup` 时缓存了设置初值且未订阅 `ctx.settings.subscribe`，清空后其内部状态不会自动更新（建议每次读取 `ctx.settings.get(key)` 或订阅通知）。
- **`ctx.settings.subscribe` 不立即回调**：注册时不会以当前值调用；需要初值请先 `ctx.settings.get()`/`all()`。设置变化的 `key:null` + 全量值形态用于 `clearSettings` 与回滚。
- **`image` 限制**：最长 512 字符；DataURL 仅 `png/jpeg/jpg/gif/webp/svg+xml`（推荐 base64）；相对路径仅本 MOD 文件夹内图片扩展名（宿主改写为 `<id>/<image>`）；`http(s)` URL 不做可达性/内容校验；宿主对 `data:`/`http(s)` 不校验长度与细节，运行时再校验；运行时只校验不加载、不缓存；超长/非法置空并 warn；头像回退由外壳负责（名称首字）。
- **禁用** 仅停止运行。重新启用时用已保存的设置覆盖默认值。
- **`settingsSchema` 能力有限**：自动表单支持 `boolean`/`number`/`range`/`select`/`string`/`text`/`textarea`（`range` 为滑块；`number` 同时带数字 `min`+`max` 自动渲染为滑块）；复杂编辑器（数组/对象/颜色等）需自定义 `renderSettings` 并在设置页内自行绘制；校验仅做基础类型与范围，不做跨字段/自定义校验。
- **脚本超时/重试**：MOD 脚本默认 8s 超时、失败重试一次；清单（`mods.json`）不重试（`init` 仅 warn，`refresh` reject）；无脚本完整性校验（无 SRI/哈希）。
- **刷新限制**：`refresh()` / 标题栏「刷新 MOD 列表」只重拉清单并重启已启用 MOD（重新执行 `setup`），**不重新下载/执行已加载脚本**（脚本内容改动仍需硬刷新页面）；新清单中消失的 MOD 的 `defs` 注册被删除，但其脚本已执行过的全局副作用不会回滚；拉取清单失败时旧列表保留；清单获取失败发生在停止条目前，状态不变。
- **文件夹扫描**：只扫描 `assets/mods/` 第一层文件夹，子目录不会成为 MOD；不监听文件系统（新增/删除/修改 `mod.json` 不会自动生效，需刷新按钮或硬刷新）；`README.txt` 等非文件夹项被忽略；`mod.json` 缺失/非法/`entry` 非法/文件夹名非法的项被静默跳过（不报错、不进入 `mods.json`）。
- **不可用原因文案**：非法 `file` 的提示为 `清单 file 字段非法（应为 MOD 文件夹内的入口脚本，例如 typing-hands/index.js）`，与文件夹化后的 `<id>/<entry>.js` 规则一致。
- **`__DSHWhaleModsManifest` 覆盖**：仅保留为测试/离线/高级嵌入用；设置后不再请求 `mods.json`，条目 `file` 仍按旧式相对路径（可带 `mods/`/`asset/mods/` 前缀，运行时剥离）；宿主侧旧 `assets/mods/index.js` 已删除。
- **事件载荷耦合**：`press/release/turnEnd/cost/balance/theme/settings/bubble` 的具体字段由内核/客户端派发方定义；运行时只负责转发（加上运行时自己的 `settings`/`mods-changed` 载荷）；载荷变化时以派发方与 `refactor-notes/mod-notes.md` 为准。
- **平台/能力判定为静态清单级别**：运行时按 `capabilities`/`platforms` 判定，不探测运行时环境细节（如 AudioContext 是否可用仅在 `ctx.audio.isAvailable()` 动态判断）。
- **无持久化队列跨页恢复**：写失败回滚是内存级的；刷新后以 `size.json` 实际内容为准；无离线重试/本地待写队列。
- **`hasCustomUi` 提示可选**：未在清单声明时，脚本加载前 `entry.hasCustomUi` 为 `false`；设置页直接调用 `mountSettings` 不受影响（会懒加载脚本并判定真实 `renderSettings`）。
- **弹窗内刷新与编辑**：刷新成功后若编辑视图打开会被关闭（避免展示已失效条目）；编辑视图打开时隐藏刷新/打开文件夹按钮；`refresh` 通知在成功与失败时均派发，外壳应以返回的 Promise 结果决定 toast 文案。

## 16. 变更记录

- `0.4.3`：首个重构版运行时契约（清单/define/setup/ctx/事件/设置/持久化/能力/隔离/`mountSettings` 自动表单与清理/`sample-pulse` 示例）。实际实现见 `assets/whale-mods.js`（行号与细节可对照 `refactor-notes/mod-notes.md`）。
- `0.4.3` 增补（2026-12-15，MOD 管理弹窗支持）：
  - 清单可选 `image` 头像：相对 `assets/mods/` 路径、`data:image` DataURL 或 `http(s)` URL；≤512 字符；非法置空并 warn；`list()`/`get()` 的 Entry 始终带 `image`（缺省 `''`）。
  - 新增 `clearSettings(id)`：清空持久化覆盖、恢复默认、聚合通知、串行持久化、失败回滚；未知 id/无覆盖安全幂等；`enabled` 与 MOD 运行态不变。
  - 清空/回滚通知统一为聚合形状：`ctx.settings.subscribe` 收到 `(全量, {key:null, value:全量, source:'clear'|'rollback'})`；window `dshw:settings`/事件总线 `settings` 为 `{scope:'mods', id, key:null, value:全量, source}`；运行时 `subscribe` 为 `{type:'settings', id, cleared:true, keys, settings}`。
  - 清空持久化写入 `mods.settings[id] = null` 墓碑（宿主 `deepMerge` 下删除覆盖所需；读取侧忽略非对象）。
  - 文档明确 `ctx.settings.subscribe` 注册时不立即回调（与实现对齐）；§10 改为「外壳集成约定（MOD 管理弹窗/设置页）」；删除 MOD = `setEnabled(false)` + `clearSettings(id)`；`sample-pulse` 示例增加内联 SVG 头像。
- 运行时版本随重构版升级到 `0.5.0`（未改动结构/既有 API，仅增补）。
- 2026-12-16 增补（用户 m02217，外壳/MOD 体验）：
  - MOD 管理卡片操作「删除」统一改称「禁用」（确认文案「禁用该 MOD？」、成功提示「已禁用 MOD」）；底层仍为 `setEnabled(false)` + `clearSettings(id)`，运行时 API 不变。
  - MOD 管理标题栏新增「打开文件夹」按钮：POST `/dsh-whale/mods-folder.json`（仅本机写请求）由宿主用系统文件管理器打开 `assets/mods/`；新增 `assets/mods/README.txt` 制作规范。
  - 编辑设置的加载提示由文字改为转圈图标；MOD 未定义样式时默认套用挂件风格（零特异性 `:where()` 作用域，MOD 自定义样式可覆盖）。
- 2026-12-16 增补（用户 m02761，MOD 文件夹化与列表刷新）：
  - **清单文件夹化**：每个 MOD 改为 `assets/mods/<id>/mod.json` + 入口脚本（默认 `index.js`，可由 `entry` 指定）；宿主扫描 `assets/mods/` 第一层文件夹并新增 `GET /dsh-whale/mods.json`（仅 GET；405/500；按 `order` + id 排序；跳过非法 `mod.json`/`entry`/文件夹名；`image` 相对路径改写为 `<id>/<image>`）；旧扁平清单 `assets/mods/index.js` 与 `assets/mods/sample-pulse.js` 删除，`sample-pulse` 迁入 `assets/mods/sample-pulse/`。
  - **`refresh()`**：新增运行时刷新 API；重新拉取清单并重建条目（停止全部条目后重启已启用且可用者；丢弃已从清单消失的 `defs`；不重新下载/执行已加载脚本；并发复用 Promise；失败保留旧列表并 reject；结束时派发 `refresh` 通知，成功/失败均派发）。
  - **自动表单**：新增 `range` 类型（滑块，`input` 事件实时保存）；`number` 同时带数字 `min` 与 `max` 时自动渲染为滑块；`text`/`string` 单行输入；`textarea`/`multiline:true` 多行文本域；`ctx.ui.schemaForm` 与 `mountSettings` 同步支持。
  - **演示 MOD**：新增 `demo-basic-form`（基础表单六种控件）、`demo-custom-panel`（自定义设置面板 + 相对路径图标）、`demo-long-copy`（长标题/长简介 + 带 min+max 的 number 滑块）、`demo-icon`（自定义图标 + range）、`demo-empty`（无可配置项）；`sample-pulse` 的 `index.js` 迁至文件夹内。
  - **外壳**：标题栏新增「刷新 MOD 列表」按钮（`.dshwv-modrefresh`；旋转动画 `.dshwv-modrefresh-spin` + `disabled` 防重入；成功 toast「MOD 列表已刷新」并重绘列表/关闭编辑视图，失败 toast「⚠ 刷新 MOD 列表失败」；编辑视图隐藏刷新与打开文件夹按钮）；设置页加载指示改为转圈图标并平滑淡出（`.dshwv-modloading` / `.dshwv-modloading-out`，约 360ms 移除），900ms 无内容时显示「该 MOD 没有可配置项，启用后即可直接使用。」。
  - **`image` 语义**：相对路径从「相对 `assets/mods/`」改为「相对本 MOD 文件夹」；宿主改写为 `<id>/<image>`，外壳拼 `asset/mods/`；运行时校验规则（≤512、协议/相对路径/扩展名）不变。
- 运行时版本为 `0.5.1`（仅修复 DSH 0.4.1 `deepseek-account` 渠道计费，#400；既有 API/Entry 形状不变）；`window.__DSHWhaleModsManifest` 保留为测试/离线覆盖。
