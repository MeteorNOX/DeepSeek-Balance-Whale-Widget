import fs from 'node:fs'
import { networkClock } from './network-clock.mjs'
import { syncTotals } from './token-totals.mjs'
import { withUsageLock, turnJournal } from './ledger-store.mjs'
import { desktopSupervisor } from './desktop/supervisor.mjs'
import os from 'node:os'
import path from 'node:path'
import dns from 'node:dns'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import https from 'node:https'
import { exec, execFile, spawn } from 'node:child_process'
import { createRoleLinesStore, readRoleLinesBody, RoleLinesError } from './role-lines.mjs'
import {
  preciseMoney, addMoney, sumMoney, beijingDay, dayOffset, recordWalletDelta,
  observeBalance, balanceSummary, daySummary, accountingDays, reconcileBalance,
} from './accounting.mjs'
import {
  SIZE_DEFAULTS, normalizeSizeConfig, mergeSizeConfig,
  normalizeBubbleConfig, mergeBubbleConfig,
  mergeUsageSettings,
  normalizeApiRegistry, normalizeApiRequest, normalizeApiResponse, mergeApiModel,
  hasLegacyBalanceConfig, isExplicitRequestModel, legacyAuthHeaders,
  derivedRequestForDisplay, derivedResponseForDisplay,
} from './config.mjs'
import {
  getPath, applyTemplates, usesSecretTemplate, buildRequest, executeRequest, parseBalanceResponse,
} from './custom-http.mjs'
import {
  ensureMigrated, readMigrationStatus, rollbackMigration,
  MIGRATION_DIR_REL, BACKUP_DIR_REL,
} from './migrate.mjs'

// Node 的 fetch(undici) 可能优先 IPv6：个别域名(如 open.bigmodel.cn)有 AAAA 记录但本机 IPv6 不通，
// 会直接报 "fetch failed"（curl 会自动回退 IPv4，所以看起来正常）。统一改为 IPv4 优先。
try { dns.setDefaultResultOrder('ipv4first') } catch (err) {}

// Package root: lib/index.js -> package root. Keeps the bundle relocatable
// when installed as a normal DSH npm plugin (node_modules or a local link).
const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

// DSH home: used for the widget memory/role/audio files, since node_modules may
// be read-only or cleaned on update.
const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')

// v0.26：统一数据目录 $DSH_HOME/whale-widget/（配置 + 素材 + 备份 + migration.json 都收拢于此）。
//   候选表统一路径第一 → 旧 $DSH_HOME 根路径（只读回退）→ profiles/web 旧路径（只读回退）；DATA_CANDIDATES_TAIL 仍为空。
const DATA_DIR = path.join(DSH_HOME, 'whale-widget')
const LEGACY_WEB_DIR = path.join(DSH_HOME, 'profiles', 'web')

// 自定义角色图片存放目录（第一个可写的会被使用；roles.json 存角色元数据）
// ⭐ 2026-10-02（用户要求"并成一份"）：**用户数据的候选表一律 $DSH_HOME 优先**，开发机路径降级为兜底。
//   原因：桌面客户端加载的是 strip 过的发布副本（只认 $DSH_HOME），而开发版宿主原先把开发机路径排在第一位
//   ⇒ 本机上网页端与桌面端**各写各的**（实测两端同时各写一份 .dshw-usage.json / .dshw-bubble.json），
//   互相看不到对方的改动 —— 表现就是"删掉的模块又冒出来""记账数对不上"。
//   ⚠️ 这个常量必须在**所有**用到它的候选表之前定义（const 有 TDZ），所以放在最前面。
//   ⚠️ `_strip-dev-paths.mjs` 会把发布副本里含开发机路径的行删掉，发布版只剩前两条 $DSH_HOME ✓
const DATA_CANDIDATES_TAIL = [
]
// v790（用户要求）：菜单底部那行小字显示什么版本。
//   · 发布版（release）：显示当前版本（= package.json 的 version）
//   · 测试版（beta）：显示当前版本 + "-beta"（0.5.0 的测试版显示 0.5.0-beta）
//   · 开发版（dev）：显示**下一个补丁号 + beta**（例如 0.3.18 的开发版显示 0.3.19-beta），
//     因为开发版里的改动属于"将要发布的那一版"。
//   ⚠️ BUILD_VERSION 与下面 payload 里两处 `version: '…'` 一起由 `_bump-version.mjs` 更新；
//   ⚠️ BUILD_CHANNEL 由 `_strip-dev-paths.mjs` 在生成发布副本时改成 'release'（发布副本不带 dev 标记）。
const BUILD_VERSION = '0.5.2'
const BUILD_CHANNEL = 'release'
function versionLabelOf(version, channel) {
  const s = String(version == null ? '' : version)
  const ch = String(channel)
  if (ch === 'beta') return /-beta$/.test(s) ? s : (s ? s + '-beta' : '')
  if (ch !== 'dev') return s
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(s)
  if (!m) return s ? s + '-beta' : ''
  return m[1] + '.' + m[2] + '.' + (Number(m[3]) + 1) + '-beta'
}
const VERSION_LABEL = versionLabelOf(BUILD_VERSION, BUILD_CHANNEL)
// 只比较数字主版本（beta/dev 后缀不参与）：避免 npm 上最新正式版比当前测试版号小
// 时被 `latest !== current` 误报成"有新版本"。
function versionIsNewer(latest, current) {
  const parse = (s) => String(s || '').replace(/^v/i, '').split('-')[0].split('.').map((n) => Number(n) || 0)
  const a = parse(latest), b = parse(current)
  for (let i = 0; i < 3; i++) {
    if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0)
  }
  return false
}
// v793（用户要求）：点菜单底部的版号 → 「关于 / 自检」面板。这一层配套的敏感信息处理：
//   面板与「复制诊断信息」只允许出现**白名单字段**；任何路径都先脱敏（用户名 → %USERPROFILE%、DSH 目录 → $DSH_HOME），
//   **绝不包含** API key、账号 id、账本明细、会话内容。所有字段的组装集中在 aboutPayload()，便于审计。
function maskPath(input) {
  let s = String(input == null ? '' : input)
  try {
    // ⚠️ 顺序要紧：先替换**更长的、更具体的** DSH_HOME，再替换家目录。
    //    反过来的话 `C:\Users\x\.dsh\...` 会先被压成 `%USERPROFILE%\.dsh\...`，$DSH_HOME 就再也匹配不到了（探针抓到过）。
    if (DSH_HOME) {
      s = s.split(DSH_HOME).join('$DSH_HOME')
      s = s.split(String(DSH_HOME).replace(/\\/g, '/')).join('$DSH_HOME')
    }
    const home = os.homedir()
    if (home) {
      s = s.split(home).join('%USERPROFILE%')
      s = s.split(home.replace(/\\/g, '/')).join('%USERPROFILE%')
    }
    // 兜底：任何盘符/家目录形态的用户名段
    s = s.replace(/[A-Za-z]:\\Users\\[^\\/]+/g, '%USERPROFILE%')
    s = s.replace(/\/(Users|home)\/[^\/]+/g, '%USERPROFILE%')
  } catch (err) {}
  return s
}
function fileFacts(file) {
  try {
    const st = fs.statSync(file)
    return { bytes: st.size, mtime: st.mtimeMs }
  } catch (err) { return null }
}
function firstExisting(list) {
  for (const p of (list || [])) {
    try { if (fs.existsSync(p)) return p } catch (err) {}
  }
  return ''
}
// ⭐ 2026-10-02（用户要求"并成一份"）：**角色图库目录也 $DSH_HOME 优先**（开发机路径降级为兜底）。
const ROLE_DIR_CANDIDATES = [
  path.join(DATA_DIR, 'roles'),
  path.join(DSH_HOME, 'whale-roles'),
  path.join(LEGACY_WEB_DIR, 'whale-roles'),
  DATA_CANDIDATES_TAIL[0] + 'whale-roles/',
  DATA_CANDIDATES_TAIL[1] + 'whale-roles/',
]
const ROLE_INDEX_NAME = 'roles.json'
const ROLE_DEFAULT_ID = 'default'
const ROLE_CLASSIC_ID = 'whale_classic'
function isBuiltinRole(id) {
  return id === ROLE_DEFAULT_ID || id === ROLE_CLASSIC_ID
}
function builtinRoleImage(id, bubble = false) {
  if (!isBuiltinRole(id)) return null
  const variant = id === ROLE_DEFAULT_ID ? 'winter' : 'classic'
  return path.join(PACKAGE_ROOT, 'assets', 'whale-' + variant + (bubble ? '-bubble' : '') + '.png')
}
function builtinRole(id) {
  const winter = id === ROLE_DEFAULT_ID
  return {
    id, name: winter ? '小鲸鱼(冬装)' : '小鲸鱼', format: 'png', pinnedAt: winter ? 1 : null, createdAt: 0,
    expressionLayer: 'both', particleDensity: 3, particleCount: 10,
    expressionsOn: true, expressions: { bubble: { on: true, emojis: [], has: true } },
    frameId: '', bx: -416, by: -416, bubbleScale: 100, audioOn: false,
    qBounce: { mode: 'classic', level: 10 },
    entry: { effect: winter ? 'snow' : 'jelly', soundOn: true, sound: winter ? 'frag:entry_snow' : 'frag:entry_deep', vol: 0.15 },
    collisionBox: { enabled: true, left: 0, right: 13, top: 0, bottom: 0 },
  }
}
// 自定义音频片段存放目录（每个片段一个 <id>.wav + audio.json 索引）
const AUDIO_DIR_CANDIDATES = [
  path.join(DATA_DIR, 'audio'),
  path.join(DSH_HOME, 'whale-audio'),
  path.join(LEGACY_WEB_DIR, 'whale-audio'),
  DATA_CANDIDATES_TAIL[0] + 'whale-audio/',
  DATA_CANDIDATES_TAIL[1] + 'whale-audio/',
]
const AUDIO_INDEX_NAME = 'audio.json'
// 内置预设音效组（不可删、不可改），对应 assets 里的 Ya/D 系列
const PRESET_GROUPS = {
  duck: { id: 'duck', name: '小黄鸭', press: 'ya1', release: 'ya2', preset: true },
  fx1: { id: 'fx1', name: '音效1', press: 'd1', release: 'd2', preset: true },
  pop: { id: 'pop', name: '泡泡1', press: 'pop_press', release: 'pop_release', preset: true },
  ciallo: { id: 'ciallo', name: 'ciallo1', press: 'ciallo', release: '', preset: true },
  pet: { id: 'pet', name: 'pet', press: 'pet_press', release: 'pet_release', preset: true },
  wula: { id: 'wula', name: '乌拉', press: 'wula', release: '', preset: true },
  deep: { id: 'deep', name: 'deep', press: 'deep_press', release: 'deep_release', preset: true },
}
// 内置预设片段（不可删）：传统 4 个映射到 SOUND_SETS 的 mp3，exp_orb / end_a 映射到随包发布的 wav。
// mime 必须与文件字节一致（音频路由按它下发 Content-Type，不匹配会导致解码/听感异常）。
// 已移除的切入音效仍可能保存在旧角色、提示音或音效组里。
const RETIRED_ENTRY_SOUNDS = new Set(['entry_glitch', 'entry_firefly', 'entry_stardust', 'entry_osmanthus'])
function resolveFragmentId(id) {
  return RETIRED_ENTRY_SOUNDS.has(id) ? 'entry_snow' : id
}

const PRESET_FRAGMENTS = {
  ya1: { id: 'ya1', name: '小黄鸭·按下', preset: true, mime: 'audio/mpeg' },
  ya2: { id: 'ya2', name: '小黄鸭·松开', preset: true, mime: 'audio/mpeg' },
  d1: { id: 'd1', name: '音效1·按下', preset: true, mime: 'audio/mpeg' },
  d2: { id: 'd2', name: '音效1·松开', preset: true, mime: 'audio/mpeg' },
  // 任务结束音的内置默认音效(随包资源,用户库缺失时回退内置文件)
  exp_orb: { id: 'exp_orb', name: 'Minecraft·经验球', preset: true, mime: 'audio/wav' },
  // 任务结束音 A(随包资源):原为用户音效库里的自导入片段，现作为内置预设随包发布。
  // 显示名与用户库里同名片段一致时，前端下拉按显示名去重（内置与前端的同名条目只出现一条）。
  end_a: { id: 'end_a', name: 'A', preset: true, mime: 'audio/wav' },
  // v859（用户要求）：把"当前正在使用的"三个音效固化为**新的出厂默认**（随包发布，新装即此体验）
  //   · cost_a    = 每轮消耗提示（走 taskEnd.sel）
  //   · ask_a     = 提问提示（走 events.question.sel）
  //   · approve_a = 授权提示（走 events.approval.sel）
  //   与 end_a 同一套做法：原为用户音效库里的自导入片段，现作为内置预设随包发布。
  cost_a: { id: 'cost_a', name: '每轮消耗·默认', preset: true, mime: 'audio/wav' },
  ask_a: { id: 'ask_a', name: '提问·默认', preset: true, mime: 'audio/wav' },
  approve_a: { id: 'approve_a', name: '授权·默认', preset: true, mime: 'audio/wav' },
  // 时段切换提示默认真音（随包发布；供「时段切换提示」「提前提示」共用）
  period_a: { id: 'period_a', name: '时段切换·默认', preset: true, mime: 'audio/wav' },
  entry_deep: { id: 'entry_deep', name: 'Deep', preset: true, mime: 'audio/wav' },
  entry_snow: { id: 'entry_snow', name: '雪铃轻摇', preset: true, mime: 'audio/wav' },
  pop_press: { id: 'pop_press', name: '泡泡1压', preset: true, mime: 'audio/wav' },
  pop_release: { id: 'pop_release', name: '泡泡1松', preset: true, mime: 'audio/wav' },
  ciallo: { id: 'ciallo', name: 'ciallo1', preset: true, mime: 'audio/wav' },
  pet_press: { id: 'pet_press', name: 'pet1', preset: true, mime: 'audio/wav' },
  pet_release: { id: 'pet_release', name: 'pet2', preset: true, mime: 'audio/wav' },
  wula: { id: 'wula', name: '乌拉', preset: true, mime: 'audio/wav' },
  minecraft_burp: { id: 'minecraft_burp', name: 'Minecraft-打嗝', preset: true, mime: 'audio/wav' },
  deep_press: { id: 'deep_press', name: 'deep1', preset: true, mime: 'audio/wav' },
  deep_release: { id: 'deep_release', name: 'deep2', preset: true, mime: 'audio/wav' },
  entry_ripple: { id: 'entry_ripple', name: '镜水涟漪', preset: true, mime: 'audio/wav' },
  entry_sakura: { id: 'entry_sakura', name: '樱瓣旋舞', preset: true, mime: 'audio/wav' },
  entry_maple: { id: 'entry_maple', name: '枫叶旋舞', preset: true, mime: 'audio/wav' },
  entry_feather: { id: 'entry_feather', name: '雪羽旋舞', preset: true, mime: 'audio/wav' },
}
// 内置片段的音频文件：包内 assets 优先，开发环境回退到 skin 目录
const BUILTIN_FRAGMENT_FILES = {
  exp_orb: [
    path.join(PACKAGE_ROOT, 'assets', 'minecraft-exp-orb.wav'),
  ],
  // 任务结束音 A：随包发布 assets/task-end-a.wav（1.81s / 48kHz / 立体声 / 16bit PCM）
  end_a: [
    path.join(PACKAGE_ROOT, 'assets', 'task-end-a.wav'),
  ],
  // v859：三个新的出厂默认音效（随包 assets；开发环境回退到 skin 目录）
  cost_a: [
    path.join(PACKAGE_ROOT, 'assets', 'cost-default.wav'),
  ],
  ask_a: [
    path.join(PACKAGE_ROOT, 'assets', 'ask-default.wav'),
  ],
  approve_a: [
    path.join(PACKAGE_ROOT, 'assets', 'approve-default.wav'),
  ],
  // 时段切换提示默认真音
  entry_deep: [path.join(PACKAGE_ROOT, 'assets', 'entry-deep.wav')],
  entry_snow: [path.join(PACKAGE_ROOT, 'assets', 'entry-snow.wav')],
  period_a: [
    path.join(PACKAGE_ROOT, 'assets', 'period-switch-default.wav'),
  ],
  pop_press: [path.join(PACKAGE_ROOT, 'assets', 'pop-press.wav')],
  pop_release: [path.join(PACKAGE_ROOT, 'assets', 'pop-release.wav')],
  ciallo: [path.join(PACKAGE_ROOT, 'assets', 'ciallo.wav')],
  pet_press: [path.join(PACKAGE_ROOT, 'assets', 'pet-press.wav')],
  pet_release: [path.join(PACKAGE_ROOT, 'assets', 'pet-release.wav')],
  wula: [path.join(PACKAGE_ROOT, 'assets', 'wula.wav')],
  minecraft_burp: [path.join(PACKAGE_ROOT, 'assets', 'minecraft-burp.wav')],
  deep_press: [path.join(PACKAGE_ROOT, 'assets', 'deep-press.wav')],
  deep_release: [path.join(PACKAGE_ROOT, 'assets', 'deep-release.wav')],
  entry_ripple: [path.join(PACKAGE_ROOT, 'assets', 'entry-ripple.wav')],
  entry_sakura: [path.join(PACKAGE_ROOT, 'assets', 'entry-sakura.wav')],
  entry_maple: [path.join(PACKAGE_ROOT, 'assets', 'entry-maple.wav')],
  entry_feather: [path.join(PACKAGE_ROOT, 'assets', 'entry-feather.wav')],
}
// —— 自定义 API 模型（v655）：非 DeepSeek 厂商的余额 / 用量 / 提醒 ——
// 注册表落在 $DSH_HOME/.dshw-api.json；密钥走 DSH 官方凭据（ctx.credentials），本文件不存明文。
// ⭐ 2026-10-02（用户要求"并成一份"）：$DSH_HOME 优先（自定义 API 模型清单也属于用户数据，原先两端各存一份）。
const API_FILE_CANDIDATES = [
  path.join(DATA_DIR, 'api.json'),
  path.join(DSH_HOME, '.dshw-api.json'),
  path.join(LEGACY_WEB_DIR, '.dshw-api.json'),
  DATA_CANDIDATES_TAIL[0] + '.dshw-api.json',
  DATA_CANDIDATES_TAIL[1] + '.dshw-api.json',
]
const API_BUILTIN_ID = 'deepseek'
// 「充值 / 余额校正」只属于固定的 DeepSeek（内置）：模型条目下发 canAdjustBalance，路由层再校验一次。
// 新增厂商模板 / 手动新增的同名模型 / Kimi 等其它厂商都不会继承这个能力。
function canAdjustBuiltinBalance(model) {
  return !!(model && model.id === API_BUILTIN_ID && model.builtin === true && model.provider === 'deepseek')
}
// 内置厂商模板：balance 描述「怎么取余额」。json 路径支持 a.b[0].c；scale 为取值后的乘数。
// 余额接口已按官方文档 / 社区参考核对（DeepSeek、OpenRouter、Kimi、阶跃、Novita、OpenAI 兼容中转站）；
// 硅基流动的余额接口已官方下线（410），故改为「无余额接口 + /v1/models 探活」；
// 火山方舟同理（余额/用量属火山引擎 AK/SK 签名的 OpenAPI）。其余厂商可选用 custom 手填 URL 与字段路径。
// 厂商模板下拉的排序键（v726）：英文名直接用；中文名取首字的拼音，让中英文按 A→Z **混排**。
// 为什么不用 localeCompare：ICU 默认把汉字排到拉丁字母之后，中文厂商会被整段甩到列表末尾。
// 新增中文厂商时在下面补一行（键 = 厂商名首字）。
const TPL_PINYIN_INITIAL = { 阿: 'aliyun', 百: 'baidu', 本: 'bendi', 硅: 'guiji', 火: 'huoshan', 阶: 'jieyue', 魔: 'moda', 腾: 'tengxun', 讯: 'xunfei', 智: 'zhipu', 自: 'zidingyi' }
function tplSortKey(name) {
  const s = String(name || '').trim()
  if (!s) return ''
  const py = TPL_PINYIN_INITIAL[s.slice(0, 1)]
  return py ? py + s.slice(1).toLowerCase() : s.toLowerCase()
}
const API_TEMPLATES = {
  deepseek: {
    name: 'DeepSeek', currency: 'CNY', keyRef: 'DEEPSEEK_API_KEY',
    apiNote: '新增账户使用独立凭据，余额按所填密钥查询。建议用账户别名区分，事件匹配请填写该账户独有的模型标识。',
    balance: { url: 'https://api.deepseek.com/user/balance', auth: 'Bearer {key}', json: { remaining: 'balance_infos[0].total_balance' } },
  },
  modelgo: {
    name: 'ModelGo', currency: 'CNY', keyRef: 'MODELGO_ACCESS_TOKEN', matchIds: ['modelgo'],
    apiNote: '国内站。请在个人设置 → 安全与登录 → Access Token 获取 mgpat_ 个人令牌，模型调用密钥 mgk_ 不适用。有多个工作空间时，在请求头添加 X-Tenant-Id 并填写目标租户 ID。',
    balance: { url: 'https://modelgo-web-api.modelgo.com/api/openapi/v1/user/balance', auth: 'Bearer {key}', json: { remaining: 'balance' } },
    response: { balance: 'balance', currency: 'currency', items: 'items', itemBalance: 'balance', itemCurrency: 'currency' },
  },
  modelgo_intl: {
    name: 'ModelGo（国际）', currency: 'USD', keyRef: 'MODELGO_INTL_ACCESS_TOKEN',
    apiNote: '国际站。请使用个人 Access Token（mgpat_），模型调用密钥 mgk_ 不适用。有多个工作空间时，在请求头添加 X-Tenant-Id 并填写目标租户 ID。',
    balance: { url: 'https://modelgo-web-api.modelgo.ai/api/openapi/v1/user/balance', auth: 'Bearer {key}', json: { remaining: 'balance' } },
    response: { balance: 'balance', currency: 'currency', items: 'items', itemBalance: 'balance', itemCurrency: 'currency' },
  },
  openrouter: {
    name: 'OpenRouter', currency: 'USD', keyRef: 'OPENROUTER_API_KEY',
    apiNote: '组织账户请使用管理密钥或由组织管理员创建的密钥。',
    balance: { url: 'https://openrouter.ai/api/v1/credits', auth: 'Bearer {key}', json: { total: 'data.total_credits', used: 'data.total_usage' } },
  },
  siliconflow_cn: {
    name: '硅基流动（CN）', currency: 'CNY', keyRef: 'SILICONFLOW_API_KEY', noBalanceApi: true,
    // ⚠️ 官方已下线余额接口（不是"暂时故障"）——2026-08-11 更新公告《【接口服务调整】/user/info 接口将停止服务》：
    //   「/user/info 已无法适配平台用户账户体系，该 API 将于 2026-08-14 正式停止服务，届时接口将不再可用」，
    //   并称「后续将适时提供账户层面的替代 API，新接口上线后将在本页面另行通知」。
    //   截至 2026-09-14，公告页最新条目（2026.09.09）**仍未见替代 API**；CN 文档「平台系列」也只剩「获取用户模型列表」。
    //   v724 路由实测：/v1 下未知路径 404、而 /v1/user/info 仍返 401（鉴权层）→ 路由没被摘掉，但按公告已不可用。
    //   → 日后官方恢复或上线替代接口：把 url 与 json 字段路径填回来即可（模板只是默认值，用户可覆盖）。
    apiNote: '官方已下线 /user/info 余额接口（2026-08-14 起停止服务；公告称后续会提供替代 API，暂未上线）→ 余额显示「—」，今日已用按会话事件估算；「测试连通性」用 /v1/models 验证 key',
    matchIds: ['siliconflow', 'Qwen', 'deepseek-ai'],
    balance: { url: '', auth: 'Bearer {key}', json: { remaining: '' } },
    probeUrl: 'https://api.siliconflow.cn/v1/models',
  },
  siliconflow_en: {
    name: '硅基流动（EN）', currency: 'USD', keyRef: 'SILICONFLOW_INTL_API_KEY', noBalanceApi: true,
    apiNote: '国际站独立密钥，使用 /v1/models 测试连通性，今日已用按会话事件估算。',
    matchIds: ['siliconflow', 'Qwen', 'deepseek-ai'],
    balance: { url: '', auth: 'Bearer {key}', json: { remaining: '' } },
    probeUrl: 'https://api.siliconflow.com/v1/models',
  },
  moonshot: {
    // 大陆站：api.moonshot.cn，余额为人民币（充值 + 代金券合计）。v724 实测：200 且字段命中 ✓
    name: 'Kimi / Moonshot（CN）', currency: 'CNY', keyRef: 'MOONSHOT_API_KEY', matchIds: ['moonshot', 'kimi'],
    balance: { url: 'https://api.moonshot.cn/v1/users/me/balance', auth: 'Bearer {key}', json: { remaining: 'data.available_balance' } },
    probeUrl: 'https://api.moonshot.cn/v1/models',
  },
  moonshot_intl: {
    // 国际站是独立账号体系（key 不通用），余额按美元计
    name: 'Kimi / Moonshot（国际）', currency: 'USD', keyRef: 'MOONSHOT_INTL_API_KEY',
    balance: { url: 'https://api.moonshot.ai/v1/users/me/balance', auth: 'Bearer {key}', json: { remaining: 'data.available_balance' } },
    probeUrl: 'https://api.moonshot.ai/v1/models',
  },
  stepfun: {
    name: '阶跃星辰 StepFun', currency: 'CNY', keyRef: 'STEPFUN_API_KEY', matchIds: ['stepfun', 'step-'],
    balance: { url: 'https://api.stepfun.com/v1/accounts', auth: 'Bearer {key}', json: { remaining: 'balance' } },
  },
  novita: {
    name: 'Novita AI', currency: 'USD', keyRef: 'NOVITA_API_KEY', matchIds: ['novita'],
    balance: { url: 'https://api.novita.ai/openapi/v1/billing/balance/detail', auth: 'Bearer {key}', json: { remaining: 'availableBalance', scale: 0.0001 } },
  },
  volcengine_ark: {
    name: '火山方舟 Ark', currency: 'CNY', keyRef: 'ARK_API_KEY', noBalanceApi: true,
    // 方舟没有「用 API key 查余额」的接口（余额/用量属于火山引擎 AK/SK 签名的 OpenAPI）。
    // v724 实测：/api/v3/models → 200（探活可用）；/api/v3/balance → 404（无余额接口，确认）。
    apiNote: '余额/用量需火山引擎 AK/SK 签名的 OpenAPI（或控制台）→ 余额「—」，今日已用按会话事件估算；探活用 /api/v3/models（实测可用）',
    matchIds: ['doubao', 'ep-'],
    balance: { url: '', auth: 'Bearer {key}', json: { remaining: '' } },
    probeUrl: 'https://ark.cn-beijing.volces.com/api/v3/models',
  },
  // —— 订阅额度（Coding Plan）模板：kind='quota'，语义是"窗口用量% + 重置时间"，不是钱 ——
  // 注意：这些接口只对「订阅套餐」账号有效。买 Token 包（资源包）的账号查不到额度
  // （智谱会返回「当前用户不存在coding plan」），那种情况用模型菜单里的
  // 「额度（订阅/资源包）」按会话 token 自动统计。
  zhipu_glm_coding: {
    name: '智谱 GLM Coding Plan（订阅）', currency: 'CNY', keyRef: 'ZHIPU_API_KEY', kind: 'quota',
    quota: {
      url: 'https://open.bigmodel.cn/api/monitor/usage/quota/limit',
      auth: '{key}', // 智谱此接口不带 Bearer
      // v789（issue #180/#181 修）：`data.limits[]` 是扁平条目数组，`TOKENS_LIMIT` 是条目的 `type` **值**，
      //   且 5h 窗口不保证排在 [0]（pro 账号 [0] 是 TIME_LIMIT、max 账号 [0] 才是 TOKENS_LIMIT）
      //   ⇒ 一律按 type(+unit) 选条目：unit=3 = 5 小时窗口、unit=6 = 周窗口；
      //   新注册/credit 制账号的 type 是 CREDIT_LIMIT ⇒ 一并兼容。
      json: {
        level: 'data.level',
        windows: [
          { key: 'rolling', label: '5h', pick: { list: 'data.limits', types: ['TOKENS_LIMIT', 'CREDIT_LIMIT'], unit: 3 }, percent: 'percentage', resetAt: 'nextResetTime' },
          { key: 'weekly', label: '周', pick: { list: 'data.limits', types: ['TOKENS_LIMIT', 'CREDIT_LIMIT'], unit: 6 }, percent: 'percentage', resetAt: 'nextResetTime' },
        ],
      },
    },
    probeUrl: 'https://open.bigmodel.cn/api/monitor/usage/quota/limit',
  },
  kimi_coding: {
    name: 'Kimi Coding（订阅）', currency: 'CNY', keyRef: 'KIMI_CODING_KEY', kind: 'quota',
    apiNote: '请使用 Kimi Code 订阅密钥查询额度。此接口为实验性接口。',
    quota: {
      url: 'https://api.kimi.com/coding/v1/usages',
      auth: 'Bearer {key}',
      json: { windows: [
        {key:'rolling', label:'5h', percent:'usages.limit_5h.used_ratio', scale:100, resetAt:'usages.limit_5h.reset_time'},
        {key:'monthly', label:'月', percent:'usages.limit_month_total.used_ratio', scale:100, resetAt:'usages.limit_month_total.reset_time'},
      ] },
    },
    probeUrl: 'https://api.kimi.com/coding/v1/usages',
  },
  minimax_coding: {
    name: 'MiniMax M Plan（国内订阅）', currency: 'CNY', keyRef: 'MINIMAX_API_KEY', kind: 'quota',
    quota: {
      url: 'https://www.minimax.cn/v1/token_plan/remains',
      auth: 'Bearer {key}',
      json: {
        remainPct: 'model_remains[0].current_interval_remaining_percent',
        weeklyRemainPct: 'model_remains[0].current_weekly_remaining_percent',
        resetAtMs: 'model_remains[0].end_time',
      },
    },
    probeUrl: 'https://www.minimax.cn/v1/token_plan/remains',
  },
  // OpenCode Go（订阅）：一次返回 rolling / weekly / monthly 三个窗口，值为「已用% + 重置时间」
  // （usage.rolling|weekly|monthly.{percent,resetsAt}）。走多窗口路径 json.windows，见 fetchModelQuota。
  // 鉴权只需 Authorization: Bearer <key>（2026-09 实测：x-api-key 单独使用返回 401，无需额外请求头）。
  opencode_go: {
    name: 'OpenCode Go（订阅）', currency: 'USD', keyRef: 'OPENCODE_GO_API_KEY', kind: 'quota',
    quota: {
      url: 'https://opencode.ai/zen/go/v1/usage',
      auth: 'Bearer {key}',
      json: {
        windows: [
          { key: 'rolling', label: '5h', percent: 'usage.rolling.percent', resetAt: 'usage.rolling.resetsAt' },
          { key: 'weekly', label: '周', percent: 'usage.weekly.percent', resetAt: 'usage.weekly.resetsAt' },
          { key: 'monthly', label: '月', percent: 'usage.monthly.percent', resetAt: 'usage.monthly.resetsAt' },
        ],
      },
    },
    probeUrl: 'https://opencode.ai/zen/go/v1/usage',
  },
  openai_compat: {
    name: 'OpenAI 兼容中转站', currency: 'USD', keyRef: 'CUSTOM_API_KEY', needsBaseUrl: true,
    apiNote: '仅适用于支持 dashboard 账单接口的网关。请填 Base URL，确认网关可信后再允许发送凭据。余额按总额减去已用金额计算。',
    // OneAPI / New API 一类网关的经典账单接口：额度(美元) + 已用(美分)
    balance: {
      url: '{base}/v1/dashboard/billing/subscription', auth: 'Bearer {key}', json: { total: 'hard_limit_usd' },
      usage: { url: '{base}/v1/dashboard/billing/usage', auth: 'Bearer {key}', json: { used: 'total_usage', scale: 0.01 } },
    },
  },
  custom: {
    name: '自定义 HTTP', currency: 'CNY', keyRef: 'CUSTOM_API_KEY',
    balance: { url: '', auth: 'Bearer {key}', json: { remaining: '' } },
  },
  // ================= v724：补齐「官方没有用 API key 查余额的接口」的常用厂商 =================
  // 作用：① 选完自动填好 凭据名 / 币种 / 事件匹配(matchIds) / 探活地址 ②「测试连通性」可验证 key
  // ③ 余额显示「—」，今日已用按本机会话事件估算（noBalanceApi + apiNote 会显示在面板提示里）。
  // 模型列表只测试接口连通性，公开列表不能用于验证密钥。
  openai: {
    name: 'OpenAI', currency: 'USD', keyRef: 'OPENAI_API_KEY', noBalanceApi: true,
    apiNote: '官方已下线 billing 余额接口，没有「用 API key 查余额」的公开接口（只能看控制台）→ 余额「—」，今日已用按会话事件估算',
    matchIds: ['gpt', 'o1-', 'o3-', 'o4-', 'chatgpt'],
    probeUrl: 'https://api.openai.com/v1/models',
    balance: { url: '', auth: 'Bearer {key}', json: { remaining: '' } },
  },
  anthropic: {
    name: 'Anthropic Claude', currency: 'USD', keyRef: 'ANTHROPIC_API_KEY', noBalanceApi: true,
    // v791：请求头支持「分号分隔列表」后，探活这条路终于能走了 —— Anthropic 要求 x-api-key + anthropic-version 两个头。
    //   官方**没有余额接口**（余额/用量只能去控制台或 Admin API），所以这里只提供探活与模型列表。
    apiNote: '官方无余额接口（余额/用量见控制台，或按会话 token 估算）。探活走 /v1/models：需要 x-api-key + anthropic-version 两个请求头（v791 起支持，模板已预置）',
    matchIds: ['claude'],
    balance: { url: '', auth: 'x-api-key:{key};anthropic-version:2023-06-01', json: { remaining: '' } },
    probeUrl: 'https://api.anthropic.com/v1/models',
  },
  gemini: {
    name: 'Google Gemini', currency: 'USD', keyRef: 'GEMINI_API_KEY', noBalanceApi: true,
    apiNote: '官方无余额接口（配额只在 AI Studio / Cloud 控制台）→ 余额「—」，今日已用按会话事件估算；探活使用 x-goog-api-key 请求头',
    matchIds: ['gemini'],
    probeUrl: 'https://generativelanguage.googleapis.com/v1beta/models',
    balance: { url: '', auth: 'x-goog-api-key:{key}', json: { remaining: '' } },
  },
  xai: {
    name: 'xAI Grok', currency: 'USD', keyRef: 'XAI_API_KEY', noBalanceApi: true,
    apiNote: '官方无公开的余额查询接口（额度在 console.x.ai）→ 余额「—」，今日已用按会话事件估算',
    matchIds: ['grok'],
    probeUrl: 'https://api.x.ai/v1/models',
    balance: { url: '', auth: 'Bearer {key}', json: { remaining: '' } },
  },
  groq: {
    name: 'Groq', currency: 'USD', keyRef: 'GROQ_API_KEY', noBalanceApi: true,
    apiNote: '官方无余额接口（免费额度/速率在控制台看）→ 余额「—」，今日已用按会话事件估算',
    matchIds: ['llama', 'mixtral', 'qwen', 'deepseek', 'gemma', 'whisper'],
    probeUrl: 'https://api.groq.com/openai/v1/models',
    balance: { url: '', auth: 'Bearer {key}', json: { remaining: '' } },
  },
  mistral: {
    name: 'Mistral AI', currency: 'USD', keyRef: 'MISTRAL_API_KEY', noBalanceApi: true,
    apiNote: '官方无余额接口 → 余额「—」，今日已用按会话事件估算',
    matchIds: ['mistral', 'codestral', 'magistral', 'pixtral', 'ministral'],
    probeUrl: 'https://api.mistral.ai/v1/models',
    balance: { url: '', auth: 'Bearer {key}', json: { remaining: '' } },
  },
  together: {
    name: 'Together AI', currency: 'USD', keyRef: 'TOGETHER_API_KEY', noBalanceApi: true,
    apiNote: '官方无余额接口 → 余额「—」，今日已用按会话事件估算',
    matchIds: ['meta-llama', 'Qwen', 'deepseek', 'mistralai', 'nvidia'],
    probeUrl: 'https://api.together.ai/v1/models',
    balance: { url: '', auth: 'Bearer {key}', json: { remaining: '' } },
  },
  fireworks: {
    name: 'Fireworks AI', currency: 'USD', keyRef: 'FIREWORKS_API_KEY', noBalanceApi: true,
    apiNote: '官方无余额接口 → 余额「—」，今日已用按会话事件估算',
    matchIds: ['accounts/fireworks', 'llama-v3', 'qwen'],
    probeUrl: 'https://api.fireworks.ai/inference/v1/models',
    balance: { url: '', auth: 'Bearer {key}', json: { remaining: '' } },
  },
  deepinfra: {
    name: 'DeepInfra', currency: 'USD', keyRef: 'DEEPINFRA_API_KEY', noBalanceApi: true,
    apiNote: '官方无余额接口 → 余额「—」，今日已用按会话事件估算',
    matchIds: ['meta-llama', 'Qwen', 'deepseek'],
    probeUrl: 'https://api.deepinfra.com/v1/openai/models',
    balance: { url: '', auth: 'Bearer {key}', json: { remaining: '' } },
  },
  cerebras: {
    name: 'Cerebras', currency: 'USD', keyRef: 'CEREBRAS_API_KEY', noBalanceApi: true,
    apiNote: '官方无余额接口 → 余额「—」，今日已用按会话事件估算',
    matchIds: ['llama', 'qwen'],
    probeUrl: 'https://api.cerebras.ai/v1/models',
    balance: { url: '', auth: 'Bearer {key}', json: { remaining: '' } },
  },
  dashscope: {
    name: '阿里云百炼（通义千问）', currency: 'CNY', keyRef: 'DASHSCOPE_API_KEY', noBalanceApi: true,
    apiNote: '云厂商：余额/账单要走阿里云 AK/SK 的 OpenAPI（或控制台），API key 查不到 → 余额「—」，今日已用按会话事件估算',
    matchIds: ['qwen', 'qwq', 'qvq'],
    probeUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1/models',
    balance: { url: '', auth: 'Bearer {key}', json: { remaining: '' } },
  },
  qianfan: {
    name: '百度千帆（文心）', currency: 'CNY', keyRef: 'QIANFAN_API_KEY', noBalanceApi: true,
    apiNote: '云厂商：余额/账单要走百度云 AK/SK（或控制台），API key 查不到 → 余额「—」，今日已用按会话事件估算',
    matchIds: ['ernie'],
    probeUrl: 'https://qianfan.baidubce.com/v2/models',
    balance: { url: '', auth: 'Bearer {key}', json: { remaining: '' } },
  },
  tokenhub: {
    name: '腾讯 TokenHub', currency: 'CNY', keyRef: 'TOKENHUB_API_KEY', noBalanceApi: true,
    apiNote: '使用中国内地 TokenHub API Key 测试模型列表。旧版混元密钥请使用腾讯混元模板。',
    matchIds: ['tokenhub', 'hy3', 'hy4'],
    probeUrl: 'https://tokenhub.tencentmaas.com/v1/models',
    balance: { url: '', auth: 'Bearer {key}', json: { remaining: '' } },
  },
  hunyuan: {
    name: '腾讯混元（旧版）', currency: 'CNY', keyRef: 'HUNYUAN_API_KEY', noBalanceApi: true,
    apiNote: '旧版混元账户保留原接入地址。新开通的账户请选择腾讯 TokenHub。',
    matchIds: ['hunyuan'],
    probeUrl: 'https://api.hunyuan.cloud.tencent.com/v1/models',
    balance: { url: '', auth: 'Bearer {key}', json: { remaining: '' } },
  },
  spark: {
    name: '讯飞星火', currency: 'CNY', keyRef: 'SPARK_API_KEY', noBalanceApi: true,
    apiNote: '额度在控制台查看。未核实通用模型列表接口，仅按会话事件估算，无需填写密钥。',
    matchIds: ['spark', 'generalv', '4.0ultra'],
    balance: { url: '', auth: 'Bearer {key}', json: { remaining: '' } },
  },
  modelscope: {
    name: '魔搭 ModelScope', currency: 'CNY', keyRef: 'MODELSCOPE_API_KEY', noBalanceApi: true,
    apiNote: '模型列表可能公开，测试通过仅表示地址可达，不能确认令牌权限。今日已用按会话事件估算。',
    matchIds: ['Qwen', 'deepseek', 'MiniMax', 'glm'],
    probeUrl: 'https://api-inference.modelscope.cn/v1/models',
    balance: { url: '', auth: 'Bearer {key}', json: { remaining: '' } },
  },
  local: {
    name: '本地模型', currency: 'CNY', keyRef: '', noBalanceApi: true,
    apiNote: '先在 DSH 中接入本地模型，再填写对应模型 ID。按实际 Token 用量估算节省金额，默认参照挂件内置的 DeepSeek Flash 单价，可修改。不会发起余额请求。',
  },
  ollama: {
    name: 'Ollama / LM Studio（接口测试）', currency: 'CNY', keyRef: 'LOCAL_MODEL_API_KEY', noBalanceApi: true, needsBaseUrl: true,
    apiNote: '本地推理没有余额概念 → 余额「—」；填好 Base URL（如 http://127.0.0.1:11434，无需密钥）后按会话事件统计 token',
    matchIds: ['llama', 'qwen', 'gemma', 'deepseek', 'mistral', 'phi'],
    probeUrl: '{base}/v1/models',
    balance: { url: '', auth: '', json: { remaining: '' } },
  },
  zhipu_glm_coding_intl: {
    name: '智谱 GLM Coding Plan（国际 z.ai）', currency: 'USD', keyRef: 'ZHIPU_INTL_API_KEY', kind: 'quota',
    quota: {
      url: 'https://api.z.ai/api/monitor/usage/quota/limit',
      auth: '{key}', // 与国内站一样不带 Bearer
      // v789：与国内站同一套 `data.limits[]` 结构（见 zhipu_glm_coding 的注释），一并按 type+unit 选条目
      json: {
        level: 'data.level',
        windows: [
          { key: 'rolling', label: '5h', pick: { list: 'data.limits', types: ['TOKENS_LIMIT', 'CREDIT_LIMIT'], unit: 3 }, percent: 'percentage', resetAt: 'nextResetTime' },
          { key: 'weekly', label: '周', pick: { list: 'data.limits', types: ['TOKENS_LIMIT', 'CREDIT_LIMIT'], unit: 6 }, percent: 'percentage', resetAt: 'nextResetTime' },
        ],
      },
    },
    probeUrl: 'https://api.z.ai/api/monitor/usage/quota/limit',
  },
  minimax_coding_intl: {
    name: 'MiniMax M Plan（国际订阅）', currency: 'USD', keyRef: 'MINIMAX_INTL_API_KEY', kind: 'quota',
    quota: {
      url: 'https://www.minimax.io/v1/token_plan/remains',
      auth: 'Bearer {key}',
      json: {
        remainPct: 'model_remains[0].current_interval_remaining_percent',
        weeklyRemainPct: 'model_remains[0].current_weekly_remaining_percent',
        resetAtMs: 'model_remains[0].end_time',
      },
    },
    probeUrl: 'https://www.minimax.io/v1/token_plan/remains',
  },
}

// ⭐ 2026-10-02（用户要求"并成一份"）：这些**用户数据文件一律 $DSH_HOME 优先**，开发机路径降级为只读兜底。
//   原因见上方 AUDIO_DIR_CANDIDATES 的说明（桌面端只认 $DSH_HOME，两端原先各写各的）。
// Size memory file: prefer writable DSH home locations, then legacy fallbacks.
const SIZE_FILE_CANDIDATES = [
  path.join(DATA_DIR, 'size.json'),
  path.join(DSH_HOME, '.dshw-size.json'),
  path.join(LEGACY_WEB_DIR, '.dshw-size.json'),
  DATA_CANDIDATES_TAIL[0] + '.dshw-size.json',
  DATA_CANDIDATES_TAIL[1] + '.dshw-size.json',
]
// Usage ledger file (小鲸鱼记账 mode): same policy as the size file.
const USAGE_FILE_CANDIDATES = [
  path.join(DATA_DIR, 'usage.json'),
  path.join(DSH_HOME, '.dshw-usage.json'),
  path.join(LEGACY_WEB_DIR, '.dshw-usage.json'),
  DATA_CANDIDATES_TAIL[0] + '.dshw-usage.json',
  DATA_CANDIDATES_TAIL[1] + '.dshw-usage.json',
]
// 每轮消耗 seq 持久化文件：避免插件热重载后 seq 归零导致页面把新轮次误判为旧轮次吞掉
const TURN_FILE_CANDIDATES = [
  path.join(DATA_DIR, 'turn.json'),
  path.join(DSH_HOME, '.dshw-turn.json'),
  path.join(LEGACY_WEB_DIR, '.dshw-turn.json'),
  DATA_CANDIDATES_TAIL[0] + '.dshw-turn.json',
  DATA_CANDIDATES_TAIL[1] + '.dshw-turn.json',
]
// Sound assets: package-relative first (ship Ya1/Ya2/D1/D2.mp3 in assets/),
// legacy absolute paths as fallback.
const BUBBLE_FILE_CANDIDATES = [
  // v728：发布版会删掉开发机路径（§9.4），所以这里必须有 $DSH_HOME 兜底 ——
  // 否则清完这个数组会变成空的：泡泡配置读不了也存不了（自定义泡泡整体失效）。
  path.join(DATA_DIR, 'bubble.json'),
  path.join(DSH_HOME, '.dshw-bubble.json'),
  path.join(LEGACY_WEB_DIR, '.dshw-bubble.json'),
  DATA_CANDIDATES_TAIL[0] + '.dshw-bubble.json',
  DATA_CANDIDATES_TAIL[1] + '.dshw-bubble.json',
]
// 泡泡图库(独立于角色图库):图片文件目录 + 索引
const BUBBLE_IMG_DIR_CANDIDATES = [
  // v728：同理必须有 $DSH_HOME 兜底 —— pickBubbleImgDir() 遍历失败还会取 [0]，
  // 空数组会让图库上传直接报错。
  path.join(DATA_DIR, 'bubble-imgs'),
  path.join(DSH_HOME, 'whale-bubble-imgs'),
  path.join(LEGACY_WEB_DIR, 'whale-bubble-imgs'),
  DATA_CANDIDATES_TAIL[0] + 'whale-bubble-imgs/',
  DATA_CANDIDATES_TAIL[1] + 'whale-bubble-imgs/',
]
const BUBBLE_IMG_INDEX_NAME = 'bubble-imgs.json'
// 内置默认泡泡图(语义 id → assets 文件):面板常驻可选;全新安装无用户图库时
// bubble-img.png 从内置清单回退加载。文件同时位于 package assets/ 与开发回退目录。
const DEFAULT_BUBBLE_IMGS = [
  { id: 'bimg_petpet', name: 'petpet', file: 'bubble-petpet.gif', format: 'gif' },
  { id: 'bimg_money1', name: 'money1', file: 'bubble-money1.gif', format: 'gif' },
  { id: 'bimg_rice', name: '饭饭', file: 'bubble-rice.gif', format: 'gif' },
  { id: 'bimg_sdqsz', name: 'sdqsz', file: 'bubble-sdqsz.gif', format: 'gif' },
  { id: 'bimg_13432933807881902', name: '13432933807881902', file: 'bubble-13432933807881902.gif', format: 'gif' },
  { id: 'bimg_eat', name: 'eat', file: 'bubble-eat.gif', format: 'gif' },
  { id: 'bimg_money', name: 'money', file: 'bubble-money.gif', format: 'gif' },
]
function bubbleImgFileCandidates(file) {
  return [
    path.join(PACKAGE_ROOT, 'assets', file),
  ]
}
function loadBuiltinBubbleImgBytes(def) {
  if (!def || !def.file) return null
  for (const p of bubbleImgFileCandidates(def.file)) {
    try {
      const bytes = fs.readFileSync(p)
      if (bytes && bytes.length > 0) return bytes
    } catch (err) {}
  }
  return null
}
const SOUND_SETS = {
  duck: { press: [path.join(PACKAGE_ROOT, 'assets', 'Ya1.mp3')], release: [path.join(PACKAGE_ROOT, 'assets', 'Ya2.mp3')] },
  fx1: { press: [path.join(PACKAGE_ROOT, 'assets', 'D1.mp3')], release: [path.join(PACKAGE_ROOT, 'assets', 'D2.mp3')] },
}
function soundSetFromUrl(url) {
  try {
    const q = String(url || '').split('?')[1] || ''
    const m = /(?:^|&)set=([^&]+)/.exec(q)
    return m ? decodeURIComponent(m[1]) : ''
  } catch (err) { return '' }
}
const BALANCE_URL = 'https://api.deepseek.com/user/balance'
const BALANCE_TTL_MS = 25000
// v781：账号登录路的兜底超时（毫秒）。DSH 账号服务自身默认 30s，太长会把前端 FETCH_TIMEOUT_MS(25s) 先耗掉。
const ACCOUNT_FALLBACK_MS = 5000
const RUA_GIF_CANDIDATES = [
  path.join(PACKAGE_ROOT, 'assets', 'rua.gif'),
]
// DeepSeek CNY prices per million tokens: [空闲时段价, 高峰时段价].
// 高峰时段（官方 2026-09-19 说明，见 docs 脚注 (2)）：**北京时间周一至周五（不含中国法定节假日）
// 9:00–12:00、14:00–18:00**；其余时段 —— 包括**周末、调休上班的周末、以及中国法定节假日全天** ——
// 一律按空闲时段计费。
//   时间线：2026-08-17 峰谷定价正式实施 → 2026-08-23 00:00 起周末全天谷价 →
//           2026-09-19 明确「调休上班的周末 + 法定节假日全天」也按空闲计。
// 价格来源：官方 https://api-docs.deepseek.com/zh-cn/quick_start/pricing
// 2026-09-10 起 Flash 系列降价：缓存命中 0.05→0.02、未命中 1.5→1、输出 4.5→4（高峰=空闲×2）。
// 2026-09-19 复核：价格数字与上表一致（Flash 0.02/1/4 与 0.04/2/8；Pro 0.15/4.5/13.5 与 0.30/9/27），
//           峰谷规则新增「法定节假日全天谷价」这一条，见下方 HOLIDAY_VALLEY。
const PEAK_HOURS = [
  [9, 12],
  [14, 18],
]
// Flash（正式模型名 deepseek-flash = DeepSeek-V4.1-Flash-1214）
// 2026-12-15 复核官方价格页：模型单价数字未变（Flash 0.02/0.04 · 1/2 · 4/8；Pro 0.15/0.30 · 4.5/9 · 13.5/27）；
//   Flash 已升级为 V4.1-Flash-1214，旧名 deepseek-v4-flash、deepseek-v4-flash-vision-exp 仍可调用并按 Flash 价计费；
//   新增 文件解析/OCR（1.5 元/1000 页）、TTS（3 元/万字符，限时 5 折 1.5）、ASR（0.78 元/小时，限时 5 折 0.39）—— 本插件不统计这三类。
const BASE_PRICE = { hit: [0.02, 0.04], miss: [1, 2], out: [4, 8] }
// Pro 与 Flash 的倍率**各档不同**（官方 2026-10-18 页面：缓存命中 7.5× / 未命中 4.5× / 输出 3.375×），
// 所以不要再用"Pro = Flash 的 N 倍"去推导，一律以上面的字面价目为准。
// 官方 2026-09-14 公告：V4 Pro 继续提供 API 服务、计费方式保持不变——此前"9/14 12:00 起 pro
// 请求路由到 V4.1 Flash 并按 Flash 价计费"的安排已取消，因此这里不做按日期的降级切换。
const PRO_PRICE = { hit: [0.15, 0.3], miss: [4.5, 9.0], out: [13.5, 27.0] }
const PRICING = {
  'deepseek-flash': BASE_PRICE,
  'deepseek-v4-flash-vision-exp': BASE_PRICE, // 旧名已下线,请求由 V4.1-Flash 提供,按 Flash 价计费
  'deepseek-v4-flash': BASE_PRICE, // 同上
  'deepseek-v4-pro': PRO_PRICE,
  _default: BASE_PRICE,
}
// ===== 网页搜索 / 抓取（Search / Fetch）按次计费（官方 2026-12-15 复核）=====
// 独立 Search / Fetch API：各 **5 元 / 每 1000 次成功请求**（= 0.005 元/次），HTTP 200 且产生结果才计费。
// 官方时间线：
//   · 北京时间 2026-11-01 00:00 起：经 DSH / Claude Code / Codex 调用的 Search/Fetch 开始按次收取；
//   · 北京时间 2026-11-18 12:00 起：调用模型时触发的**服务端搜索 / 网页抓取不再单独计费**，工具返回内容
//     拼进上下文按模型 Token 计费（服务端工具含联网工具、Anthropic/Responses 的 web_search，以及
//     DSH「网页搜索提供方」=「DeepSeek 服务端搜索」或「自动（默认）」）。独立 Search/Fetch API 仍按次收费
//     （例如 DSH 中「网页搜索提供方」=「DeepSeek Search API」时走的就是独立 API）。
// 我们只能从会话事件看到"工具被调用"（tool/call），拿不到服务端那一次是否成功、也分不清用的是服务端工具
//   还是独立 Search API ⇒ 只在官方按次计费的窗口 [2026-11-01 00:00, 2026-11-18 12:00) 内按调用次数计费，
//   之后按官方默认口径（服务端搜索，只计 token）恒为 0，避免把免费的服务端搜索算成付费。
// 生效窗口之外恒为 0 ⇒ 引入这段代码不改变任何现有金额。
const SEARCH_FEE_CNY_PER_CALL = 0.005
const SEARCH_FEE_FROM_SEC = Math.floor(Date.UTC(2026, 10, 1, 0, 0, 0) / 1000) - 8 * 3600 // 北京时间 2026-11-01 00:00
const SEARCH_FEE_UNTIL_SEC = Math.floor(Date.UTC(2026, 10, 18, 12, 0, 0) / 1000) - 8 * 3600 // 北京时间 2026-11-18 12:00（此后服务端搜索/抓取不再单独计费）
const SEARCH_TOOL_NAMES = { web_search: 1, web_fetch: 1 }
function isFreeOrLocalModel(model) {
  const m = String(model || '').toLowerCase()
  if (!m) return true
  // 本地/免费模型标识（#271）：ollama / lm-studio / llama.cpp / localhost / :free 等
  if (/(^|[:/\-_.])(ollama|lmstudio|lm-studio|llama\.cpp|vllm|localhost|127\.0\.0\.1)([:/\-_.]|$)/.test(m)) return true
  if (/:free\b/.test(m) || /-free\b/.test(m)) return true
  return false
}
function priceFor(model, provider, account, free) {
  if (free) return null
  const m = String(model || '').toLowerCase()
  if (account?.price) {
    const pr = account.price
    const rate = pr.cur === 'USD' ? Number(pr.rate) : 1
    if (!Number.isFinite(rate) || rate <= 0) return null
    const unit = k => Array(2).fill((Number(pr[k]) || 0) * rate)
    return {hit:unit('hit'), miss:unit('miss'), out:unit('out')}
  }
  // 明确来自其他渠道的同名模型，不能直接套用官方价格。
  if ((provider && provider !== 'deepseek') || (account && account.provider !== 'deepseek')) return null
  for (const key of Object.keys(PRICING)) {
    if (key === '_default') continue
    if (m.indexOf(key) !== -1) return PRICING[key]
  }
  // 仅 DeepSeek 未列名模型按 Flash 价兜底；其它未知模型不估算（避免把本地/第三方模型按 DeepSeek 价误计费）
  if (m.indexOf('deepseek') !== -1) return PRICING._default
  return null
}
// bucket time is an epoch second; derive the Beijing local hour to pick peak vs off-peak price.
// 2026-08-23 起（北京时间）周末（周六/周日）全天按谷价；生效时刻之前的历史
// 分桶仍按旧规则计价，所以周末判定带生效分界。
const WEEKEND_VALLEY_FROM_SEC = Math.floor(Date.UTC(2026, 7, 22, 16, 0, 0) / 1000) // = 北京时间 2026-08-23 00:00
// ===== 法定节假日全天谷价（官方 2026-09-19 说明）=====
// 依据：《国务院办公厅关于 2026 年部分节假日安排的通知》（国办发明电〔2025〕7 号，2025-11-04）
//       + 《国务院办公厅关于 2027 年部分节假日安排的通知》（国办发明电〔2026〕10 号，2026-11-05）
//       + DeepSeek API 官方计费脚注「周一至周五（不含中国法定节假日）…其余时段，包括周末及
//       中国法定节假日全天均为空闲时段」。
// 只需列**放假**的日期：调休上班日全部落在周末（2026 年为 1/4、2/14、2/28、5/9、9/20、10/10；
//   2027 年为 1/31、2/14、5/8、9/26、10/9），按"周末也算谷价"的规则本来就是谷价，无需单列。
// ⚠️ **每年 11 月国务院发布次年安排后，必须在这里补下一年的日期**（探针 `_peak-holiday-check.mjs`
// 会检查当年是否已覆盖并给出提醒）。
const HOLIDAY_VALLEY = {
  '2026-01-01': 1, '2026-01-02': 1, '2026-01-03': 1, // 元旦 1/1–1/3（1/4 周日上班）
  '2026-02-15': 1, '2026-02-16': 1, '2026-02-17': 1, '2026-02-18': 1, '2026-02-19': 1, // 春节 2/15–2/23（9 天）
  '2026-02-20': 1, '2026-02-21': 1, '2026-02-22': 1, '2026-02-23': 1,
  '2026-04-04': 1, '2026-04-05': 1, '2026-04-06': 1, // 清明 4/4–4/6
  '2026-05-01': 1, '2026-05-02': 1, '2026-05-03': 1, '2026-05-04': 1, '2026-05-05': 1, // 劳动节 5/1–5/5（5/9 周六上班）
  '2026-06-19': 1, '2026-06-20': 1, '2026-06-21': 1, // 端午 6/19–6/21
  '2026-09-25': 1, '2026-09-26': 1, '2026-09-27': 1, // 中秋 9/25–9/27
  '2026-10-01': 1, '2026-10-02': 1, '2026-10-03': 1, '2026-10-04': 1, // 国庆 10/1–10/7（9/20 周日、10/10 周六上班）
  '2026-10-05': 1, '2026-10-06': 1, '2026-10-07': 1,
  // —— 2027 年（国办发明电〔2026〕10 号：共 29 天）——
  '2027-01-01': 1, '2027-01-02': 1, '2027-01-03': 1, // 元旦 1/1–1/3（3 天）
  '2027-02-05': 1, '2027-02-06': 1, '2027-02-07': 1, '2027-02-08': 1, '2027-02-09': 1, // 春节 2/5–2/13（9 天；1/31 周日、2/14 周日上班）
  '2027-02-10': 1, '2027-02-11': 1, '2027-02-12': 1, '2027-02-13': 1,
  '2027-04-03': 1, '2027-04-04': 1, '2027-04-05': 1, // 清明 4/3–4/5（3 天）
  '2027-05-01': 1, '2027-05-02': 1, '2027-05-03': 1, '2027-05-04': 1, '2027-05-05': 1, // 劳动节 5/1–5/5（5 天；5/8 周六上班）
  '2027-06-09': 1, // 端午 6/9（1 天）
  '2027-09-15': 1, // 中秋 9/15（1 天）
  '2027-10-01': 1, '2027-10-02': 1, '2027-10-03': 1, '2027-10-04': 1, // 国庆 10/1–10/7（7 天；9/26 周日、10/9 周六上班）
  '2027-10-05': 1, '2027-10-06': 1, '2027-10-07': 1,
}
// 这条规则自 2026-09-19 起生效（此前历史分桶按旧规则计价）。2026 年内落在 8/17（峰谷机制实施）
// 与 9/19 之间没有任何"工作日的法定节假日"，所以对 2026 年的账目没有影响；次年（2027）之后
// 整年的节假日都会走到这个分支。
const HOLIDAY_VALLEY_FROM_SEC = Math.floor(Date.UTC(2026, 8, 18, 16, 0, 0) / 1000) // = 北京时间 2026-09-19 00:00
// 下发给前端（挂件）的节假日清单：前端「时段倒计时」也要按节假日算下一切换点，
// 而前端无法自己知道法定安排，所以由宿主单一来源下发。每次 /dsh-whale/balance 都会带上。
const HOLIDAY_VALLEY_LIST = Object.keys(HOLIDAY_VALLEY).sort()
function isHolidayValley(bjDate) {
  try {
    return !!HOLIDAY_VALLEY[bjDate.toISOString().slice(0, 10)]
  } catch (err) { return false }
}
function isPeakTime(timeSec) {
  if (!isFinite(Number(timeSec))) return false
  const n = Number(timeSec)
  const bj = new Date(n * 1000 + 8 * 3600 * 1000)
  if (n >= WEEKEND_VALLEY_FROM_SEC) {
    const dow = bj.getUTCDay() // 0=周日 6=周六（bj 按 UTC 读即为北京日历日）
    if (dow === 0 || dow === 6) return false
  }
  // 法定节假日全天谷价（含调休放假的工作日）
  if (n >= HOLIDAY_VALLEY_FROM_SEC && isHolidayValley(bj)) return false
  const hour = bj.getUTCHours()
  for (const [start, end] of PEAK_HOURS) {
    if (hour >= start && hour < end) return true
  }
  return false
}
// 下一个峰谷切换时刻（epoch 秒）：与 isPeakTime 完全同源（含周末 + 法定节假日规则）。
// 只需扫北京时间的小时边界 0/9/12/14/18 点；最长假期（春节 9 天）也只到第 9 天，
// 这里扫 12 天留足余量。返回 null 表示 12 天内没有切换点（当前规则下不会发生），
// 由前端回退到自己的本地推算。
function nextPeakChangeAt(timeSec) {
  const n = Number(timeSec)
  if (!isFinite(n)) return null
  const cur = isPeakTime(n)
  const day0 = Math.floor((n + 8 * 3600) / 86400) * 86400 // 北京当日 00:00（在 +8h 平移坐标系里）
  for (let d = 0; d <= 12; d++) {
    for (const edge of [0, 9, 12, 14, 18]) {
      const cand = day0 + d * 86400 + edge * 3600 - 8 * 3600
      if (cand <= n + 1) continue
      if (isPeakTime(cand) !== cur) return cand
    }
  }
  return null
}

const JSON_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Access-Control-Allow-Origin': '*',
  'Cache-Control': 'no-store',
}

// 浏览器端挂件代码已拆分为独立文件 whale-widget.js(与本文件同目录),
// 不再内嵌模板字面量:可直接 node --check / IDE 高亮,改 widget 后硬刷新页面即生效(无需重启 DSH)。
// 每次请求按 mtime 判断是否需要重读,避免常驻缓存导致改了不生效。
const WIDGET_FILE_CANDIDATES = [
  path.join(path.dirname(fileURLToPath(import.meta.url)), 'whale-widget.js'),
  path.join(PACKAGE_ROOT, 'whale-widget.js'),
  path.join(PACKAGE_ROOT, 'assets', 'whale-widget.js'),
]
let widgetJsCache = null // { text, mtimeMs }
function loadWidgetJs() {
  for (const p of WIDGET_FILE_CANDIDATES) {
    try {
      const st = fs.statSync(p)
      if (widgetJsCache && widgetJsCache.mtimeMs === st.mtimeMs) return widgetJsCache.text
      const text = fs.readFileSync(p, 'utf8')
      widgetJsCache = { text, mtimeMs: st.mtimeMs }
      return text
    } catch (err) {}
  }
  return widgetJsCache ? widgetJsCache.text : ''
}

export default {
  name: 'whale-balance-widget',
  // v758：**有意去掉对象级 `inject: ['webServer','credentials','connection']`**（issue #154 的隐患面）。
  // 对象级 inject 会把整个 apply() 推迟到三个服务就绪之后；而桌面端的注入表是**宿主启动时一次性
  // 收集**的（`dsh-desktop-host`：`collectIndexInjections()` → IPC → 渲染层），订阅一旦晚于那次收集，
  // 这一行就永远进不了表 = 桌面端挂件完全不出现（#152/#153 那位报告人无法稳定复现的正是这个竞态）。
  // 现在 apply() 立刻执行、**第一件事就是注册注入行**（它不依赖任何服务），其余逻辑原样放进
  // `root.inject([...], cb)` 局部等待 —— 语义与原来的对象级 inject 等价，但行的注册不再被推迟。
  apply(root) {
    // v0.26：迁移 v3（旧布局整树备份 + schema 升级 + 静默搬入 whale-widget/；幂等；失败只记录状态/告警，不阻塞宿主启动）
    let migration = ensureMigrated(DSH_HOME)
    if (migration.status === 'failed') console.warn('[whale-ledger] 迁移未完成，暂停归档并保留新增明细', migration.error)
    // 迁移后确保统一目录及素材子目录存在（新装也创建；旧用户迁移后自然存在）
    try {
      fs.mkdirSync(path.join(DATA_DIR, 'roles'), { recursive: true })
      fs.mkdirSync(path.join(DATA_DIR, 'audio'), { recursive: true })
      fs.mkdirSync(path.join(DATA_DIR, 'bubble-imgs'), { recursive: true })
    } catch (err) {}
    // 其余逻辑：等齐服务后再跑（Web/桌面端统一由宿主 webServer 注册路由，客户端自行加载 widget.js）
    root.inject(['webServer', 'credentials', 'connection'], (ctx) => {
    const disposers = []
    const desktopRoutes = new Map()
    function disposeAll() {
      for (const release of disposers.splice(0).reverse()) {
        try { release() } catch (err) { console.warn('[whale] 清理失败', err.message) }
      }
      desktopRoutes.clear()
    }
    ctx.effect(() => disposeAll)
    try { startWidget() } catch (err) { disposeAll(); throw err }

    function startWidget() {
    // —— 浏览器信任栅栏（issue #92 建立，issue #136 补 fail-closed）——
    // dsh 的 connection 服务提供 requestRejection(req)：Host/Origin 被伪造（DNS 重绑定）或未认证的
    // 请求必须被拒。**但这个方法在较老的 dsh 上不存在**（#136 实测：0.1.5-rc.2/rc.3 有、0.1.0-rc.3 没有），
    // 而旧实现在"服务缺失"与"栅栏自己抛异常"两条路径上都是 fail-open（放行）—— 于是 22 条 /dsh-whale/*
    // 路由会**集体**失去校验：伪造 Host 可读写、普通跨站 POST 可直接写配置，而 api-models.json 还连着
    // ctx.credentials（可 set/delete key）。现在改成三层：
    //   ① **插件自己的轻量校验**（永远先跑；正常浏览器与本地脚本都不受影响）：
    //      Host 必须是回环权威或 DSHW_TRUSTED_HOSTS 里显式声明的，`Sec-Fetch-Site: cross-site` 一律拒，
    //      带 Origin 时必须与 Host 同源；
    //   ② 宿主栅栏可用 → **委托**它（不重写它的语义：它里面还有一层浏览器鉴权 401），返回码照用；
    //      **它抛异常则按拒绝处理**（旧实现这条路径静默放行，且连 warn 都没有）；
    //   ③ 宿主栅栏不可用 → 只靠 ①，并在**插件加载时**就打一条醒目 warn（不是等第一次请求才打）。
    const TRUSTED_AUTHORITIES = String(process.env.DSHW_TRUSTED_HOSTS || '')
      .split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)
    // 只认回环：localhost / *.localhost / 127.0.0.0/8（逐段校验，防 `127.0.0.1.evil.com` 这类相似域名）/ ::1
    function isLoopbackHostname(hn) {
      const h = String(hn || '').toLowerCase().replace(/^\[/, '').replace(/\]$/, '')
      if (!h) return false
      if (h === 'localhost' || h.endsWith('.localhost')) return true
      if (h === '::1') return true
      const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h)
      if (!m) return false
      if (Number(m[1]) !== 127) return false
      return [m[2], m[3], m[4]].every((x) => Number(x) <= 255)
    }
    // 通过 → null；否则返回应当拒绝的状态码。
    // opts.fenceAvailable：宿主栅栏此刻可用时，**非回环 Host 交给它判** —— 它知道 dsh 自己的
    // `--trusted-host` 声明了谁；我们只在"确实没有栅栏"时才回落到 DSHW_TRUSTED_HOSTS。
    // （0.3.11 把自校验放在委托之前，导致宿主已信任的权威在插件这边被 403，见 issue #136 后续的 A/B。）
    function selfRejection(req, opts) {
      try {
        const headers = (req && req.headers) || {}
        let hostUrl = null
        try { hostUrl = new URL('http://' + String(headers.host || '')) } catch (err) { return 403 } // 缺 Host / 畸形 → 拒
        const hostname = hostUrl.hostname
        const authority = hostUrl.host
        if (!isLoopbackHostname(hostname)) {
          const listed = TRUSTED_AUTHORITIES.some((e) => (e.indexOf(':') >= 0 ? e === authority.toLowerCase() : e === hostname.toLowerCase()))
          const fenceAvailable = !!(opts && opts.fenceAvailable)
          if (!listed && !fenceAvailable) return 403
        }
        // 下面两条与"信任列表"无关，任何情况下都执行：跨站标记、Origin 与 Host 不同源。
        const site = String(headers['sec-fetch-site'] || '').toLowerCase()
        if (site === 'cross-site') return 403
        const origin = headers.origin
        if (typeof origin === 'string' && origin && origin !== 'null') {
          let originUrl = null
          try { originUrl = new URL(origin) } catch (err) { return 403 }
          if (originUrl.host.toLowerCase() !== authority.toLowerCase()) return 403
        }
        return null
      } catch (err) { return 403 } // 校验器自身出错 → 拒绝（fail-closed）
    }
    function connectionService() {
      try { return ctx.get('connection') || ctx.connection || null } catch (err) { return null }
    }
    function connectionFence() {
      const conn = connectionService()
      return conn && typeof conn.requestRejection === 'function' ? conn : null
    }
    // 0.3.x 起宿主在 webServer 层做准入（connection.admit）并可能有 requestRejection：
    // 只要宿主提供任一栅栏能力，就视作"宿主栅栏可用"，不再因非回环 Host 误拒 trusted-host 只读请求。
    function hostFenceAvailable() {
      const conn = connectionService()
      return !!(conn && (typeof conn.requestRejection === 'function' || typeof conn.admit === 'function'))
    }
    if (!hostFenceAvailable()) {
      try {
        console.warn('[whale-balance] 宿主信任栅栏不可用（connection.requestRejection 缺失）：已启用插件自带的回环/同源校验，'
          + '所有路由（含写接口）仍受它保护；若本机 dsh 部署在非回环地址（反代/局域网），请用环境变量 '
          + 'DSHW_TRUSTED_HOSTS 声明允许的 Host（逗号分隔，可带端口）。')
      } catch (err) {}
    }
    // v761（安全修复 S1）：**写请求（POST/PUT/PATCH/DELETE）必须来自本机（回环）**。
    // 为什么：任意持有 DSH Web 会话的人都能 `POST /dsh-whale/api-models.json` 写一个自定义模型，
    // 而余额 / 探活 / 额度会**带着解析出来的真实凭据**去请求模型里那个 URL ⇒ 凭据外带。
    // 「改配置」等于「决定把凭据发往哪里」，所以它必须与"坐在这台机器前"绑定；
    // **只读接口不受影响**（局域网里仍能正常看挂件）。
    // 运维若确实需要远端管理，显式声明 DSHW_ADMIN_HOSTS（逗号分隔，可带端口），默认为空。
    const ADMIN_AUTHORITIES = String(process.env.DSHW_ADMIN_HOSTS || '')
      .split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)
    const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])
    function writeRejection(req) {
      try {
        const method = String((req && req.method) || 'GET').toUpperCase()
        if (!WRITE_METHODS.has(method)) return null
        const headers = (req && req.headers) || {}
        let hostUrl = null
        try { hostUrl = new URL('http://' + String(headers.host || '')) } catch (err) { return 403 }
        if (isLoopbackHostname(hostUrl.hostname)) return null
        const authority = hostUrl.host.toLowerCase()
        const hostname = hostUrl.hostname.toLowerCase()
        if (ADMIN_AUTHORITIES.some((e) => (e.indexOf(':') >= 0 ? e === authority : e === hostname))) return null
        if (!writeRejection.warned) {
          writeRejection.warned = true
          try {
            console.warn('[whale-balance] 已拒绝一个来自非本机的**写请求**（Host=' + authority + '）。'
              + '自 0.3.15 起，配置与凭据的改动只能在**本机**（回环地址）打开界面进行 —— '
              + '否则任何拿到 Web 会话的人都能把凭据改指向自己的服务器，从而把真实 API key 带走。'
              + '确需远端管理，请用环境变量 DSHW_ADMIN_HOSTS 声明允许的管理主机。')
          } catch (err) {}
        }
        return 403
      } catch (err) { return 403 } // 自身出错 → 拒绝（fail-closed）
    }
    function rejected(req, res) {
      const deny = (code) => {
        try { res.statusCode = code || 403; res.end() } catch (err) {}
        return true
      }
      const conn = connectionFence()
      // 先算栅栏可用性，再自校验：非回环 Host 在"栅栏可用"时交给栅栏判（它知道 --trusted-host）
      const self = selfRejection(req, { fenceAvailable: hostFenceAvailable() })
      if (self !== null) return deny(self)
      // v761（安全修复 S1）：写完再放行 —— 读请求不受影响
      const write = writeRejection(req)
      if (write !== null) return deny(write)
      if (!conn) return false // 已通过自校验；没有宿主 requestRejection 可委托（0.3.x 的 webServer 准入已执行）
      let code
      try {
        code = conn.requestRejection(req)
      } catch (err) {
        // 旧实现这里是 `return false`：栅栏自己抛异常被当成"没被拒"而静默放行（#136 的第二条路径）
        if (!rejected.warned) {
          rejected.warned = true
          try { console.warn('[whale-balance] 信任栅栏抛异常，已按拒绝处理：' + String((err && err.message) || err)) } catch (e2) {}
        }
        return deny(403)
      }
      if (code === undefined || code === null || code === false) return false
      return deny(typeof code === 'number' ? code : 403)
    }
    // 统一注册入口：所有路由自动套上信任栅栏
    function registerRoute(route) {
      const inner = route && route.handler
      const wrapped = Object.assign({}, route, {
        handler: async (req, res) => {
          if (rejected(req, res)) return
          return inner(req, res)
        },
      })
      const dispose = ctx.webServer.register(wrapped)
      desktopRoutes.set(route.path,route.handler)
      return dispose
    }
    let imageBytes = null
    const clock = networkClock()
    let balanceCache = null
    let balanceInFlight = null
    let gifBytes = null
    // 每轮对话消耗统计：按 (session.id, turn) 分桶聚合，完成后写入 lastTurn。
    // 用 Map 分桶避免主会话与子代理（spawn/fork）并行时串账。
    const turnAggs = new Map() // 按会话分轮，每轮内再按渠道和模型归集
    // 每会话的「网页搜索 / 抓取」调用次数（按轮结算后清零；见文件头的 SEARCH_FEE_* 说明）
    const searchCalls = new Map() // sessionId -> { search, fetch }
    let lastTurn = null // { turn, amount, tokens, ts }
    let lastAnnouncedTurn = null // 静音子会话仍记账，但不可替换尚未被轮询的主会话通知
    let lastTurnSeq = 0
    const turnNotices = new Map() // 最近 128 轮独立领取，支持同一次轮询内多个会话结束
    const desktop = desktopSupervisor({
      root: PACKAGE_ROOT, routes: desktopRoutes, readSize: readSizeConfig,
      selectRole,
      placementFile: path.join(DATA_DIR, 'desktop-position.json'),
      saveSize: patch => writeSizeConfig(mergeSizeConfig(normalizeSizeConfig(readSizeConfig(true) || {}), patch)),
    })
    disposers.push(desktop.dispose)
    disposers.push(registerRoute({kind:'exact', path: '/dsh-whale/desktop.json', handler: desktop.handler}))

    // 持久化 seq：热重载/重启后 seq 继续递增，前端不会把新轮次误判为旧轮次
    function readTurnSeq() {
      for (const p of TURN_FILE_CANDIDATES) {
        try {
          const parsed = JSON.parse(fs.readFileSync(p, 'utf8'))
          if (parsed && typeof parsed.seq === 'number' && parsed.seq >= 0) return parsed.seq
        } catch (err) {}
      }
      return 0
    }
    function writeTurnSeq(seq) {
      const body = JSON.stringify({ seq, updatedAt: new Date().toISOString() })
      for (const p of TURN_FILE_CANDIDATES) {
        try { fs.writeFileSync(p, body, 'utf8'); return } catch (err) {}
      }
    }
    lastTurnSeq = readTurnSeq()

    // 取走该会话本轮累计的「网页搜索/抓取」费用（并清零计数）。
    // 只在官方按次计费窗口 [2026-11-01 00:00, 2026-11-18 12:00) 内产生金额；窗口外恒为 0
    //   （之前官方豁免；之后服务端搜索/抓取不再单独计费，只计模型 token）。
    function takeSearchFee(sessionId) {
      const c = searchCalls.get(sessionId)
      searchCalls.delete(sessionId)
      if (!c) return 0
      const nowSec = Math.floor(clock.now() / 1000)
      if (nowSec < SEARCH_FEE_FROM_SEC || nowSec >= SEARCH_FEE_UNTIL_SEC) return 0
      const n = (Number(c.search) || 0) + (Number(c.fetch) || 0)
      return n > 0 ? preciseMoney(n * SEARCH_FEE_CNY_PER_CALL) : 0
    }
    // 使用完整 ID 匹配，不把其他厂商的 qwen、llama 等同名系列计成本地。
    function localModelFor(id, models) {
      if (!id) return null
      const key = String(id).trim().toLowerCase()
      return models.find(m => m?.provider === 'local' && Array.isArray(m.matchIds) &&
        m.matchIds.some(x => String(x).trim().toLowerCase() === key))
    }
    function localSavings(model, usage, off) {
      const price = model.price || {}
      const rate = price.cur === 'USD' ? Number(price.rate) : 1
      const unit = k => price[k] == null ? PRICING._default[k][off] : Number(price[k])*rate
      return preciseMoney((usage.cacheRead*unit('hit') + (usage.input+usage.cacheWrite)*unit('miss') + usage.output*unit('out'))/1e6)
    }
    function finalizeTurn(sessionId, endedAt) {
      const agg = turnAggs.get(sessionId)
      const searchFee = takeSearchFee(sessionId)
      const hasMoney = !!(agg && (agg.cost > 0 || searchFee > 0))
      const localId = !hasMoney && agg?.localId
      if (agg && (hasMoney || agg.tokens > 0 || localId || agg.remote)) {
        const rows = []
        for (const row of agg.rows.values()) {
          rows.push({...row, ts:agg.lastTs})
          if (row.accountId) apiAttributeEvent(row.accountId,row.cost,row.tokens,row.saved)
        }
        // 网页搜索/抓取费用**单列一条**用量事件：它没有模型归属，单列后
        //   · 面板「模型明细」里能看到这一行（口径透明）；
        //   · 今日已用 / 7 天 / 全部记录的合计自然包含它。
        if (searchFee > 0) rows.push({ ts: agg.lastTs, model: '网页搜索/抓取', cost: searchFee, tokens: 0 })
        if (rows.length) journal.append(rows.map(usageEventRow))
        // 先完成记账，后续本地模型提示即便读取设置失败也不影响这一轮。
        turnAggs.delete(sessionId)
        // v862/v862b：子智能体的会话**照常记账**（金额与用量事件都写），
        //   只在「子智能体完成时不提示」开着时跳过 lastTurnSeq ⇒ 前端不会因为它响提示音。
        const isSub = subagentSessions.has(String(sessionId || '')) && subagentMuteOn()
        // 无单价的第三方模型也需要按轮次领取结束音，但不能虚构零元账单。
        if (hasMoney || localId || agg.remote) {
          lastTurn = {
            ...(!hasMoney && !localId ? {soundOnly:true} : {}),
            ...(localId ? {localId, saved: agg.savings?.[localId] || 0, localTurn: readUsageSettings().models[localId]?.localTurn || {}} : {}),
            sessionName: sessionTitles.get(sessionId) || '',
            durationMs: Number.isFinite(agg.startedAt) && endedAt >= agg.startedAt ? endedAt - agg.startedAt : null,
            turn: agg.turn,
            amount: addMoney(agg.cost, searchFee),
            tokens: agg.tokens,
            ts: agg.lastTs,
            searchFee,
            model: agg.paidModel || agg.lastModel || '',
            provider: agg.paidModel ? agg.paidProvider : agg.lastProvider,
            currency: 'CNY',
            usage: agg.usage || { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, reasoning: 0, total: agg.tokens || 0 },
          }
          if (!isSub) {
            lastAnnouncedTurn = lastTurn
            lastTurnSeq++
            turnNotices.set(lastTurnSeq, {turn:lastTurn, claimed:false})
            if (turnNotices.size > 128) turnNotices.delete(turnNotices.keys().next().value)
            writeTurnSeq(lastTurnSeq)
          }
        }
      } else {
        turnAggs.delete(sessionId)
      }
    }
    // 监听会话事件流：assistant/message 携带每步真实 usage，按 (session,turn) 聚合；
    // turn/end 时结算该会话本轮并写入 lastTurn
    function handleSessionEvent(sessionId, event) {
      try {
        const type = event && event.type
        const d = event && event.data
        if (!d || typeof d !== 'object') return
        if (type === 'turn/end') {
          const active = turnAggs.get(sessionId)
          if (active && d.turn != null && Number(d.turn) !== active.turn) return
          finalizeTurn(sessionId, Number.isFinite(event.time) ? event.time : Date.now())
          return
        }
        const starting = type === 'turn/start'
        if (!starting && type !== 'assistant/message') return
        const turn = Number(d.turn)
        const src = d.message?.source || {}
        const model = String(src.model || '').trim()
        const provider = typeof src.provider === 'string' ? src.provider.trim().toLowerCase() : ''
        const providerLabel = /^[\p{L}\p{N}_. -]{1,80}$/u.test(provider) ? provider : ''
        const {account,local,localSource,price:p} = model ? billingSource(model,provider) : {}
        const usage = d.usage || (local || (provider && model && !localSource) ? {} : null)
        if (!isFinite(turn) || (!starting && (!usage || typeof usage !== 'object'))) return
        let agg = turnAggs.get(sessionId)
        if (!agg || agg.turn !== turn) {
          if (agg) finalizeTurn(sessionId)
          agg = {
            turn, cost: 0, tokens: 0, rows: new Map(),
            usage: null, lastModel: '', lastTs: clock.now(),
          }
          turnAggs.set(sessionId, agg)
        }
        // 从 DSH 轮次开始到结束计时，包含中间工具调用及等待用户的时间。
        if (starting) {
          if (agg.startedAt == null) agg.startedAt = Number.isFinite(event.time) ? event.time : Date.now()
          return
        }
        const input = Number(usage.uncachedInputTokens ?? usage.inputTokens) || 0
        const cache = Number(usage.cacheReadTokens) || 0
        // #369：cacheWriteTokens 以前被忽略 ⇒ 账本 tokens 与费用低估；现在单列计入
        const cacheWrite = Number(usage.cacheWriteTokens) || 0
        const output = Number(usage.outputTokens) || 0
        const reasoning = Number(usage.reasoningTokens) || 0
        // 口径修正（issue #89 / PR #83）：dsh 保证 reasoningTokens ⊆ outputTokens
        // （见 dsh-token-meter 的校验 reasoningTokens > outputTokens 即判非法），
        // 所以 reasoning 不能再单独累加 —— 否则输出侧按输出价被重复计费（实测偏高约一倍）。
        const outputBilled = output // DSH outputTokens already includes reasoningTokens.
        const toks = input + cache + cacheWrite + outputBilled
        agg.tokens += toks
        if (!agg.usage) agg.usage = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, reasoning: 0, total: 0 }
        agg.usage.input += input
        agg.usage.cacheRead += cache
        agg.usage.cacheWrite += cacheWrite
        agg.usage.output += output
        agg.usage.reasoning += reasoning
        agg.usage.total += toks
        // 定价换算（CNY/百万 token；缓存命中=输入价，其余按各自档位），并按模型拆分
        if (model) {
          agg.lastModel = model
          agg.lastProvider = providerLabel
          agg.localId = local?.id
          if (!localSource && !local) agg.remote = true
        }
        const off = isPeakTime(Math.floor(clock.now() / 1000)) ? 1 : 0
        let costMsg = 0
        if (p) {
          // #369：cacheWrite 按未命中输入价计（此前漏计）
          costMsg = (cache / 1e6) * p.hit[off] + ((input + cacheWrite) / 1e6) * p.miss[off] + (outputBilled / 1e6) * p.out[off]
        }
        if (!toks && !costMsg && !local) return
        const key = JSON.stringify([provider,model,account?.id])
        let row = agg.rows.get(key)
        if (!row) {
          row = {model:model || '未知',provider:providerLabel,accountId:account?.id,cost:0,tokens:0,saved:0,
            input:0,cacheRead:0,cacheWrite:0,output:0,reasoning:0}
          agg.rows.set(key,row)
        }
        if (local) {
          const saved = localSavings(local,{input,cacheRead:cache,cacheWrite,output},off)
          agg.savings ||= Object.create(null)
          agg.savings[local.id] = addMoney(agg.savings[local.id] || 0,saved)
          row.saved = addMoney(row.saved,saved)
        }
        if (costMsg > 0) {
          agg.paidModel = model
          agg.paidProvider = providerLabel
        }
        agg.cost = addMoney(agg.cost,costMsg)
        row.cost = addMoney(row.cost,costMsg)
        row.tokens += toks
        row.input += input; row.cacheRead += cache; row.cacheWrite += cacheWrite
        row.output += output; row.reasoning += reasoning
        agg.lastTs = clock.now()
      } catch (err) {}
    }

    // v761（issue #161 / 全局音效设置）：**等待用户交互**的挂起状态。
    // 为什么需要它：`ask_user_question` 是一次**挂起**的工具调用 —— 模型发出后 DSH 追加 `tool/call`
    // 然后等你点，等待期间 `last-turn.json` 的 `seq` 不变、`turn/end` 也不会来，所以「任务结束音」
    // 覆盖不到这两个时刻；`turn/end.reason` 里也没有可用信号（`blocked` 是 agent-loop preStep 被 reject，
    // 与用户提问无关）。按会话、类型和请求标识隔离，等待事件在解决或会话结束后移除。
    const waitState = { sessionName: "" }
    const waits = new Map()
    let waitCounter = 0
    function addWait(session, kind, id, turn, ts) {
      if (id && [...waits.values()].some(w => w.session === session && w.kind === kind && w.id === id)) return
      const key = ts.toString(36) + '-' + (++waitCounter)
      waits.set(key, {key, session, kind, id:id || key, turn, ts, claimed:false})
    }
    function clearWaits(session, kind, id, turn) {
      for (const [key,w] of waits) {
        if (w.session !== session || (kind && kind !== w.kind) || (id && id !== w.id)) continue
        if (turn != null && w.turn != null && w.turn !== turn) continue
        waits.delete(key)
      }
    }
    // 轮次和挂起可能来自不同对话，不能共用最近一次收到的标题。
    const sessionTitles = new Map()
    const WAIT_QUESTION_TOOL = 'ask_user_question'
    // v761：对话名的**权威来源** —— DSH 的 `sessionTitle` 服务。
    // `sessionTitle.get(session)` 是「折叠会话日志」得来的（其文档原话：Read the latest folded title
    // from one live or replayed session）⇒ **对本插件启动之前就已写入的标题同样有效**，
    // 而只监听 `session/title` 事件只能拿到"启动之后新增/更新"的标题。
    // 全程判空 + try/catch：老宿主没有这个服务时静默回落，绝不因此影响挂起跟踪。
    function titleFromService(session) {
      try {
        const svc = typeof ctx.get === 'function' ? ctx.get('sessionTitle') : null
        if (!svc || typeof svc.get !== 'function' || !session) return ''
        const snap = svc.get(session)
        const ti = typeof snap === 'string' ? snap : (snap && (snap.title || snap.text))
        return String(ti == null ? '' : ti).trim().slice(0, 120)
      } catch (err) { return '' }
    }

    function pickSessionName(session) {
      try {
        if (!session || typeof session !== 'object') return ''
        const cands = [session.name, session.title, session.label,
          session.summary && session.summary.title, session.summary && session.summary.name,
          session.meta && session.meta.title, session.meta && session.meta.name]
        for (const c of cands) { const s = String(c == null ? '' : c).trim(); if (s) return s.slice(0, 120) }
      } catch (err) {}
      return ''
    }
    // 提取 callId / approval id（字段位置随 DSH 版本略有差异，全都兜一遍）
    function eventCallId(event) {
      try {
        const d = (event && event.data) || {}
        const msg = d.message || {}
        const list = Array.isArray(msg.content) ? msg.content : []
        for (const c of list) if (c && (c.toolCallId || c.tool_call_id)) return String(c.toolCallId || c.tool_call_id)
        // DSH 实际把 callId 放在 event.data.message.callId 上（tool/result 的 payload 是 {turn,step,message}）。
        // 读出它能让「按 callId 精确解除」生效；读不到时下面的兜底逻辑仍会清空挂起
        // （挂起期间那一轮正卡在等用户回答，不会有别的 tool/result）。
        if (msg && (msg.callId || msg.toolCallId || msg.tool_call_id)) return String(msg.callId || msg.toolCallId || msg.tool_call_id)
        return String(d.callId || d.call_id || d.toolCallId || d.id || '')
      } catch (err) { return '' }
    }
    function notePendingEvent(sid, event, session) {
      try {
        const type = String((event && event.type) || '')
        const data = (event && event.data) || {}
        const now = Date.now()
        const turn = data.turn ?? turnAggs.get(sid)?.turn
        // v761：**对话名**有两个来源 —— ① `session/title` 事件（DSH 会话标题本身就是一条日志事件：
        //   `session.append("session/title", { title, messageSeqs, source })`，投影键 title 由它折叠而来；
        //   本插件已监听 session/event ⇒ 直接取 event.data.title，不需要任何新服务）；
        //   ② `session` 对象上的 name/title 等字段（不同 DSH 版本可能有、也可能没有）。
        //   ⚠️ 必须放在 type/data 声明**之后** —— 放前面会撞 const 的暂时性死区（TDZ），
        //   抛 ReferenceError 后被外层 try/catch 静默吞掉 ⇒ 整个挂起跟踪失效（本批真踩过）。
        const name = type === 'session/title'
          ? String(data.title ?? '').trim().slice(0, 120)
          : titleFromService(session) || sessionTitles.get(sid) || pickSessionName(session)
        if (name) {
          sessionTitles.set(sid, name)
          waitState.sessionName = name
        } else sessionTitles.delete(sid)
        if (type === 'session/title') return
        if (type === 'tool/call') {
          const tname = String(data.name || data.toolName || '')
          // 网页搜索 / 抓取：按次计费（生效日之前只是计数、不产生金额）
          if (SEARCH_TOOL_NAMES[tname]) {
            const cur = searchCalls.get(sid) || { search: 0, fetch: 0 }
            if (tname === 'web_fetch') cur.fetch = (Number(cur.fetch) || 0) + 1
            else cur.search = (Number(cur.search) || 0) + 1
            searchCalls.set(sid, cur)
          }
          if (tname === WAIT_QUESTION_TOOL) {
            addWait(sid, 'question', eventCallId(event), turn, now)
            return
          }
        }
        if (type === 'tool/result') {
          clearWaits(sid, 'question', eventCallId(event), data.turn)
          return
        }
        if (type === 'approval/asked') {
          addWait(sid, 'approval', String(data.id || ''), turn, now)
          return
        }
        if (type.indexOf('approval/') === 0) {
          clearWaits(sid, 'approval', String(data.id || ''), data.turn)
          return
        }
        if (type === 'turn/start') {
          const active = turnAggs.get(sid)
          if (!active || active.turn !== Number(data.turn)) clearWaits(sid)
        }
        if (type === 'turn/end') clearWaits(sid, null, null, data.turn)
      } catch (err) {}
    }

    // v862（用户实测确认：跑一次子智能体，last-turn 的 seq 会 +1 ⇒ 前端跟着响"任务结束音"）——
    //   机制：finalizeTurn(sessionId) 对**每个 session 的 turn/end** 都推进 lastTurnSeq，
    //   子智能体跑完自己的 turn 同样让 seq 变大 ⇒ 响。实测：seq 362 →（子智能体跑完）→ 363。
    //   区分依据（DSH Host Event 契约，已用 Inspector 核对）：
    //     'subagent/start'(info: SubagentRunInfo)   info = { runId, provider, id: SessionId, local }
    //     'subagent/end'(info: SubagentRunEndInfo)  info = { runId, provider, id, local, stopReason, … }
    //   ⇒ 子会话 id = info.id。
    // v862b（用户要求）：做成**设置项**「子智能体完成时不提示」（键 = settings.subagent.mute，默认 true）。
    let subagentMuteCache = { at: 0, val: true }
    function subagentMuteOn() {
      try {
        const now = Date.now()
        if (now - subagentMuteCache.at < 2000) return subagentMuteCache.val
        const s = readUsageSettings() || {}
        const sg = (s && typeof s.subagent === 'object' && s.subagent) ? s.subagent : {}
        subagentMuteCache = { at: now, val: sg.mute !== false } // 缺省 = 不提示
      } catch (err) {
        subagentMuteCache = { at: Date.now(), val: true }
      }
      return subagentMuteCache.val
    }
    const subagentSessions = new Set()
    const SUBAGENT_ID_MAX = 500
    function rememberSubagentSession(info) {
      try {
        const id = info && info.id ? String(info.id) : ''
        if (!id || subagentSessions.has(id)) return
        if (subagentSessions.size >= SUBAGENT_ID_MAX) {
          const keep = Array.from(subagentSessions).slice(-Math.floor(SUBAGENT_ID_MAX / 2))
          subagentSessions.clear()
          for (const k of keep) subagentSessions.add(k)
        }
        subagentSessions.add(id)
      } catch (err) {}
    }
    try { disposers.push(ctx.on('subagent/start', (info) => rememberSubagentSession(info))) } catch (err) {}
    try { disposers.push(ctx.on('subagent/end', (info) => rememberSubagentSession(info))) } catch (err) {}

    // 监听所有会话的追加事件；按会话 id 分桶，turn/end 时结算该会话本轮
    disposers.push(ctx.on('session/event', (session, event) => {
      const sid = session && session.id ? session.id : 'default'
      notePendingEvent(sid, event, session)
      handleSessionEvent(sid, event)
    }))
    // 会话销毁时清理残留聚合，避免内存泄漏
    disposers.push(ctx.on('session/disposed', (session) => {
      if (session && session.id) {
        turnAggs.delete(session.id)
        sessionTitles.delete(session.id)
        clearWaits(session.id)
      }
    }))

    function loadGif() {
      if (gifBytes) return gifBytes
      for (const p of RUA_GIF_CANDIDATES) {
        try {
          const bytes = fs.readFileSync(p)
          if (bytes && bytes.length > 0) {
            gifBytes = bytes
            return bytes
          }
        } catch (err) {}
      }
      throw new Error('rua gif not found')
    }

    function loadImage() {
      if (imageBytes) return imageBytes
      imageBytes = fs.readFileSync(builtinRoleImage(ROLE_DEFAULT_ID))
      return imageBytes
    }

    function pickBalanceInfo(infos) {
      if (!Array.isArray(infos) || infos.length === 0) return null
      const num = (x) => (x && x.total_balance !== undefined ? Number(x.total_balance) : NaN)
      return (
        infos.find((x) => x && x.currency === 'CNY' && num(x) > 0) ||
        infos.find((x) => num(x) > 0) ||
        infos.find((x) => x && x.currency === 'CNY') ||
        infos[0]
      )
    }

    // v759（issue #157）：**DSH 账号登录态**的余额路径。
    // 只通过 DSH 账号登录的用户没有 API key，余额在 DeepSeek 平台的账号接口上。
    // **不要自己拼 HTTP**：token 注入、5 个 `x-client-*` 头、401/`40003` 失效清理全部由 DSH 的
    // `deepseekAccount` 服务负责（DSH 自己的「账号与余额」设置卡片就是 `ctx.deepseekAccount.getBalance(client)`）。
    // ⚠️ 必须用 `ctx.get('deepseekAccount')` 读**可选服务**，**绝不能写进 inject** —— 老宿主根本没有这个服务，
    //    一旦进 inject，整个插件会永远等不到服务而**完全不 apply**（比没有这个功能严重得多）。
    // ⚠️ 与 API key 路径**互不干扰**（API key 永远优先；DSH 自己的注释也是 "Neither route falls back to the other"）。
    // v781：账号余额路的失败原因（只用于错误文案，不参与任何判定）。fetchAccountBalance 每次开头清空。
    let accountDiag = ''
    async function fetchAccountBalance() {
      let account = null
      accountDiag = ''
      try { account = typeof ctx.get === 'function' ? ctx.get('deepseekAccount') : null } catch (err) { account = null }
      if (!account || typeof account.getBalance !== 'function') { accountDiag = '当前 DSH 没有账号服务'; return null }
      // 账户标识：优先用账号服务给的稳定 id（不同账号 → 不同账本 scope）；取不到就退回固定标识。
      // 一律 sha256[:24] 十六进制 —— accounting.mjs 校验 scope 必须匹配 /^[a-zA-Z0-9_-]{1,80}$/
      // （带冒号这种可读写法会直接抛「账户标识无效」，见 issue #157 报告人踩的坑 1）。
      let accountId = null
      try {
        const state = typeof account.getState === 'function' ? account.getState() : null
        accountId = (state && (state.userId || (state.profile && state.profile.userId))) || null
      } catch (err) { accountId = null }
      let result
      try {
        result = await account.getBalance({
          version: String(process.env.DSH_CLIENT_VERSION || process.env.DSH_VERSION || '') || 'unknown',
          locale: String(process.env.DSH_LOCALE || '') || 'zh_CN',
          timezoneOffsetSeconds: -new Date().getTimezoneOffset() * 60, // 东为正的整秒
        })
      } catch (err) {
        accountDiag = '账号余额接口调用失败: ' + String((err && err.message) || err).slice(0, 120)
        return null
      }
      // 未登录 / 没有 grant / 平台失败 → 一律返回 null，让调用方退回原来的文案（**不缓存错误**）
      // v781：失败时记下**原因**（accountDiag），供 fetchBalance 把两条路的原因一起报给界面 ——
      //   以前只有一个笼统的"账号余额不可用"，用户/支持方分不清"没登录"和"接口失败"。
      if (!result) { accountDiag = '未登录 DeepSeek 账号（没有账号凭据）'; return null }
      if (result.status !== 'ready') { accountDiag = '账号余额接口未就绪（' + String(result.status || 'unknown') + '）'; return null }
      const accNum = (v) => { const n = Number(v); return Number.isFinite(n) ? n : null }
      // v781：**"充值钱包为空、只有赠金"必须算成功** —— 这是"只登录客户端读不到余额"的主因。
      //   平台把钱包拆成 `normal_wallets`（充值）与 `bonus_wallets`（赠金）；新用户/没充过值的用户
      //   常常**只有赠金**（甚至 normal_wallets 是空数组）⇒ 旧代码要求 `result.value` 非空，
      //   直接把这类账号判成"没有余额钱包"，界面就只显示"读取不到余额"。
      //   判据对齐 DSH 自己的账号卡片（dsh-client-ui-settings-account）：
      //     `[...balance.value, ...balance.bonusWallets].some(w => new Big(w.balance).gt(0))`
      //   —— 两个钱包一起看，不再单看充值钱包。
      const normRaw = Array.isArray(result.value) ? result.value : []
      const bonusRaw = Array.isArray(result.bonusWallets) ? result.bonusWallets : []
      const usable = (list) => list.filter((w) => w && accNum(w.balance) !== null)
      const normWallets = usable(normRaw)
      const bonusWallets = usable(bonusRaw)
      const allWallets = normWallets.concat(bonusWallets)
      if (allWallets.length === 0) {
        // 两边都没有可用钱包 = 真的没有数据（未激活/账号没有任何钱包），不是"余额 0"
        accountDiag = normRaw.length || bonusRaw.length ? '钱包字段不可用' : '账号没有余额钱包'
        return null
      }
      // 币种：优先「有余额的那个钱包」的币种（CNY 优先），其次任何 CNY 钱包，最后第一个
      const curOf = (w) => String((w && w.currency) || 'CNY').toUpperCase()
      const nonzero = allWallets.filter((w) => Number(w.balance) > 0)
      const curPick = nonzero.find((w) => curOf(w) === 'CNY') || nonzero[0]
        || allWallets.find((w) => curOf(w) === 'CNY') || allWallets[0]
      const currency = curOf(curPick)
      const sumOf = (list) => list
        .filter((w) => w && curOf(w) === currency && accNum(w.balance) !== null)
        .reduce((s, w) => s + Number(w.balance), 0)
      const recharge = sumOf(normWallets)
      const bonus = sumOf(bonusWallets)
      accountDiag = ''
      // #288/#312：多币种钱包一并下发（CNY/USD… 各自 recharge+bonus+total），供多币种显示/比较
      const walletMap = new Map()
      for (const w of allWallets) {
        const cur = curOf(w)
        const rec = walletMap.get(cur) || { currency: cur, recharge: 0, bonus: 0, total: 0 }
        const v = Number(w.balance) || 0
        if (normWallets.indexOf(w) >= 0) rec.recharge += v
        else rec.bonus += v
        rec.total = Number((rec.recharge + rec.bonus).toFixed(6))
        walletMap.set(cur, rec)
      }
      const wallets = [...walletMap.values()].map((x) => ({
        currency: x.currency, total: x.total,
        recharge: Number(x.recharge.toFixed(6)), bonus: Number(x.bonus.toFixed(6)),
      }))
      return {
        ok: true,
        // 充值 + 赠金：与 API key 路径的 `total_balance` 同口径（那个字段本身也是两者相加），
        // 否则"按余额差"推算的今日已用会偏小（issue #157 报告人的坑 2）。
        totalBalance: Number((recharge + bonus).toFixed(6)),
        // v781：两个分量单独下发，供「赠金 / 账户余额」两个自定义模块使用（见 SPEC §25）
        rechargeBalance: Number(recharge.toFixed(6)),
        bonusBalance: Number(bonus.toFixed(6)),
        currency,
        wallets,
        balanceSource: 'account',
        accountTag: createHash('sha256').update('dsh-account:' + (accountId === null ? 'default' : String(accountId))).digest('hex').slice(0, 24),
        updatedAt: new Date(clock.now()).toISOString(),
      }
    }

    // v781：账号路的兜底（**两条路都失败才报错，并把两条路的原因都带上**）。
    //   为什么需要它：旧实现只在"完全没有 API key"时才试账号路 ⇒ 曾经配过 key（过期/写错/被删）
    //   但现在只用客户端登录的用户，余额**永远读不到**（"只登录客户端读不到余额"报告里的另一大类）。
    //   ⚠️ 超时上限：账号路走 DSH 自己的服务（默认 30s）⇒ 我们用 ACCOUNT_FALLBACK_MS 截断，
    //   保证"API key 两次 8s + 退避"之后仍在**前端的 25s** 之内回来，不让界面先 abort。
    async function accountFallback(keyErr) {
      let acc = null
      try {
        acc = await Promise.race([
          fetchAccountBalance(),
          new Promise((r) => setTimeout(() => { accountDiag = '账号余额请求超时'; r(null) }, ACCOUNT_FALLBACK_MS)),
        ])
      } catch (err) {
        acc = null
        accountDiag = accountDiag || ('账号余额异常: ' + String((err && err.message) || err).slice(0, 120))
      }
      if (acc) return acc
      const keyPart = keyErr
        ? ('API key 路：' + String((keyErr.error || keyErr.code || '失败')).slice(0, 160))
        : '未配置 DEEPSEEK_API_KEY'
      return {
        ok: false,
        code: keyErr ? 'BOTH_FAILED' : 'NO_KEY',
        error: keyPart + '；账号登录路：' + (accountDiag || '拿不到余额'),
      }
    }
    async function fetchBalance() {
      // v739（用户反馈「每次新实例的第一次余额请求都失败」）：
      // ① 冷启动时凭据服务可能尚未就绪（resolve 抛错），这与「确实没配置」不同 → 短延迟重试一次；
      // ② 单次超时从 20s 收到 8s，保证「2 次尝试 + 退避」明显短于前端 FETCH_TIMEOUT_MS(25s) ——
      //    否则前端先 abort，用户看到的永远是「第一次失败」，只能干等 60 秒后的下一轮。
      let cred = null
      let credErr = null
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          cred = await ctx.credentials.resolve('DEEPSEEK_API_KEY')
          credErr = null
          break
        } catch (err) {
          credErr = err
          if (attempt === 0) { await new Promise((r) => setTimeout(r, 700)); continue }
          // v781：凭据服务报错时**也要试账号路**（以前直接 return，登录态用户就被这条挡住）
          return await accountFallback({ code: 'NO_KEY', error: '凭据读取失败: ' + String((err && err.message) || err).slice(0, 160) })
        }
      }
      if (!cred) {
        // v759（issue #157）：没有 API key 时退回 DSH 账号登录态；两条路互不干扰，API key 始终第一优先。
        return await accountFallback(null)
      }
      const apiFail = await fetchApiKeyBalance(cred)
      if (apiFail.ok) return apiFail
      // v781：key 路**任何**失败都再试一次账号路（401/结构异常/超时都算）
      void credErr
      return await accountFallback(apiFail)
    }

    // API key 路（原 fetchBalance 的主体，v781 抽出来以便"失败后回退账号路"）
    async function fetchApiKeyBalance(cred) {
      let lastErr = null
      for (let attempt = 0; attempt < 2; attempt++) {
        let res
        try {
          const start = clock.begin()
          res = await fetch(BALANCE_URL, {
            headers: { Authorization: 'Bearer ' + cred.value },
            signal: AbortSignal.timeout(8000),
          })
          if (res.ok) clock.accept(res, start)
        } catch (err) {
          lastErr = err
          if (attempt === 0) await new Promise((r) => setTimeout(r, 500))
          continue
        }
        if (!res.ok) {
          lastErr = new Error('HTTP ' + res.status)
          if (res.status < 500) break
          if (attempt === 0) await new Promise((r) => setTimeout(r, 500))
          continue
        }
        let data
        try {
          data = await res.json()
        } catch (err) {
          return { ok: false, code: 'PARSE', error: '余额接口返回不是合法 JSON' }
        }
        const info = pickBalanceInfo(data && data.balance_infos)
        if (!info || info.total_balance === undefined || !Number.isFinite(Number(info.total_balance))) {
          return { ok: false, code: 'SHAPE', error: '余额接口返回结构异常' }
        }
        const numOr = (x) => { const n = Number(x); return Number.isFinite(n) ? n : null }
        // #288/#312：官方 balance_infos 里的多币种钱包全部保留（CNY 仍为主口径，wallets 供多币种展示/比较）
        const infosRaw = Array.isArray(data && data.balance_infos) ? data.balance_infos : []
        const wallets = infosRaw.filter((w) => w && Number.isFinite(Number(w.total_balance))).map((w) => ({
          currency: String(w.currency || 'CNY').toUpperCase(),
          total: Number(w.total_balance),
          recharge: numOr(w.topped_up_balance),
          bonus: numOr(w.granted_balance),
          available: w.is_available !== false,
        }))
        return {
          ok: true,
          totalBalance: Number(info.total_balance),
          // v781：官方 /user/balance 除 total_balance 外还给了 granted_balance（**未过期**赠金）与
          //   topped_up_balance（充值）。取不到就是 null（界面显示 —，**不臆造 0** —— 0 会被记账
          //   当成"余额真的见底"，那是另一种语义）。两个分量供自定义模块里的「赠金 / 账户余额」使用。
          bonusBalance: numOr(info.granted_balance),
          rechargeBalance: numOr(info.topped_up_balance),
          accountTag: createHash('sha256').update(String(cred.value)).digest('hex').slice(0, 24),
          currency: String(info.currency || 'CNY'),
          wallets,
          balanceSource: 'apikey',
          updatedAt: new Date(clock.now()).toISOString(),
        }
      }
      const transient = !(lastErr && /^HTTP 4\d\d/.test(lastErr.message))
      return {
        ok: false,
        code: 'HTTP',
        transient: transient,
        error: '余额接口请求失败: ' + String((lastErr && lastErr.message) || lastErr).slice(0, 200),
      }
    }

    function todayKey() { return beijingDay(clock.now()) }
    // Windows indexers can briefly hold a just-written file. Retry sharing
    // conflicts; never treat an unreadable existing ledger as an empty ledger.
    function ledgerIo(operation) {
      for (let attempt = 0; ; attempt++) {
        try { return operation() } catch (err) {
          if (attempt >= 5 || !['EBUSY', 'EPERM', 'EACCES'].includes(err.code)) throw err
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 * (attempt + 1))
        }
      }
    }
    // v860（issue #232 / #225）：账本文件损坏时**不再抛错锁死**。
    //   旧行为：JSON 解析失败或结构不对就 throw ⇒ 一个坏文件让"读不了、写不了、不自愈"，
    //   余额/今日已用/额度/音效设置一起失效，只能用户手删文件。
    //   新行为：把坏文件**改名备份**（.corrupt-<时间戳>.bak，数据不丢）→ 用默认结构继续跑，
    //   插件立刻恢复可用；控制台留一条 message 方便排查。
    function freshUsageLedger() {
      return { date: todayKey(), lastBalance: null, todayUsage: 0, history: {} }
    }
    let tokenStatsCache = null
    function readUsageLedger() {
      for (const p of USAGE_FILE_CANDIDATES) {
        let raw = null
        try {
          raw = ledgerIo(() => fs.readFileSync(p, 'utf8'))
        } catch (err) {
          if (err.code === 'ENOENT') continue // 该候选路径没有文件：试下一个（正常情况）
          throw err
        }
        try {
          const parsed = JSON.parse(raw)
          if (parsed && typeof parsed.date === 'string') return parsed
          throw new Error('账本结构无效')
        } catch (err) {
          // 保留损坏文件。只有持锁写入时才可以备份并重建，读请求绝不移动正在使用的文件。
          if (p !== USAGE_FILE_CANDIDATES[0]) throw err
          console.error('[whale-ledger] 账本格式错误', err.message)
          return freshUsageLedger()
        }
      }
      return freshUsageLedger()
    }
    function writeUsageLedger(led) {
      const p = USAGE_FILE_CANDIDATES[0]
      const temp = p + '.tmp-' + process.pid
      try {
        let raw
        try { raw = ledgerIo(() => fs.readFileSync(p, 'utf8')) }
        catch (err) { if (err.code !== 'ENOENT') throw err }
        if (raw !== undefined) {
          let existing
          try { existing = JSON.parse(raw) } catch {}
          if (typeof existing?.date !== 'string') {
            ledgerIo(() => fs.copyFileSync(p, p + '.corrupt-' + Date.now() + '.bak', fs.constants.COPYFILE_EXCL))
          } else if (existing.accounting?.version !== 1) {
            try { ledgerIo(() => fs.copyFileSync(p, p + '.before-recharge-fix.bak', fs.constants.COPYFILE_EXCL)) }
            catch (err) { if (err.code !== 'EEXIST') throw err }
          }
        }
        ledgerIo(() => fs.writeFileSync(temp, JSON.stringify(led), 'utf8'))
        ledgerIo(() => fs.renameSync(temp, p))
        tokenStatsCache = null
        return true
      } catch (err) {
        try { fs.unlinkSync(temp) } catch {}
        console.error('[whale-ledger] 账本保存失败', err.code || err.message)
        return false
      }
    }

    function usageArchivePath() {
      return path.join(DATA_DIR, 'usage-archive.json')
    }
    function migrationPending() {
      if (migration.status !== 'done' && migration.status !== 'noop') migration = readMigrationStatus(DSH_HOME)
      return migration.status !== 'done' && migration.status !== 'noop'
    }
    function readUsageArchive() {
      try {
        let file = usageArchivePath()
        if (migrationPending() && !fs.existsSync(file)) {
          // 迁移失败时仅用于临时展示，不写入累计。根目录与 Web 账本不得混用。
          const root = fs.existsSync(path.join(DSH_HOME,'.dshw-usage.json')) ||
            fs.existsSync(path.join(DSH_HOME,'.dshw-usage-archive.json')) ? DSH_HOME : LEGACY_WEB_DIR
          file = path.join(root, '.dshw-usage-archive.json')
        }
        const j = JSON.parse(fs.readFileSync(file, 'utf8'))
        if (!j || typeof j !== 'object' || Array.isArray(j) || (j.events != null && !Array.isArray(j.events)))
          throw new Error('用量归档格式无效')
        return j
      } catch (err) {
        if (err.code !== 'ENOENT') throw err
        return { version: 1, events: [], history: {} }
      }
    }
    function migrateTotals(led, day) {
      return syncTotals(led, day, () => {
        const archive = readUsageArchive()
        for (const file of [USAGE_FILE_CANDIDATES[0], usageArchivePath()]) {
          if (!fs.existsSync(file)) continue
          try { fs.copyFileSync(file, file + '.before-lifetime.bak', fs.constants.COPYFILE_EXCL) }
          catch (err) { if (err.code !== 'EEXIST') throw err }
        }
        return archive.events || []
      })
    }
    function pruneLedgerUsage(led) {
      if (migrationPending()) return false
      const day = todayKey()
      let totals
      try { totals = migrateTotals(led, day) }
      catch (err) {
        if (led.lifetime) throw err
        // 损坏的旧归档不能阻止新账入库。暂缓裁剪，待修复后再补全累计。
        console.warn('[whale-ledger] 已暂停归档', err.message)
        return false
      }
      try {
        const ev = Array.isArray(led.events) ? led.events : []
        const hist = (led.history && typeof led.history === 'object') ? led.history : {}
        const dateCut90 = dayAdd(day, -90)
        const dateCut365 = dayAdd(day, -365)
        const keepEv = []
        const dropEv = []
        for (const e of ev) {
          const day = String((e && e.day) || '')
          if (day && day < dateCut90) dropEv.push(e)
          else keepEv.push(e)
        }
        if (keepEv.length > 20000) {
          const extra = keepEv.length - 20000
          for (const e of keepEv.splice(0, extra)) dropEv.push(e)
        }
        const dropHist = {}
        let histDropped = 0
        for (const day of Object.keys(hist)) {
          if (String(day) < dateCut365) {
            dropHist[day] = hist[day]
            histDropped++
          }
        }
        if (!dropEv.length && !histDropped) return false
        const ar = readUsageArchive()
        ar.events = Array.isArray(ar.events) ? ar.events : []
        for (const e of dropEv) ar.events.push(e)
        if (ar.events.length > 200000) ar.events.splice(0, ar.events.length - 200000)
        ar.history = Object.assign({}, ar.history || {}, dropHist)
        ar.updatedAt = new Date().toISOString()
        ar.note = '小鲸鱼记账归档：events 超 90 天或超 2 万条、history 超 365 天的部分'
        try {
          const ap = usageArchivePath()
          fs.mkdirSync(path.dirname(ap), { recursive: true })
          const tmp = ap + '.tmp-' + process.pid
          fs.writeFileSync(tmp, JSON.stringify(ar), 'utf8')
          fs.renameSync(tmp, ap)
        } catch (err) { return false }
        for (const key of Object.keys(dropHist)) delete hist[key]
        totals.indexed = keepEv.length
        led.events = keepEv
        led.history = hist
        return true
      } catch (err) { return false }
    }
    function dayKeyOfDate(d) { return beijingDay(d.getTime()) }
    function dayKeyFromTs(ts) { return beijingDay(Number(ts)) }
    function dayAdd(baseDayStr, delta) { return dayOffset(baseDayStr, delta) }
    function withLedgerLock(fn) {
      return withUsageLock(DATA_DIR, fn)
    }
    function usageEventRow(ev) {
      const row = {
        ts: Number(ev.ts) || clock.now(),
        day: dayKeyFromTs(Number(ev.ts) || clock.now()),
        model: String(ev.model || '未知'),
        ...(ev.provider ? {provider:ev.provider} : {}),
        cost: preciseMoney(Number(ev.cost) || 0),
        tokens: Math.round(Number(ev.tokens) || 0),
      }
      // #369：记录 usage 拆分（缺省不写，保持旧事件体积）；token-usage 聚合时缺失按 0
      for (const k of ['input', 'cacheRead', 'cacheWrite', 'output', 'reasoning']) {
        const v = Number(ev[k])
        if (Number.isFinite(v) && v > 0) row[k] = Math.round(v)
      }
      return row
    }
    const journal = turnJournal(DATA_DIR, batches => {
      const led = readUsageLedger()
      const done = new Set(led.turnReceipts || [])
      const pending = batches.filter(b => !done.has(b.name))
      if (!pending.length) return
      if (!Array.isArray(led.events)) led.events = []
      const rows = pending.flatMap(b => b.rows).sort((a,b) => a.ts - b.ts)
      for (const row of rows) led.events.push(row)
      led.turnReceipts = batches.map(b => b.name)
      pruneLedgerUsage(led)
      if (!writeUsageLedger(led)) throw new Error('账本保存失败')
    })
    disposers.push(journal.dispose)
    function usageRecordsPayload() {
      const led = readUsageLedger()
      const events = Array.isArray(led.events) ? led.events : []
      const today = todayKey()
      function modelsFor(day) {
        const map = new Map()
        for (const e of events) {
          if (e.day !== day) continue
          const model = String(e.model || '未知')
          const provider = e.provider || ''
          const key = JSON.stringify([provider,model])
          const row = map.get(key) || {model,provider,cost:0,source:'events',currency:'CNY'}
          row.cost = addMoney(row.cost,Number(e.cost) || 0)
          map.set(key,row)
        }
        return Array.from(map.values())
          .sort((a, b) => b.cost - a.cost)
      }
      function forDay(date) {
        const summary = daySummary(led, date, clock.now())
        const models = modelsFor(date)
        return {
          ...summary, date, total: summary.amount, models,
          modelTotal: sumMoney(models.map(m => m.cost)), modelCurrency: 'CNY',
        }
      }
      const todayData = forDay(today)
      const days7 = Array.from({ length: 7 }, (_, i) => forDay(dayAdd(today, -i)))
      const total7ByCurrency = {}
      for (const d of days7) total7ByCurrency[d.currency] = addMoney(total7ByCurrency[d.currency] || 0, d.total)
      const days = new Set([today, ...Object.keys(led.history || {}), ...accountingDays(led)])
      for (const e of events) if (/^\d{4}-\d{2}-\d{2}$/.test(e.day)) days.add(e.day)
      return {
        ok: true, version: '0.5.2', versionLabel: VERSION_LABEL, today: todayData, days7,
        total7: total7ByCurrency[todayData.currency] || 0, total7Currency: todayData.currency, total7ByCurrency,
        all: {
          days: Array.from(days).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().reverse().map(forDay),
          events: events.slice().sort((a, b) => b.ts - a.ts).slice(0, 500),
        },
        settings: readUsageSettings(),
      }
    }
    // 用量相关设置(任务结束音 / 余额预警 / 今日预算)存于用量账本 settings
    // v761（全局音效设置面板 / issue #161）：每个事件的音效 + 冒泡配置。
    // 命名沿用既有约定：`sel` 音效绑定（'' = 静音）、`lines` 泡泡内容模块列表（与 alert / turnCost 同构）、
    // `bubbleOn` 是否冒泡、`vol` 该事件独立音量；提问/授权另有 `autoClose` + `ttlSec` + `ttlSet`
    // （统一「泡泡自动关闭」控件；`ttlSet` = 新控件是否已保存过，旧数据兼容见 readUsageSettings）。
    // ⚠️ v764：`events.turnCost` **不再有** `autoClose`/`ttlSec` —— 它们从来没有消费方，② 区「自动关闭」
    //    的真实落点是 `.dshw-size.json` 的 `turnCostCloseMs`（默认常驻，见 SIZE_DEFAULTS）。
    // ⚠️ 这里的 question/approval 默认内容与前端 `usageWaitDefaultLines()` **必须逐字段一致**
    //    （同 alert/turnCost 的既有约定：host = 新用户默认；前端 = 编辑器「恢复默认」的目标）。
    function waitDefaultLines(kind) {
      // v774：出厂默认内容 = 作者当前实际使用的那一套（对话名模块 + 一句提示语，都带跑马灯配色）。
      // ⚠️ 必须与前端 whale-widget.js 的 usageWaitDefaultLines() 逐字段一致（有跨端一致性探针钉住）。
      const isApproval = kind === 'approval'
      return [
        { type: 'session', size: 10, bold: true, tpl: '[ {session} ]', len: 5, rgb: 'champagne', color: '' },
        { type: 'text', text: isApproval ? '正在等待老大授权' : '正在等待老大回答', size: 7, bold: true, bgRgb: '', bg: '', rgb: 'indigo', color: '' },
      ]
    }
    // 时段切换提示默认文案（v0.6）：与前端 usagePeriodDefaultLines() 逐字段一致。
    // 可用占位符：{minutes}=提前分钟数，{time}=切换时刻；旧内容兼容 {period}=高峰/空闲（编辑器不再提示，新内容请用「下一时段名称」模块）。
    function periodDefaultLines(kind) {
      if (kind === 'switch') return [
        {"type": "text", "text": "现已进入", "size": 10, "bold": true},
        {"type": "peak", "size": 20, "peakColor": "#e0433f", "offColor": "#2fa24c", "tpl": "{status}", "bold": true, "peakRgb": "rouge", "offRgb": "bamboo"},
        {"type": "peak", "size": 6, "bold": true, "peakStyle": "count", "peakColor": "#ffffff", "offColor": "#ffffff", "tpl": "{countdown}", "peakBgRgb": "rouge", "peakBg": "", "offBgRgb": "bamboo", "offBg": ""}
      ]
      if (kind === 'advance') return [
        {"type": "peak", "peakNext": true, "size": 10, "peakColor": "#e0433f", "offColor": "#2fa24c", "tpl": "距离 [{status}]", "bold": true, "peakRgb": "rouge", "offRgb": "bamboo", "peakStyle": "default"},
        {"type": "text", "text": "还有{minutes}分钟~", "size": 10, "bold": true, "rgb": "rouge", "color": ""},
        {"type": "peak", "size": 4, "bold": true, "peakStyle": "count", "peakColor": "#ffffff", "offColor": "#ffffff", "tpl": "{countdown}", "peakBgRgb": "rouge", "peakBg": "", "offBgRgb": "bamboo", "offBg": ""}
      ]
      return [
        {"type": "text", "text": "现在是", "size": 10, "bold": true, "rgb": "indigo", "color": ""},
        {"type": "peak", "size": 20, "peakColor": "#e0433f", "offColor": "#2fa24c", "tpl": "{status}", "peakRgb": "rouge", "offRgb": "bamboo", "bold": true},
        {"type": "peak", "peakNext": true, "size": 5, "peakColor": "", "offColor": "", "tpl": "距离{status}还有", "bold": true, "peakRgb": "bamboo", "offRgb": "rouge", "peakStyle": "default"},
        {"type": "peak", "size": 4, "bold": true, "peakStyle": "count", "peakColor": "#ffffff", "offColor": "#ffffff", "tpl": "{countdown}", "peakRgb": "", "offRgb": "", "peakBgRgb": "rouge", "peakBg": "", "offBgRgb": "bamboo", "offBg": ""}
      ]
    }
    // 提前提醒分钟数归一化：空格/逗号分隔正整数，1–720，去重后降序；全无效时回落默认。
    function periodMinutesNorm(v) {
      const src = Array.isArray(v) ? v : String(v == null ? '' : v).split(/[\s,，、]+/)
      const seen = new Set()
      const out = []
      for (const x of src) {
        const n = Number(String(x).trim())
        if (!Number.isInteger(n) || n < 1 || n > 720) continue
        if (seen.has(n)) continue
        seen.add(n)
        out.push(n)
      }
      out.sort((a, b) => b - a)
      return out.length ? out : [10, 5, 3, 1]
    }
    // 自动关闭秒数读取校验：必须是非负有限数值，否则回落默认（0 是合法值 = 不自动关闭）
    function nonNegSecOr(v, dflt) {
      return (typeof v === 'number' && Number.isFinite(v) && v >= 0) ? v : dflt
    }
    function soundEventsDefaults() {
      return {
        // 按压音效（按压 + 松开）：音量与音效组仍在 .dshw-size.json（vol / soundSet），
        // 这里只占位，便于面板把四个事件写成同一结构。
        press: { vol: 0.05 },
        // ⚠️ turnCost **不带** soundOn：它的"这个音效播不播"就是既有的 `taskEnd.on`。
        //    提问/授权用 soundOn；v774 起它俩的出厂默认 = 作者当前用法：事件**开**着、但音效**不响**
        //    （只冒泡）—— 要响就把音效行的 [✓] 勾上。
        // v764：turnCost **刻意不带** autoClose / ttlSec —— 自动关闭的真实来源是 .dshw-size.json 的
        //    turnCostCloseMs，留着这两个键会让同一个设置有两个来源（其中一个永远是假的）。
        // v778：`volSet` = 用户**显式**调过②区「提示音量」没有（默认 false = 跟随①区按压音量）。
        //    没有它就无法区分"默认 100%"与"用户设了 100%"，前端 soundVolumeOf() 靠它决定优先级。
        //    ⚠️ 与前端 soundEventDefaults().turnCost **必须逐字段一致**（探针 §⑥ 跨端一致钉住）。
        turnCost: { vol: 1, volSet: false, bubbleOn: true, systemNotify: true },
        // v859：提问/授权的出厂默认音效改为随包内置的 ask_a / approve_a（= 当前正在用的那两个）
        // 统一「泡泡自动关闭」控件：提问/授权出厂默认 = **关闭**（autoClose=false，等待泡泡常驻；
        // ttlSec=180 保留为旧默认秒数，供新控件打开自动关闭时使用）。ttlSet=false = 尚未由新控件保存过；
        // 旧版存过 autoClose=true / ttlSec=180（旧默认，内核从未消费）但没有 ttlSet=true 的，
        // 读侧一律按关闭处理（见 readUsageSettings，保留原 ttlSec 与未知字段，不写盘）。
        question: { on: true, soundOn: true, systemNotify: false, sel: 'frag:ask_a', vol: 1, autoClose: false, ttlSec: 180, ttlSet: false, bubbleOn: true, lines: waitDefaultLines('question') },
        approval: { on: true, soundOn: true, systemNotify: false, sel: 'frag:approve_a', vol: 1, autoClose: false, ttlSec: 180, ttlSet: false, bubbleOn: true, lines: waitDefaultLines('approval') },
      }
    }
    function usageSettingsDefaults() {
      return {        // 任务结束音：v774 起出厂默认 = **开**（作者当前用法），默认音 = 内置 A（end_a）
        // v859：任务结束/每轮消耗音的出厂默认改为随包内置的 cost_a（= 当前正在用的那一个）
        taskEnd: { on: true, sel: 'frag:cost_a' },
        // v863：子智能体完成是否提示（默认 true = 不提示；键 = settings.subagent.mute）
        subagent: { mute: true },
        networkClock: true, clockProbe: false,
        autoRefreshTip: false,
        // v777：「等待交互提示」的交互开关（用户 2026-09-26 要求）
        //   charClose=false＝ 只有**点泡泡**能收起等待提示；true ＝ **点角色**也能收起。
        //   两种情况下"点掉的那条挂起"都不会再被每秒轮询自动弹回（前端 waitDismissedId）。
        wait: { charClose: true },
        // v761：四个事件的音效/自动关闭/冒泡配置（面板「全局音效设置」）
        events: soundEventsDefaults(),
        // 默认固化自开发环境当前 usage.json 设置(全新安装即此体验)
        // ⚠️ 这里的 alert / budget / turnCost 内容与前端 whale-widget.js 的
        //    usageRemindDefaultLines() / usageTurnCostDefaultLines() **必须逐字段一致**
        //    (host = 新用户默认内容；前端 = 编辑器里「恢复默认」的目标内容)。改一处必须同步另一处。
        alert: {
          on: true, below: 5,
          msg: '余额预警:当前余额已低于设定值 {below}',
          lines: [
            { type: 'text', text: '老大~你的DS余额', size: 5, bold: true },
            { type: 'text', text: '已经不足', size: 5, bold: true, row: 2 },
            { type: 'text', text: '{currency}{below}', size: 5, bold: true, rgb: 'rouge', color: '', bgRgb: '', bg: '', row: 2 },
            { type: 'text', text: '啦~', size: 5, bold: true, row: 2 },
            { type: 'image', imgId: 'bimg_money1', size: 6, imgScale: 0.4 },
            { type: 'link', text: '>> 喂 点 米 <<', url: 'https://platform.deepseek.com/top_up', size: 1, color: '#ffffff', rgb: '', bgRgb: 'indigo', bg: '', bold: true, ul: false },
          ],
          autoClose: true, ttlSec: 6,
        },
        budget: {
          on: true, amount: 10,
          msg: '今日已用已达预算 {currency}{amount}',
          lines: [
            { type: 'text', text: '老大，今天花销已经超过', size: 6, bold: true, row: 1 },
            { type: 'text', text: '{currency}{amount}', size: 7, bold: true, row: 1, rgb: 'rouge', color: '', italic: false, bgRgb: '', bg: '' },
            { type: 'text', text: '啦，再花要变成穷光蛋啦...', size: 6, bold: true, row: 1 },
          ],
          autoClose: true, ttlSec: 6,
        },
        // 每轮消耗提示内容(自定义提示窗口):与预警/预算同一套模块化内容,{cost} = 本轮消耗金额。
        // 内容 = 冻结的当前生效快照(与前端 usageTurnCostDefaultLines() 一致)；
        // 开关/自动关闭秒数仍存 .dshw-size.json(不迁移),这里只放内容。
        turnCost: {
          frameId: '',
          lines: [
            { type: 'text', text: '上一轮对话消耗:', size: 8, bold: true },
            { type: 'token', scope: 'last', size: 6, tpl: '{turn_tokens_short} tokens', color: '', bold: true, rgb: 'deepsea' },
            { type: 'token', scope: 'last', size: 24, tpl: '{turn_amount}', color: '#ff3d3d', bold: true },
            { type: 'today', size: 2, tpl: '今日已用 {expense_ds}', bold: false, rgb: '', color: '#ffffff', bgRgb: 'deepsea', bg: '' },
          ],
        },
        // 时段切换提示（v0.6）：三项子功能。on=总开关；switch=峰谷切换时提示；
        // advance=提前 N 分钟提示（minutes 归一化后降序）；open=打开 DSH 后提示一次（默认关）。
        periodTip: {
          on: true, systemNotify: false,
          switch: { on: true, soundOn: true, sel: 'frag:period_a', vol: 1, frameId: '', autoClose: true, ttlSec: 7, lines: periodDefaultLines('switch') },
          advance: {
            on: true, soundOn: true, sel: 'frag:period_a', vol: 1, minutes: [10, 5, 3, 1], frameId: '',
            autoClose: true, ttlSec: 30,
            lines: periodDefaultLines('advance'),
          },
          open: { on: false, frameId: '', autoClose: true, ttlSec: 30, lines: periodDefaultLines('open') },
        },
      }
    }
    function readUsageSettings() {
      const led = readUsageLedger()
      const d = usageSettingsDefaults()
      const s = led && led.settings && typeof led.settings === 'object' ? led.settings : {}
      if (s.taskEnd && typeof s.taskEnd === 'object') d.taskEnd = Object.assign({}, d.taskEnd, s.taskEnd)
      if (s.alert && typeof s.alert === 'object') d.alert = Object.assign({}, d.alert, s.alert)
      if (s.budget && typeof s.budget === 'object') d.budget = Object.assign({}, d.budget, s.budget)
      if (s.turnCost && typeof s.turnCost === 'object') d.turnCost = Object.assign({}, d.turnCost, s.turnCost)
      // v812（用户报"点按角色关闭提示气泡不会被保存"）：这一项**写进去了却读不回来** ——
      //   写侧一直有（writeUsageSettings 的 `p.wait` 分支，磁盘上确实存着 {"charClose":true}），
      //   但读侧漏了 ⇒ GET 永远下发默认 false ⇒ 面板显示与运行期行为都被"打回默认"，看着就像没保存。
      //   ⚠️ 凡是 writeUsageSettings 支持的键，这里都必须有对应的读回分支（本轮核对过：
      //   taskEnd / alert / budget / turnCost / wait / events / models —— 当时只漏了 wait）。
      if (s.wait && typeof s.wait === 'object') d.wait = Object.assign({}, d.wait, { charClose: !!s.wait.charClose })
      // 时段切换提示（v0.6）：逐子项合并（switch/advance/open），缺字段回落默认
      if (s.periodTip && typeof s.periodTip === 'object') {
        const sp = s.periodTip
        const base = d.periodTip
        d.periodTip = Object.assign({}, base, sp)
        for (const k of ['switch', 'advance', 'open']) {
          // 子项必须是对象：缺失/非法值回落默认（不把非对象原样往下传）
          const src = sp[k] && typeof sp[k] === 'object' ? sp[k] : {}
          d.periodTip[k] = Object.assign({}, base[k] || {}, src)
          // 自动关闭（统一「泡泡自动关闭」控件）：autoClose 必须是布尔、ttlSec 必须是非负数值，
          const it = d.periodTip[k]
          if (typeof it.autoClose !== 'boolean') it.autoClose = base[k].autoClose
          it.ttlSec = nonNegSecOr(it.ttlSec, base[k].ttlSec)
        }
        d.periodTip.on = d.periodTip.on !== false
        if (d.periodTip.switch) d.periodTip.switch.on = d.periodTip.switch.on !== false
        if (d.periodTip.advance) {
          d.periodTip.advance.on = d.periodTip.advance.on !== false
          d.periodTip.advance.minutes = periodMinutesNorm(d.periodTip.advance.minutes)
        }
        if (d.periodTip.open) d.periodTip.open.on = d.periodTip.open.on === true
      }
      // v863：子智能体完成是否提示（默认 true = 不提示）。写侧有分支、读侧也必须合并，
      //   否则刷新后前端读回的是默认值（"保存了但不生效"的经典半截活）。
      d.networkClock = s.networkClock !== false
      d.clockProbe = s.clockProbe === true
      d.autoRefreshTip = s.autoRefreshTip === true
      if (s.subagent && typeof s.subagent === 'object') d.subagent = Object.assign({}, d.subagent, { mute: s.subagent.mute !== false })
      // v761（全局音效设置）：四个事件逐个合并（缺字段回落到默认，不整块替换）
      if (s.events && typeof s.events === 'object') {
        // 默认秒数在覆盖前先记下（读取校验的回落目标）
        const defWaitTtl = {
          question: d.events.question ? d.events.question.ttlSec : 180,
          approval: d.events.approval ? d.events.approval.ttlSec : 180,
        }
        for (const k of Object.keys(d.events)) {
          if (s.events[k] && typeof s.events[k] === 'object') d.events[k] = Object.assign({}, d.events[k], s.events[k])
        }
        // 等待交互（question / approval）的「泡泡自动关闭」（统一控件）：
        //   默认关闭（autoClose=false、ttlSec=180、ttlSet=false）；旧版存过 autoClose=true、ttlSec=180
        //   （旧默认，内核从未消费）但没有 ttlSet=true 的，一律按关闭处理（保持等待泡泡常驻）。
        //   只改读取结果（保留 ttlSec 与未知字段），**不写盘**；新控件保存时才会写 ttlSet=true。
        for (const k of ['question', 'approval']) {
          const ev = d.events[k]
          if (!ev || typeof ev !== 'object') continue
          if (ev.autoClose === true && ev.ttlSet !== true) ev.autoClose = false
          ev.autoClose = ev.autoClose === true
          // 与前端 soundEventCfg() 同口径：只有 autoClose 真正开启时才保留 ttlSet:true
          ev.ttlSet = ev.autoClose === true && ev.ttlSet === true
          ev.ttlSec = nonNegSecOr(ev.ttlSec, defWaitTtl[k])
        }
        // v764：老数据里若还留着 events.turnCost.autoClose / ttlSec（已摘除的死键），读的时候就丢掉，
        // 免得它们继续随 settings 下发给前端（真实来源是 .dshw-size.json 的 turnCostCloseMs）。
        if (d.events.turnCost) { delete d.events.turnCost.autoClose; delete d.events.turnCost.ttlSec }
        // 未知事件键也保留（不消费但不丢）
        for (const k of Object.keys(s.events)) {
          if (!(k in d.events) && s.events[k] && typeof s.events[k] === 'object') d.events[k] = s.events[k]
        }
      }
      // 每个模型各自的提醒/预算：内置 DeepSeek 沿用顶层 alert/budget（旧配置零迁移）
      const byModel = s.models && typeof s.models === 'object' ? s.models : {}
      // 手动额度默认值：资源包/订阅制厂商没有额度接口时，总量与已用由用户在面板里手填
      const qDef = () => ({ on: false, mode: 'auto', total: 0, unit: 'tokens', used: 0, reset: 'none', baseAt: 0 })
      d.models = { [API_BUILTIN_ID]: { usdRate: byModel[API_BUILTIN_ID]?.usdRate || null, alert: d.alert, budget: d.budget, quota: Object.assign(qDef(), (byModel[API_BUILTIN_ID] && byModel[API_BUILTIN_ID].quota) || {}) } }
      for (const m of readApiRegistry().models) {
        if (!m || !m.id || m.id === API_BUILTIN_ID) continue
        const st = byModel[m.id] && typeof byModel[m.id] === 'object' ? byModel[m.id] : {}
        d.models[m.id] = {
          usdRate: st.usdRate || null,
          alert: Object.assign({}, usageSettingsDefaults().alert, st.alert || {}),
          budget: Object.assign({}, usageSettingsDefaults().budget, st.budget || {}),
          quota: Object.assign(qDef(), st.quota || {}),
          showPlan: st.showPlan !== false,
          ...(m.provider === 'local' ? { localTurn: st.localTurn || {} } : {}),
        }
      }
      // 未知/未来的设置键：原样保留（写侧不丢，读侧也不丢）
      for (const k of Object.keys(s)) {
        if (!(k in d)) d[k] = s[k]
      }
      return d
    }
    function writeUsageSettings(patch) {
      return withLedgerLock(() => {
        const led = readUsageLedger()
        led.settings = led.settings && typeof led.settings === 'object' ? led.settings : {}
        let p = patch || {}
        // 兼容 {settings:{...全量}}：解包后按扁平补丁语义合并（models 全量走下方 modelPatches），未知键保留
        if (p.settings && typeof p.settings === 'object' && !Array.isArray(p.settings)) {
          p = Object.assign({}, p.settings, p)
          delete p.settings
        }
        if (!p || typeof p !== 'object') p = {}
        if (p.taskEnd && typeof p.taskEnd === 'object') led.settings.taskEnd = Object.assign({}, led.settings.taskEnd || {}, p.taskEnd)
        if (p.alert && typeof p.alert === 'object') led.settings.alert = Object.assign({}, led.settings.alert || {}, p.alert)
        if (p.budget && typeof p.budget === 'object') led.settings.budget = Object.assign({}, led.settings.budget || {}, p.budget)
        // 每轮消耗提示内容(自定义提示窗口)
        if (p.turnCost && typeof p.turnCost === 'object') led.settings.turnCost = Object.assign({}, led.settings.turnCost || {}, p.turnCost)
        // v777：「等待交互提示」的交互开关（点角色是否也能关闭等待提示气泡）
        if (p.wait && typeof p.wait === 'object') led.settings.wait = Object.assign({}, led.settings.wait || {}, p.wait)
        // v863（用户报"取消勾选保存后重开仍是勾选"）：**写侧原来没有 subagent 分支** ⇒
        //   前端 PUT 的 { subagent: { mute:false } } 被静默丢掉，重开只能读到默认值(true=不提示)。
        //   这里只放行 mute 一个键（与其它分支一样，白名单式合并）。
        if (typeof p.networkClock === 'boolean') led.settings.networkClock = p.networkClock
        if (typeof p.clockProbe === 'boolean') led.settings.clockProbe = p.clockProbe
        if (typeof p.autoRefreshTip === 'boolean') led.settings.autoRefreshTip = p.autoRefreshTip
        if (p.subagent && typeof p.subagent === 'object') {
          led.settings.subagent = Object.assign({}, led.settings.subagent || {}, { mute: p.subagent.mute !== false })
        }
        // 时段切换提示（v0.6）：逐子项合并，保留未提交的字段
        if (p.periodTip && typeof p.periodTip === 'object') {
          const cur = led.settings.periodTip && typeof led.settings.periodTip === 'object' ? led.settings.periodTip : {}
          const next = Object.assign({}, cur)
          if (typeof p.periodTip.on === 'boolean') next.on = p.periodTip.on
          if (typeof p.periodTip.systemNotify === 'boolean') next.systemNotify = p.periodTip.systemNotify
          for (const k of ['switch', 'advance', 'open']) {
            if (p.periodTip[k] && typeof p.periodTip[k] === 'object') {
              next[k] = Object.assign({}, cur[k] && typeof cur[k] === 'object' ? cur[k] : {}, p.periodTip[k])
            }
          }
          if (next.advance && typeof next.advance === 'object' && next.advance.minutes !== undefined) {
            next.advance.minutes = periodMinutesNorm(next.advance.minutes)
          }
          led.settings.periodTip = next
        }
        // v761（全局音效设置）：events 补丁逐事件合并（前端只发改动的那几个字段）
        if (p.events && typeof p.events === 'object') {
          led.settings.events = led.settings.events && typeof led.settings.events === 'object' ? led.settings.events : {}
          for (const k of Object.keys(p.events)) {
            if (!p.events[k] || typeof p.events[k] !== 'object') continue
            led.settings.events[k] = Object.assign({}, led.settings.events[k] || {}, p.events[k])
          }
          // v764：events.turnCost 的 autoClose / ttlSec 已摘除（真实来源是 .dshw-size.json 的
          // turnCostCloseMs）—— 老数据里若还留着，借着这次保存删掉；老前端若还发这两个键也一并丢掉。
          const tcEv = led.settings.events.turnCost
          if (tcEv && typeof tcEv === 'object') { delete tcEv.autoClose; delete tcEv.ttlSec }
        }
        // 「恢复默认」：只重置音效/提示类键（不动外观、位置、账本、角色与泡泡自定义）
        if (p.resetEvents === true) {
          led.settings.events = soundEventsDefaults()
          // v777：等待提示的交互开关也属于"提示类键" ⇒ 一起恢复出厂默认（charClose=true）
          led.settings.wait = { charClose: true }
          led.settings.networkClock = true
          led.settings.clockProbe = false
          led.settings.autoRefreshTip = false
          // 任务结束音也属于「音效类键」：宿主重置与面板显示必须口径一致（否则面板显示与真实状态撕裂）
          // v774：重置目标 = 新的出厂默认（开 + 内置 A）
          led.settings.taskEnd = { on: true, sel: 'frag:cost_a' }
          // 时段切换提示同属「提示类键」：一起恢复出厂默认
          led.settings.periodTip = usageSettingsDefaults().periodTip
        }
        // 按模型保存提醒/预算：modelSettings:{id,…} 单模型（兼容旧面板）或 models:{[id]:{alert,budget,quota}} 全量
        const modelPatches = []
        if (p.modelSettings && p.modelSettings.id) modelPatches.push(p.modelSettings)
        if (p.models && typeof p.models === 'object' && !Array.isArray(p.models)) {
          for (const mid of Object.keys(p.models)) {
            const st = p.models[mid]
            if (st && typeof st === 'object') modelPatches.push(Object.assign({ id: mid }, st))
          }
        }
        for (const mp of modelPatches) {
          const mid = String(mp.id || '')
          if (!mid) continue
          led.settings.models = led.settings.models && typeof led.settings.models === 'object' ? led.settings.models : {}
          const cur = led.settings.models[mid] && typeof led.settings.models[mid] === 'object' ? led.settings.models[mid] : {}
          if (mp.usdRate !== undefined) {
            const rate = Number(mp.usdRate)
            if (mp.usdRate !== null && !(Number.isFinite(rate) && rate > 0 && rate <= 1000)) {
              return {ok:false, error:'请填写有效的美元汇率'}
            }
            cur.usdRate = rate || null
          }
          if (typeof mp.showPlan === 'boolean') cur.showPlan = mp.showPlan
          if (mp.localTurn && typeof mp.localTurn === 'object') {
            cur.localTurn = { ...cur.localTurn, ...mp.localTurn }
          }
          if (mp.alert && typeof mp.alert === 'object') cur.alert = Object.assign({}, cur.alert || {}, mp.alert)
          if (mp.budget && typeof mp.budget === 'object') cur.budget = Object.assign({}, cur.budget || {}, mp.budget)
          // 手动额度：整体覆盖（总量/单位/已用/重置周期/统计模式/开关）
          if (mp.quota && typeof mp.quota === 'object') {
            const q = Object.assign({}, mp.quota)
            const wantReset = !!q.resetBase
            delete q.resetBase
            // 「重置基准」：把累计 token 的基准点设为当前值 → 已用从 0 重新计
            if (wantReset) {
              const u = apiUsageRaw(mid)
              q.baseAt = Number(u && u.tokensTotal) || 0
            }
            cur.quota = Object.assign({}, cur.quota || {}, q)
          }
          led.settings.models[mid] = cur
          // 内置 DeepSeek：同步回写顶层字段，旧读取方（泡泡提醒）不受影响
          if (mid === API_BUILTIN_ID) {
            if (cur.alert) led.settings.alert = cur.alert
            if (cur.budget) led.settings.budget = cur.budget
          }
        }
        // 未知/未来设置键：原样保留（不丢）
        const KNOWN_SETTING_KEYS = new Set(['taskEnd', 'alert', 'budget', 'turnCost', 'wait', 'autoRefreshTip', 'networkClock', 'clockProbe', 'subagent', 'events', 'periodTip', 'resetEvents', 'modelSettings', 'models', 'settings'])
        for (const k of Object.keys(p)) {
          if (!KNOWN_SETTING_KEYS.has(k)) led.settings[k] = p[k]
        }
        if (!writeUsageLedger(led)) return { ok: false, error: '保存失败' }
        clock.configure(led.settings)
        if (p.subagent) subagentMuteCache.at = 0
        return { ok: true, settings: readUsageSettings() }
      })
    }
    // ===== 自定义 API 模型注册表（v655）=====
    // 文件：$DSH_HOME/.dshw-api.json → { version, models:[…], usage:{ [id]:{day,dayStart,lastBalance,delta,eventCost} } }
    // 密钥不落此文件：写入 DSH 官方凭据（ctx.credentials.set），读取走 credentials.resolve(keyRef)。
    function defaultApiRegistry() { return { version: 1, models: [], usage: {} } }
    function readApiRegistry() {
      for (const p of API_FILE_CANDIDATES) {
        try {
          const parsed = JSON.parse(fs.readFileSync(p, 'utf8'))
          if (parsed && Array.isArray(parsed.models)) {
            if (!parsed.usage || typeof parsed.usage !== 'object') parsed.usage = {}
            return parsed
          }
        } catch (err) {}
      }
      return defaultApiRegistry()
    }
    function stageConfig(dest, value, label) {
      const temp = dest + '.tmp-' + process.pid + '-' + Math.random().toString(36).slice(2)
      function discard() { try { fs.unlinkSync(temp) } catch {} }
      function fail(err) {
        discard()
        throw Object.assign(new Error(label + '写入失败，请检查磁盘空间和权限（' + (err.code || 'IO') + '）'), {status:500})
      }
      try {
        fs.mkdirSync(path.dirname(dest), {recursive:true})
        fs.writeFileSync(temp, JSON.stringify(value, null, 2), {flag:'wx', mode:0o600})
      } catch (err) { fail(err) }
      return {discard, commit() {
        try { ledgerIo(() => fs.renameSync(temp, dest)) } catch (err) { fail(err) }
      }}
    }
    function writeApiRegistry(reg) {
      stageConfig(API_FILE_CANDIDATES[0], reg, '模型配置').commit()
    }
    function apiTemplateOf(provider) {
      return API_TEMPLATES[String(provider || '')] || null
    }
    // 内置 DeepSeek 永远存在（不进注册表文件），其余来自注册表
    function apiBuiltinModel() {
      const t = API_TEMPLATES.deepseek
      return { id: API_BUILTIN_ID, name: t.name, provider: 'deepseek', currency: t.currency, keyRef: t.keyRef, builtin: true, matchIds: ['deepseek'] }
    }
    function apiAllModels() {
      const custom = readApiRegistry().models.filter((m) => m && m.id && m.id !== API_BUILTIN_ID)
      return [apiBuiltinModel()].concat(custom)
    }
    function apiModelById(id) {
      if (String(id || '') === API_BUILTIN_ID) return apiBuiltinModel()
      return readApiRegistry().models.find((m) => m && m.id === id) || null
    }
    // JSON 取值：支持 a.b[0].c
    function pickJsonPath(obj, pathStr) {
      try {
        const parts = String(pathStr || '').replace(/\[(\d+)\]/g, '.$1').split('.').filter((x) => x.length > 0)
        let cur = obj
        for (const p of parts) {
          if (cur === null || cur === undefined) return undefined
          cur = cur[p]
        }
        return cur
      } catch (err) { return undefined }
    }
    function apiNum(v, scale) {
      if (v == null || v === '') return null
      const n = Number(v)
      if (!isFinite(n)) return null
      const s = isFinite(Number(scale)) && Number(scale) > 0 ? Number(scale) : 1
      return n * s
    }
    // v724 非空合并：over 里的空串 / undefined / null **不覆盖** base。
    // 为什么需要：新建模型时表单里没填的字段会存成空串，若直接 Object.assign，
    // 空串会把模板自带的接口地址 / 字段路径"盖掉"，余额就永远查不到（会报「未配置余额接口地址」）。
    function mergeNonEmpty(base, over) {
      const out = Object.assign({}, base || {})
      const o = over && typeof over === 'object' ? over : {}
      for (const k of Object.keys(o)) {
        const v = o[k]
        if (v === undefined || v === null || v === '') continue
        if (v && typeof v === 'object' && !Array.isArray(v)) { out[k] = mergeNonEmpty(out[k], v); continue }
        out[k] = v
      }
      return out
    }
    // v724 递归去空：写注册表时用。让"没填的字段"根本不存在 → 模板默认值继续生效（配合 mergeNonEmpty）
    function stripEmptyDeep(o) {
      if (Array.isArray(o)) return o
      if (!o || typeof o !== 'object') return o
      const out = {}
      for (const k of Object.keys(o)) {
        const v = stripEmptyDeep(o[k])
        if (v === undefined || v === null || v === '') continue
        if (v && typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length) continue
        out[k] = v
      }
      return out
    }
    // PR #104（收窄版）：只放行 http/https，并挡掉云厂商元数据与 link-local 地址。
    // 关键取舍：**不拦回环与内网** —— 我们内置的 ollama 模板就推荐用户填
    // http://127.0.0.1:11434/v1（本地 Ollama / LM Studio），自建网关（New API 之类，
    // 见 issue #53）也跑在本机；拦掉它们会把正当用法一起打死。接口地址由用户自己在面板/
    // 注册表里填写，且所有 /dsh-whale/* 路由都在受信任栅栏之后 —— 真正要挡的是
    // 「被诱导去读云元数据把凭据带出来」，而不是「访问本机服务」。
    // decimal / octal / hex 形式的 IPv4 已由 WHATWG URL 规范化成点分十进制，这里只按规范化结果判定。
    function assertSafeApiUrl(u) {
      let parsed
      try { parsed = new URL(u) } catch { throw new Error('无效的接口地址') }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('不支持的协议: ' + parsed.protocol)
      const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '')
      if (host === 'metadata.google.internal' || host === 'metadata.goog' || host === '100.100.100.200') throw new Error('禁止访问云元数据地址')
      const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)
      if (m) {
        const [a, b] = [Number(m[1]), Number(m[2])]
        if (a === 169 && b === 254) throw new Error('禁止访问 link-local 地址')
        if (a === 0) throw new Error('禁止访问该地址')
      }
      if (/^fe[89ab][0-9a-f]:/i.test(host)) throw new Error('禁止访问 link-local 地址')
      // v761（安全修复 S1）：URL 里不允许带 userinfo（`https://user:pass@host/`）——
      // 它是把凭据塞进 URL 的另一种写法，也会让日志/报错里出现凭据
      if (parsed.username || parsed.password) throw new Error('接口地址不允许携带用户名/密码')
    }
    // —— v761（安全修复 S1）：**凭据目的地白名单** ——
    // 规则：只有当目标 origin **恰好等于该厂商内置模板里写死的端点**时，才允许携带凭据；
    // 其它地址（用户自定义 URL、以及由 `{base}` 展开出来的地址）都必须带 `model.allowCustomHost === true`
    // 才放行 —— 而该标志**只能由本机（回环）来源的写请求设置**（见 writeRejection），
    // 因此远端会话即使改了配置，也拿不到凭据。
    // 注意：**含 `{base}` 的模板 URL 不算可信**（base 是用户可填字段），一律按自定义地址处理。
    function originOfUrl(u) {
      try {
        const p = new URL(String(u))
        if (p.protocol !== 'http:' && p.protocol !== 'https:') return ''
        return p.origin.toLowerCase()
      } catch (err) { return '' }
    }
    function templateOrigins(tpl) {
      const out = new Set()
      const add = (u) => {
        const s = String(u == null ? '' : u)
        if (!s || s.indexOf('{base}') >= 0) return
        const o = originOfUrl(s.replace('{key}', 'placeholder'))
        if (o) out.add(o)
      }
      add(tpl && tpl.probeUrl)
      add(tpl && tpl.balance && tpl.balance.url)
      add(tpl && tpl.balance && tpl.balance.usage && tpl.balance.usage.url)
      add(tpl && tpl.quota && tpl.quota.url)
      return out
    }
    function credentialMayGoTo(model, tpl, url) {
      const o = originOfUrl(url)
      if (!o) return false
      if (templateOrigins(tpl).has(o)) return true
      return !!(model && model.allowCustomHost === true)
    }
    function warnCredDestinationOnce(url) {
      try {
        const o = originOfUrl(url) || '(无效地址)'
        if (!warnCredDestinationOnce.seen) warnCredDestinationOnce.seen = new Set()
        if (warnCredDestinationOnce.seen.has(o)) return
        warnCredDestinationOnce.seen.add(o)
        console.warn('[whale-balance] 已拒绝把凭据发送到非内置端点：' + o
          + '（若这是你自建/自托管的网关，请在**本机**打开插件面板，对该模型勾选「允许把凭据发送到自定义地址」）')
      } catch (err) {}
    }
    // 解析凭据 + 目的地校验：所有"带凭据发请求"的地方都必须走这里
    async function keyForDestination(model, tpl, url) {
      let key = ''
      try {
        const cred = await ctx.credentials.resolve(model.keyRef || tpl.keyRef || '')
        key = cred && cred.value ? String(cred.value) : ''
      } catch (err) { key = '' }
      if (!key) return { key: '', code: 'NO_KEY', error: '未配置 ' + (model.keyRef || tpl.keyRef || 'API key') }
      if (!credentialMayGoTo(model, tpl, url)) {
        warnCredDestinationOnce(url)
        return {
          key: '', code: 'DEST_NOT_ALLOWED',
          error: '该地址不是 ' + String((tpl && tpl.name) || model.provider || '该厂商') + ' 的内置端点，'
            + '已拒绝把凭据发出去。若这是你自建/自托管的网关，请**在本机**打开插件面板，'
            + '对该模型勾选「允许把凭据发送到自定义地址」后重试。',
        }
      }
      return { key, code: '', error: '' }
    }
    // v789（issue #190）：余额/额度接口不再局限于 GET —— 模板或模型条目可声明 method / body。
    //   ① method 默认 GET；非 GET 时带 `Content-Type: application/json` 并把 body 发出去；
    //   ② body 支持占位符：`{key}`（凭据）、`{base}`（Base URL）、以及 `model.params` 里的任意键（如 `{uuid}`）
    //      —— 这样"POST /v1/enterprise/account {"uuid":"…"}" 这类自建网关不需要再额外挂一层转换服务；
    //   ③ 安全边界不变：body 只来自配置（不接受请求方传入），目的地仍走 credentialMayGoTo() 白名单，
    //      URL 仍过 assertSafeApiUrl()。
    function bodyWithPlaceholders(body, key, base, params) {
      let s = String(body == null ? '' : body)
      s = s.split('{key}').join(String(key == null ? '' : key))
      s = s.split('{base}').join(String(base == null ? '' : base))
      if (params && typeof params === 'object') {
        for (const k of Object.keys(params)) {
          const v = params[k]
          if (v === undefined || v === null || typeof v === 'object') continue
          s = s.split('{' + k + '}').join(String(v))
        }
      }
      return s
    }
    function httpMethodOf(cfg) {
      const m = String((cfg && cfg.method) || 'GET').trim().toUpperCase()
      return /^[A-Z]{3,7}$/.test(m) ? m : 'GET'
    }
    // v791（用户要求 + 安全加固）：请求头支持「英文分号分隔的 头名:值 列表」。
    //   语义：`auth` 从"Authorization 头的值"升级为**请求头列表**，例如
    //     x-api-key:{key};anthropic-version:2023-06-01
    //   向后兼容：**不带冒号**的写法（`Bearer {key}` / `{key}`）仍按 **Authorization 头**处理
    //   ⇒ 30 个内置模板与所有老用户配置一个字都不用改。
    //   ⚠️ 安全（这是本能力最容易出事的地方，逐条设防）：
    //     ① 头名必须匹配 RFC7230 的 token 字符集（杜绝 `X: a` 这类含空格/控制字符的名字）；
    //     ② **禁** Host / Content-Length / Connection / Transfer-Encoding / TE / Upgrade / Cookie /
    //        Proxy-* / Keep-Alive —— 这些能绕过宿主的 Host 信任栅栏（`DSHW_TRUSTED_HOSTS`）、
    //        或制造请求走私；被忽略的头会在日志里提示一次（不静默）；
    //     ③ 头值去掉 CR/LF（防头注入）并限长；单次最多 10 个头；整串限长 2000；
    //     ④ `{key}` 只在**值**里替换（头名不参与），且密钥永不回显/打日志。
    const HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/
    const HEADER_DENY = new Set(['host', 'content-length', 'connection', 'transfer-encoding', 'te', 'upgrade',
      'cookie', 'proxy-authorization', 'proxy-connection', 'keep-alive'])
    const HEADER_MAX_COUNT = 10
    const HEADER_NAME_MAX = 64
    const HEADER_VALUE_MAX = 1000
    const HEADER_RAW_MAX = 2000
    const headerWarned = new Set()
    function headerWarnOnce(name) {
      const k = String(name)
      if (headerWarned.has(k)) return
      headerWarned.add(k)
      try { console.warn('[dsh-whale] 已忽略请求头「' + k + '」（安全策略：非法头名或禁止的头）') } catch (err) {}
    }
    function headersFromAuth(auth, key) {
      const out = {}
      let raw = String(auth == null ? 'Bearer {key}' : auth)
      if (raw.length > HEADER_RAW_MAX) raw = raw.slice(0, HEADER_RAW_MAX)
      let count = 0
      for (const seg of raw.split(';')) {
        const s = seg.trim()
        if (!s) continue
        const i = s.indexOf(':')
        if (i === 0) continue // 「:xxx」没有头名 → 跳过
        const name = (i > 0 ? s.slice(0, i) : 'Authorization').trim()
        let value = (i > 0 ? s.slice(i + 1) : s).trim()
        if (!name || !value) continue
        if (name.length > HEADER_NAME_MAX || !HEADER_NAME_RE.test(name)) { headerWarnOnce(name); continue }
        if (HEADER_DENY.has(name.toLowerCase())) { headerWarnOnce(name); continue }
        if (!Object.prototype.hasOwnProperty.call(out, name) && count >= HEADER_MAX_COUNT) continue
        value = value.replace(/[\r\n]+/g, ' ').slice(0, HEADER_VALUE_MAX).replace('{key}', String(key == null ? '' : key))
        out[name] = value
        count++
      }
      return out
    }
    function headerNameExists(headers, lowerName) {
      for (const k of Object.keys(headers)) if (k.toLowerCase() === lowerName) return true
      return false
    }
    async function apiFetchJson(url, auth, key, opts) {
      const o = opts || {}
      // v791：头列表（默认值仍是单个 Authorization，与老行为逐字节一致）
      const headers = headersFromAuth(auth, key)
      // v724：URL 里也支持 {key}（如 Gemini 的 ?key=… 形式；auth 传空串时不带 Authorization 头）
      const u = String(url).replace('{key}', key)
      assertSafeApiUrl(u)
      const init = { headers, signal: AbortSignal.timeout(15000), redirect: 'error' }
      const method = httpMethodOf(o)
      if (method !== 'GET') {
        init.method = method
        const raw = o.body
        if (raw !== undefined && raw !== null && String(raw).length) {
          // 用户自己在头列表里写了 Content-Type 就用他的（不覆盖）
          if (!headerNameExists(headers, 'content-type')) headers['Content-Type'] = 'application/json'
          init.body = bodyWithPlaceholders(raw, key, o.base, o.params)
        }
      }
      const res = await fetch(u, init)
      if (!res.ok) throw new Error('HTTP ' + res.status)
      return await res.json()
    }
    // 测试连通性：优先模板的 probeUrl（如方舟 /api/v3/models），否则用余额接口/Base URL
    // 从响应体里提炼「业务层错误」：有些接口（如智谱额度）key 不对也返回 HTTP 200，
    // 真正的问题在 body 的 code/msg（例如「当前用户不存在coding plan」），必须报出来
    function apiBusinessError(data) {
      if (!data || typeof data !== 'object') return ''
      if (Number(data.base_resp?.status_code)) return String(data.base_resp.status_msg || '订阅接口错误 ' + data.base_resp.status_code).slice(0,120)
      if (data.success === false || data.ok === false) {
        return String(data.msg || data.message || data.error || 'success=false').slice(0, 120)
      }
      const code = Number(data.code)
      if (isFinite(code) && code !== 0 && code !== 200 && data.msg) return String(data.msg).slice(0, 120)
      if (typeof data.error === 'string' && data.error) return data.error.slice(0, 120)
      if (data.error && typeof data.error === 'object' && data.error.message) return String(data.error.message).slice(0, 120)
      return ''
    }
    function hasBalanceFields(model) {
      const r = model.response
      return !!(r && (r.balance || r.items || r.total))
    }
    function modelBaseUrl(model) {
      const base = String(model.baseUrl || '').replace(/\/+$/, '')
      return ['openai_compat','ollama'].includes(model.provider) ? base.replace(/\/v1$/i, '') : base
    }
    function requestEndpoint(url, base) {
      return String(url || '').trim().replace(/\{\{\s*baseUrl\s*\}\}|\{base\}/gi, () => base)
    }
    async function apiProbeModel(model) {
      if (!model) return { ok: false, error: '模型不存在' }
      const tpl = apiTemplateOf(model.provider) || {}
      if (model.id === API_BUILTIN_ID) {
        const r = await fetchBalance()
        return r.ok ? { ok: true, detail: '余额 ' + r.totalBalance + ' ' + (r.currency || 'CNY') } : { ok: false, error: r.error || r.code }
      }
      const base = modelBaseUrl(model)
      if (!isExplicitRequestModel(model) && tpl.quota) {
        const plan = await fetchModelQuota(model)
        return plan.ok ? { ok: true, detail: '订阅额度查询成功' } : plan
      }
      if (isExplicitRequestModel(model) && hasBalanceFields(model)) {
        const r = await fetchModelBalance(model)
        return r.ok ? { ...r, balance: r.remaining, detail: '余额 ' + r.remaining + ' ' + r.currency } : r
      }
      // 未指定余额字段的显式请求，只验证连通性。
      if (isExplicitRequestModel(model)) {
        try {
          const reqInfo = normalizeApiRequest(model.request)
          const url0 = requestEndpoint(reqInfo.url, base)
          if (!url0) return { ok: false, error: '没有可测试的接口（请填请求地址）' }
          const k = await keyForDestination(model, tpl, url0)
          const key = k && k.key ? k.key : ''
          if (usesSecretTemplate(reqInfo) && !key) return { ok: false, code: (k && k.code) || 'NO_KEY', error: (k && k.error) || '未配置密钥' }
          const req = buildRequest(model, {
            key, baseUrl: base, model: model.name || model.id || '',
            currency: model.currency || tpl.currency || 'CNY', env: process.env, params: model.params,
          })
          if (key && !credentialMayGoTo(model, tpl, req.url)) return { ok:false, code:'DEST_NOT_ALLOWED', error:'请求地址未获凭据授权' }
          const res = await executeRequest(req)
          const data = res.data
          const bizErr = apiBusinessError(data)
          if (bizErr) return { ok: false, error: '测试失败: ' + bizErr }
          let detail = 'HTTP ' + res.status
          if (data && Array.isArray(data.data)) detail = '可用模型 ' + data.data.length + ' 个'
          else if (data && data.data && Array.isArray(data.data.models)) detail = '可用模型 ' + data.data.models.length + ' 个'
          return { ok: true, detail: detail }
        } catch (err) {
          return { ok: false, error: '测试失败: ' + String((err && err.message) || err).slice(0, 140) }
        }
      }
      // 旧式模型（balance/probeUrl 描述）：保持原有兼容链路
      const b = mergeNonEmpty(tpl.balance, model.balance) // v724：模型侧空串不再覆盖模板
      // v789（issue #190）：声明了 POST 等非 GET 方法时，测试就直接打**用户配置的余额接口**（带同一个 body）——
      // 否则会拿 GET 去打一个只支持 POST 的地址、误报"测试失败"（probeUrl 多是 models 列表，body 不通用）。
      const nonGet = httpMethodOf(b) !== 'GET'
      const url = String(nonGet ? (b.url || tpl.probeUrl || '') : (tpl.probeUrl || b.url || (base ? base + '/v1/models' : ''))).replace('{base}', base)
      if (!url) return { ok: false, error: '没有可测试的接口（请填余额接口或 Base URL）' }
      // v761（安全修复 S1）：只在目的地可信时才带上凭据
      const anonymous = model.provider === 'ollama' && !b.auth
      const k = anonymous ? {key:''} : await keyForDestination(model, tpl, url)
      if (!anonymous && !k.key) return { ok: false, code: k.code, error: k.error }
      const key = k.key
      try {
        const data = await apiFetchJson(url, b.auth, key, { method: b.method, body: b.body, base: base, params: model.params })
        const bizErr = apiBusinessError(data)
        if (bizErr) return { ok: false, error: '测试失败: ' + bizErr }
        let detail = 'HTTP 200'
        if (data && Array.isArray(data.data)) detail = '可用模型 ' + data.data.length + ' 个'
        else if (data && data.data && Array.isArray(data.data.models)) detail = '可用模型 ' + data.data.models.length + ' 个'
        return { ok: true, detail: detail }
      } catch (err) {
        return { ok: false, error: '测试失败: ' + String((err && err.message) || err).slice(0, 150) }
      }
    }
    // v789（issue #180/#181）：额度接口里"多窗口 + 数组顺序不保证"的通用取数。
    //   智谱 `GET /api/monitor/usage/quota/limit` 返回的 `data.limits[]` 是**扁平条目数组**：
    //   `TOKENS_LIMIT` 是每条的 `type` 字段值（不是 `limits[0]` 的子对象），5h 窗口不保证排在 `[0]`
    //   （实测：pro 账号 `limits[0]` 是 TIME_LIMIT，max 账号 `limits[0]` 是 TOKENS_LIMIT ⇒ 按位置取数必然出错过），
    //   而且新注册/credit 制账号把 `type` 改成了 `CREDIT_LIMIT`。
    //   所以模板可以声明 `pick: { list, type/types, unit, number }`：先选中**那一条**，再把它的字段当作取数根。
    function pickQuotaEntry(data, pick) {
      try {
        if (!pick || !pick.list) return null
        const arr = pickJsonPath(data, pick.list)
        if (!Array.isArray(arr)) return null
        const types = []
        if (pick.type) types.push(String(pick.type))
        if (Array.isArray(pick.types)) for (const t of pick.types) types.push(String(t))
        const unit = (pick.unit === undefined || pick.unit === null) ? null : Number(pick.unit)
        const number = (pick.number === undefined || pick.number === null) ? null : Number(pick.number)
        for (const it of arr) {
          if (!it || typeof it !== 'object') continue
          if (types.length && types.indexOf(String(it.type)) < 0) continue
          if (unit !== null && Number(it.unit) !== unit) continue
          if (number !== null && Number(it.number) !== number) continue
          return it
        }
        return null
      } catch (err) { return null }
    }
    // 订阅额度（Coding Plan）解析：各厂商字段不同，统一归一成「已用% + 重置时间 + 档位」
    //   zhipu:    data.limits[] 里 type=TOKENS_LIMIT/CREDIT_LIMIT + unit=3(5h)/6(周) 的条目（v789 起按 pick 选）
    //   kimi:     优先 5h 和共享月额度，兼容旧版 usage
    //   minimax:  model_remains[0].current_interval_remaining_percent（剩余%）+ end_time(ms)
    async function fetchModelQuota(model) {
      if (!model) return { ok: false, error: '模型不存在' }
      const tpl = apiTemplateOf(model.provider) || {}
      // v789（issue #180 建议 3）：模型条目也能覆盖额度配置 —— 厂商接口变动时用户可自救（不留空即覆盖）
      const q = mergeNonEmpty(tpl.quota, model.quota)
      if (!q || !q.url) return { ok: false, code: 'NO_QUOTA', error: '该厂商没有订阅额度接口' }
      const base = String(model.baseUrl || '').replace(/\/+$/, '')
      const url = String(q.url).replace('{base}', base)
      // v761（安全修复 S1）：额度 URL 虽来自模板，但 `{base}` 会被用户字段改写，同样要校验目的地
      const k = await keyForDestination(model, tpl, url)
      if (!k.key) return { ok: false, code: k.code, error: k.error }
      const key = k.key
      try {
        const data = await apiFetchJson(url, q.auth, key, { method: q.method, body: q.body, base: base, params: model.params })
        const bizErr = apiBusinessError(data)
        if (bizErr) return { ok: false, code: 'BIZ', error: bizErr }
        let j = q.json || {}
        const num = v => {
          if (typeof v !== 'number' && (typeof v !== 'string' || !v.trim())) return null
          return Number.isFinite(Number(v)) ? Number(v) : null
        }
        if (model.provider === 'kimi_coding' && (!model.quota?.json || j.remain === 'usage.remaining')) {
          // 新版仍可能返回已过期的顶层 usage，不能混用它的数值或重置时间。
          if (data.usages?.limit_5h || data.usages?.limit_month_total) j = tpl.quota.json
          else {
            const rolling = Array.isArray(data.limits) && data.limits.find(it =>
              Number(it?.window?.duration) === 300 && it.window.timeUnit === 'TIME_UNIT_MINUTE' && it.detail)
            const root = rolling ? 'limits.' + data.limits.indexOf(rolling) + '.detail.' : 'usage.'
            j = {remain:root+'remaining', total:root+'limit', resetAt:root+'resetTime'}
          }
        }
        // v789：若模板声明了顶层 pick（单窗口 + 数组筛选），先把取数根换成选中的那条
        const jroot = j.pick ? (pickQuotaEntry(data, j.pick) || {}) : data
        let usedPct = null, remainPct = null, resetAt = null, level = '', weeklyUsedPct = null
        if (j.percent) { const p = num(pickJsonPath(jroot, j.percent)); if (p !== null) usedPct = p }
        if (j.remainPct) {
          const p = num(pickJsonPath(jroot, j.remainPct))
          if (p !== null) { remainPct = p; if (usedPct === null) usedPct = Math.max(0, 100 - p) }
        }
        if (j.weeklyRemainPct) {
          const p = num(pickJsonPath(jroot, j.weeklyRemainPct))
          if (p !== null) weeklyUsedPct = Math.max(0, 100 - p)
        }
        if (j.remain && j.total) {
          const r0 = num(pickJsonPath(jroot, j.remain))
          const t0 = num(pickJsonPath(jroot, j.total))
          if (r0 !== null && t0) {
            remainPct = Math.max(0, Math.min(100, r0 / t0 * 100))
            usedPct = Math.max(0, 100 - remainPct)
          }
        }
        if (j.resetAt) resetAt = pickJsonPath(jroot, j.resetAt)
        if (j.resetAtMs) { const ms = num(pickJsonPath(jroot, j.resetAtMs)); if (ms !== null) resetAt = ms }
        if (j.level) level = String(pickJsonPath(data, j.level) || '')
        // v0.3.1：多窗口额度 —— 有些订阅额度接口一次返回多个窗口（如 OpenCode Go 的
        // rolling / weekly / monthly），每个窗口各有「已用% + 重置时间」。模板用
        // json.windows: [{ key, label, percent, resetAt }] 描述；这里归一成 windows 数组，
        // 并把第一个窗口回填成主窗口 usedPct / resetAt，保持原有单窗口链路的兼容。
        let windows = null
        if (Array.isArray(j.windows)) {
          const list = []
          for (const w of j.windows) {
            if (!w) continue
            // v789：每个窗口可以各自 pick 一条（智谱 5h=unit3 / 周=unit6），选中后以该条为取数根
            const wroot = w.pick ? (pickQuotaEntry(data, w.pick) || {}) : data
            let wp = w.percent ? num(pickJsonPath(wroot, w.percent)) : null
            const scale = num(w.scale)
            if (wp !== null) wp = Math.max(0, Math.min(100, wp * (scale > 0 ? scale : 1)))
            let wr = null
            if (w.resetAt) {
              const rv = pickJsonPath(wroot, w.resetAt)
              if (rv !== undefined && rv !== null && rv !== '') wr = rv
            }
            if (wp === null && wr === null) continue
            list.push({ key: String(w.key || ''), label: String(w.label || ''), usedPct: wp, resetAt: wr })
          }
          if (list.length) windows = list
        }
        if (windows) {
          const w0 = windows[0]
          if (usedPct === null && w0.usedPct !== null) usedPct = w0.usedPct
          if (remainPct === null && usedPct !== null) remainPct = 100 - usedPct
          if (!resetAt && w0.resetAt !== null) resetAt = w0.resetAt
          if (weeklyUsedPct === null) {
            for (const w of windows) {
              if ((w.key === 'weekly' || w.label === '周') && w.usedPct !== null) { weeklyUsedPct = w.usedPct; break }
            }
          }
        }
        if (usedPct === null && remainPct === null && !resetAt && !windows) {
          return { ok: false, code: 'PARSE', error: '额度接口返回无法解析（字段路径不匹配）' }
        }
        return { ok: true, usedPct, remainPct, resetAt, level, weeklyUsedPct, windows }
      } catch (err) {
        return { ok: false, code: 'HTTP', error: '额度接口请求失败: ' + String((err && err.message) || err).slice(0, 140) }
      }
    }
    // 厂商回报「账号没有该订阅套餐」（如智谱的「当前用户不存在coding plan」）：
    // 对没订阅的用户这行没意义，标记 hide 让前端不显示（真正的网络/密钥错误不隐藏）
    function apiPlanNoPlan(msg) {
      const s = String(msg || '').toLowerCase()
      if (!s) return false
      return s.indexOf('coding plan') >= 0 || s.indexOf('不存在') >= 0 || s.indexOf('未订阅') >= 0 ||
        s.indexOf('not subscribed') >= 0 || s.indexOf('no plan') >= 0 || s.indexOf('no active') >= 0 ||
        s.indexOf('subscription') >= 0
    }
    // 取某模型余额：DeepSeek 复用既有官方链路；其余按模板/自定义描述请求并解析
    async function fetchModelBalance(model) {
      if (!model) return { ok: false, code: 'NO_MODEL', error: '模型不存在' }
      if (model.id === API_BUILTIN_ID) {
        const r = await fetchBalance()
        if (!r.ok) return r
        return { ok: true, remaining: Number(r.totalBalance), currency: r.currency || 'CNY' }
      }
      const tpl = apiTemplateOf(model.provider) || {}
      const b = mergeNonEmpty(tpl.balance, model.balance) // v724：模型侧空串不再覆盖模板
      if (!b.url && !isExplicitRequestModel(model)) return { ok: false, code: 'NO_URL', error: '未配置余额接口地址' }
      const base = modelBaseUrl(model)
      // 新式自定义请求（显式 request）：走 custom-http 构造器（含 items 多币种 / jsonpath 解析）
      if (isExplicitRequestModel(model)) {
        const reqInfo = normalizeApiRequest(model.request)
        const url0 = requestEndpoint(reqInfo.url, base)
        if (!url0) return { ok: false, code: 'NO_URL', error: '未配置余额接口地址' }
        const k = await keyForDestination(model, tpl, url0)
        const key = k && k.key ? k.key : ''
        if (usesSecretTemplate(reqInfo) && !key) return { ok: false, code: (k && k.code) || 'NO_KEY', error: (k && k.error) || '未配置密钥' }
        try {
          const req = buildRequest(model, {
            key, baseUrl: base, model: model.name || model.id || '',
            currency: model.currency || tpl.currency || 'CNY', env: process.env, params: model.params,
          })
          if (key && !credentialMayGoTo(model, tpl, req.url)) return { ok:false, code:'DEST_NOT_ALLOWED', error:'请求地址未获凭据授权' }
          const res = await executeRequest(req)
          const data = res.data
          const bizErr = apiBusinessError(data)
          if (bizErr) return { ok: false, code: 'BIZ', error: bizErr }
          if ((model.provider === 'modelgo' || model.provider === 'modelgo_intl') &&
              model.response?.items === 'items' && Array.isArray(data?.items) && data.items.length > 1) {
            return { ok:false, code:'TENANT', error:'有多个 ModelGo 工作空间，请在请求头中添加 X-Tenant-Id 指定目标租户' }
          }
          const parsed = parseBalanceResponse(data, model)
          // 兼容网关把总额和已用分为两个接口。仅对预设的 GET 和字段追加同源请求。
          if (parsed.ok && model.provider === 'openai_compat' && req.method === 'GET' &&
              req.url === requestEndpoint(tpl.balance.url, base) && model.response?.total === 'hard_limit_usd' &&
              !model.response.used && !model.response.balance && !model.response.items) {
            const usage = tpl.balance.usage
            const url = requestEndpoint(usage.url, base)
            const result = await executeRequest({ ...req, url })
            const used = apiNum(pickJsonPath(result.data, usage.json.used), usage.json.scale)
            if (used === null || parsed.total == null) return { ok:false, code:'SHAPE', error:'网关账单缺少总额或已用金额' }
            parsed.used = used
            parsed.remaining = parsed.total - used
          }
          if (parsed && parsed.ok) {
            const out = { ok: true, remaining: parsed.remaining, total: parsed.total, used: parsed.used || 0, currency: parsed.currency || model.currency || tpl.currency || 'CNY' }
            if (Array.isArray(parsed.items)) out.items = parsed.items
            return out
          }
          return { ok: false, code: 'SHAPE', error: (parsed && parsed.error) || '接口返回里没找到配置的字段（检查 JSON 路径）' }
        } catch (err) {
          return { ok: false, code: 'HTTP', error: '余额接口请求失败: ' + String((err && err.message) || err).slice(0, 160) }
        }
      }
      const url = String(b.url).replace('{base}', base)
      // v761（安全修复 S1）：凭据只在目的地可信（厂商内置端点 / 本机确认过的自定义地址）时才带上
      const k = await keyForDestination(model, tpl, url)
      if (!k.key) return { ok: false, code: k.code, error: k.error }
      const key = k.key
      try {
        // v789（issue #190）：把 method / body / params 一并交给取数层（默认 GET，与以前完全一致）
        const data = await apiFetchJson(url, b.auth, key, { method: b.method, body: b.body, base: base, params: model.params })
        const j = b.json || {}
        let remaining = null
        let total = null
        let used = 0
        if (j.remaining) { const v = apiNum(pickJsonPath(data, j.remaining), j.scale); if (v !== null) remaining = v }
        if (j.total) { const v = apiNum(pickJsonPath(data, j.total), j.scale); if (v !== null) total = v }
        if (j.used) { const v = apiNum(pickJsonPath(data, j.used), j.scale); if (v !== null) used += v }
        if (b.usage && b.usage.url) {
          const u = b.usage
          // v761（安全修复 S1）：usage 是可选增强 —— 目的地不可信就跳过，绝不把凭据发出去
          const usageUrl = String(u.url).replace('{base}', base)
          if (credentialMayGoTo(model, tpl, usageUrl)) {
          const d2 = await apiFetchJson(usageUrl, u.auth || b.auth, key)
          const j2 = u.json || {}
          if (j2.used) { const v = apiNum(pickJsonPath(d2, j2.used), j2.scale); if (v !== null) used += v }
          } else { warnCredDestinationOnce(usageUrl) }
        }
        if (remaining === null && total !== null) remaining = total - used
        if (remaining === null) return { ok: false, code: 'SHAPE', error: '接口返回里没找到配置的字段（检查 JSON 路径）' }
        const currency = model.provider === 'deepseek' && data.balance_infos?.[0]?.currency
        return { ok: true, remaining, total, used, currency: currency || model.currency || tpl.currency || 'CNY' }
      } catch (err) {
        return { ok: false, code: 'HTTP', error: '余额接口请求失败: ' + String((err && err.message) || err).slice(0, 160) }
      }
    }
    // 逐模型记录的骨架：跨天只重置「当日」字段，累计量（tokensTotal/tokensMonth）保留
    function apiUsageNewDay(cur, day, dayKey) {
      const prev = cur && typeof cur === 'object' ? cur : {}
      const mk = String(dayKey || '').slice(0, 7)
      return {
        day: day, dayStart: null, lastBalance: null, delta: 0, eventCost: 0, eventTokens: 0, currency: '',
        tokensTotal: Number(prev.tokensTotal) || 0,
        month: mk,
        tokensMonth: prev.month === mk ? (Number(prev.tokensMonth) || 0) : 0,
      }
    }
    // 逐模型余额差记账（与 DeepSeek 账本同口径：当天首次观测为基准，之后累加下降额）
    function apiRecordBalance(id, remaining, currency) {
      try {
        const reg = readApiRegistry()
        reg.usage = reg.usage && typeof reg.usage === 'object' ? reg.usage : {}
        const day = todayKey()
        let cur = reg.usage[id]
        if (!cur || cur.day !== day) cur = apiUsageNewDay(cur, day, todayKey())
        if (typeof remaining === 'number' && isFinite(remaining)) {
          // 切换钱包时分别保留当日基线。不同币种的余额不能相减。
          const code = String(currency || 'CNY').toUpperCase()
          if (!/^[A-Z]{3}$/.test(code)) return null
          if (!cur.currency) cur.currency = String(reg.models.find(m => m.id === id)?.currency || code).toUpperCase()
          if (cur.currency !== code) {
            cur.wallets = cur.wallets || {}
            cur.wallets[cur.currency] = {dayStart:cur.dayStart, lastBalance:cur.lastBalance, delta:cur.delta, pendingDrop:cur.pendingDrop}
            cur.pendingDrop = null
            Object.assign(cur, cur.wallets[code] || {dayStart:null, lastBalance:null, delta:0})
            cur.currency = code
          }
          if (cur.dayStart === null || cur.dayStart === undefined) cur.dayStart = remaining
          recordWalletDelta(cur, remaining)
        }
        reg.usage[id] = cur
        writeApiRegistry(reg)
        return cur
      } catch (err) { return null }
    }
    // 今日已用：来源可能是「余额差」（厂商币种）或「会话事件金额」（已按自定义单价折算成人民币）。
    // 两种来源币种不同 → 返回值必须带上 currency，前端显示与阈值比较都按它走，
    // 否则 USD 单价的模型会把人民币数额渲染成 $、或拿两种单位直接比大小。
    function apiTodayUsage(id, modelCurrency) {
      const mcur = String(modelCurrency || 'CNY').toUpperCase() || 'CNY'
      try {
        const reg = readApiRegistry()
        const cur = reg.usage && reg.usage[id]
        if (!cur || cur.day !== todayKey()) return { amount: 0, source: 'none', currency: mcur }
        const wallet = cur.currency && cur.currency !== mcur ? cur.wallets?.[mcur] : cur
        if (Number.isFinite(wallet?.lastBalance)) return { amount: preciseMoney(wallet.delta || 0), source: 'balance', currency: mcur }
        return { amount: preciseMoney(Number(cur.eventCost) || 0), source: 'events', currency: 'CNY' }
      } catch (err) { return { amount: 0, source: 'none', currency: mcur } }
    }
    function apiUsageRaw(id) {
      try {
        const reg = readApiRegistry()
        return (reg.usage && reg.usage[id]) || null
      } catch (err) { return null }
    }
    // 额度「已用」：自动模式用会话 token 统计（不重置=累计-基准，每日=今日，每月=本月）
    function apiQuotaAutoUsed(id, q) {
      const u = apiUsageRaw(id) || {}
      const reset = (q && q.reset) || 'none'
      // 单位是「金额（元）」时自动统计意义不成立：自动累计的是 token，不是钱。
      // 这里直接回退成手动值（q.used），避免把 token 数当金额显示；界面上也约束为只能手动填写。
      if (q && q.unit === 'money' && q.mode === 'auto') {
        return Math.round(Number(q.used) || 0)
      }
      if (reset === 'daily') return Math.round(Number(u.eventTokens) || 0)
      if (reset === 'monthly') return Math.round(Number(u.tokensMonth) || 0)
      const total = Number(u.tokensTotal) || 0
      const baseAt = Number(q && q.baseAt) || 0
      // used 在自动模式下表示「起始已用」（装机前已经用掉的部分）
      return Math.round((Number(q && q.used) || 0) + Math.max(0, total - baseAt))
    }
    function apiAttributeEvent(accountId, cost, tokens, saved) {
      try {
        const reg = readApiRegistry()
        const hit = reg.models.find(m => m.id === accountId)
        if (!hit) return false
        reg.usage = reg.usage && typeof reg.usage === 'object' ? reg.usage : {}
        const day = todayKey()
        let cur = reg.usage[hit.id]
        if (!cur || cur.day !== day) cur = apiUsageNewDay(cur, day, todayKey())
        if (hit.provider === 'local') cur.saved = addMoney(cur.saved || 0,saved)
        cur.eventCost = addMoney(Number(cur.eventCost) || 0, Number(cost) || 0)
        cur.eventTokens = (Number(cur.eventTokens) || 0) + (Number(tokens) || 0)
        // 累计量：额度（资源包/订阅）按它算已用；跨天不清零
        const tk = Number(tokens) || 0
        cur.tokensTotal = (Number(cur.tokensTotal) || 0) + tk
        const mk = todayKey().slice(0, 7)
        if (cur.month !== mk) { cur.month = mk; cur.tokensMonth = 0 }
        cur.tokensMonth = (Number(cur.tokensMonth) || 0) + tk
        reg.usage[hit.id] = cur
        writeApiRegistry(reg)
        return true
      } catch (err) { return false }
    }
    // 删除模型：注册表 + 逐模型设置 + 所有泡泡里引用该模型的模块（含并列 A/B 与模块库）
    function apiDeleteModel(id) {
      const mid = String(id || '')
      if (!mid || mid === API_BUILTIN_ID) return { ok: false, error: '内置模型不可删除' }
      withLedgerLock(() => {
        const led = readUsageLedger()
        if (led.settings?.models?.[mid]) {
          delete led.settings.models[mid]
          if (!writeUsageLedger(led)) throw new Error('无法保存模型设置')
        }
        const reg = readApiRegistry()
        reg.models = reg.models.filter(m => m && m.id !== mid)
        if (reg.usage) delete reg.usage[mid]
        writeApiRegistry(reg)
      })
      customPriceAt = 0
      let removed = 0
      try {
        const cfg = loadBubbleConfig()
        let changed = false
        const stripItem = (obj) => {
          if (!obj || typeof obj !== 'object') return
          if (Array.isArray(obj.modules)) {
            const before = obj.modules.length
            obj.modules = obj.modules.filter((m) => !(m && m.modelId === mid))
            removed += before - obj.modules.length
            if (obj.modules.length !== before) changed = true
          }
          if (Array.isArray(obj.options)) {
            for (const o of obj.options) if (o && o.item) stripItem(o.item)
          }
        }
        // 泡泡步骤（含并列 A/B）
        if (Array.isArray(cfg.items)) for (const it of cfg.items) stripItem(it)
        // 模块库条目形态为 {id,name,module}
        if (Array.isArray(cfg.lib)) {
          for (let i = cfg.lib.length - 1; i >= 0; i--) {
            const lb = cfg.lib[i]
            if (lb && lb.module && lb.module.modelId === mid) { cfg.lib.splice(i, 1); changed = true; removed++; continue }
            if (lb && lb.module) stripItem(lb.module)
          }
        }
        if (changed) writeBubbleConfig(cfg)
      } catch (err) {}
      return { ok: true, removedModules: removed }
    }
    // 新增/更新模型；密钥（keyValue）若提供则写入 DSH 官方凭据
    // 每个宿主独立缓存。每条事件只匹配一次，定价和记入的账户始终一致。
    let customPriceAt = 0
    let billingModels = []
    function billingSource(model, provider) {
      const now = Date.now()
      if (now - customPriceAt >= 10000 || !customPriceAt) {
        billingModels = readApiRegistry().models.filter(m => m?.id && m.id !== API_BUILTIN_ID)
        customPriceAt = now
      }
      // DSH sends deepseek-official; DSH 0.4.1 account login sends deepseek-account (#400).
      // Keep the original source for explicit provider::model bindings and the ledger,
      // use the official template id for generic matching and pricing.
      const channel = (provider === 'deepseek-official' || provider === 'deepseek-account') ? 'deepseek' : provider
      const key = model.toLowerCase()
      const localSource = /(^|[:/._\s-])(local|ollama|lm[ _-]?studio|llama\.cpp|vllm|localhost|127\.0\.0\.1)([:/._\s-]|$)/.test(provider)
      const free = localSource || isFreeOrLocalModel(key)
      let best = 0, account = null
      for (const m of billingModels) {
        const local = m.provider === 'local'
        // 老的接口测试模板也能累计本地 token，但不允许它用通用关键字认领云端事件。
        const probe = m.provider === 'ollama'
        if ((free && !local && !probe) || (probe && !free)) continue
        const ids = m.matchIds?.length ? m.matchIds : (m.provider === 'deepseek' ? [m.id] : [m.name,m.id])
        for (const raw of ids) {
          const id = String(raw || '').trim().toLowerCase()
          if (!id) continue
          let score
          if (id.includes('::')) {
            if (!provider || id !== provider + '::' + key) continue
            score = 10000
          } else if (local) {
            if (id !== key || (provider && !localSource)) continue
            score = 9000
          } else {
            if (!key.includes(id) || (id.length < 3 && id !== key)) continue
            if (channel === 'deepseek' && m.provider !== 'deepseek') continue
            score = (channel && channel === m.provider ? 4000 : 0) + (key === id ? 2000 : 0) + id.length
          }
          if (score > best) { best = score; account = m }
          else if (score === best && account?.id !== m.id) account = null
        }
      }
      const local = account?.provider === 'local' ? account : null
      return {account, local, localSource, price:priceFor(model,channel,account,free || !!local)}
    }
    // 内置账户始终保留 DEEPSEEK_API_KEY，新增账户不能复用已占用的凭据槽。
    function nextDeepSeekRef(models) {
      const refs = new Set(models.map(m => m && m.keyRef))
      let n = 2
      while (refs.has('DEEPSEEK_API_KEY_' + n)) n++
      return 'DEEPSEEK_API_KEY_' + n
    }
    async function apiSaveModel(input) {
      const p = input || {}
      const tpl = apiTemplateOf(p.provider)
      if (!tpl) return { ok: false, error: '未知的厂商模板' }
      const name = String(p.name || '').trim().slice(0, 30)
      if (String(p.id || '') === API_BUILTIN_ID) return { ok: false, error: '内置 DeepSeek 不能通过新增模型修改' }
      const reg = readApiRegistry()
      const prevModel = p.id && reg.models.find(m => m && m.id === String(p.id))
      const local = p.provider === 'local'
      if (local) {
        const ids = [...new Set((Array.isArray(p.matchIds) ? p.matchIds : []).map(s => String(s).trim()).filter(Boolean))]
        if (!ids.length || ids.length > 32 || ids.some(s => s.length > 128)) return {ok:false,error:'请填写 1～32 个完整本地模型 ID，单项不超过 128 个字符'}
        if (ids.some(id => localModelFor(id,reg.models.filter(m=>m !== prevModel)))) return {ok:false,error:'模型 ID 已绑定其他本地模型'}
        Object.assign(p,{keyValue:'',keyRef:'',currency:'CNY',baseUrl:'',allowCustomHost:false,params:{},request:null,response:null,matchIds:ids})
      }
      const defaultRef = p.provider === 'deepseek' ? (prevModel?.keyRef || nextDeepSeekRef(reg.models)) : tpl.keyRef
      const keyRef = String(p.keyRef || defaultRef || '').trim() || defaultRef
      if (!local && !/^[A-Za-z0-9_]{1,64}$/.test(keyRef)) return { ok: false, error: '凭据名只能包含字母、数字与下划线（≤64 字符）' }
      if (keyRef === API_TEMPLATES.deepseek.keyRef || reg.models.some(m => m && m !== prevModel &&
          m.keyRef === keyRef && (m.provider === 'deepseek' || p.provider === 'deepseek'))) {
        return { ok: false, error: '该凭据名已被其他账户使用，请选择独立凭据名' }
      }
      if (p.provider === 'deepseek' && p.keyValue && prevModel?.keyRef !== keyRef) {
        let existing
        try { existing = await ctx.credentials.resolve(keyRef) }
        catch { return { ok: false, error: '无法检查 DSH 凭据名，请重试' } }
        if (existing?.value) return { ok: false, error: 'DSH 已有同名凭据。请换一个凭据名，或留空 API key 使用已有凭据。' }
      }
      if ((p.provider === 'modelgo' || p.provider === 'modelgo_intl') && /^mgk_/.test(String(p.keyValue || '').trim())) {
        return { ok: false, error: 'ModelGo 查余额需要 mgpat_ 个人 Access Token，请勿填写 mgk_ 模型密钥' }
      }
      const id = p.id ? String(p.id) : ('api_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7))
      let model = prevModel
      if (!model) {
        model = { id, createdAt: Date.now() }
        reg.models.push(model)
      }
      const account = p.provider === 'deepseek' && /^DEEPSEEK_API_KEY_(\d+)$/.exec(keyRef)
      model.name = name || (local ? p.matchIds[0].slice(0,30) : (account ? 'DeepSeek · ' + account[1] : tpl.name))
      model.provider = p.provider
      model.currency = String(p.currency || tpl.currency || 'CNY').toUpperCase().slice(0, 8)
      model.keyRef = keyRef
      // v761（安全修复 S1）：**允许把凭据发往自定义地址**（自建/自托管网关需要）。
      // 该标志是"凭据目的地白名单"的唯一例外，而所有写请求都被限制为**本机来源**（见 writeRejection），
      // 所以远端会话即使能改配置，也无法给自己开这个口子。缺省不动（前端局部更新不会误抹）。
      if (p.allowCustomHost === true) model.allowCustomHost = true
      else if (p.allowCustomHost === false) delete model.allowCustomHost
      if (p.baseUrl !== undefined) model.baseUrl = String(p.baseUrl || '').slice(0, 300)
      // v789（issue #190）：请求体里可用的 `{占位符}`（如 {uuid}）—— 只允许标量，键名受限
      if (p.params && typeof p.params === 'object') {
        const pr = {}
        for (const k of Object.keys(p.params)) {
          if (!/^[A-Za-z_][A-Za-z0-9_]{0,30}$/.test(k)) continue
          const v = p.params[k]
          if (v === undefined || v === null || typeof v === 'object') continue
          pr[k] = String(v).slice(0, 300)
        }
        if (Object.keys(pr).length) model.params = pr
        else delete model.params
      }
      // 新式请求/响应描述（v2）：显式 request/response 整体替换（不深合并旧值，避免旧字段残留）；密钥永不落入注册表
      if (p.request !== undefined) {
        const reqRaw = p.request && typeof p.request === 'object' ? p.request : null
        if (reqRaw) {
          const prev = model.request && typeof model.request === 'object' ? model.request : {}
          const keep = {}
          for (const k of Object.keys(prev)) if (!(k in reqRaw)) keep[k] = prev[k]
          model.request = normalizeApiRequest(Object.assign({}, keep, reqRaw))
          if (p.sendCredentials !== undefined) model.sendCredentials = p.sendCredentials === true
          else if (typeof reqRaw.sendCredentials === 'boolean') model.sendCredentials = reqRaw.sendCredentials === true
          // 顶层 sendCredentials 兼容：当 request 里未显式给出时落到 request.sendCredentials（构建器按 request 读取）
          if (typeof model.sendCredentials === 'boolean' && model.request.derivedFromLegacy !== true) model.request.sendCredentials = model.sendCredentials
        } else {
          delete model.request
          delete model.sendCredentials
        }
      } else if (p.sendCredentials !== undefined) {
        model.sendCredentials = p.sendCredentials === true
        if (model.request && typeof model.request === 'object' && model.request.derivedFromLegacy !== true) model.request.sendCredentials = model.sendCredentials
      }
      if (p.response !== undefined) {
        const respRaw = p.response && typeof p.response === 'object' ? p.response : null
        if (respRaw) {
          const prev = model.response && typeof model.response === 'object' ? model.response : {}
          const keep = {}
          for (const k of Object.keys(prev)) if (!(k in respRaw)) keep[k] = prev[k]
          model.response = normalizeApiResponse(Object.assign({}, keep, respRaw))
        } else delete model.response
      }
      if (tpl.response && !isExplicitRequestModel(model) && !model.balance && !p.balance) {
        model.request = normalizeApiRequest({ ...derivedRequestForDisplay(tpl), derivedFromLegacy:false, sendCredentials:true })
        model.response = normalizeApiResponse(tpl.response)
      }
      if (p.quota && typeof p.quota === 'object' && p.quota.json && typeof p.quota.json === 'object') {
        // v789（issue #180 建议 3）：允许模型条目覆盖额度配置（厂商接口变动时用户可自救）。
        // 只收 JSON-safe 的形状，且路径字符串限长 —— 与模板同构，不做二次校验的滥用面。
        const qj = {}
        const pathOf = (v) => String(v || '').slice(0, 200)
        const quota = {}
        if (p.quota.url) quota.url = String(p.quota.url).slice(0, 500)
        if (p.quota.auth !== undefined) quota.auth = String(p.quota.auth || '').slice(0, 1000)
        const jin = p.quota.json
        for (const k of ['percent', 'remainPct', 'weeklyRemainPct', 'remain', 'total', 'resetAt', 'resetAtMs', 'level']) {
          if (jin[k]) qj[k] = pathOf(jin[k])
        }
        if (Array.isArray(jin.windows)) {
          qj.windows = jin.windows.slice(0, 6).map((w) => {
            const o = { key: String((w && w.key) || '').slice(0, 20), label: String((w && w.label) || '').slice(0, 20) }
            if (w && w.percent) o.percent = pathOf(w.percent)
            if (Number.isFinite(w?.scale) && w.scale > 0) o.scale = w.scale
            if (w && w.resetAt) o.resetAt = pathOf(w.resetAt)
            if (w && w.pick && typeof w.pick === 'object') {
              const pk = { list: pathOf(w.pick.list) }
              if (w.pick.type) pk.type = String(w.pick.type).slice(0, 40)
              if (Array.isArray(w.pick.types)) pk.types = w.pick.types.slice(0, 4).map((t) => String(t).slice(0, 40))
              if (w.pick.unit !== undefined) pk.unit = Number(w.pick.unit)
              if (w.pick.number !== undefined) pk.number = Number(w.pick.number)
              o.pick = pk
            }
            return o
          })
        }
        if (Object.keys(qj).length) quota.json = qj
        if (tpl.quota && Object.keys(quota).length) model.quota = quota
      }
      if (p.balance && typeof p.balance === 'object') {
        // v724：空字段不写入（stripEmptyDeep）→ 模板默认值继续生效；
        // 全部为空时直接删掉 model.balance，等于"完全用模板"
        const balIn = stripEmptyDeep({
          url: String(p.balance.url || '').slice(0, 500),
          // v791：auth 现在是「头名:值」列表，比单个 Authorization 值长 ⇒ 上限 200 → 1000
          auth: String(p.balance.auth || '').slice(0, 1000),
          // v789（issue #190）：可选的请求方法与请求体（留空 ⇒ 沿用模板/GET）
          method: String(p.balance.method || '').slice(0, 8).toUpperCase(),
          body: String(p.balance.body || '').slice(0, 4000),
          json: {
            remaining: String((p.balance.json && p.balance.json.remaining) || '').slice(0, 200),
            total: String((p.balance.json && p.balance.json.total) || '').slice(0, 200),
            used: String((p.balance.json && p.balance.json.used) || '').slice(0, 200),
            scale: isFinite(Number(p.balance.json && p.balance.json.scale)) ? Number(p.balance.json.scale) : undefined,
          },
        })
        if (balIn && Object.keys(balIn).length) model.balance = balIn
        else delete model.balance
        if (p.balance.usage && p.balance.usage.url) {
          model.balance = model.balance || {}
          model.balance.usage = stripEmptyDeep({
            url: String(p.balance.usage.url).slice(0, 500),
            auth: String(p.balance.usage.auth == null ? '' : p.balance.usage.auth).slice(0, 1000),
            json: { used: String((p.balance.usage.json && p.balance.usage.json.used) || '').slice(0, 200), scale: isFinite(Number(p.balance.usage.json && p.balance.usage.json.scale)) ? Number(p.balance.usage.json.scale) : undefined },
          })
        }
      }
      // 不同账户由用户填写独有标识，切换模板时允许清空旧的匹配词。
      if (Array.isArray(p.matchIds)) model.matchIds = [...new Set(p.matchIds.map(v => String(v).trim().slice(0,128)).filter(Boolean))].slice(0,32)
      // 自定义单价（元/百万 token）：缓存命中 / 未命中输入 / 输出。留空则沿用内置价目表
      if (p.price && typeof p.price === 'object') {
        const num = (v) => {
          const s = String(v === undefined || v === null ? '' : v).trim()
          if (s === '') return undefined
          return isFinite(Number(s)) ? Number(s) : undefined
        }
        const pr = { hit: num(p.price.hit), miss: num(p.price.miss), out: num(p.price.out) }
        const cur0 = String(p.price.cur || '').trim().toUpperCase().slice(0, 8)
        const rate0 = num(p.price.rate)
        const anyPrice = pr.hit !== undefined || pr.miss !== undefined || pr.out !== undefined
        // 校验（为什么：不校验的话，负数/超大值会算出荒谬金额；USD 缺汇率会被静默当人民币记账）
        const inRange = (v, max) => v === undefined || (v >= 0 && v <= max)
        if (!inRange(pr.hit, 1000000) || !inRange(pr.miss, 1000000) || !inRange(pr.out, 1000000)) {
          return { ok: false, error: '单价必须是 0–1000000 之间的数字（单位：币种/百万 token）' }
        }
        if (rate0 !== undefined && !(rate0 > 0 && rate0 <= 1000)) {
          return { ok: false, error: '汇率必须是 0–1000 之间的正数（元/USD）' }
        }
        if (anyPrice && cur0 === 'USD' && !(rate0 > 0)) {
          return { ok: false, error: '单价币种为美元时必须填写汇率（元/USD）' }
        }
        if (cur0) pr.cur = cur0
        if (rate0 !== undefined) pr.rate = rate0
        if (pr.hit === undefined && pr.miss === undefined && pr.out === undefined) delete model.price
        else model.price = pr
      } else if (p.price === null) {
        delete model.price
      }
      // 预写文件成功后再请求凭据服务。失败时不提交模型，重试不会产生半成品。
      const staged = stageConfig(API_FILE_CANDIDATES[0],reg,'模型配置')
      let keySaved = false
      try {
        if (p.keyValue !== undefined && String(p.keyValue).length) {
          try {
            const result = await ctx.credentials.set(keyRef, String(p.keyValue))
            if (result === false || result?.ok === false) throw new Error()
            keySaved = true
          } catch {
            return {ok:false, keySaved:false, error:'DSH 凭据保存失败，模型未保存，请重试'}
          }
          // 等待凭据期间可能有用量入账，合并最新记录，避免旧快照覆盖它。
          const latest = readApiRegistry()
          const idx = latest.models.findIndex(m => m.id === id)
          if (idx < 0) latest.models.push(model)
          else latest.models[idx] = model
          writeApiRegistry(latest)
        } else staged.commit()
      } catch (err) {
        if (keySaved) return {ok:false,keySaved:true,keyRef,error:'凭据已保存，模型配置写入失败。请留空 API key 并复用凭据名 '+keyRef+' 重试'}
        throw err
      } finally { staged.discard() }
      customPriceAt = 0
      return { ok: true, id, keySaved }
    }
    // 列表（含实时余额与各模型提醒/预算）：余额并发取，失败只影响该项
    async function apiModelsPayload() {
      const models = apiAllModels()
      const settings = readUsageSettings()
      const out = []
      for (const m of models) {
        let entry = {
          id: m.id, name: m.name, provider: m.provider, currency: m.currency, configuredCurrency: m.currency,
          keyRef: m.keyRef, builtin: !!m.builtin, baseUrl: m.baseUrl || '',
          // v761（安全修复 S1）：该模型当前的目的地拿不到凭据（非厂商内置端点且未在本机确认过），
          // 前端据此提示用户"要去本机面板确认"，而不是让余额莫名其妙地空着。
          needsHostConfirm: (() => {
            try {
              const tpl2 = apiTemplateOf(m.provider) || {}
              const b2 = mergeNonEmpty(tpl2.balance, m.balance) || {}
              const base2 = String(m.baseUrl || "").replace(/\/+$/, "")
              const u2 = String(tpl2.probeUrl || b2.url || "").replace("{base}", base2)
              return !!u2 && !credentialMayGoTo(m, tpl2, u2)
            } catch (err) { return false }
          })(),
          canAdjustBalance: canAdjustBuiltinBalance(m),
          matchIds: m.matchIds || [], settings: settings.models && settings.models[m.id] ? settings.models[m.id] : null,
          price: m.price || null,
          // 手动额度（订阅/资源包）：总量、单位、已用、重置周期；前端据此显示额度模块
          quota: (settings.models && settings.models[m.id] && settings.models[m.id].quota)
            ? Object.assign({}, settings.models[m.id].quota) : null,
          balance: null, todayUsage: null, todayUsageCurrency: null, usageSource: 'none', error: null,
        }
        // 自动模式的「已用」由 host 按会话 token 统计（前端不自己算）
        if (entry.quota) {
          entry.quota.autoUsed = apiQuotaAutoUsed(m.id, entry.quota)
          entry.quota.autoToday = Math.round(Number((apiUsageRaw(m.id) || {}).eventTokens) || 0)
        }
        // 把「接口描述」（url/请求头/字段）单独下发，供前端面板回填；
        // entry.balance 是数值，不能当描述用（否则面板保存会用空值覆盖描述）
        if (m.provider === 'local') {
          const usage = apiUsageRaw(m.id)
          entry.todaySaved = usage?.day === todayKey() ? Number(usage.saved) || 0 : 0
          entry.balanceMode = 'local'
          entry.hasKey = entry.hasBalanceApi = false
          entry.todayUsage = 0
          entry.todayUsageCurrency = 'CNY'
          out.push(entry)
          continue
        }
        // 该模型实际生效的余额描述：模板默认 + 用户覆盖
        const tplE = apiTemplateOf(m.provider) || {}
        entry.balanceDesc = mergeNonEmpty(tplE.balance, m.balance) // v724：空串不覆盖模板
        // v789（issue #189）：把当前的凭据放行标志也下发 —— 前端勾选框要能**显示现状**，
        //   否则"看不到 → 保存时显式传 false"会把用户手改文件开的口子又关掉（反而更糟）。
        entry.allowCustomHost = m.allowCustomHost === true
        entry.params = (m.params && typeof m.params === 'object') ? m.params : null
        // 新式请求/响应（v2 契约）：幂等派生 + 派生标记；密钥永不回显
        try {
          const tplE2 = apiTemplateOf(m.provider) || {}
          entry.request = m.request ? normalizeApiRequest(m.request) : null
          entry.response = m.response ? normalizeApiResponse(m.response) : null
          entry.sendCredentials = m.sendCredentials === true
          const display = { ...m, balance: entry.balanceDesc, response: m.response || tplE.response }
          entry.derivedRequest = derivedRequestForDisplay(display)
          entry.derivedResponse = derivedResponseForDisplay(display)
          entry.requestDerived = !isExplicitRequestModel(m)
          entry.responseDerived = !(m.response && typeof m.response === 'object')
          entry.requestExplicit = isExplicitRequestModel(m)
          entry.hasCustomRequest = isExplicitRequestModel(m)
          entry.legacyBalance = hasLegacyBalanceConfig(m) || !!String((tplE2.balance || {}).url || '').trim()
        } catch (err) {}
        if (m.id === API_BUILTIN_ID) {
          entry.balanceMode = 'api'
          entry.hasBalanceApi = true
          try {
            const cred = await ctx.credentials.resolve(m.keyRef || 'DEEPSEEK_API_KEY')
            entry.hasKey = !!(cred && cred.value)
          } catch (err) {}
          try {
            const p = await getBalance()
            if (p && p.ok) {
              entry.balance = Number(p.totalBalance)
              entry.wallets = p.wallets
              const summary = daySummary(readUsageLedger(), todayKey(), clock.now())
              entry.currency = p.currency
              entry.todayUsage = summary.amount
              entry.todayUsageCurrency = summary.currency
              entry.usageSource = summary.source
              entry.usageLabel = summary.label
              entry.accounting = balanceSummary(readUsageLedger(), todayKey(), clock.now())
            } else if (p) entry.error = p.error || p.code || '余额获取失败'
          } catch (err) { entry.error = String((err && err.message) || err) }
        } else {
          let hasKey = false
          try {
            const cred = await ctx.credentials.resolve(m.keyRef || '')
            hasKey = !!(cred && cred.value)
          } catch (err) {}
          entry.hasKey = hasKey
          const tplM = apiTemplateOf(m.provider) || {}
          const balDesc = Object.assign({}, tplM.balance || {}, m.balance || {})
          const hasBalanceApi = !!String(balDesc.url || '').trim() || (isExplicitRequestModel(m) && hasBalanceFields(m))
          entry.hasBalanceApi = hasBalanceApi
          entry.probeUrl = String(tplM.probeUrl || '')
          // 订阅额度（kind='quota' 的模板，如智谱/Kimi/MiniMax Coding）：前端据此显示额度行与模块
          entry.planSupport = !!tplM.quota
          // 没有余额接口的厂商（如火山方舟）：余额显示「—」，只用会话事件估算
          entry.balanceMode = hasBalanceApi ? 'api' : 'events'
          if (hasBalanceApi && hasKey) {
            const r = await fetchModelBalance(m)
            if (r && r.ok) {
              entry.balance = r.remaining
              if (r.currency) entry.currency = r.currency
              apiRecordBalance(m.id, r.remaining, entry.currency)
              const u = apiTodayUsage(m.id, entry.currency || m.currency)
              entry.todayUsage = u.amount
              entry.usageSource = u.source
              entry.todayUsageCurrency = u.currency
            } else if (r) {
              entry.error = r.error || r.code || '余额获取失败'
            }
          } else if (!hasBalanceApi) {
            entry.error = null // 无余额接口不算错误
          } else {
            entry.error = '未配置 ' + (m.keyRef || 'API key')
          }
          // 订阅额度：有额度接口 + 有 key 才请求；失败只影响 plan 字段
          if (tplM.quota && hasKey) {
            try {
              entry.plan = await fetchModelQuota(m)
              if (entry.plan && !entry.plan.ok && apiPlanNoPlan(entry.plan.error)) entry.plan.hide = true
            } catch (err) { entry.plan = { ok: false, error: String((err && err.message) || err) } }
          }
          if (entry.todayUsage === null) {
            const u2 = apiTodayUsage(m.id, entry.currency || m.currency)
            entry.todayUsage = u2.amount
            entry.usageSource = u2.source
            entry.todayUsageCurrency = u2.currency
          }
        }
        out.push(entry)
      }
      return {
        ok: true,
        builtinId: API_BUILTIN_ID,
        // 下发可编辑的厂商预设，内置账户的凭据名独立保留。
        templates: Object.keys(API_TEMPLATES).map((k) => ({
          id: k, name: API_TEMPLATES[k].name, currency: API_TEMPLATES[k].currency,
          keyRef: k === 'deepseek' ? nextDeepSeekRef(models) : API_TEMPLATES[k].keyRef, builtin: !!API_TEMPLATES[k].builtin,
          needsBaseUrl: !!API_TEMPLATES[k].needsBaseUrl,
          hasBalance: !!String((API_TEMPLATES[k].balance || {}).url || '').trim(),
          probeUrl: String(API_TEMPLATES[k].probeUrl || ''),
          kind: String(API_TEMPLATES[k].kind || 'balance'),
          // 新式请求/响应派生（§3：模板可派生）；不写回注册表、不含密钥
          derivedRequest: (() => { try { return derivedRequestForDisplay({ provider: k, balance: API_TEMPLATES[k].balance, request: API_TEMPLATES[k].request, response: API_TEMPLATES[k].response }) } catch (err) { return null } })(),
          derivedResponse: (() => { try { return derivedResponseForDisplay({ provider: k, balance: API_TEMPLATES[k].balance, request: API_TEMPLATES[k].request, response: API_TEMPLATES[k].response }) } catch (err) { return null } })(),
          balance: API_TEMPLATES[k].balance ? JSON.parse(JSON.stringify(API_TEMPLATES[k].balance)) : null,
          quota: API_TEMPLATES[k].quota ? JSON.parse(JSON.stringify(API_TEMPLATES[k].quota)) : null,
          matchIds: Array.isArray(API_TEMPLATES[k].matchIds) ? API_TEMPLATES[k].matchIds.slice(0, 12) : [],
          noBalanceApi: !!API_TEMPLATES[k].noBalanceApi,
          apiNote: String(API_TEMPLATES[k].apiNote || ''),
          sortKey: tplSortKey(API_TEMPLATES[k].name), // v726：下拉排序键（前端按它排）
        })),
        models: out,
      }
    }

    // Each currency/key has its own timed observation window. An increase is
    // recorded separately and never subtracts previously observed consumption.
    function recordLedgerUsage(currentBalance, currency, scope, at) {
      return withLedgerLock(() => {
        const led = readUsageLedger()
        observeBalance(led, { balance: currentBalance, currency, scope, at })
        pruneLedgerUsage(led)
        if (!writeUsageLedger(led)) throw new Error('账本保存失败，请检查 DSH 数据目录写入权限')
        return led
      })
    }
    function normalizeUsageMode() {
      return 'ledger' // 小鲸鱼记账为唯一记账方式
    }
    function ledgerTodayTotal(led) { return daySummary(led, todayKey(), clock.now()).amount }

    function publicBalance(payload) {
      const { accountTag, ...visible } = payload
      const led = readUsageLedger()
      const summary = daySummary(led, todayKey(), clock.now())
      const nowSec = Math.floor(clock.now() / 1000)
      return {
        ...visible, version: BUILD_VERSION, versionLabel: VERSION_LABEL, isPeak: isPeakTime(nowSec),
        // 峰谷切换点与节假日清单：前端倒计时要与宿主同源（否则法定节假日会算错切换点）
        peakNextChangeAt: nextPeakChangeAt(nowSec),
        peakHolidays: HOLIDAY_VALLEY_LIST,
        todayUsage: summary.amount, todayUsageCurrency: summary.currency,
        usageSource: summary.source, usageLabel: summary.label, usageMode: 'ledger',
        accounting: balanceSummary(led, todayKey(), clock.now()),
      }
    }

    function getBalance(force = false) {
      const now = Date.now()
      if (!force && balanceCache && now >= balanceCache.at && now - balanceCache.at < BALANCE_TTL_MS) {
        return Promise.resolve(publicBalance(balanceCache.payload))
      }
      if (balanceInFlight) return balanceInFlight
      balanceInFlight = fetchBalance()
        .then((payload) => {
          if (payload.ok) {
            // v759（issue #157 报告人踩到）：**"记不了账"不该吞掉已经拿到的余额**。
            // 以前 recordLedgerUsage 抛错会被最外层 .catch 包成「余额服务异常: …」，
            // 界面看起来像"接口没通"，其实余额已经拿到了（accountTag/币种不合法就会这样）。
            // 但要与"**账本整个读不出来**"区分开：那种情况必须保持 fail-closed（见下面的 rethrow）——
            // 一边是"余额拿到了、只是没记上账"，一边是"账本已经坏了、连今日已用都算不出来"，
            // 后者若也回 ok:true，用户会以为一切正常，而账本其实不可用。
            let ledgerError = ''
            try {
              recordLedgerUsage(payload.totalBalance, payload.currency, payload.accountTag, Date.parse(payload.updatedAt))
            } catch (err) {
              ledgerError = String((err && err.message) || err).slice(0, 160)
            }
            let visible
            try {
              visible = publicBalance(payload) // 读账本算今日已用/近 7 天
            } catch (err) {
              throw err // 账本读不出来（结构损坏等）→ 交给最外层 .catch，报 ok:false 并保留原记录
            }
            balanceCache = { at: Date.now(), payload } // 先缓存：之后即使记账失败，余额也继续显示
            return ledgerError ? { ...visible, ledgerError } : visible
          }
          if (payload.transient && balanceCache) {
            return { ...publicBalance(balanceCache.payload), stale: true, error: payload.error }
          }
          return publicBalance(payload)
        })
        .catch((err) => ({
          ok: false, code: 'ERROR',
          error: '余额服务异常: ' + String((err && err.message) || err).slice(0, 200),
        }))
        .finally(() => { balanceInFlight = null })
      return balanceInFlight
    }

    function readSizeConfig(strict = false) {
      for (const p of SIZE_FILE_CANDIDATES) {
        try {
          const parsed = JSON.parse(fs.readFileSync(p, 'utf8'))
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            const cfg = normalizeSizeConfig(parsed)
            delete cfg.codexStatsOn // Codex 已整体移除：旧配置键不再读写/下发
            return cfg
          }
          throw new Error('配置结构错误')
        } catch (err) {
          if (err.code === 'ENOENT') continue
          if (strict === true) throw new Error('无法读取原设置，已保留文件（' + (err.code || 'JSON 格式错误') + '）')
          return null
        }
      }
      return null
    }

    function writeSizeConfig(cfg) {
      const base = normalizeSizeConfig(cfg || {})
      delete base.codexStatsOn
      const saved = Object.assign({}, base, { updatedAt: new Date().toISOString() })
      const dest = SIZE_FILE_CANDIDATES[0]
      const temp = dest + '.tmp-' + process.pid
      try {
        fs.mkdirSync(path.dirname(dest), {recursive:true})
        fs.writeFileSync(temp, JSON.stringify(saved, null, 2), 'utf8')
        ledgerIo(() => fs.renameSync(temp, dest))
        return Object.assign({ ok: true }, base)
      } catch (err) {
        try { fs.unlinkSync(temp) } catch {}
        return { ok:false, error:'无法持久化挂件尺寸（' + (err.code || '写入失败') + '）' }
      }
    }

    function readBody(req) {
      return new Promise((resolve, reject) => {
        const chunks = []
        let size = 0
        req.on('data', (c) => {
          size += c.length
          if (size > 8192) {
            reject(new Error('body too large'))
            req.destroy()
            return
          }
          chunks.push(c)
        })
        req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
        req.on('error', reject)
      })
    }

    const EDITOR_BYTES = 512 * 1024
    function readBodyMax(req, maxBytes) {
      return new Promise((resolve, reject) => {
        const chunks = []
        let size = 0
        req.on('data', (c) => {
          if (size > maxBytes) return
          size += c.length
          if (size > maxBytes) {
            chunks.length = 0
            reject(Object.assign(new Error('保存内容超过 ' + Math.round(maxBytes / 1024) + ' KiB，请精简内容后重试'), {status:413}))
            return
          }
          chunks.push(c)
        })
        req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
        req.on('error', reject)
      })
    }

    // —— 自定义角色存储（v0.25）：whale-roles/ 根 + 每个非 default 角色一个文件夹 + 顶层 roles.json 兼容清单 ——
    //   文件夹 <root>/<id>/：role.json（完整记录）/ image.png|image.gif / expr/<key>.png / audio.json / bubble.json
    //   顶层 <root>/roles.json 保留为兼容索引（仍含完整记录）。旧平铺布局（<root>/<id>.png|gif、<root>/<id>__expr_<key>.png）
    //   在读时自动迁移；读取也保留旧平铺回退（未迁移/迁移后残余都能读到）。
    const ROLE_FILE_NAME = 'role.json'
    const ROLE_AUDIO_SNAP_NAME = 'audio.json'
    const ROLE_BUBBLE_SNAP_NAME = 'bubble.json'
    const ROLE_EXPR_DIR = 'expr'

    function pickRoleDir() {
      for (const p of ROLE_DIR_CANDIDATES) {
        try {
          fs.mkdirSync(p, { recursive: true })
          fs.accessSync(p, fs.constants.W_OK)
          return p
        } catch (err) {}
      }
      return ROLE_DIR_CANDIDATES[0]
    }

    function defaultRolesIndex() {
      return { version: 1, roles: [builtinRole(ROLE_DEFAULT_ID), builtinRole(ROLE_CLASSIC_ID)] }
    }

    function roleJsonClone(v) {
      try { return JSON.parse(JSON.stringify(v)) } catch (err) { return null }
    }

    // 角色文件夹路径：仅接受合法 id 且 != default；default 无文件夹（其表情仍走旧平铺 default__expr_<key>.png）
    function roleDirPath(id) {
      if (typeof id !== 'string' || isBuiltinRole(id) || !ROLE_FILE_SAFE_RE.test(id)) return null
      return path.join(pickRoleDir(), id)
    }

    // 旧平铺角色图路径（迁移源 / 兼容读）
    function roleLegacyImagePath(id, format) {
      if (typeof id !== 'string' || isBuiltinRole(id) || !ROLE_FILE_SAFE_RE.test(id)) return null
      return path.join(pickRoleDir(), id + '.' + roleFileExt(format))
    }

    // 角色泡泡/对话框快照（仅作角色文件夹内容/导出参考；运行时仍按 frameId 解析，不做注入）
    function roleBubbleSnapshot(role) {
      const frameId = typeof role.frameId === 'string' ? role.frameId : ''
      let cfg = null
      try { cfg = loadBubbleConfig() } catch (err) {}
      const frames = cfg && Array.isArray(cfg.frames) ? cfg.frames : []
      const defId = cfg && typeof cfg.defaultFrameId === 'string' && cfg.defaultFrameId ? cfg.defaultFrameId : 'frame_classic'
      const resolvedFrameId = frameId || defId
      let frame = null
      try {
        const hit = frames.find((f) => f && f.id === resolvedFrameId)
        if (hit) frame = roleJsonClone(hit)
      } catch (err) {}
      return {
        frameId,
        resolvedFrameId,
        bubbleScale: normalizeBubbleScale(role.bubbleScale),
        bx: (typeof role.bx === 'number' && isFinite(role.bx)) ? role.bx : null,
        by: (typeof role.by === 'number' && isFinite(role.by)) ? role.by : null,
        frame,
      }
    }

    // 同步单个角色文件夹的快照文件（role.json / audio.json / bubble.json）；写失败直接抛给调用方
    function writeRoleFolder(role) {
      const d = roleDirPath(role && role.id)
      if (!d) return false
      fs.mkdirSync(d, { recursive: true })
      const rec = Object.assign({}, role)
      rec.id = role.id
      delete rec.exprUrls // 派生字段（由 rolesPayload 计算）不写进 role.json
      fs.writeFileSync(path.join(d, ROLE_FILE_NAME), JSON.stringify(rec, null, 2), 'utf8')
      fs.writeFileSync(path.join(d, ROLE_AUDIO_SNAP_NAME), JSON.stringify({ audio: normalizeRoleAudio(role.audio) }, null, 2), 'utf8')
      fs.writeFileSync(path.join(d, ROLE_BUBBLE_SNAP_NAME), JSON.stringify(roleBubbleSnapshot(role), null, 2), 'utf8')
      return true
    }

    // v0.25 写：先同步各角色文件夹（role.json/audio.json/bubble.json），再写顶层兼容清单 roles.json；
    //   写失败不再吞掉（v0.24c 口径）：异常交给各路由外层 catch（返回 ok:false），客户端不会误判保存成功。
    function writeRolesIndex(index) {
      const dir = pickRoleDir()
      const roles = index && Array.isArray(index.roles) ? index.roles : []
      for (const role of roles) {
        if (!role || typeof role !== 'object') continue
        // v0.25：expressionLayer 旧角色/非法值统一落盘为 'both'（role.json / roles.json 索引都保存）
        role.expressionLayer = normalizeExpressionLayer(role.expressionLayer)
        // v0.26：粒子密度（1..5，默认 3）与粒子数量（1..24，默认 10）旧角色/非法值统一落盘为有效默认值
        role.particleDensity = normalizeParticleDensity(role.particleDensity)
        role.particleCount = normalizeParticleCount(role.particleCount)
        writeRoleFolder(role)
      }
      fs.writeFileSync(path.join(dir, ROLE_INDEX_NAME), JSON.stringify(index, null, 2), 'utf8')
      return true
    }

    // 迁移用文件搬运：优先 rename，失败退 copy+unlink；destination 已存在或失败则保留源文件（下次再试），宁可不搬不丢数据
    function roleMoveLegacyFile(src, dst) {
      try {
        if (!fs.existsSync(src)) return false
        try { if (fs.existsSync(dst)) return false } catch (err) {}
        fs.mkdirSync(path.dirname(dst), { recursive: true })
        try { fs.renameSync(src, dst); return true } catch (err) {}
        try {
          fs.copyFileSync(src, dst)
          try { fs.unlinkSync(src) } catch (err2) {}
          return true
        } catch (err2) { return false }
      } catch (err) { return false }
    }

    // 把一个索引里的非 default 角色从旧平铺布局迁移到 <root>/<id>/（幂等：已有 role.json 直接返回 false）
    function migrateRoleToFolder(role, allRoles) {
      const id = role && role.id
      const d = roleDirPath(id)
      if (!d) return false
      try { if (fs.existsSync(path.join(d, ROLE_FILE_NAME))) return false } catch (err) {}
      try { fs.mkdirSync(d, { recursive: true }) } catch (err) { return false }
      const root = pickRoleDir()
      // 其它角色的旧平铺角色图不能当成自己的表情散文件搬走（防 role_x 与 role_x__expr_foo 这类撞名 id 互相误搬）
      const protectedFlat = new Set()
      for (const other of (Array.isArray(allRoles) ? allRoles : [])) {
        const oid = other && other.id
        if (typeof oid !== 'string' || oid === id || isBuiltinRole(oid) || !ROLE_FILE_SAFE_RE.test(oid)) continue
        protectedFlat.add(oid + '.png')
        protectedFlat.add(oid + '.gif')
      }
      // 1) 主食图：按 format 优先找旧平铺 <id>.png|gif，找不到再试另一扩展名；目标名按实际源扩展名
      try {
        const exts = role.format === 'gif' ? ['gif', 'png'] : ['png', 'gif']
        for (const ext of exts) {
          const src = path.join(root, id + '.' + ext)
          let exists = false
          try { exists = fs.existsSync(src) } catch (err) {}
          if (!exists) continue
          roleMoveLegacyFile(src, path.join(d, 'image.' + ext))
          break
        }
      } catch (err) {}
      // 2) 状态表情：索引 expressions 的合法 key + 根目录严格匹配 ^<id>__expr_<key>\.png$ 的合法散文件
      try {
        const keys = new Set()
        const rawExpr = role.expressions && typeof role.expressions === 'object' && !Array.isArray(role.expressions) ? role.expressions : {}
        for (const key of Object.keys(rawExpr)) if (ROLE_EXPR_KEY_RE.test(key)) keys.add(key)
        let names = []
        try { names = fs.readdirSync(root) } catch (err) {}
        const escId = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        let exprFileRe = null
        try { exprFileRe = new RegExp('^' + escId + '__expr_([a-z][A-Za-z0-9]{0,23})\\.png$') } catch (err) {}
        for (const f of names) {
          if (!exprFileRe || protectedFlat.has(f)) continue
          const m = exprFileRe.exec(f)
          if (m) keys.add(m[1])
        }
        if (keys.size) {
          try { fs.mkdirSync(path.join(d, ROLE_EXPR_DIR), { recursive: true }) } catch (err) {}
          for (const key of keys) {
            const src = path.join(root, id + '__expr_' + key + '.png')
            const dst = path.join(d, ROLE_EXPR_DIR, key + '.png')
            try { if (fs.existsSync(src) && !fs.existsSync(dst)) roleMoveLegacyFile(src, dst) } catch (err) {}
          }
        }
      } catch (err) {}
      // 3) 写 role.json / audio.json / bubble.json（写失败时下次读取仍会重试迁移；旧文件若尚未搬走不会丢）
      try { writeRoleFolder(role) } catch (err) { return true }
      return true
    }

    // 扫描 <root>/<id>/role.json：文件夹角色为权威配置；只接受合法目录名且 != default，id 强制用目录名
    function scanRoleFolderRecords(dir) {
      const out = []
      let names = []
      try { names = fs.readdirSync(dir) } catch (err) { return out }
      for (const name of names) {
        if (isBuiltinRole(name) || !ROLE_FILE_SAFE_RE.test(name)) continue
        try {
          const fp = path.join(dir, name, ROLE_FILE_NAME)
          const st = fs.statSync(fp)
          if (!st.isFile()) continue
          const parsed = JSON.parse(fs.readFileSync(fp, 'utf8'))
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue
          out.push(Object.assign({}, parsed, { id: name }))
        } catch (err) {}
      }
      return out
    }

    function readRolesIndex() {
      const dir = pickRoleDir()
      let index = { version: 1, roles: [] }
      try {
        const parsed = JSON.parse(fs.readFileSync(path.join(dir, ROLE_INDEX_NAME), 'utf8'))
        if (parsed && Array.isArray(parsed.roles)) index = parsed
      } catch (err) {}
      if (!Array.isArray(index.roles)) index.roles = []
      // 旧版 default 继续指向首装角色，保留用户的置顶及自定义设置。
      for (const preset of defaultRolesIndex().roles) {
        const i = index.roles.findIndex(r => r && r.id === preset.id)
        if (i < 0) index.roles.push(preset)
        else {
          const saved = index.roles[i]
          const name = !saved.name || (saved.id === ROLE_DEFAULT_ID && saved.name === '小鲸鱼') ? preset.name : saved.name
          index.roles[i] = { ...preset, ...saved, name, expressions: { ...preset.expressions, ...saved.expressions } }
        }
      }
      let changed = false
      // 1) 扫描角色文件夹并与顶层索引合并：索引没有但文件夹有 → 自动加入（「丢文件夹 + 刷新」即导入）；
      //    同 id 时以文件夹 role.json 字段为准，id 强制为目录名（未知字段一并保留）。
      for (const folderRole of scanRoleFolderRecords(dir)) {
        const i = index.roles.findIndex((r) => r && r.id === folderRole.id)
        if (i < 0) {
          index.roles.push(folderRole)
          changed = true
        } else {
          const merged = Object.assign({}, index.roles[i], folderRole, { id: folderRole.id })
          try {
            if (JSON.stringify(merged) !== JSON.stringify(index.roles[i])) { index.roles[i] = merged; changed = true }
          } catch (err) { index.roles[i] = merged; changed = true }
        }
      }
      // 2) 旧平铺布局自动迁移（索引里有、但 <id>/role.json 还没有的非 default 合法角色）
      for (const role of index.roles.slice()) {
        if (!role || typeof role !== 'object') continue
        const d = roleDirPath(role.id)
        if (!d) continue
        let hasRoleJson = false
        try { hasRoleJson = fs.existsSync(path.join(d, ROLE_FILE_NAME)) } catch (err) {}
        if (hasRoleJson) continue
        // v0.25 评审 P2-6：只有确实存在旧平铺资产（角色图或表情散文件）才迁移重建；
        //   用户手动删掉整个角色文件夹后（已无任何旧资产）不要再 mkdir + 写 role.json 让角色以破图状态"复活"。
        let hasLegacy = false
        try {
          if (fs.existsSync(path.join(dir, role.id + '.png')) || fs.existsSync(path.join(dir, role.id + '.gif'))) hasLegacy = true
          if (!hasLegacy) {
            const escId = String(role.id).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
            const re = new RegExp('^' + escId + '__expr_[a-z][A-Za-z0-9]{0,23}\\.png$')
            for (const f of fs.readdirSync(dir)) { if (re.test(f)) { hasLegacy = true; break } }
          }
        } catch (err) {}
        if (!hasLegacy) continue
        try { if (migrateRoleToFolder(role, index.roles)) changed = true } catch (err) {}
      }
      // 3) 有变化才回写（顶层清单 + 各角色文件夹快照）；回写失败不阻塞读取（旧文件残留则下次再迁移）
      if (changed) { try { writeRolesIndex(index) } catch (err) {} }
      return index
    }

    // 排序：置顶的在前（pinnedAt 大者先，即最新置顶在最上面），未置顶按创建时间倒序
    function sortRoles(roles) {
      return roles.slice().sort((a, b) => {
        const ap = a.pinnedAt && a.pinnedAt > 0 ? a.pinnedAt : 0
        const bp = b.pinnedAt && b.pinnedAt > 0 ? b.pinnedAt : 0
        if (ap && bp) return bp - ap
        if (ap) return -1
        if (bp) return 1
        return (b.createdAt || 0) - (a.createdAt || 0)
      })
    }

    // 角色选择按 DSH 数据目录保存，浏览器端口变化时也能恢复。空值供首次迁移旧选择。
    const roleLinesStore = createRoleLinesStore(path.join(DATA_DIR, 'role-lines.json'),
      () => new Set(readRolesIndex().roles.filter(Boolean).map((role) => role.id)))
    const activeRoleFile = path.join(DATA_DIR, 'active-role.json')
    function readActiveRole() {
      try { return JSON.parse(fs.readFileSync(activeRoleFile,'utf8')).id || '' } catch { return '' }
    }
    function selectRole(id) {
      if (id !== 'default' && !readRolesIndex().roles.some(r => r.id === id)) return false
      const tmp = activeRoleFile + '.' + process.pid + '.tmp'
      fs.mkdirSync(DATA_DIR, {recursive:true})
      fs.writeFileSync(tmp, JSON.stringify({id}))
      fs.renameSync(tmp, activeRoleFile)
      return true
    }
    function rolesPayload() {
      const index = readRolesIndex()
      const saved = readActiveRole()
      return {
        ok: true,
        active: saved && !index.roles.some(r => r.id === saved) ? 'default' : saved,
        roles: sortRoles(index.roles).map((r) => {
          // v0.23 组合字段：旧角色没有这些字段 → 全部走默认（frameId '' / bx by null / expressions {} / audio null）
          const expressions = {}
          const exprUrls = {}
          const rawExpr = r.expressions && typeof r.expressions === 'object' && !Array.isArray(r.expressions) ? r.expressions : {}
          for (const key of Object.keys(rawExpr)) {
            if (!ROLE_EXPR_KEY_RE.test(key)) continue
            const rec = rawExpr[key] && typeof rawExpr[key] === 'object' && !Array.isArray(rawExpr[key]) ? rawExpr[key] : {}
            const has = roleExprHas(r.id, key, rec)
            expressions[key] = { on: !!rec.on, emojis: normalizeRoleEmojis(rec.emojis), has }
            if (has) exprUrls[key] = '/dsh-whale/role-expr.png?id=' + encodeURIComponent(r.id) + '&key=' + encodeURIComponent(key) + (rec.animated ? '&animated=1' : '')
          }
          return {
            id: r.id,
            name: String(r.name || r.id),
            builtin: isBuiltinRole(r.id),
            url: r.id === ROLE_DEFAULT_ID ? '/dsh-whale/image.png' : '/dsh-whale/role-image.png?id=' + encodeURIComponent(r.id),
            pinned: !!(r.pinnedAt && r.pinnedAt > 0),
            pinnedAt: r.pinnedAt || null,
            createdAt: r.createdAt || null,
            // format: 'png' | 'gif' | 'apng'（旧角色无 format 字段 → png）
            format: r.format === 'gif' || r.format === 'apng' ? r.format : 'png',
            // v0.23 组合字段：非法/缺省值一律回落到安全默认值，保证旧角色行为与 v0.22 完全一致
            frameId: typeof r.frameId === 'string' ? r.frameId.slice(0, 64) : '',
            bx: (typeof r.bx === 'number' && isFinite(r.bx)) ? r.bx : null,
            by: (typeof r.by === 'number' && isFinite(r.by)) ? r.by : null,
            // v0.25：表情粒子层级（front/back/both）；旧角色/非法值 → 'both'
            expressionLayer: normalizeExpressionLayer(r.expressionLayer),
            // v0.26：粒子密度（1..5，默认 3）与粒子数量（1..24，默认 10）；旧角色/非法值 → 默认
            particleDensity: normalizeParticleDensity(r.particleDensity),
            expressionsOn: r.expressionsOn !== false,
            audioOn: r.audioOn !== false,
            bubbleScale: normalizeBubbleScale(r.bubbleScale),
            qBounce: normalizeQBounce(r.qBounce),
            entry: normalizeRoleEntry(r.entry),
            collisionBox: normalizeCollisionBox(r.collisionBox),
            particleCount: normalizeParticleCount(r.particleCount),
            expressions,
            exprUrls,
            audio: normalizeRoleAudio(r.audio),
          }
        }),
      }
    }

    // 角色文件按格式映射扩展名：gif→.gif，apng/png→.png（APNG 文件仍是 PNG 容器）
    function roleFileExt(format) {
      return format === 'gif' ? 'gif' : 'png'
    }

    // v0.25：角色主图写入目标 = <root>/<id>/image.<png|gif>（非 default 且 id 合法才返回路径）
    function roleFilePath(id, format) {
      const d = roleDirPath(id)
      if (!d) return null
      return path.join(d, 'image.' + roleFileExt(format))
    }

    // v0.25 读取角色图：文件夹内按 format → 文件夹另一扩展名 → 旧平铺按 format → 旧平铺另一扩展名；MIME 跟实际文件扩展名
    function roleImageResolve(id) {
      if (id === ROLE_CLASSIC_ID) return { path: builtinRoleImage(id), mime: 'image/png' }
      const { role } = roleIndexFind(id)
      const format = role && (role.format === 'gif' || role.format === 'apng') ? role.format : 'png'
      const exts = format === 'gif' ? ['gif', 'png'] : ['png', 'gif']
      const cands = []
      const d = roleDirPath(id)
      if (d) for (const ext of exts) cands.push(path.join(d, 'image.' + ext))
      for (const ext of exts) {
        const lp = roleLegacyImagePath(id, ext)
        if (lp) cands.push(lp)
      }
      for (const p of cands) {
        try { if (fs.existsSync(p)) return { path: p, mime: p.endsWith('.gif') ? 'image/gif' : 'image/png' } } catch (err) {}
      }
      return null
    }

    function roleIdFromUrl(url) {
      try {
        const q = String(url || '').split('?')[1] || ''
        const m = /(?:^|&)id=([^&]+)/.exec(q)
        return m ? decodeURIComponent(m[1]) : ''
      } catch (err) { return '' }
    }

    function roleIndexFind(id) {
      const index = readRolesIndex()
      const role = index.roles.find((r) => r && r.id === id)
      return { index, role }
    }

    // —— v0.23 角色×泡泡框组合：状态表情 / 偏移 / 独立音效的规范化与文件路径 ——
    // 表情 key 与内核 12 状态一致（同时约束索引里的 key，防止怪 key 写进 payload）；文件安全正则用于路由入参，防路径穿越。
    const ROLE_EXPR_KEY_RE = /^[a-z][A-Za-z0-9]{0,23}$/
    const ROLE_FILE_SAFE_RE = /^[A-Za-z0-9_-]{1,64}$/
    // v0.25：独立音效白名单新增 periodSwitch / periodAdvance（均为 sel+vol 形状）
    const ROLE_AUDIO_OTHER_CHANNELS = ['turnCost', 'question', 'approval', 'periodSwitch', 'periodAdvance']
    // v0.25：表情文件在 <root>/<id>/expr/<key>.png（jpeg/webp 也统一写 .png 字节，GET 固定 image/png）；default 无文件夹，仍用旧平铺
    function roleFolderExprPath(id, key) {
      const d = roleDirPath(id)
      if (!d || typeof key !== 'string' || !ROLE_EXPR_KEY_RE.test(key)) return null
      return path.join(d, ROLE_EXPR_DIR, key + '.png')
    }
    function roleLegacyExprPath(id, key) {
      if (typeof id !== 'string' || !ROLE_FILE_SAFE_RE.test(id)) return null
      if (typeof key !== 'string' || !ROLE_EXPR_KEY_RE.test(key)) return null
      return path.join(pickRoleDir(), id + '__expr_' + key + '.png')
    }
    // 写入口：非 default 写文件夹 expr/<key>.png；default 仍写旧平铺 default__expr_<key>.png
    function roleExprPath(id, key) {
      if (typeof id !== 'string' || !ROLE_FILE_SAFE_RE.test(id)) return null
      if (typeof key !== 'string' || !ROLE_EXPR_KEY_RE.test(key)) return null
      if (isBuiltinRole(id)) return roleLegacyExprPath(id, key)
      return roleFolderExprPath(id, key)
    }
    // 读侧解析：先文件夹（非 default）再旧平铺（回退）；都没有 → null。
    // v0.26：default 若被手工放进 default/expr/<key>.png 也兼容读（default 正常仍写旧平铺）
    function roleExprResolve(id, key, rec) {
      const cands = [roleFolderExprPath(id, key), roleLegacyExprPath(id, key)]
      if (id === ROLE_DEFAULT_ID && typeof key === 'string' && ROLE_EXPR_KEY_RE.test(key)) {
        cands.unshift(path.join(pickRoleDir(), ROLE_DEFAULT_ID, ROLE_EXPR_DIR, key + '.png'))
      }
      if (isBuiltinRole(id) && key === 'bubble') {
        const state = rec || roleIndexFind(id).role?.expressions?.bubble
        if (state?.has !== false) cands.push(builtinRoleImage(id, true))
      }
      for (const p of cands) {
        if (!p) continue
        try { if (fs.existsSync(p)) return p } catch (err) {}
      }
      return null
    }
    // has 读侧双向校正（v0.24b 起，v0.25 兼容文件夹+旧平铺）：一律以磁盘文件是否存在为准 ——
    // 索引 has=true 但文件缺失 → 降级 false（不再给出必 404 的 exprUrl）；索引 false/缺失但文件在 → true。
    // 路径不安全（脏索引 id / 怪 key，路径 helper 返回 null）→ 恒 false。
    function roleExprHas(id, key, rec) {
      return !!roleExprResolve(id, key, rec)
    }
    // v0.24c（评审 P2-9）：图片 dataURL 不能只信 MIME 正则 —— 解码后校验魔数（PNG/JPEG/GIF/WebP），
    // 拒绝"伪装成图片"的任意字节落盘（坏图会让前端表情换皮失败/破图）。不限定 MIME 与魔数一一对应（旧客户端可能混用容器）。
    function roleImageMagicOk(buf) {
      try {
        if (!buf || buf.length < 8) return false
        if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) return true // PNG（含 APNG）
        if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return true // JPEG
        if (buf.length >= 6 && buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38 && (buf[4] === 0x37 || buf[4] === 0x39) && buf[5] === 0x61) return true // GIF87a/GIF89a
        if (buf.length >= 12 && buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 && buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50) return true // RIFF....WEBP
        return false
      } catch (err) { return false }
    }
    // 独立音效白名单：press 用 set(≤64)+vol，其余通道用 sel(≤96)+vol；vol 夹到 0..2，非法值忽略，空通道丢弃。
    function normalizeRoleAudio(raw) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
      const out = {}
      const volOf = (v) => (typeof v === 'number' && isFinite(v) ? Math.max(0, Math.min(2, v)) : undefined)
      const one = (src, keyField, maxLen) => {
        if (!src || typeof src !== 'object' || Array.isArray(src)) return null
        const ch = {}
        if (typeof src[keyField] === 'string') ch[keyField] = src[keyField].slice(0, maxLen)
        const vol = volOf(src.vol)
        if (vol !== undefined) ch.vol = vol
        return Object.keys(ch).length ? ch : null
      }
      const press = one(raw.press, 'set', 64)
      if (press) out.press = press
      for (const k of ROLE_AUDIO_OTHER_CHANNELS) {
        const ch = one(raw[k], 'sel', 96)
        if (ch) out[k] = ch
      }
      return Object.keys(out).length ? out : null
    }
    // 表情粒子数组（v0.25：上限 5→10）：字符串 → trim → 截 ≤16 字符 → 去空 → 去重（保留首次顺序）→ 最多 10 个
    function normalizeRoleEmojis(raw) {
      if (!Array.isArray(raw)) return []
      const seen = new Set()
      const out = []
      for (const item of raw) {
        if (typeof item !== 'string') continue
        const s = item.trim()
        if (!s) continue
        const cut = s.slice(0, 16)
        if (seen.has(cut)) continue
        seen.add(cut)
        out.push(cut)
        if (out.length >= 10) break
      }
      return out
    }
    // 表情粒子层级（v0.25）：仅 'front' | 'back' | 'both'，缺省/非法 → 'both'
    function normalizeExpressionLayer(v) {
      return v === 'front' || v === 'back' || v === 'both' ? v : 'both'
    }
    // 粒子密度（v0.26）：整数 1..5，缺省/非法/越界 → 3
    function normalizeParticleDensity(v) {
      return (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 5) ? v : 3
    }
    // 粒子数量（v0.26）：整数 1..24，缺省/非法/越界 → 10
    function normalizeBubbleScale(value) {
      return Number.isFinite(value) ? Math.max(50, Math.min(150, Math.round(value / 5) * 5)) : 100
    }
    function normalizeQBounce(raw) {
      return {
        mode: raw?.mode === 'custom' ? 'custom' : 'classic',
        level: Number.isFinite(raw?.level) ? Math.max(0, Math.min(15, Math.round(raw.level * 10) / 10)) : 10,
      }
    }
    function pairedEntrySound(effect) {
      return 'frag:' + resolveFragmentId('entry_' + (effect === 'jelly' || effect === 'none' ? 'deep' : effect))
    }

    function normalizeRoleEntry(raw) {
      const effect = ['jelly', 'snow', 'ripple', 'glitch', 'sakura', 'firefly', 'maple', 'stardust', 'osmanthus', 'feather', 'none'].includes(raw?.effect) ? raw.effect : 'jelly'
      let sound = typeof raw?.sound === 'string' ? raw.sound : ''
      if (sound.startsWith('frag:')) sound = 'frag:' + resolveFragmentId(sound.slice(5))
      const shared = /^(?:(?:frag|grp):[A-Za-z0-9_-]{1,64}|preset:(?:duck|fx1):(?:press|release))$/.test(sound)
      const oldDefault = sound === 'jelly' && raw.soundOn !== true && raw.vol === 1
      return {
        effect,
        soundOn: raw?.soundOn === true,
        sound: shared ? sound : pairedEntrySound(effect),
        vol: !oldDefault && Number.isFinite(raw?.vol) ? Math.max(0, Math.min(2, raw.vol)) : 0.15,
      }
    }

    function normalizeCollisionBox(raw) {
      const box = { enabled: raw?.enabled !== false, left: 0, right: 0, top: 0, bottom: 0 }
      for (const key of ['left', 'right', 'top', 'bottom']) {
        const limit = 99 - (key === 'right' ? box.left : key === 'bottom' ? box.top : 0)
        if (Number.isFinite(raw?.[key])) box[key] = Math.round(Math.max(0, Math.min(limit, raw[key])) * 100) / 100
      }
      return box
    }

    function normalizeParticleCount(v) {
      return (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 24) ? v : 10
    }
    // 查询串取值（id/key 经 encodeURIComponent，含中文也不会解错）
    function queryParamOf(reqUrl, name) {
      try { return new URL(reqUrl || '/', 'http://127.0.0.1').searchParams.get(name) || '' } catch (err) { return '' }
    }

    // —— 自定义音频：whale-audio/ 目录，片段 <id>.wav + audio.json 索引 ——
    function pickAudioDir() {
      for (const p of AUDIO_DIR_CANDIDATES) {
        try {
          fs.mkdirSync(p, { recursive: true })
          fs.accessSync(p, fs.constants.W_OK)
          return p
        } catch (err) {}
      }
      return AUDIO_DIR_CANDIDATES[0]
    }

    function defaultAudioIndex() {
      return { version: 1, groups: [], fragments: [] }
    }

    function readAudioIndex() {
      const dir = pickAudioDir()
      try {
        const parsed = JSON.parse(fs.readFileSync(path.join(dir, AUDIO_INDEX_NAME), 'utf8'))
        if (parsed && Array.isArray(parsed.groups) && Array.isArray(parsed.fragments)) {
          return parsed
        }
      } catch (err) {}
      return defaultAudioIndex()
    }

    function writeAudioIndex(index) {
      const dir = pickAudioDir()
      try {
        fs.writeFileSync(path.join(dir, AUDIO_INDEX_NAME), JSON.stringify(index, null, 2), 'utf8')
        return true
      } catch (err) {
        return false
      }
    }

    // 自定义片段 id -> 文件路径；预设片段无文件
    function audioFragmentPath(id) {
      if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) return null
      if (PRESET_FRAGMENTS[id]) return null
      return path.join(pickAudioDir(), id + '.wav')
    }

    function audioIdFromUrl(url) {
      try {
        const q = String(url || '').split('?')[1] || ''
        const m = /(?:^|&)id=([^&]+)/.exec(q)
        return m ? decodeURIComponent(m[1]) : ''
      } catch (err) { return '' }
    }

    // 片段列表：预设片段 + 用户自定义片段
    function audioFragmentsPayload() {
      const index = readAudioIndex()
      const presets = Object.keys(PRESET_FRAGMENTS).map((k) => ({
        id: k,
        name: PRESET_FRAGMENTS[k].name,
        preset: true,
      }))
      const custom = index.fragments.map((f) => ({
        id: f.id,
        name: String(f.name || f.id),
        preset: false,
        createdAt: f.createdAt || null,
      }))
      return presets.concat(custom)
    }

    // 音效组列表：预设组 + 用户自定义组（置顶优先，组内按创建时间倒序）
    function audioGroupsPayload() {
      const index = readAudioIndex()
      // 排序：置顶的自定义组最前，其次预设组，最后未置顶的自定义组（按创建时间倒序）
      const customs = index.groups.slice().map((g) => ({
        id: g.id,
        name: String(g.name || g.id),
        press: typeof g.press === 'string' ? g.press : null,
        release: typeof g.release === 'string' ? g.release : null,
        preset: false,
        pinned: !!(g.pinnedAt && g.pinnedAt > 0),
        pinnedAt: g.pinnedAt || null,
        createdAt: g.createdAt || 0,
      }))
      const pinned = customs.filter((g) => g.pinned).sort((a, b) => b.pinnedAt - a.pinnedAt)
      const unpinned = customs.filter((g) => !g.pinned).sort((a, b) => b.createdAt - a.createdAt)
      const presets = Object.keys(PRESET_GROUPS).map((k) => {
        const g = PRESET_GROUPS[k]
        return { id: g.id, name: g.name, press: g.press, release: g.release, preset: true, pinned: false, pinnedAt: null, createdAt: 0 }
      })
      return pinned.concat(presets, unpinned)
    }

    function audioPayload() {
      return {
        ok: true,
        groups: audioGroupsPayload(),
        fragments: audioFragmentsPayload(),
      }
    }

    // 取片段音频字节：内置随包片段 → 预设(SOUND_SETS) → 自定义 whale-audio/<id>.wav
    function loadAudioFragmentBytes(fragId) {
      fragId = resolveFragmentId(fragId)
      if (BUILTIN_FRAGMENT_FILES[fragId]) {
        return loadSound(BUILTIN_FRAGMENT_FILES[fragId])
      }
      if (PRESET_FRAGMENTS[fragId]) {
        // 预设片段映射到对应音效文件：ya1->duck.press, ya2->duck.release, d1->fx1.press, d2->fx1.release
        const map = { ya1: ['duck', 'press'], ya2: ['duck', 'release'], d1: ['fx1', 'press'], d2: ['fx1', 'release'] }
        const [setName, slot] = map[fragId]
        const set = SOUND_SETS[setName]
        if (!set) return null
        return loadSound(set[slot])
      }
      const p = audioFragmentPath(fragId)
      if (!p) return null
      try {
        const bytes = fs.readFileSync(p)
        if (bytes && bytes.length > 0) return bytes
      } catch (err) {}
      return null
    }

    // 组内实际使用的片段：若自定义组引用的片段被删，回退到预设
    // 返回 '' 表示该槽显式留空（该事件静音），调用方应据此不发音频
    function groupFragmentId(groupId, slot) {
      const custom = readAudioIndex().groups.find((g) => g && g.id === groupId)
      if (custom) {
        const fid = resolveFragmentId(custom[slot])
        if (fid === '') return ''
        if (fid) {
          if (PRESET_FRAGMENTS[fid]) return fid
          if (customFragExists(fid)) return fid
        }
        // 无字段/引用失效 → 回退预设：新组无引用时用 duck
        return slot === 'press' ? PRESET_GROUPS.duck.press : PRESET_GROUPS.duck.release
      }
      const preset = PRESET_GROUPS[groupId]
      if (preset) return preset[slot]
      return slot === 'press' ? PRESET_GROUPS.duck.press : PRESET_GROUPS.duck.release
    }

    function customFragExists(id) {
      try {
        const p = audioFragmentPath(id)
        if (!p) return false
        const st = fs.statSync(p)
        return st.isFile()
      } catch (err) { return false }
    }

    disposers.push(registerRoute({
      kind: 'exact',
      path: '/dsh-whale/image.png',
      handler: (req, res) => {
        try {
          const bytes = loadImage()
          res.writeHead(200, {
            'Content-Type': 'image/png',
            'Cache-Control': 'no-store',
            'Content-Length': String(bytes.length),
          })
          res.end(bytes)
        } catch (err) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
          res.end('whale image unavailable: ' + String((err && err.message) || err))
        }
      },
    }))

    disposers.push(registerRoute({
      kind: 'exact',
      path: '/dsh-whale/rua.gif',
      handler: (req, res) => {
        try {
          const bytes = loadGif()
          res.writeHead(200, {
            'Content-Type': 'image/gif',
            'Cache-Control': 'no-store',
            'Content-Length': String(bytes.length),
          })
          res.end(bytes)
        } catch (err) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
          res.end('rua gif unavailable: ' + String((err && err.message) || err))
        }
      },
    }))

    disposers.push(registerRoute({
      kind: 'exact',
      path: '/dsh-whale/balance.json',
      handler: async (req, res) => {
        const t0 = Date.now()
        try {
          const refresh = new URL(req.url || '/', 'http://localhost').searchParams.get('refresh') === '1'
          const payload = await getBalance(refresh)
          // 不等待独立校时，失败或超时不阻塞余额与气泡。
          void clock.check()
          // v793：给「关于/自检」面板留一条最近的取数结果（只记状态与耗时，不记任何凭据）
          try {
            balanceLast = {
              at: Date.now(),
              ms: Date.now() - t0,
              ok: !!payload.ok,
              code: String(payload.code || ''),
              error: payload.ok ? '' : String(payload.error || '').slice(0, 160),
              hasBalance: payload.totalBalance !== null && payload.totalBalance !== undefined,
              currency: String(payload.currency || ''),
            }
          } catch (err) {}
          res.writeHead(200, JSON_HEADERS)
          // v794：成功失败都带上版本 ⇒ 客户端不必依赖"余额成功"才拿到版号
          res.end(JSON.stringify(Object.assign({}, payload, { clock: clock.status(), version: BUILD_VERSION, versionLabel: VERSION_LABEL })))
        } catch (err) {
          try {
            balanceLast = { at: Date.now(), ms: Date.now() - t0, ok: false, code: 'THROW', error: String((err && err.message) || err).slice(0, 160), hasBalance: false, currency: '' }
          } catch (e2) {}
          res.writeHead(200, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, code: 'ERROR', error: String((err && err.message) || err).slice(0, 200), version: BUILD_VERSION, versionLabel: VERSION_LABEL }))
        }
      },
    }))

    disposers.push(registerRoute({
      kind: 'exact',
      path: '/dsh-whale/last-turn.json',
      handler: async (req, res) => {
        // 所有页面和桌宠都能读明细。只有新轮次才来领取一次声音和系统通知。
        if (req.method === 'POST') {
          let seq
          try { seq = JSON.parse(await readBody(req)).claimSeq } catch {}
          const valid = Number.isSafeInteger(seq) && seq > 0
          const entry = valid && turnNotices.get(seq)
          const claimed = !!entry && !entry.claimed
          if (claimed) entry.claimed = true
          res.writeHead(valid ? 200 : 400, JSON_HEADERS)
          return res.end(JSON.stringify({ok:valid, claimed}))
        }
        const notice = (lastTurn, seq) => lastTurn
          ? {
              ok: true, claimNotice: true, seq, turn: lastTurn.turn, amount: lastTurn.amount, tokens: lastTurn.tokens, ts: lastTurn.ts,
              ...(lastTurn.soundOnly ? {soundOnly:true} : {}),
              sessionName: lastTurn.sessionName, durationMs: lastTurn.durationMs,
              ...(lastTurn.localId ? {localId:lastTurn.localId,saved:lastTurn.saved,localTurn:lastTurn.localTurn} : {}),
              model: lastTurn.model || '', provider:lastTurn.provider || '', searchFee: lastTurn.searchFee || 0,
              usage: lastTurn.usage || { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, reasoning: 0, total: lastTurn.tokens || 0 },
              currency: lastTurn.currency || 'CNY',
            }
          : { ok: true, seq: 0, turn: null, amount: null, tokens: null, ts: null, model: null, searchFee: 0, usage: null, currency: 'CNY' }
        const payload = notice(lastAnnouncedTurn, lastTurnSeq)
        const params = new URL(req.url, 'http://localhost').searchParams
        const since = params.get('since')
        const fresh = params.get('fresh') === '1'
        if (since !== null && Number.isSafeInteger(+since) && +since >= 0) {
          payload.events = []
          if (lastTurnSeq > +since) {
            for (const [seq, entry] of turnNotices) {
              if (seq > +since && !(fresh && entry.claimed)) payload.events.push(notice(entry.turn, seq))
            }
          }
        }
        res.writeHead(200, JSON_HEADERS)
        res.end(JSON.stringify(payload))
      },
    }))

    disposers.push(registerRoute({
      kind: 'exact',
      path: '/dsh-whale/size.json',
      handler: async (req, res) => {
        if (req.method === 'PUT' || req.method === 'POST') {
          try {
            const body = await readBody(req)
            const parsed = JSON.parse(body)
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
              res.writeHead(400, JSON_HEADERS)
              res.end(JSON.stringify({ ok: false, error: 'invalid size config' }))
              return
            }
            // issue #97：缺字段一律「沿用现有值」（深合并），绝不落默认 —— 否则任何不全的 PUT
            // 都会把用户的设置洗成默认值；未知字段原样保留；opacity 由 normalizeSizeConfig 夹到 0.2–1。
            const old = normalizeSizeConfig(readSizeConfig(true) || {})
            // 用量模式变化时让余额缓存失效，下次请求立即按新模式计算
            if (typeof parsed.usageMode === 'string' && normalizeUsageMode(old.usageMode) !== normalizeUsageMode(parsed.usageMode)) {
              balanceCache = null
            }
            const next = mergeSizeConfig(old, parsed)
            delete next.codexStatsOn
            const result = writeSizeConfig(next)
            res.writeHead(result.ok ? 200 : 500, JSON_HEADERS)
            res.end(JSON.stringify(result))
          } catch (err) {
            res.writeHead(400, JSON_HEADERS)
            res.end(JSON.stringify({ ok: false, error: String((err && err.message) || err) }))
          }
          return
        }
        try {
          const cfg = readSizeConfig(true) || normalizeSizeConfig({})
          res.writeHead(200, JSON_HEADERS)
          res.end(JSON.stringify({ ...cfg, version: BUILD_VERSION, versionLabel: VERSION_LABEL }))
        } catch (err) {
          res.writeHead(500, JSON_HEADERS)
          res.end(JSON.stringify({ ok:false, error:err.message }))
        }
      },
    }))

    disposers.push(registerRoute({
      kind: 'exact',
      path: '/dsh-whale/wait.json',
      handler: async (req, res) => {
        if (req.method === 'POST') {
          let key
          try { key = JSON.parse(await readBody(req)).claimWait } catch {}
          const entry = waits.get(key)
          const claimed = !!entry && !entry.claimed
          if (claimed) entry.claimed = true
          res.writeHead(200, JSON_HEADERS)
          return res.end(JSON.stringify({ok:true, claimed}))
        }
        const pendings = Array.from(waits.values(), w => ({
          kind:w.kind, id:w.id, session:w.session, ts:w.ts, sessionName:sessionTitles.get(w.session) || '',
          key:w.key, claimed:w.claimed
        }))
        res.writeHead(200, JSON_HEADERS)
        res.end(JSON.stringify({
          ok: true,
          pending: pendings[pendings.length - 1] || null, pendings,
          sessionName: waitState.sessionName || '',
        }))
      },
    }))
    // ===== v793（用户要求）：点版号 → 「关于 / 自检」面板 =====
    // 数据来源全部是宿主已有状态；路径一律脱敏；**点开才请求，不轮询**。
    let balanceLast = null // { at, ok, code, error, ms, hasBalance, keyRef, keyConfigured }
    function installedMods() {
      const modsDir = path.join(PACKAGE_ROOT, 'assets', 'mods')
      const mods = []
      let dirents = []
      try { dirents = fs.readdirSync(modsDir, { withFileTypes: true }) } catch (err) { dirents = [] }
      dirents.sort((a, b) => String(a.name).localeCompare(String(b.name)))
      for (const ent of dirents) {
        if (!ent || typeof ent.isDirectory !== 'function' || !ent.isDirectory()) continue
        const id = String(ent.name || '')
        if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id)) continue
        const dir = path.join(modsDir, id)
        let raw = null
        try {
          const p = path.join(dir, 'mod.json')
          if (!fs.statSync(p).isFile()) continue
          raw = JSON.parse(fs.readFileSync(p, 'utf8'))
        } catch (err) { continue }
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
        const entry = typeof raw.entry === 'string' ? raw.entry : 'index.js'
        const entrySegs = entry.split('/')
        if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*\.js$/.test(entry) || entry.indexOf('\\') >= 0 || entrySegs.some((s) => s === '..' || s === '.' || s === '')) continue
        const item = Object.assign({}, raw)
        item.id = id
        item.file = id + '/' + entry
        delete item.entry
        if (typeof item.image === 'string' && item.image) {
          const img = item.image.trim()
          const inline = /^data:image\//i.test(img) || /^https?:\/\//i.test(img)
          const segs = img.split('/')
          const safeRel = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(img) && img.indexOf('\\') < 0 && img.indexOf('..') < 0 && segs.every((s) => s !== '' && s !== '.' && s !== '..')
          if (inline) item.image = img
          else if (safeRel) item.image = id + '/' + img
          else delete item.image
        }
        mods.push(item)
      }
      mods.sort((a, b) => {
        const ao = (typeof a.order === 'number' && isFinite(a.order)) ? a.order : 100
        const bo = (typeof b.order === 'number' && isFinite(b.order)) ? b.order : 100
        if (ao !== bo) return ao - bo
        return String(a.id).localeCompare(String(b.id))
      })
      return mods
    }
    function aboutPayload(req) {
      const client = clientKindOf(req)
      const hostFile = (() => { try { return fileURLToPath(import.meta.url) } catch (err) { return '' } })()
      const widgetFile = (() => {
        for (const p of WIDGET_FILE_CANDIDATES) { try { if (fs.existsSync(p)) return p } catch (err) {} }
        return ''
      })()
      let packageVersion = ''
      try { packageVersion = JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT,'package.json'),'utf8')).version } catch (err) {}
      const enabled = readSizeConfig()?.mods?.enabled || {}
      const mods = installedMods().map(m => ({
        name: m.name || m.id, version: m.version || '',
        enabled: (enabled[m.id] ?? m.defaultEnabled) === true,
        needsDesktop: m.requiresDesktop === true,
        found: !!fileFacts(path.join(PACKAGE_ROOT, 'assets', 'mods', m.file)),
      }))
      const components = [
        ['客户端入口','assets/whale-client.js'], ['MOD 加载器','assets/whale-mods.js'],
        ['配置管理','lib/config.mjs'], ['数据迁移','lib/migrate.mjs'],
        ['自定义 HTTP','lib/custom-http.mjs'], ['桌面进程','lib/desktop/main.cjs'],
        ['桌面渲染','lib/desktop/renderer.js'], ['节拍分析','lib/desktop/audio-beat-worker.js'],
      ].map(([label, pathName]) => {
        const facts = fileFacts(path.join(PACKAGE_ROOT, pathName))
        return { label, path: pathName, found: !!facts, ...facts }
      })
      const models = readApiRegistry().models
      const dataFiles = [
        ['账本（记账）', USAGE_FILE_CANDIDATES],
        ['模型注册表', API_FILE_CANDIDATES],
        ['泡泡配置', BUBBLE_FILE_CANDIDATES],
        ['外观/设置', SIZE_FILE_CANDIDATES],
        ['轮次序号', TURN_FILE_CANDIDATES],
      ].map(([label, list]) => {
        const p = firstExisting(list)
        const f = p ? fileFacts(p) : null
        return {
          label: label,
          found: !!p,
          path: p ? maskPath(p) : '',
          candidates: (list || []).length,
          bytes: f ? f.bytes : null,
          mtime: f ? f.mtime : null,
        }
      })
      // 记账概览（只给统计，不给明细）
      let ledger = null
      try {
        const led = readUsageLedger()
        const today = todayKey()
        const sum = daySummary(led, today, clock.now())
        let days = 0
        try { days = accountingDays(led).length } catch (err) { days = Object.keys(led.history || {}).length }
        ledger = {
          days: days,
          todayPartial: !!(sum && sum.partialDay),
          todaySource: (sum && sum.source) || '',
          lastObservedAt: (sum && sum.lastObservedAt) || null,
          needsReview: !!(sum && sum.needsReview),
        }
      } catch (err) { ledger = { error: String((err && err.message) || err).slice(0, 120) } }
      return {
        ok: true,
        version: BUILD_VERSION,
        versionLabel: VERSION_LABEL,
        migration: (() => { try { return readMigrationStatus(DSH_HOME) } catch (err) { return null } })(),
        plugin: {
          name: 'dsh-whale-widget',
          version: BUILD_VERSION,
          channel: BUILD_CHANNEL,
          label: VERSION_LABEL,
          packageVersion,
        },
        mods,
        catalog: { templates: Object.keys(API_TEMPLATES).length, local: models.filter(m => m.provider === 'local').length },
        build: {
          host: { found: !!hostFile, path: maskPath(hostFile), ...fileFacts(hostFile) },
          widget: { found: !!widgetFile, path: maskPath(widgetFile), ...fileFacts(widgetFile) },
          components,
        },
        runtime: {
          platform: process.platform,
          arch: process.arch,
          node: process.version,
          dsh: dshVersionOf(),
          uptimeSec: Math.round(process.uptime()),
          dataHome: maskPath(DSH_HOME),
          // profile 名（`profiles/web`、`profiles/desktop`…）：用来一眼看出"这份是哪个 profile 起来"的
          profile: (() => { try { const m = /profiles[\\/]([^\\/]+)/.exec(hostFile); return m ? m[1] : '' } catch (err) { return '' } })(),
        },
        client: client,
        data: dataFiles,
        ledger: ledger,
        balance: balanceLast,
      }
    }
    // 只用于读取源码里的两处上报版本字面量（判断"三处是否一致"）；不读敏感内容。
    // v796：DSH 版本**真的去读**，而不是只看环境变量（用户反馈"DSH 版本读取不到 (?)"）。
    //   顺序：① 环境变量（部分启动方式会带）② 从 argv/execPath 往上找 `@deepseek-ai/dsh` 的 package.json
    //   （npx 启动时 argv 就在 `_npx/<hash>/node_modules/@deepseek-ai/dsh/...` 里）③ 读不到就老实回 'unknown'。
    //   全程 try/catch + 缓存（每个目录最多往上 8 层），绝不抛错。
    let dshVersionCache = null
    function dshVersionOf() {
      if (dshVersionCache !== null) return dshVersionCache
      let v = ''
      try { v = String(process.env.DSH_CLIENT_VERSION || process.env.DSH_VERSION || '') } catch (err) {}
      if (!v) {
        try {
          const roots = [process.argv[1], process.argv[0], process.execPath]
          for (const r of roots) {
            if (!r) continue
            let dir = path.dirname(String(r))
            for (let up = 0; up < 8; up++) {
              try {
                const pj = path.join(dir, 'package.json')
                if (fs.existsSync(pj)) {
                  const j = JSON.parse(fs.readFileSync(pj, 'utf8'))
                  const nm = String((j && j.name) || '')
                  if (nm === '@deepseek-ai/dsh' || nm === 'dsh' || nm === 'dsh-cli') {
                    v = String((j && j.version) || '')
                    if (v) break
                  }
                }
              } catch (err) {}
              const parent = path.dirname(dir)
              if (parent === dir) break
              dir = parent
            }
            if (v) break
          }
        } catch (err) {}
      }
      dshVersionCache = v || 'unknown'
      return dshVersionCache
    }
    // v795（用户反馈）：客户端类型**看请求头的 UA**。前端用 `navigator.windowControlsOverlay` 判会误判 ——
    //   Chrome 桌面浏览器也有这个 API，于是 `npx @deepseek-ai/dsh web` 起来也被认成"官方桌面客户端"。
    //   官方桌面客户端是 Electron ⇒ UA 里必有 `Electron/`。判定只回 kind（不回完整 UA，避免带出多余指纹）。
    function clientKindOf(req) {
      try {
        const ua = String((req && req.headers && (req.headers['user-agent'] || req.headers['User-Agent'])) || '')
        const electron = /electron/i.test(ua)
        return { kind: electron ? 'desktop' : 'web', via: electron ? 'ua-electron' : 'ua-browser' }
      } catch (err) { return { kind: 'unknown', via: 'error' } }
    }
    disposers.push(registerRoute({
      kind: 'exact',
      path: '/dsh-whale/about.json',
      handler: (req, res) => {
        try {
          res.writeHead(200, JSON_HEADERS)
          res.end(JSON.stringify(aboutPayload(req)))
        } catch (err) {
          res.writeHead(200, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, error: String((err && err.message) || err).slice(0, 160) }))
        }
      },
    }))
    // 检查更新：**点了才联网**。⚠️ 实测教训（用户报的 "The operation was aborted due to timeout" 就是它）：
    //   ① 本机 Node 的 `fetch`(undici) 打 registry 会超时（npmmirror 6015ms / npmjs 6013ms 全挂），
    //      而 `https` 模块同一时刻 244ms / 891ms 就回来了 ⇒ **这里必须用 https，而不是 fetch**；
    //   ② 顺序上**镜像优先**；v802 再补两个 CDN 源（jsdelivr / unpkg 直接返回 package.json，同样带 version），
    //      并把**所有失败源的原因一起报出来** —— 用户实测只看到最后一个源（`npmjs：超时`），看不出镜像也失败了。
    // v802：跟随重定向（unpkg 的 `@latest` 会 302 到具体版本路径；实测就是这么被误判成失败的），最多 3 跳。
    function httpsGetJson(url, timeoutMs, hop) {
      return new Promise((resolve, reject) => {
        let done = false
        const finish = (err, val) => { if (done) return; done = true; if (err) reject(err); else resolve(val) }
        try {
          const req = https.get(url, { timeout: timeoutMs, headers: { 'user-agent': 'dsh-whale-widget', accept: 'application/json' } }, (res) => {
            const code = res.statusCode
            const loc = res.headers && res.headers.location
            if (code >= 300 && code < 400 && loc && (hop || 0) < 3) {
              try { res.resume() } catch (e) {}
              let next = ''
              try { next = new URL(loc, url).toString() } catch (e) { next = '' }
              if (next) { httpsGetJson(next, timeoutMs, (hop || 0) + 1).then((v) => finish(null, v), (e) => finish(e)); return }
            }
            if (code !== 200) { try { res.resume() } catch (e) {} finish(new Error('HTTP ' + code)); return }
            let body = ''
            res.setEncoding('utf8')
            res.on('data', (c) => {
              body += c
              if (body.length > 200000) { try { req.destroy() } catch (e) {} finish(new Error('响应过大')) }
            })
            res.on('end', () => { try { finish(null, JSON.parse(body)) } catch (e) { finish(new Error('响应不是 JSON')) } })
          })
          req.on('timeout', () => { try { req.destroy() } catch (e) {} finish(new Error('超时')) })
          req.on('error', (e) => finish(e))
        } catch (err) { finish(err) }
      })
    }
    // v803：npm CLI 兜底源 —— 走 npm 自己的 registry/代理配置，在受限网络里往往比裸 https 更能出去
    //   （实测本机 `npm view dsh-whale-widget version` 611~776ms 就回来了）。
    //   ⚠️ 必须用**异步** exec：同步 spawnSync 会卡住宿主事件循环，把模型流一起拖住。
    function npmCliVersion(timeoutMs) {
      return new Promise((resolve, reject) => {
        try {
          exec('npm view dsh-whale-widget version', { timeout: timeoutMs, windowsHide: true }, (err, stdout) => {
            if (err) { reject(new Error('npm 退出异常')); return }
            const lines = String(stdout || '').trim().split(/\r?\n/).filter((x) => x.trim())
            const v = lines.length ? lines[lines.length - 1].trim().replace(/^v/, '') : ''
            if (!/^\d+\.\d+\.\d+/.test(v)) { reject(new Error('npm 输出里没有版本')); return }
            resolve(v)
          })
        } catch (err) { reject(err) }
      })
    }
    const UPDATE_SOURCES = [
      { name: 'npmmirror', url: 'https://registry.npmmirror.com/dsh-whale-widget/latest' },
      { name: 'jsdelivr', url: 'https://cdn.jsdelivr.net/npm/dsh-whale-widget@latest/package.json' },
      { name: 'unpkg', url: 'https://unpkg.com/dsh-whale-widget@latest/package.json' },
      { name: 'npmjs', url: 'https://registry.npmjs.org/dsh-whale-widget/latest' },
      { name: 'npm-cli', cli: true },
    ]
    let updateCheckCache = null
    disposers.push(registerRoute({
      kind: 'exact',
      path: '/dsh-whale/update-check.json',
      handler: async (req, res) => {
        const now = Date.now()
        try {
          if (updateCheckCache && now - updateCheckCache.at < 10 * 60 * 1000) {
            res.writeHead(200, JSON_HEADERS)
            res.end(JSON.stringify(updateCheckCache.payload))
            return
          }
        } catch (err) {}
        let payload = null
        // v802：四个源**并行**试（单个源实测很不稳：npmmirror/jsdelivr 会超时、unpkg 会 302），
        //   并行后最坏也就 5 秒（串行会是 20 秒），谁先成功用谁，全失败就把每个源的原因都列出来。
        const results = await Promise.all(UPDATE_SOURCES.map(async (src) => {
          // v803：失败得**很快**（<1.5s，多为 DNS/连接抖动）就再试一次；超时那种就不重试了（不然最坏翻倍）
          const attempt = async () => {
            const t0 = Date.now()
            if (src.cli) return { v: await npmCliVersion(8000), ms: Date.now() - t0 }
            const j = await httpsGetJson(src.url, 5000, 0)
            const latest = String((j && j.version) || '')
            if (!latest) throw new Error('返回里没有 version')
            return { v: latest, ms: Date.now() - t0 }
          }
          try {
            const a = await attempt()
            return { ok: true, name: src.name, latest: a.v }
          } catch (err1) {
            // 只在"失败得很快"（<1.5s，多为连接抖动）时重试一次；超时那种不重试，避免最坏耗时翻倍
            const fast = !(err1 && /超时/.test(String(err1.message || '')))
            if (!fast) return { ok: false, name: src.name, why: String((err1 && err1.message) || err1).slice(0, 40) }
            try {
              const a2 = await attempt()
              return { ok: true, name: src.name, latest: a2.v }
            } catch (err2) {
              return { ok: false, name: src.name, why: String((err2 && err2.message) || err2).slice(0, 40) }
            }
          }
        }))
        const hit = results.filter((r) => r.ok)[0]
        if (hit) {
          payload = {
            ok: true,
            current: BUILD_VERSION,
            channel: BUILD_CHANNEL,
            latest: hit.latest,
            hasUpdate: versionIsNewer(hit.latest, BUILD_VERSION),
            source: hit.name,
          }
        } else {
          // 全失败 ⇒ 把**每一个源**的原因都列出来（只报最后一个会让人以为只有 npmjs 挂了）
          payload = {
            ok: false,
            current: BUILD_VERSION,
            error: results.map((r) => r.name + '：' + r.why).join('；'),
            tried: UPDATE_SOURCES.map((s) => s.name),
          }
        }
        try { updateCheckCache = { at: now, payload: payload } } catch (err) {}
        res.writeHead(200, JSON_HEADERS)
        res.end(JSON.stringify(payload))
      },
    }))
    disposers.push(registerRoute({
      kind: 'exact',
      path: '/dsh-whale/usage-records.json',
      handler: async (req, res) => {
        try {
          // Reports read the committed ledger. Replaying cached balance samples
          // here could roll back a correction or create a false midnight baseline.
          res.writeHead(200, JSON_HEADERS)
          res.end(JSON.stringify(usageRecordsPayload()))
        } catch (err) {
          res.writeHead(200, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, error: String((err && err.message) || err) }))
        }
      },
    }))
    disposers.push(registerRoute({
      kind: 'exact',
      path: '/dsh-whale/balance-adjustments.json',
      handler: async (req, res) => {
        try {
          // 先核对身份再碰余额或账本：必须是唯一且明确的 DeepSeek（内置）。
          // 新增厂商模板不会自动继承这个能力，也拒绝其它模型读写校正。
          const targetIds = new URL(req.url || '/', 'http://localhost').searchParams.getAll('modelId')
          const targetModelId = targetIds.length === 1 ? targetIds[0] : null
          if (targetModelId !== API_BUILTIN_ID || !canAdjustBuiltinBalance(apiModelById(targetModelId))) {
            const error = new Error('余额校正仅支持 DeepSeek（内置），请从该模型的设置菜单进入')
            error.status = 403
            throw error
          }
          if (req.method === 'PUT') {
            const input = JSON.parse(await readBodyMax(req, 8192))
            if (!input || typeof input !== 'object') throw new Error('校正内容无效')
            if (input.modelId !== targetModelId) {
              const error = new Error('校正请求的模型不匹配，仅支持 DeepSeek（内置）')
              error.status = 403
              throw error
            }
            if (input.day === todayKey()) {
              const fresh = await getBalance(true)
              if (!fresh.ok || fresh.stale) {
                res.writeHead(503, JSON_HEADERS)
                res.end(JSON.stringify({ ok: false, error: '暂时无法刷新余额，请稍后再保存校正' }))
                return
              }
            }
            // #275：与 appendUsageEvent/writeUsageSettings 共用 O_EXCL 进程锁，避免读-改-写覆盖并发记账
            let summary = null
            let saved = false
            withLedgerLock(() => {
              const led = readUsageLedger()
              summary = reconcileBalance(led, input, clock.now())
              saved = writeUsageLedger(led)
            })
            if (!saved) throw new Error('校正保存失败，请检查 DSH 数据目录写入权限')
            balanceCache = null
            res.writeHead(200, JSON_HEADERS)
            res.end(JSON.stringify({ ok: true, summary }))
            return
          }
          if (req.method !== 'GET' && req.method !== undefined) {
            res.writeHead(405, { ...JSON_HEADERS, Allow: 'GET, PUT' })
            res.end(JSON.stringify({ ok: false, error: '不支持的请求方法' }))
            return
          }
          const fresh = await getBalance(true)
          const led = readUsageLedger()
          const days = accountingDays(led).sort().reverse().map(day => balanceSummary(led, day, clock.now()))
          res.writeHead(200, JSON_HEADERS)
          res.end(JSON.stringify({
            ok: true, days, today: todayKey(), fresh: !!fresh.ok && !fresh.stale,
            error: !fresh.ok || fresh.stale ? (fresh.error || '余额暂未刷新') : null,
          }))
        } catch (err) {
          res.writeHead(err.status || 400, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, error: String((err && err.message) || err).slice(0, 240) }))
        }
      },
    }))

    // 用量设置(任务结束音/余额预警/今日预算)
    disposers.push(registerRoute({
      kind: 'exact',
      path: '/dsh-whale/usage-settings.json',
      handler: async (req, res) => {
        try {
          if (req.method === 'PUT' || req.method === 'POST') {
            const body = await readBodyMax(req, EDITOR_BYTES)
            const parsed = JSON.parse(body || '{}')
            if (!parsed || typeof parsed !== 'object') throw new Error('bad body')
            if (req.method === 'POST' && parsed.action === 'calibrateClock') {
              const checked = await clock.check(true)
              res.writeHead(200, JSON_HEADERS)
              res.end(JSON.stringify({ok:true, checked, clock:clock.status()}))
              return
            }
            const result = writeUsageSettings(parsed)
            result.clock = clock.status()
            res.writeHead(result.ok ? 200 : 400, JSON_HEADERS)
            res.end(JSON.stringify(result))
            return
          }
          res.writeHead(200, JSON_HEADERS)
          res.end(JSON.stringify({ ok: true, settings: readUsageSettings(), clock:clock.status() }))
        } catch (err) {
          res.writeHead(err.status || 400, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, error: String((err && err.message) || err) }))
        }
      },
    }))

    // 自定义 API 模型：GET 列表（含实时余额/今日已用/各模型提醒预算）
    // POST {action: save|delete|set-key|delete-key|model-settings}
    disposers.push(registerRoute({
      kind: 'exact',
      path: '/dsh-whale/api-models.json',
      handler: async (req, res) => {
        try {
          if (req.method === 'PUT' || req.method === 'POST') {
            const body = await readBodyMax(req, EDITOR_BYTES)
            const parsed = JSON.parse(body || '{}')
            const action = String((parsed && parsed.action) || 'save')
            if (action === 'delete') {
              const r = apiDeleteModel(parsed.id)
              const list = await apiModelsPayload()
              res.writeHead(r.ok ? 200 : 400, JSON_HEADERS)
              res.end(JSON.stringify({ ...r, models: list.models }))
              return
            }
            if (action === 'probe') {
              // 只做只读连通性测试（如方舟 /api/v3/models），不消耗 token
              const m0 = apiModelById(parsed.id)
              const pr = await apiProbeModel(m0)
              res.writeHead(200, JSON_HEADERS)
              res.end(JSON.stringify(pr))
              return
            }
            if (action === 'set-key' || action === 'delete-key') {
              const ref = String(parsed.keyRef || '').trim()
              if (!ref) throw new Error('bad keyRef')
              const svc = ctx.credentials
              if (action === 'set-key') {
                const result = await svc.set(ref, String(parsed.keyValue || ''))
                if (result === false || result?.ok === false) throw new Error('DSH 凭据保存失败')
              } else if (typeof svc.unset === 'function') {
                // 普通密钥存在凭据文档的 refs 段：必须用 unset 才能真正删除
                // （deleteRecord 只处理 records 段的结构化记录，对 refs 会静默返回）
                await svc.unset(ref)
              } else {
                await svc.deleteRecord(ref)
              }
              res.writeHead(200, JSON_HEADERS)
              res.end(JSON.stringify({ ok: true }))
              return
            }
            if (action === 'model-settings') {
              const r = writeUsageSettings({ modelSettings: { id: String(parsed.id || ''), usdRate: parsed.usdRate, alert: parsed.alert, budget: parsed.budget, quota: parsed.quota, showPlan: parsed.showPlan, localTurn: parsed.localTurn } })
              res.writeHead(r.ok ? 200 : 400, JSON_HEADERS)
              res.end(JSON.stringify(r))
              return
            }
            // 注意：keyValue 在提交体上（不在 model 里），必须合并进去，
            // 否则前端面板里填的 API key 会被丢弃（密钥永远存不进去）
            const r = await apiSaveModel({ ...(parsed.model || parsed), keyValue: parsed.keyValue })
            if (!r.ok) {
              res.writeHead(400, JSON_HEADERS)
              return res.end(JSON.stringify(r))
            }
            const list2 = await apiModelsPayload()
            res.writeHead(r.ok ? 200 : 400, JSON_HEADERS)
            res.end(JSON.stringify({ ...r, models: list2.models }))
            return
          }
          const payload = await apiModelsPayload()
          res.writeHead(200, JSON_HEADERS)
          res.end(JSON.stringify(payload))
        } catch (err) {
          res.writeHead(err.status || 400, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, error: String((err && err.message) || err).slice(0, 200) }))
        }
      },
    }))

    disposers.push(registerRoute({
      kind: 'exact',
      path: '/dsh-whale/roles.json',
      handler: async (req, res) => {
        if (req.method === 'POST' || req.method === 'PUT') {
          try {
            // 放宽到 30MB：支持最大 20MB 的 GIF（base64 膨胀约 1.33 倍）
            const body = await readBodyMax(req, 30 * 1024 * 1024)
            const parsed = JSON.parse(body)
            if (parsed.action === 'select') {
              const ok = selectRole(parsed.id)
              res.writeHead(ok ? 200 : 404, JSON_HEADERS)
              return res.end(JSON.stringify({ok}))
            }
            // 编辑内置角色时，copyFrom 指定另存的来源。
            //   · 不传 image：用所选内置角色图作为新角色主图（image.png / format png）
            //   · 传合法 image：用自定义图（format 规则同现有）；其余表情和设置仍从所选内置角色复制
            const copyFromBuiltin = isBuiltinRole(parsed.copyFrom)
            const name = String(parsed.name || '').trim().slice(0, 24) || (copyFromBuiltin ? '小鲸鱼' : '新角色')
            const image = String(parsed.image || '')
            const m = /^data:image\/(png|jpeg|webp|gif);base64,([A-Za-z0-9+/=]+)$/.exec(image)
            let buf = null
            let fmt = 'png'
            if (copyFromBuiltin && !image) {
              const defImgPath = builtinRoleImage(parsed.copyFrom)
              if (!defImgPath) {
                res.writeHead(400, JSON_HEADERS)
                res.end(JSON.stringify({ ok: false, error: 'default image not found' }))
                return
              }
              try { buf = fs.readFileSync(defImgPath) } catch (errDefImg) { buf = null }
              if (!buf || !roleImageMagicOk(buf)) {
                res.writeHead(400, JSON_HEADERS)
                res.end(JSON.stringify({ ok: false, error: 'default image not found' }))
                return
              }
              fmt = 'png'
            } else {
              if (!m) {
                res.writeHead(400, JSON_HEADERS)
                res.end(JSON.stringify({ ok: false, error: 'invalid image data' }))
                return
              }
              buf = Buffer.from(m[2], 'base64')
              if (buf.length < 8 || buf.length > 20 * 1024 * 1024) {
                res.writeHead(400, JSON_HEADERS)
                res.end(JSON.stringify({ ok: false, error: 'image too large' }))
                return
              }
              // v0.24c（评审 P2-9）：校验图片魔数（PNG/JPEG/GIF/WebP），拒绝伪装成图片的任意字节
              if (!roleImageMagicOk(buf)) {
                res.writeHead(400, JSON_HEADERS)
                res.end(JSON.stringify({ ok: false, error: 'invalid image data' }))
                return
              }
              // format：客户端显式告知 gif/apng（APNG 的 dataURL 是 image/png，需客户端区分）；
              // 未显式给时按 dataURL 的 MIME 推断（gif→gif，其余 png）
              const declared = parsed.format === 'gif' ? 'gif' : (parsed.format === 'apng' ? 'apng' : null)
              fmt = declared || (m[1] === 'gif' ? 'gif' : 'png')
            }
            const id = 'role_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8)
            const imgPath = roleFilePath(id, fmt)
            if (!imgPath) throw new Error('invalid role id')
            // v0.25：主图写进角色文件夹 <root>/<id>/image.<png|gif>；随后 writeRolesIndex 补齐 role.json/audio.json/bubble.json 与顶层索引
            fs.mkdirSync(roleDirPath(id), { recursive: true })
            fs.writeFileSync(imgPath, buf)
            const index = readRolesIndex()
            const newRec = {
              id, name, format: fmt, pinnedAt: null, createdAt: Date.now(),
              expressionsOn: false, audioOn: false,
              expressionLayer: 'both', particleDensity: normalizeParticleDensity(undefined), particleCount: normalizeParticleCount(undefined),
            }
            if (copyFromBuiltin) {
              const defRole = index.roles.find((r) => r && r.id === parsed.copyFrom) || {}
              // 继承 default 的字段（default 记录本身绝不修改/不落盘改动）
              newRec.name = String(parsed.name || '').trim().slice(0, 24) || String(defRole.name || '小鲸鱼')
              newRec.expressionLayer = normalizeExpressionLayer(defRole.expressionLayer)
              newRec.particleDensity = normalizeParticleDensity(defRole.particleDensity)
              newRec.expressionsOn = defRole.expressionsOn !== false
              newRec.audioOn = defRole.audioOn !== false
              newRec.bubbleScale = normalizeBubbleScale(defRole.bubbleScale)
              newRec.qBounce = normalizeQBounce(defRole.qBounce)
              newRec.entry = normalizeRoleEntry(defRole.entry)
              newRec.collisionBox = normalizeCollisionBox(defRole.collisionBox)
              newRec.particleCount = normalizeParticleCount(defRole.particleCount)
              if (typeof defRole.frameId === 'string') newRec.frameId = defRole.frameId
              if (typeof defRole.bx === 'number' && isFinite(defRole.bx)) newRec.bx = defRole.bx
              if (typeof defRole.by === 'number' && isFinite(defRole.by)) newRec.by = defRole.by
              const defAudio = normalizeRoleAudio(defRole.audio)
              if (defAudio) newRec.audio = defAudio
              // 克隆 default 的表情设置 + 素材文件（default__expr_<key>.png → <新id>/expr/<key>.png）
              newRec.expressions = {}
              const defExprs = (defRole.expressions && typeof defRole.expressions === 'object' && !Array.isArray(defRole.expressions)) ? defRole.expressions : {}
              for (const key of Object.keys(defExprs)) {
                if (!ROLE_EXPR_KEY_RE.test(key)) continue
                const v = defExprs[key] && typeof defExprs[key] === 'object' && !Array.isArray(defExprs[key]) ? defExprs[key] : {}
                let has = false
                try {
                  const src = roleExprResolve(parsed.copyFrom, key, v)
                  if (src) {
                    const dst = roleFolderExprPath(id, key)
                    if (dst) { fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.copyFileSync(src, dst); has = true }
                  }
                } catch (errCloneExpr) {}
                newRec.expressions[key] = { on: !!v.on, emojis: normalizeRoleEmojis(v.emojis), has }
                if (has && v.animated) newRec.expressions[key].animated = true
              }
            }
            index.roles.push(newRec)
            writeRolesIndex(index)
            res.writeHead(200, JSON_HEADERS)
            res.end(JSON.stringify(rolesPayload()))
          } catch (err) {
            res.writeHead(400, JSON_HEADERS)
            res.end(JSON.stringify({ ok: false, error: String((err && err.message) || err).slice(0, 200) }))
          }
          return
        }
        res.writeHead(200, JSON_HEADERS)
        res.end(JSON.stringify(rolesPayload()))
      },
    }))

    disposers.push(registerRoute({
      kind: 'exact',
      path: '/dsh-whale/role-lines.json',
      handler: async (req, res) => {
        try {
          const method = String(req.method || 'GET').toUpperCase()
          if (method !== 'GET' && method !== 'PUT') {
            res.writeHead(405, { ...JSON_HEADERS, Allow: 'GET, PUT' })
            res.end(JSON.stringify({ ok: false, error: 'method not allowed' }))
            return
          }
          let config
          if (method === 'PUT') {
            // The common fence still runs first; this new configuration endpoint
            // requires loopback even when an administrator host is configured.
            const host = new URL('http://' + String(req.headers.host || ''))
            if (!isLoopbackHostname(host.hostname)) throw new RoleLinesError('local writes only', 403)
            const parsed = JSON.parse(await readRoleLinesBody(req))
            config = roleLinesStore.write(parsed)
          } else {
            // A missing file is the initial empty pool. Other read errors must
            // stay visible so an editor cannot overwrite an unreadable pool.
            config = roleLinesStore.read({ strict: true })
          }
          res.writeHead(200, JSON_HEADERS)
          res.end(JSON.stringify({ ok: true, ...config }))
        } catch (err) {
          const status = err instanceof RoleLinesError ? err.statusCode : (err instanceof SyntaxError ? 400 : 500)
          res.writeHead(status, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, error: maskPath((err && err.message) || err).slice(0, 200) }))
        }
      },
    }))

    disposers.push(registerRoute({
      kind: 'exact',
      path: '/dsh-whale/role-pin.json',
      handler: async (req, res) => {
        try {
          const body = await readBodyMax(req, 8192)
          const parsed = JSON.parse(body)
          const id = String(parsed.id || '')
          const { index, role } = roleIndexFind(id)
          if (!role) {
            res.writeHead(404, JSON_HEADERS)
            res.end(JSON.stringify({ ok: false, error: 'role not found' }))
            return
          }
          role.pinnedAt = parsed.pinned === true ? Date.now() : null
          writeRolesIndex(index)
          res.writeHead(200, JSON_HEADERS)
          res.end(JSON.stringify(rolesPayload()))
        } catch (err) {
          res.writeHead(400, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, error: String((err && err.message) || err).slice(0, 200) }))
        }
      },
    }))

    disposers.push(registerRoute({
      kind: 'exact',
      path: '/dsh-whale/role-delete.json',
      handler: async (req, res) => {
        try {
          const body = await readBodyMax(req, 8192)
          const parsed = JSON.parse(body)
          const id = String(parsed.id || '')
          if (isBuiltinRole(id)) {
            res.writeHead(400, JSON_HEADERS)
            res.end(JSON.stringify({ ok: false, error: 'cannot delete default role' }))
            return
          }
          const { index, role } = roleIndexFind(id)
          if (!role) {
            res.writeHead(404, JSON_HEADERS)
            res.end(JSON.stringify({ ok: false, error: 'role not found' }))
            return
          }
          // v0.25 评审 P1-3：删除顺序（防 Windows 文件占用时「删了又复活」）：
          //   ① 先把角色文件夹改名成扫描会忽略的 `.trash-*`（改名失败=被占用 → 500，不动索引/不删文件）；
          //   ② 再移除索引并写回（失败 → 把 trash 改回原名、500）；
          //   ③ 最后尽力清理 trash 目录（即使清理失败，`.trash-*` 不匹配 ROLE_FILE_SAFE_RE，扫描/GET 都不会再导入它）。
          const rd = roleDirPath(id)
          const rootDir = pickRoleDir()
          let trashPath = ''
          if (rd) {
            try {
              if (fs.existsSync(rd)) {
                trashPath = path.join(rootDir, '.trash-' + id + '-' + Date.now())
                fs.renameSync(rd, trashPath)
              }
            } catch (rerr) {
              res.writeHead(500, JSON_HEADERS)
              res.end(JSON.stringify({ ok: false, error: 'role delete failed' }))
              return
            }
          }
          index.roles = index.roles.filter((r) => r.id !== id)
          let previousRoleLines
          try {
            // 清理台词和保存索引共用原有的角色目录回滚路径。
            previousRoleLines = roleLinesStore.removeRole(id)
            writeRolesIndex(index)
          } catch (werr) {
            if (trashPath && rd) { try { fs.renameSync(trashPath, rd) } catch (errRollback) {} }
            let error = previousRoleLines === undefined ? 'role lines cleanup failed' : 'role index save failed'
            if (previousRoleLines) {
              try { roleLinesStore.write(previousRoleLines, { validateRoleIds: false, touch: false }) }
              catch (err) { error += ', role lines rollback failed' }
            }
            res.writeHead(500, JSON_HEADERS)
            res.end(JSON.stringify({ ok: false, error }))
            return
          }
          if (readActiveRole() === id) selectRole('default')
          if (trashPath) { try { fs.rmSync(trashPath, { recursive: true, force: true }) } catch (errTrash) {} }
          // 清理旧平铺残余（角色图 <id>.png|gif + 严格文件名的表情散文件）；保留 v0.24b 撞名安全：
          //   不删仍存在其它角色的旧图文件；非法 key 命名文件不属清理范围
          if (ROLE_FILE_SAFE_RE.test(id)) {
            try {
              const root = pickRoleDir()
              const escId = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
              const exprFileRe = new RegExp('^' + escId + '__expr_[a-z][A-Za-z0-9]{0,23}\\.png$')
              const protectedFiles = new Set()
              for (const other of index.roles) {
                if (!other || typeof other.id !== 'string' || !ROLE_FILE_SAFE_RE.test(other.id) || other.id === id) continue
                protectedFiles.add(other.id + '.png')
                protectedFiles.add(other.id + '.gif')
              }
              for (const f of fs.readdirSync(root)) {
                const isLegacyImage = f === id + '.png' || f === id + '.gif'
                const isLegacyExpr = exprFileRe.test(f) && !protectedFiles.has(f)
                if (!isLegacyImage && !isLegacyExpr) continue
                try { fs.unlinkSync(path.join(root, f)) } catch (err) {}
              }
            } catch (err) {}
          }
          res.writeHead(200, JSON_HEADERS)
          res.end(JSON.stringify(rolesPayload()))
        } catch (err) {
          res.writeHead(400, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, error: String((err && err.message) || err).slice(0, 200) }))
        }
      },
    }))

    disposers.push(registerRoute({
      kind: 'exact',
      path: '/dsh-whale/role-image.png',
      handler: (req, res) => {
        try {
          const id = roleIdFromUrl(req.url)
          // v0.25：优先 <id>/image.png|gif，回退旧平铺 <id>.png|gif；MIME 跟实际文件扩展名（gif→image/gif，其它 image/png）
          const img = roleImageResolve(id)
          if (!img) throw new Error('bad role id')
          const bytes = fs.readFileSync(img.path)
          res.writeHead(200, {
            'Content-Type': img.mime,
            'Cache-Control': 'no-store',
            'Content-Length': String(bytes.length),
          })
          res.end(bytes)
        } catch (err) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
          res.end('role image unavailable')
        }
      },
    }))

    // v0.23：角色×泡泡框组合 PATCH（名称/框/偏移/状态表情/独立音效/角色图替换）
    disposers.push(registerRoute({
      kind: 'exact',
      path: '/dsh-whale/role-combo.json',
      handler: async (req, res) => {
        if (req.method !== 'POST' && req.method !== 'PUT') {
          res.writeHead(405, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, error: 'method not allowed' }))
          return
        }
        try {
          // v0.25 评审 P1-4：与 roles.json 新建角色统一 —— image 解码后上限 20MB（base64 膨胀约 1.33 倍）+ 其它字段，30MB 足够
          const body = await readBodyMax(req, 30 * 1024 * 1024)
          const parsed = JSON.parse(body)
          const id = String(parsed && parsed.id || '')
          const patch = parsed && parsed.patch && typeof parsed.patch === 'object' && !Array.isArray(parsed.patch) ? parsed.patch : {}
          const { index, role } = roleIndexFind(id)
          if (!role) {
            res.writeHead(404, JSON_HEADERS)
            res.end(JSON.stringify({ ok: false, error: 'role not found' }))
            return
          }
          // 先校验 image（v0.25 支持 GIF/APNG 主图）：default 不允许替换；非 default 必须是 png/jpeg/webp/gif dataURL、魔数正确且解码 ≤ 20MB
          let imageBuf = null
          let imageMime = ''
          let imageOutFmt = 'png'
          if (patch.image !== undefined) {
            if (isBuiltinRole(id)) {
              res.writeHead(400, JSON_HEADERS)
              res.end(JSON.stringify({ ok: false, error: 'cannot replace default image' }))
              return
            }
            const image = String(patch.image || '')
            const m = /^data:image\/(png|jpeg|webp|gif);base64,([A-Za-z0-9+/=]+)$/.exec(image)
            if (!m) {
              res.writeHead(400, JSON_HEADERS)
              res.end(JSON.stringify({ ok: false, error: 'invalid image data' }))
              return
            }
            imageMime = m[1]
            imageBuf = Buffer.from(m[2], 'base64')
            if (imageBuf.length < 8 || imageBuf.length > 20 * 1024 * 1024) {
              res.writeHead(400, JSON_HEADERS)
              res.end(JSON.stringify({ ok: false, error: 'image too large' }))
              return
            }
            // v0.24c（评审 P2-9）：校验图片魔数（PNG/JPEG/GIF/WebP），拒绝伪装成图片的任意字节
            if (!roleImageMagicOk(imageBuf)) {
              res.writeHead(400, JSON_HEADERS)
              res.end(JSON.stringify({ ok: false, error: 'invalid image data' }))
              return
            }
            // v0.24b：写图路径必须过白名单 —— 索引里可能被手改成 ../ 等脏 id，绝不能让 id 拼进写路径
            if (!roleDirPath(id)) {
              res.writeHead(400, JSON_HEADERS)
              res.end(JSON.stringify({ ok: false, error: 'invalid role id' }))
              return
            }
            // v0.25：MIME 为 gif，或显式 patch.format='gif' 且魔数是 GIF → gif（写 image.gif）；
            //   显式 patch.format='apng' 且魔数是 PNG → apng（文件仍写 image.png，但 format 保持 'apng'，编辑 APNG 不降级）；
            //   其余（png/jpeg/webp，或 gif 格式却非 GIF 魔数）→ png（image.png）。
            const magicIsGif = imageBuf.length >= 6 && imageBuf[0] === 0x47 && imageBuf[1] === 0x49 && imageBuf[2] === 0x46 && imageBuf[3] === 0x38 && (imageBuf[4] === 0x37 || imageBuf[4] === 0x39) && imageBuf[5] === 0x61
            const magicIsPng = imageBuf.length >= 8 && imageBuf[0] === 0x89 && imageBuf[1] === 0x50 && imageBuf[2] === 0x4e && imageBuf[3] === 0x47 && imageBuf[4] === 0x0d && imageBuf[5] === 0x0a && imageBuf[6] === 0x1a && imageBuf[7] === 0x0a
            if (imageMime === 'gif' || (patch.format === 'gif' && magicIsGif)) imageOutFmt = 'gif'
            else if (patch.format === 'apng' && magicIsPng) imageOutFmt = 'apng'
            else imageOutFmt = 'png'
          }
          // name：trim 后截到 24 字符；空则不改
          if (typeof patch.name === 'string') {
            const nm = patch.name.trim().slice(0, 24)
            if (nm) role.name = nm
          }
          // frameId：只认 ≤ 64 字符的字符串（'' = 跟随保底）；超长/非字符串忽略
          if (typeof patch.frameId === 'string' && patch.frameId.length <= 64) role.frameId = patch.frameId
          // bx/by：null 删除字段（回默认）；有限数取整并 clamp [-4000, 4000]；其它值忽略
          for (const k of ['bx', 'by']) {
            if (!Object.prototype.hasOwnProperty.call(patch, k)) continue
            if (patch[k] === null) delete role[k]
            else if (typeof patch[k] === 'number' && isFinite(patch[k])) role[k] = Math.max(-4000, Math.min(4000, Math.round(patch[k])))
          }
          // v0.25：expressionLayer（表情粒子层级）仅接受 front/back/both；非法值忽略（保持原值）
          if (patch.expressionLayer === 'front' || patch.expressionLayer === 'back' || patch.expressionLayer === 'both') role.expressionLayer = patch.expressionLayer
          // v0.26：粒子密度（整数 1–5，默认 3）与粒子数量上限（整数 1–24，默认 10）；仅合法整数更新，非法/越界忽略（保持原值）
          if (typeof patch.particleDensity === 'number' && Number.isInteger(patch.particleDensity) && patch.particleDensity >= 1 && patch.particleDensity <= 5) role.particleDensity = patch.particleDensity
          if (typeof patch.expressionsOn === 'boolean') role.expressionsOn = patch.expressionsOn
          if (typeof patch.audioOn === 'boolean') role.audioOn = patch.audioOn
          if (Number.isFinite(patch.bubbleScale)) role.bubbleScale = normalizeBubbleScale(patch.bubbleScale)
          if (patch.qBounce && typeof patch.qBounce === 'object' && !Array.isArray(patch.qBounce)) {
            role.qBounce = normalizeQBounce({ ...role.qBounce, ...patch.qBounce })
          }
          if (patch.entry && typeof patch.entry === 'object' && !Array.isArray(patch.entry)) {
            const previous = normalizeRoleEntry(role.entry)
            const next = { ...previous, ...patch.entry }
            // 仅更新效果时，与编辑器保持一致。显式指定的音效优先。
            if (!('sound' in patch.entry) && previous.sound === pairedEntrySound(previous.effect)) {
              delete next.sound
            }
            role.entry = normalizeRoleEntry(next)
          }
          if (patch.collisionBox && typeof patch.collisionBox === 'object' && !Array.isArray(patch.collisionBox)) {
            role.collisionBox = normalizeCollisionBox({ ...role.collisionBox, ...patch.collisionBox })
          }
          if (typeof patch.particleCount === 'number' && Number.isInteger(patch.particleCount) && patch.particleCount >= 1 && patch.particleCount <= 24) role.particleCount = patch.particleCount
          // expressions：只接受 key 匹配 ROLE_EXPR_KEY_RE 的项，逐项合并进已有记录并保留 has；非法/不认识项忽略
          if (patch.expressions && typeof patch.expressions === 'object' && !Array.isArray(patch.expressions)) {
            if (!role.expressions || typeof role.expressions !== 'object' || Array.isArray(role.expressions)) role.expressions = {}
            for (const key of Object.keys(patch.expressions)) {
              if (!ROLE_EXPR_KEY_RE.test(key)) continue
              const v = patch.expressions[key]
              if (!v || typeof v !== 'object' || Array.isArray(v)) continue
              const prev = role.expressions[key] && typeof role.expressions[key] === 'object' && !Array.isArray(role.expressions[key]) ? role.expressions[key] : {}
              role.expressions[key] = {
                on: !!v.on,
                emojis: normalizeRoleEmojis(v.emojis),
                has: roleExprHas(id, key, prev),
                ...(prev.animated ? {animated:true} : {}),
              }
            }
          }
          // audio：null 清空；对象做白名单净化，整体为空 → null；其它值忽略
          if (patch.audio === null) delete role.audio
          else if (patch.audio && typeof patch.audio === 'object' && !Array.isArray(patch.audio)) {
            const nrm = normalizeRoleAudio(patch.audio)
            if (nrm) role.audio = nrm
            else delete role.audio
          }
          // image（v0.25）：先写新图成功，再删换格式后的旧图（文件夹内另一扩展名 + 旧平铺残余）；写失败 500 且不改索引/不删旧图
          if (imageBuf) {
            const newFmt = imageOutFmt
            // v0.24b：写前再次校验白名单路径（不通过不写、不落索引）
            const dstPath = roleFilePath(id, newFmt)
            if (!dstPath) {
              res.writeHead(400, JSON_HEADERS)
              res.end(JSON.stringify({ ok: false, error: 'invalid role id' }))
              return
            }
            // v0.24c（评审 P2-8 部分）：先写新图（同路径即覆盖），写成功后再删旧格式文件；
            //   写失败时返回 500 且不落索引/不删旧图，避免"旧图已删、新图没写成"导致角色图永久 404。
            try {
              fs.mkdirSync(roleDirPath(id), { recursive: true })
              fs.writeFileSync(dstPath, imageBuf)
            } catch (werr) {
              res.writeHead(500, JSON_HEADERS)
              res.end(JSON.stringify({ ok: false, error: 'image write failed' }))
              return
            }
            // 成功后清理另一扩展名的文件夹旧图（gif↔png 换格式）+ 旧平铺 <id>.png|gif 残余
            for (const ext of ['png', 'gif']) {
              if (ext === roleFileExt(newFmt)) continue
              const op = roleFilePath(id, ext)
              if (op) { try { fs.unlinkSync(op) } catch (err) {} }
            }
            for (const ext of ['png', 'gif']) {
              const lp = roleLegacyImagePath(id, ext)
              if (lp) { try { fs.unlinkSync(lp) } catch (err) {} }
            }
            role.format = newFmt
          }
          writeRolesIndex(index)
          res.writeHead(200, JSON_HEADERS)
          res.end(JSON.stringify(rolesPayload()))
        } catch (err) {
          res.writeHead(400, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, error: String((err && err.message) || err).slice(0, 200) }))
        }
      },
    }))

    // v0.23：状态表情上传/删除（单张文件 <id>__expr_<key>.png；统一写 PNG 容器字节）
    disposers.push(registerRoute({
      kind: 'exact',
      path: '/dsh-whale/role-expression.json',
      handler: async (req, res) => {
        if (req.method !== 'POST' && req.method !== 'PUT') {
          res.writeHead(405, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, error: 'method not allowed' }))
          return
        }
        try {
          // 表情图解码后上限 4MB（base64 膨胀约 1.33 倍）+ JSON 余量，12MB 足够
          const body = await readBodyMax(req, 12 * 1024 * 1024)
          const parsed = JSON.parse(body)
          const id = String(parsed && parsed.id || '')
          const key = String(parsed && parsed.key || '')
          const { index, role } = roleIndexFind(id)
          if (!role) {
            res.writeHead(404, JSON_HEADERS)
            res.end(JSON.stringify({ ok: false, error: 'role not found' }))
            return
          }
          if (!ROLE_EXPR_KEY_RE.test(key)) {
            res.writeHead(400, JSON_HEADERS)
            res.end(JSON.stringify({ ok: false, error: 'invalid expression key' }))
            return
          }
          const p = roleExprPath(id, key)
          if (!p) {
            res.writeHead(400, JSON_HEADERS)
            res.end(JSON.stringify({ ok: false, error: 'invalid expression key' }))
            return
          }
          if (!role.expressions || typeof role.expressions !== 'object' || Array.isArray(role.expressions)) role.expressions = {}
          if (parsed.remove === true) {
            // 删除：文件夹内 expr/<key>.png 与旧平铺 <id>__expr_<key>.png 都清（不存在也当成功）；只把已有记录的 has 置 false（不凭空新建 key）
            for (const q of [roleFolderExprPath(id, key), roleLegacyExprPath(id, key)]) {
              if (!q) continue
              try { if (fs.existsSync(q)) fs.unlinkSync(q) } catch (err) {}
            }
            const prev = role.expressions[key]
            if (prev && typeof prev === 'object') {
              role.expressions[key] = { on: !!prev.on, emojis: normalizeRoleEmojis(prev.emojis), has: false }
            }
            writeRolesIndex(index)
            res.writeHead(200, JSON_HEADERS)
            res.end(JSON.stringify(rolesPayload()))
            return
          }
          // 表情沿用原有路径，保留 GIF/APNG 原始字节，解码后 ≤ 4MB。
          const image = String(parsed.image || '')
          const m = /^data:image\/(png|jpeg|webp|gif|apng);base64,([A-Za-z0-9+/=]+)$/.exec(image)
          if (!m) {
            res.writeHead(400, JSON_HEADERS)
            res.end(JSON.stringify({ ok: false, error: 'invalid image data' }))
            return
          }
          const buf = Buffer.from(m[2], 'base64')
          if (buf.length < 8 || buf.length > 4 * 1024 * 1024) {
            res.writeHead(400, JSON_HEADERS)
            res.end(JSON.stringify({ ok: false, error: 'image too large' }))
            return
          }
          // v0.24c（评审 P2-9）：校验图片魔数（PNG/JPEG/WebP），拒绝伪装成图片的任意字节
          if (!roleImageMagicOk(buf)) {
            res.writeHead(400, JSON_HEADERS)
            res.end(JSON.stringify({ ok: false, error: 'invalid image data' }))
            return
          }
          // v0.24c（评审 P2-8 部分）：写图失败 → 500 且不把 has 置 true / 不写索引
          try {
            fs.mkdirSync(path.dirname(p), { recursive: true })
            fs.writeFileSync(p, buf)
          } catch (werr) {
            res.writeHead(500, JSON_HEADERS)
            res.end(JSON.stringify({ ok: false, error: 'image write failed' }))
            return
          }
          const prev = role.expressions[key] && typeof role.expressions[key] === 'object' && !Array.isArray(role.expressions[key]) ? role.expressions[key] : {}
          role.expressions[key] = { on: !!prev.on, emojis: normalizeRoleEmojis(prev.emojis), has: true }
          if (buf.toString('ascii',0,3) === 'GIF' || (buf[0] === 0x89 && buf.includes('acTL'))) {
            role.expressions[key].animated = true
          }
          writeRolesIndex(index)
          res.writeHead(200, JSON_HEADERS)
          res.end(JSON.stringify(rolesPayload()))
        } catch (err) {
          res.writeHead(400, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, error: String((err && err.message) || err).slice(0, 200) }))
        }
      },
    }))

    // v0.23：状态表情读取（no-store；id 只允许文件安全字符、key 还须匹配表情 key 正则，防路径穿越/命名越界）
    disposers.push(registerRoute({
      kind: 'exact',
      path: '/dsh-whale/role-expr.png',
      handler: (req, res) => {
        try {
          const id = queryParamOf(req.url, 'id')
          const key = queryParamOf(req.url, 'key')
          if (!ROLE_FILE_SAFE_RE.test(id) || !ROLE_EXPR_KEY_RE.test(key)) throw new Error('bad expression id')
          // v0.25：优先 <id>/expr/<key>.png，回退旧平铺 <id>__expr_<key>.png（未迁移/残余都能读）
          const p = roleExprResolve(id, key)
          if (!p) throw new Error('expression unavailable')
          const bytes = fs.readFileSync(p)
          res.writeHead(200, {
            'Content-Type': bytes.toString('ascii',0,3) === 'GIF' ? 'image/gif' : 'image/png',
            'Cache-Control': 'no-store',
            'Content-Length': String(bytes.length),
          })
          res.end(bytes)
        } catch (err) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' })
          res.end('expression unavailable')
        }
      },
    }))

    // v0.25：在系统文件管理器中打开角色存储文件夹（每角色一个文件夹，便于用户放入/导出角色）；POST 仅本机写请求（走统一安全入口）
    disposers.push(registerRoute({
      kind: 'exact',
      path: '/dsh-whale/roles-folder.json',
      handler: async (req, res) => {
        const send = (code, payload) => {
          try { res.writeHead(code, JSON_HEADERS); res.end(JSON.stringify(payload)) } catch (err) {}
        }
        let rolesDir = ROLE_DIR_CANDIDATES[0]
        try {
          const method = String((req && req.method) || '').toUpperCase()
          if (method !== 'POST') { send(405, { ok: false, error: 'method not allowed' }); return }
          rolesDir = pickRoleDir()
          try { fs.mkdirSync(rolesDir, { recursive: true }) } catch (err) {}
          if (String(process.env.DSHW_NO_OPEN || '') === '1') { send(200, { ok: true, path: rolesDir, opened: false }); return }
          const args = process.platform === 'win32' ? ['explorer.exe', [rolesDir]]
            : process.platform === 'darwin' ? ['open', [rolesDir]]
              : ['xdg-open', [rolesDir]]
          let lastErr = null
          await new Promise((resolve) => {
            try {
              // 不要隐藏子进程窗口（否则 explorer 打开的文件管理器窗口也会被隐藏）；detached + ignore + unref 不阻塞宿主
              const child = spawn(args[0], args[1], {
                detached: process.platform !== 'win32',
                stdio: 'ignore',
              })
              child.on('error', (err) => {
                // 只把「找不到/无权限」当失败；explorer.exe 打开目录时常见非零退出码
                if (err && (err.code === 'ENOENT' || err.code === 'EACCES')) lastErr = err
                resolve()
              })
              child.on('spawn', () => {
                child.unref()
                resolve()
              })
            } catch (err) { lastErr = err; resolve() }
          })
          if (lastErr) {
            send(500, { ok: false, error: String((lastErr && lastErr.message) || lastErr).slice(0, 200), path: rolesDir })
            return
          }
          send(200, { ok: true, path: rolesDir, opened: true })
        } catch (err) {
          send(500, { ok: false, error: String((err && err.message) || err).slice(0, 200), path: rolesDir })
        }
      },
    }))

    disposers.push(registerRoute({
      kind: 'exact',
      path: '/dsh-whale/audio.json',
      handler: async (req, res) => {
        if (req.method === 'POST' || req.method === 'PUT') {
          try {
            const body = await readBodyMax(req, 8 * 1024 * 1024)
            const parsed = JSON.parse(body)
            const action = parsed.action
            const index = readAudioIndex()
            if (action === 'upload-fragment') {
              const name = String(parsed.name || '').trim().slice(0, 40) || '未命名音频'
              const audio = String(parsed.audio || '')
              const m = /^data:audio\/wav;base64,([A-Za-z0-9+/=]+)$/.exec(audio)
              if (!m) {
                res.writeHead(400, JSON_HEADERS)
                res.end(JSON.stringify({ ok: false, error: 'invalid wav data' }))
                return
              }
              const buf = Buffer.from(m[1], 'base64')
              if (buf.length < 44 || buf.length > 8 * 1024 * 1024) {
                res.writeHead(400, JSON_HEADERS)
                res.end(JSON.stringify({ ok: false, error: 'audio too large' }))
                return
              }
              const id = 'audio_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8)
              fs.writeFileSync(path.join(pickAudioDir(), id + '.wav'), buf)
              index.fragments.push({ id, name, createdAt: Date.now() })
              writeAudioIndex(index)
              res.writeHead(200, JSON_HEADERS)
              res.end(JSON.stringify({ ok: true, id, fragments: audioFragmentsPayload() }))
              return
            }
            if (action === 'save-group') {
              const id = String(parsed.id || '')
              const name = String(parsed.name || '').trim().slice(0, 20) || '未命名音效组'
              const press = String(parsed.press ?? '')
              const release = String(parsed.release ?? '')
              // 校验引用片段存在（预设或自定义）；空字符串=该槽留空(该事件静音)，允许保存
              const frags = audioFragmentsPayload().map((f) => f.id)
              const validPress = press === '' ? '' : (frags.includes(press) ? press : PRESET_GROUPS.duck.press)
              const validRelease = release === '' ? '' : (frags.includes(release) ? release : PRESET_GROUPS.duck.release)
              if (id && index.groups.some((g) => g.id === id)) {
                const g = index.groups.find((x) => x.id === id)
                g.name = name
                g.press = validPress
                g.release = validRelease
              } else {
                const gid = 'group_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8)
                index.groups.push({ id: gid, name, press: validPress, release: validRelease, pinnedAt: null, createdAt: Date.now() })
              }
              writeAudioIndex(index)
              res.writeHead(200, JSON_HEADERS)
              res.end(JSON.stringify({ ok: true, groups: audioGroupsPayload() }))
              return
            }
            if (action === 'delete-group') {
              const id = String(parsed.id || '')
              if (PRESET_GROUPS[id]) {
                res.writeHead(400, JSON_HEADERS)
                res.end(JSON.stringify({ ok: false, error: 'cannot delete preset group' }))
                return
              }
              index.groups = index.groups.filter((g) => g.id !== id)
              writeAudioIndex(index)
              res.writeHead(200, JSON_HEADERS)
              res.end(JSON.stringify({ ok: true, groups: audioGroupsPayload() }))
              return
            }
            if (action === 'delete-fragment') {
              const id = String(parsed.id || '')
              if (PRESET_FRAGMENTS[id]) {
                res.writeHead(400, JSON_HEADERS)
                res.end(JSON.stringify({ ok: false, error: 'cannot delete preset fragment' }))
                return
              }
              index.fragments = index.fragments.filter((f) => f.id !== id)
              writeAudioIndex(index)
              const p = audioFragmentPath(id)
              if (p) { try { fs.unlinkSync(p) } catch (err) {} }
              res.writeHead(200, JSON_HEADERS)
              res.end(JSON.stringify({ ok: true, fragments: audioFragmentsPayload(), groups: audioGroupsPayload() }))
              return
            }
            if (action === 'pin-group') {
              const id = String(parsed.id || '')
              const g = index.groups.find((x) => x.id === id)
              if (!g) {
                res.writeHead(404, JSON_HEADERS)
                res.end(JSON.stringify({ ok: false, error: 'group not found' }))
                return
              }
              g.pinnedAt = parsed.pinned === true ? Date.now() : null
              writeAudioIndex(index)
              res.writeHead(200, JSON_HEADERS)
              res.end(JSON.stringify({ ok: true, groups: audioGroupsPayload() }))
              return
            }
            res.writeHead(400, JSON_HEADERS)
            res.end(JSON.stringify({ ok: false, error: 'unknown action' }))
          } catch (err) {
            res.writeHead(400, JSON_HEADERS)
            res.end(JSON.stringify({ ok: false, error: String((err && err.message) || err).slice(0, 200) }))
          }
          return
        }
        res.writeHead(200, JSON_HEADERS)
        res.end(JSON.stringify(audioPayload()))
      },
    }))

    // v860（issue #226）：路由**不再以 .wav 结尾** —— 带后缀的 URL 会被部分环境（下载器/扩展/反代）
    //   当成"下载文件"劫持，导致试听与任务结束音无声。Content-Type 由 fragmentMime() 决定，
    //   与 URL 后缀无关 ⇒ 改成无后缀路径，同时**保留旧路径作为兼容别名**（老客户端仍能用）。
    const audioFragmentHandler = (req, res) => {
        try {
          const id = audioIdFromUrl(req.url)
          const bytes = loadAudioFragmentBytes(id)
          if (!bytes) throw new Error('bad fragment id')
          // 预设/内置片段可能是 mp3 也可能是 wav —— Content-Type 必须与字节匹配，
          // 否则浏览器解码路径/加载行为异常（MIME 与字节不符会导致听感差异）
          const mime = fragmentMime(id)
          res.writeHead(200, {
            'Content-Type': mime,
            'Cache-Control': 'no-store',
            'Content-Length': String(bytes.length),
          })
          res.end(bytes)
        } catch (err) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
          res.end('audio fragment unavailable')
        }
      }
    disposers.push(registerRoute({ kind: 'exact', path: '/dsh-whale/audio-fragment', handler: audioFragmentHandler }))
    disposers.push(registerRoute({ kind: 'exact', path: '/dsh-whale/audio-fragment.wav', handler: audioFragmentHandler }))

    // 片段字节对应的 MIME：内置/预设片段按声明，自定义片段一律 wav
    function fragmentMime(fragId) {
      const f = PRESET_FRAGMENTS[fragId]
      return (f && f.mime) || 'audio/wav'
    }

    function loadSound(candidates) {
      for (const p of candidates) {
        try {
          const bytes = fs.readFileSync(p)
          if (bytes && bytes.length > 0) return bytes
        } catch (err) {}
      }
      return null
    }

    function serveSound(req, res, candidates) {
      const bytes = loadSound(candidates)
      if (!bytes) {
        // v752：404 也带 no-store。原来只有 200 分支有缓存头，失败的响应可能被浏览器/中间层
        // 缓存住，一旦缓存就会变成"永久没声音、刷新也没用"。
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' })
        res.end('sound unavailable')
        return
      }
      res.writeHead(200, {
        'Content-Type': 'audio/mpeg',
        'Cache-Control': 'no-store',
        'Content-Length': String(bytes.length),
      })
      res.end(bytes)
    }

    disposers.push(registerRoute({
      kind: 'exact',
      path: '/dsh-whale/sound/press.mp3',
      handler: (req, res) => {
        const set = SOUND_SETS[soundSetFromUrl(req.url)] || SOUND_SETS.duck
        // 自定义音效组：set 为组 id 时按组内 press 片段取音频
        const setName = soundSetFromUrl(req.url)
        if (setName && !SOUND_SETS[setName]) {
          const fragId = groupFragmentId(setName, 'press')
          if (fragId === '') { res.writeHead(204, { 'Cache-Control': 'no-store' }); res.end(); return } // 留空槽：该事件静音（v752：补 no-store，空响应不允许被缓存）
          const bytes = loadAudioFragmentBytes(fragId)
          if (bytes) {
            res.writeHead(200, {
              'Content-Type': fragmentMime(fragId),
              'Cache-Control': 'no-store',
              'Content-Length': String(bytes.length),
            })
            res.end(bytes)
            return
          }
        }
        serveSound(req, res, set.press)
      },
    }))

    disposers.push(registerRoute({
      kind: 'exact',
      path: '/dsh-whale/sound/release.mp3',
      handler: (req, res) => {
        const set = SOUND_SETS[soundSetFromUrl(req.url)] || SOUND_SETS.duck
        const setName = soundSetFromUrl(req.url)
        if (setName && !SOUND_SETS[setName]) {
          const fragId = groupFragmentId(setName, 'release')
          if (fragId === '') { res.writeHead(204, { 'Cache-Control': 'no-store' }); res.end(); return } // 留空槽：该事件静音（v752：补 no-store，空响应不允许被缓存）
          const bytes = loadAudioFragmentBytes(fragId)
          if (bytes) {
            res.writeHead(200, {
              'Content-Type': fragmentMime(fragId),
              'Cache-Control': 'no-store',
              'Content-Length': String(bytes.length),
            })
            res.end(bytes)
            return
          }
        }
        serveSound(req, res, set.release)
      },
    }))

    function pickBubbleImgDir() {
      for (const p of BUBBLE_IMG_DIR_CANDIDATES) {
        try {
          fs.mkdirSync(p, { recursive: true })
          fs.accessSync(p, fs.constants.W_OK)
          return p
        } catch (err) {}
      }
      return BUBBLE_IMG_DIR_CANDIDATES[0]
    }
    function defaultBubbleImgIndex() {
      return { version: 1, images: [] }
    }
    function readBubbleImgIndex() {
      try {
        const parsed = JSON.parse(fs.readFileSync(path.join(pickBubbleImgDir(), BUBBLE_IMG_INDEX_NAME), 'utf8'))
        if (parsed && Array.isArray(parsed.images)) return parsed
      } catch (err) {}
      return defaultBubbleImgIndex()
    }
    function writeBubbleImgIndex(index) {
      try {
        fs.writeFileSync(path.join(pickBubbleImgDir(), BUBBLE_IMG_INDEX_NAME), JSON.stringify(index, null, 2), 'utf8')
        return true
      } catch (err) {
        return false
      }
    }
    function bubbleImgPayload() {
      const index = readBubbleImgIndex()
      // 内置默认图常驻(先列出,不占 createdAt 排序;用户图库含同 id 时不重复)
      const seen = {}
      index.images.forEach((im) => { seen[im.id] = 1 })
      const builtins = DEFAULT_BUBBLE_IMGS.filter((d) => !seen[d.id]).map((d) => ({
        id: d.id,
        name: String(d.name || d.id),
        format: d.format === 'gif' ? 'gif' : 'png',
        url: '/dsh-whale/bubble-img.png?id=' + encodeURIComponent(d.id),
        createdAt: null,
        builtin: true,
      }))
      return {
        ok: true,
        images: builtins.concat(index.images.slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).map((im) => ({
          id: im.id,
          name: String(im.name || im.id),
          format: im.format === 'gif' ? 'gif' : 'png',
          url: '/dsh-whale/bubble-img.png?id=' + encodeURIComponent(im.id),
          createdAt: im.createdAt || null,
        }))),
      }
    }
    function bubbleImgIdFromUrl(url) {
      try {
        const q = String(url || '').split('?')[1] || ''
        const m = /(?:^|&)id=([^&]+)/.exec(q)
        return m ? decodeURIComponent(m[1]) : ''
      } catch (err) { return '' }
    }
    function loadBubbleConfig() {
      for (const p of BUBBLE_FILE_CANDIDATES) {
        try {
          const parsed = JSON.parse(fs.readFileSync(p, 'utf8'))
          // v2 契约：v1/v2/含 items 的对象一律归一化为 v2（未知字段/任意数量 choice/random entries/durationMs 深透传）
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && (parsed.v === 1 || parsed.v === 2 || parsed.items !== undefined)) {
            return normalizeBubbleConfig(parsed)
          }
        } catch (err) {}
      }
      return null
    }
    // ===== v815：自定义泡泡框 —— 宿主侧净化 =====
    // 用户可以在"泡泡框"里写 SVG 代码 ⇒ 这些片段最终会进 innerHTML ⇒ **必须白名单化**：
    //   · 只放行无脚本、无外链的几何标签；
    //   · 标签属性只放行几何/描边类；
    //   · 直接删掉 <script>/<foreignObject>/on* 事件/href(javascript:)/style 里的 url()、expression。
    // 探针 `_v815-frame-lib-check.mjs` 带一批负样本（见 §验证），改这里必须同步那些断言。
    const FRAME_SVG_TAGS = ['path', 'ellipse', 'circle', 'rect', 'polygon', 'polyline', 'g']
    // v828：补 `r`（`<circle>` 的半径）—— 标签在白名单里却漏了属性，用户写 `<circle r="30"/>` 会被剥成画不出来
    const FRAME_SVG_ATTRS = ['d', 'points', 'cx', 'cy', 'r', 'rx', 'ry', 'x', 'y', 'width', 'height', 'fill', 'stroke',
      'stroke-width', 'stroke-dasharray', 'stroke-linejoin', 'stroke-linecap', 'transform', 'opacity', 'fill-opacity', 'stroke-opacity']
    function frameColorOk(v, def) {
      const s = String(v == null ? '' : v).trim()
      if (/^#[0-9a-fA-F]{3}$/.test(s) || /^#[0-9a-fA-F]{6}$/.test(s)) return s
      if (/^rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(,\s*(0|1|0?\.\d+)\s*)?\)$/.test(s)) return s
      if (s === 'transparent' || s === 'none') return s
      return def
    }
    function frameNumIn(v, def, min, max) {
      const n = Number(v)
      let x = isFinite(n) ? n : def
      if (typeof min === 'number' && x < min) x = min
      if (typeof max === 'number' && x > max) x = max
      return Math.round(x * 1000) / 1000
    }
    function frameSvgSanitize(code) {
      let s = String(code == null ? '' : code).slice(0, 8000)
      if (!s) return ''
      // 整块危险元素直接删（含内容）
      s = s.replace(/<\s*(script|foreignObject|style|iframe|image|use|animate|set)\b[\s\S]*?<\s*\/\s*\1\s*>/gi, '')
      s = s.replace(/<\s*(script|foreignObject|style|iframe|image|use|animate|set)\b[^>]*\/?>/gi, '')
      // 只保留白名单标签；其它标签（含自闭合）整体删除
      s = s.replace(/<\s*\/?\s*([A-Za-z][\w:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)\/?>/g, (m0, tag, attrs) => {
        const t = String(tag)
        if (FRAME_SVG_TAGS.indexOf(t) < 0) return ''
        const closing = /^<\s*\//.test(m0)
        // v823（P2）：**保住自闭合的斜杠**。P0 首版一律重拼成 `<tag …>`，而内联 SVG 里 `<path>` 不是空元素
        //   ⇒ HTML 解析器会把后面的兄弟塞进它里面（`<path a/><path b/>` → path a > path b，子节点不渲染）
        //   ⇒ 用户写的多形状自定义 SVG 只有第一个能显示。P2 才引入"自定义 SVG 代码"，所以坑到这时才暴露。
        const selfClose = /\/\s*>$/.test(m0)
        let out = '<' + (closing ? '/' : '') + t
        if (!closing) {
          const re = /([A-Za-z][\w:-]*)\s*=\s*("([^"]*)"|'([^']*)')/g
          let m
          let kept = 0
          while ((m = re.exec(attrs))) {
            const name = String(m[1]).toLowerCase()
            const val = String(m[3] !== undefined ? m[3] : m[4])
            if (FRAME_SVG_ATTRS.indexOf(name) < 0) continue
            // 值里也不许出现 javascript:/url(/expression
            if (/javascript:|url\s*\(|expression\s*\(/i.test(val)) continue
            if (/[<>]/.test(val)) continue
            out += ' ' + name + '="' + val.replace(/"/g, '&quot;') + '"'
            kept++
          }
          void kept
        }
        return out + ((selfClose && !closing) ? '/>' : '>')
      })
      // v818（自检发现）：再**清掉标签之外的所有裸文本**。为什么必须做：`<script>alert(1)`（未闭合）这类输入，
      //   块删除与标签白名单都只处理"标签"，会留下裸文本 `alert(1)` —— 它在 SVG 里是惰性文本、不会执行，
      //   但把与形状无关的文字塞进 innerHTML 没有意义，也少留一条"文本被解释"的可能性。
      //   属性值里不可能含 < >（上面的属性白名单已拒），所以按 <…> 切分是安全的。
      s = s.replace(/[^<>]+(?=<|$)/g, '')
      return s
    }
    function frameSanitizeOne(raw, idx) {
      const s = raw && typeof raw === 'object' ? raw : {}
      let id = String(s.id == null ? '' : s.id).trim().slice(0, 64)
      if (!id) id = 'frame_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6)
      const slotsIn = s.slots && typeof s.slots === 'object' ? s.slots : {}
      function slot(kind) {
        const d = slotsIn[kind] && typeof slotsIn[kind] === 'object' ? slotsIn[kind] : {}
        const paint = d.paint && typeof d.paint === 'object' ? d.paint : {}
        const out = {
          dx: frameNumIn(d.dx, 0, -1026, 1026),
          dy: frameNumIn(d.dy, 0, -700, 700),
          scale: frameNumIn(d.scale, 1, 0.2, 4),
          kind: d.kind === 'image' ? 'image' : 'svg',
          svgPreset: ['classic', 'roundrect', 'zigzag', 'custom'].indexOf(String(d.svgPreset)) >= 0 ? String(d.svgPreset) : 'classic',
          svgCode: frameSvgSanitize(d.svgCode),
          imgId: String(d.imgId == null ? '' : d.imgId).slice(0, 64),
          imgScale: frameNumIn(d.imgScale, 1, 0.1, 6),
          imgOpacity: frameNumIn(d.imgOpacity, 1, 0, 1),
          paint: {
            bgOn: paint.bgOn === undefined ? true : paint.bgOn !== false,
            bg: frameColorOk(paint.bg, '#FFFFFF'),
            bgAlpha: frameNumIn(paint.bgAlpha, 1, 0, 1),
            lineOn: paint.lineOn === undefined ? true : paint.lineOn !== false,
            line: frameColorOk(paint.line, '#203170'),
            lineW: frameNumIn(paint.lineW, 18, 0, 120),
            lineAlpha: frameNumIn(paint.lineAlpha, 1, 0, 1),
            dashOn: paint.dashOn === true,
            dash: /^[0-9][0-9.,\s]*$/.test(String(paint.dash == null ? '' : paint.dash).trim()) ? String(paint.dash).trim().slice(0, 40) : '0',
            cap: ['butt', 'square', 'round'].indexOf(String(paint.cap)) >= 0 ? String(paint.cap) : 'round',
            join: ['miter', 'bevel', 'round'].indexOf(String(paint.join)) >= 0 ? String(paint.join) : 'round',
          },
        }
        if (kind === 'small1' || kind === 'small2') out.on = d.on === undefined ? true : d.on !== false
        return out
      }
      const safe = s.safe && typeof s.safe === 'object' ? s.safe : {}
      const w = frameNumIn(safe.w, 646, 40, 1026)
      const h = frameNumIn(safe.h, 400, 40, 700)
      return {
        id: id,
        name: String(s.name == null ? '' : s.name).trim().slice(0, 24) || ('泡泡框' + (idx + 1)),
        builtin: s.builtin === true,
        pinned: Math.round(frameNumIn(s.pinned, 0, 0, 9999)),
        createdAt: Math.round(frameNumIn(s.createdAt, Date.now(), 0, 1e15)),
        textColor: frameColorOk(s.textColor, ''),
        safe: { x: frameNumIn(safe.x, 190, 0, 1026 - w), y: frameNumIn(safe.y, 90, 0, 700 - h), w: w, h: h },
        slots: { big: slot('big'), small1: slot('small1'), small2: slot('small2') },
      }
    }
    // 整份框库净化：内置框强制只读（内容还原由前端做；宿主这里只保证"不许被改成非内置"）
    function framesSanitize(list, defId) {
      const arr = Array.isArray(list) ? list.slice(0, 50) : []
      const out = []
      for (let i = 0; i < arr.length; i++) {
        const f = frameSanitizeOne(arr[i], i)
        if (f.id === 'frame_classic') { f.builtin = true; f.name = '经典（内置）'; continue } // 内置框不进库（前端会补）
        out.push(f)
      }
      let def = String(defId == null ? '' : defId).slice(0, 64)
      if (!out.some((x) => x.id === def)) def = 'frame_classic'
      return { frames: out, defaultFrameId: def }
    }
    // items 里的"框引用 / 外观覆盖"：只保留已知形状的字段（逐字段白名单）
    function itemsSanitizeFrames(items) {
      const list = Array.isArray(items) ? items : []
      const cleanOne = (obj) => {
        if (!obj || typeof obj !== 'object') return obj
        const out = obj
        if (typeof out.frameId === 'string') out.frameId = out.frameId.slice(0, 64)
        else delete out.frameId
        const ov = out.frameOverride
        if (ov && typeof ov === 'object') {
          const keep = {}
          for (const slot of ['big', 'small1', 'small2']) {
            const raw = ov[slot]
            if (!raw || typeof raw !== 'object') continue
            const p = {}
            for (const k of ['bgOn', 'bg', 'bgAlpha', 'lineOn', 'line', 'lineW', 'lineAlpha', 'dashOn', 'dash', 'cap', 'join']) {
              if (Object.prototype.hasOwnProperty.call(raw, k)) p[k] = raw[k]
            }
            // 颜色/数值仍然过一遍校验，避免脏值写进配置
            const norm = frameSanitizeOne({ slots: { [slot]: { paint: p } } }, 0).slots[slot].paint
            const only = {}
            for (const k of Object.keys(p)) if (Object.prototype.hasOwnProperty.call(norm, k)) only[k] = norm[k]
            keep[slot] = only
          }
          if (Object.keys(keep).length) out.frameOverride = keep
          else delete out.frameOverride
        } else delete out.frameOverride
        return out
      }
      for (const it of list) {
        if (!it || typeof it !== 'object') continue
        cleanOne(it)
        if ((it.kind === 'choice' || it.kind === 'columns') && Array.isArray(it.options)) for (const o of it.options) { if (o) { cleanOne(o); if (o.item) cleanOne(o.item) } }
      }
      return list
    }
    function writeBubbleConfig(cfg) {
      stageConfig(BUBBLE_FILE_CANDIDATES[0], cfg, '泡泡配置').commit()
    }

    disposers.push(registerRoute({
      kind: 'exact',
      path: '/dsh-whale/bubble.json',
      handler: async (req, res) => {
        try {
          if (req.method === 'POST' || req.method === 'PUT') {
            const body = await readBodyMax(req, EDITOR_BYTES)
            const parsed = JSON.parse(body)
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
              res.writeHead(400, JSON_HEADERS)
              res.end(JSON.stringify({ ok: false, error: 'invalid bubble config' }))
              return
            }
            // 兼容两种 PUT 形状：扁平 config（内核）与 `{config:{...}}` 包装（设置面板）；
            // 其余未知顶层字段仍按原样参与合并。
            const wrapped = parsed.config && typeof parsed.config === 'object' && !Array.isArray(parsed.config)
              && parsed.items === undefined && parsed.lib === undefined
            const payload = wrapped ? parsed.config : parsed
            if (payload.items !== undefined && !Array.isArray(payload.items)) {
              res.writeHead(400, JSON_HEADERS)
              res.end(JSON.stringify({ ok: false, error: 'invalid bubble config' }))
              return
            }
            if (payload.lib !== undefined && !Array.isArray(payload.lib)) {
              res.writeHead(400, JSON_HEADERS)
              res.end(JSON.stringify({ ok: false, error: 'invalid bubble config' }))
              return
            }
            // v2：未知字段/任意数量 choice/random entries/durationMs 一律深透传；部分 PUT 缺省字段沿用现有配置；
            // v1 旧配置自动升级为 v2；不再做破坏性净化（frames 原样保存）。
            const cur = loadBubbleConfig() || {}
            const cfg = mergeBubbleConfig(cur, payload)
            writeBubbleConfig(cfg)
            res.writeHead(200, JSON_HEADERS)
            res.end(JSON.stringify({ ok: true, config: cfg }))
            return
          }
          const cfg = loadBubbleConfig()
          res.writeHead(200, JSON_HEADERS)
          res.end(JSON.stringify({ ok: true, config: cfg }))
        } catch (err) {
          res.writeHead(err.status || 400, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, error: String((err && err.message) || err).slice(0, 200) }))
        }
      },
    }))

    // ===== 用量统计（token 明细）：GET /dsh-whale/token-usage.json =====
    // 口径：last = 最近结算轮（内存 lastTurn，含 usage 明细）；today/all 按账本 events（tokens=total、amount=cost）。
    //   · today.date = 北京时间今日；today.channels='all'
    //   · total = input + cacheRead + cacheWrite + output（reasoning 已含在 output 内，不重复计）
    //   · 旧事件缺 usage 拆分（只有 tokens/cost）：拆分按 0、total 取 tokens，保证与旧账本一致
    function tokenStatsKey() {
      for (const p of USAGE_FILE_CANDIDATES) {
        try {
          const st = fs.statSync(p, { bigint: true, throwIfNoEntry: false })
          if (!st) continue
          return [p, st.ino, st.size, st.mtimeNs, st.ctimeNs, todayKey(), lastTurnSeq].join('|')
        } catch { return null }
      }
      return null
    }
    function tokenUsageJson() {
      const key = tokenStatsKey()
      const now = Date.now()
      if (key && tokenStatsCache && tokenStatsCache.key === key && tokenStatsCache.turn === lastTurn &&
          now < tokenStatsCache.until) return tokenStatsCache.json
      const json = JSON.stringify(tokenUsagePayload())
      // External imports or replacements can race the read. Recheck before retaining the result.
      tokenStatsCache = key && key === tokenStatsKey() ? { key, turn: lastTurn, until: now + 60000, json } : null
      return json
    }
    function tokenUsagePayload() {
      const led = readUsageLedger()
      const today = todayKey()
      let unavailable = false
      const stats = syncTotals(led, today, () => {
        try { return readUsageArchive().events || [] }
        catch { unavailable = true; return [] } // 仅读取时临时降级，不能落盘覆盖累计。
      })
      let last = null
      if (lastTurn && (lastTurn.ts || lastTurn.turn !== null)) {
        const u = lastTurn.usage || {}
        last = {
          seq: lastTurnSeq,
          durationMs: lastTurn.durationMs,
          ts: lastTurn.ts,
          model: lastTurn.model || '',
          input: Number(u.input) || 0,
          cacheRead: Number(u.cacheRead) || 0,
          cacheWrite: Number(u.cacheWrite) || 0,
          output: Number(u.output) || 0,
          reasoning: Number(u.reasoning) || 0,
          total: Number.isFinite(Number(u.total)) ? Number(u.total) : (Number(lastTurn.tokens) || 0),
          amount: Number(lastTurn.amount) || 0,
          currency: lastTurn.currency || 'CNY',
        }
      }
      return {
        ok: true,
        last,
        lastTurn: last,
        today: {date:today, channels:'all', ...stats.daily[today]},
        all: stats.all,
        byModel: stats.all.byModel,
        migration: {...stats.migration, archiveUnavailable:unavailable},
        note: '今日按北京时间统计。累计包含可恢复的归档，未分类为缺少拆分的历史用量。推理已计入输出，金额为账本事件估算（含搜索与抓取）。' +
          (unavailable ? '旧归档暂不可读，仅显示主账本。' : '') +
          (stats.migration.possibleTruncation ? '旧归档已达上限，累计可能不完整。' : ''),
      }
    }
    disposers.push(registerRoute({
      kind: 'exact',
      path: '/dsh-whale/token-usage.json',
      handler: (req, res) => {
        try {
          res.writeHead(200, JSON_HEADERS)
          res.end(tokenUsageJson())
        } catch (err) {
          res.writeHead(200, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, error: String((err && err.message) || err).slice(0, 200) }))
        }
      },
    }))

    // ===== 迁移：GET 状态 / POST {action:'rollback'|'migrate'|'backup', backup?} =====
    disposers.push(registerRoute({
      kind: 'exact',
      path: '/dsh-whale/migration.json',
      handler: async (req, res) => {
        try {
          if (req.method === 'POST' || req.method === 'PUT') {
            const body = await readBodyMax(req, 8192)
            const parsed = JSON.parse(body || '{}')
            const action = String((parsed && parsed.action) || '')
            if (action === 'rollback') {
              const r = rollbackMigration(DSH_HOME, parsed && parsed.backup)
              migration = readMigrationStatus(DSH_HOME)
              tokenStatsCache = null
              const ok = !!(r && r.ok !== false && !r.error)
              res.writeHead(ok ? 200 : 400, JSON_HEADERS)
              res.end(JSON.stringify(Object.assign({}, r || {}, { ok, migration: readMigrationStatus(DSH_HOME) })))
              return
            }
            if (action === 'migrate' || action === 'backup') {
              const r = migration = ensureMigrated(DSH_HOME)
              tokenStatsCache = null
              initializeLedgerTotals()
              const ok = !(r && r.status === 'failed')
              res.writeHead(ok ? 200 : 500, JSON_HEADERS)
              res.end(JSON.stringify({ ok, migration: r }))
              return
            }
            res.writeHead(400, JSON_HEADERS)
            res.end(JSON.stringify({ ok: false, error: 'unknown action' }))
            return
          }
          res.writeHead(200, JSON_HEADERS)
          res.end(JSON.stringify({ ok: true, migration: readMigrationStatus(DSH_HOME) }))
        } catch (err) {
          res.writeHead(400, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, error: String((err && err.message) || err).slice(0, 200) }))
        }
      },
    }))

    // ===== 静态资产：/dsh-whale/asset/*（客户端 JS / CSS / 图片 / 音频 / mods/*.js）=====
    // 只从 PACKAGE_ROOT/assets 读取；严格防路径穿越（.. / 反斜杠 / 编码 / 绝对路径 / 符号链接逃逸）。
    const ASSET_ROOT = path.join(PACKAGE_ROOT, 'assets')
    const ASSET_MIME = {
      '.js': 'application/javascript; charset=utf-8', '.mjs': 'application/javascript; charset=utf-8',
      '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
      '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
      '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
      '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.woff2': 'font/woff2', '.woff': 'font/woff',
    }
    const ASSET_EXT_ALLOW = new Set(Object.keys(ASSET_MIME))
    function assetHandler(req, res) {
      const plain = (code, text) => { res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end(text) }
      try {
        const rawUrl = String(req.url || '/')
        const qIdx = rawUrl.indexOf('?')
        const pathname = qIdx >= 0 ? rawUrl.slice(0, qIdx) : rawUrl
        const prefix = '/dsh-whale/asset/'
        if (pathname.indexOf(prefix) !== 0) return plain(404, 'not found')
        let rel = pathname.slice(prefix.length)
        try { rel = decodeURIComponent(rel) } catch (err) { return plain(400, 'bad path') }
        // 防穿越：拒绝 NUL / 反斜杠 / 绝对路径 / 任何 .. 或 . 段 / 编码后的 ..
        if (!rel || rel.indexOf('\0') !== -1 || rel.indexOf('\\') !== -1 || rel.startsWith('/') ||
            /^[A-Za-z]:/.test(rel) || rel.split('/').some((seg) => seg === '..' || seg === '.' || !seg) || rel.indexOf('..') !== -1) {
          return plain(400, 'bad path')
        }
        const ext = path.extname(rel).toLowerCase()
        if (!ASSET_EXT_ALLOW.has(ext)) return plain(404, 'not found')
        const rootReal = (() => { try { return fs.realpathSync(ASSET_ROOT) } catch (err) { return path.resolve(ASSET_ROOT) } })()
        const target = path.resolve(rootReal, rel)
        if (target !== rootReal && target.indexOf(rootReal + path.sep) !== 0) return plain(403, 'forbidden')
        let st
        try { st = fs.statSync(target) } catch (err) { return plain(404, 'not found') }
        if (!st.isFile()) return plain(404, 'not found')
        // 符号链接逃逸再校验一次真实路径
        try {
          const real = fs.realpathSync(target)
          if (real !== rootReal && real.indexOf(rootReal + path.sep) !== 0) return plain(403, 'forbidden')
        } catch (err) { return plain(404, 'not found') }
        const bytes = fs.readFileSync(target)
        res.writeHead(200, {
          'Content-Type': ASSET_MIME[ext] || 'application/octet-stream',
          'Cache-Control': 'no-cache',
          'Content-Length': String(bytes.length),
        })
        res.end(bytes)
      } catch (err) {
        plain(404, 'not found')
      }
    }
    // DSH webserver 的前缀路由语义：prefix 本身必须不带尾斜杠，匹配 p 与 p/<anything>。
    disposers.push(registerRoute({ kind: 'prefix', path: '/dsh-whale/asset', handler: assetHandler }))

    disposers.push(registerRoute({
      kind: 'exact',
      path: '/dsh-whale/bubble-imgs.json',
      handler: (req, res) => {
        res.writeHead(200, JSON_HEADERS)
        res.end(JSON.stringify(bubbleImgPayload()))
      },
    }))

    disposers.push(registerRoute({
      kind: 'exact',
      path: '/dsh-whale/bubble-img-upload.json',
      handler: async (req, res) => {
        try {
          const body = await readBodyMax(req, 10 * 1024 * 1024)
          const parsed = JSON.parse(body)
          const action = parsed && parsed.action
          const index = readBubbleImgIndex()
          if (action === 'upload') {
            const name = String(parsed.name || '').trim().slice(0, 40) || ''
            const data = String(parsed.data || '')
            const m = /^data:image\/(png|gif);base64,([A-Za-z0-9+/=]+)$/.exec(data)
            if (!m) {
              res.writeHead(400, JSON_HEADERS)
              res.end(JSON.stringify({ ok: false, error: 'invalid image data' }))
              return
            }
            const format = m[1] === 'gif' ? 'gif' : 'png'
            const buf = Buffer.from(m[2], 'base64')
            if (buf.length < 64 || buf.length > 8 * 1024 * 1024) {
              res.writeHead(400, JSON_HEADERS)
              res.end(JSON.stringify({ ok: false, error: 'image too large' }))
              return
            }
            const id = 'bimg_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8)
            fs.writeFileSync(path.join(pickBubbleImgDir(), id + '.' + format), buf)
            index.images.push({ id, name, format, createdAt: Date.now() })
            writeBubbleImgIndex(index)
            res.writeHead(200, JSON_HEADERS)
            res.end(JSON.stringify({...bubbleImgPayload(),uploadedId:id}))
            return
          }
          if (action === 'delete') {
            const id = String(parsed.id || '')
            const img = index.images.find((x) => x.id === id)
            if (!img) {
              res.writeHead(404, JSON_HEADERS)
              res.end(JSON.stringify({ ok: false, error: 'image not found' }))
              return
            }
            index.images = index.images.filter((x) => x.id !== id)
            writeBubbleImgIndex(index)
            const ext = img.format === 'gif' ? 'gif' : 'png'
            try { fs.unlinkSync(path.join(pickBubbleImgDir(), id + '.' + ext)) } catch (err) {}
            res.writeHead(200, JSON_HEADERS)
            res.end(JSON.stringify(bubbleImgPayload()))
            return
          }
          res.writeHead(400, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, error: 'unknown action' }))
        } catch (err) {
          res.writeHead(400, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, error: String((err && err.message) || err).slice(0, 200) }))
        }
      },
    }))

    disposers.push(registerRoute({
      kind: 'exact',
      path: '/dsh-whale/bubble-img.png',
      handler: (req, res) => {
        try {
          const id = bubbleImgIdFromUrl(req.url)
          // 1) 用户图库优先
          const index = readBubbleImgIndex()
          const img = index.images.find((x) => x.id === id)
          if (img) {
            const ext = img.format === 'gif' ? 'gif' : 'png'
            const bytes = fs.readFileSync(path.join(pickBubbleImgDir(), id + '.' + ext))
            res.writeHead(200, {
              'Content-Type': img.format === 'gif' ? 'image/gif' : 'image/png',
              'Cache-Control': 'no-store',
              'Content-Length': String(bytes.length),
            })
            res.end(bytes)
            return
          }
          // 2) 内置默认图回退(全新安装无用户图库时,泡泡序列引用的语义 id 也能出图)
          const def = DEFAULT_BUBBLE_IMGS.find((x) => x.id === id)
          if (def) {
            const bytes = loadBuiltinBubbleImgBytes(def)
            if (bytes) {
              res.writeHead(200, {
                'Content-Type': def.format === 'gif' ? 'image/gif' : 'image/png',
                'Cache-Control': 'no-store',
                'Content-Length': String(bytes.length),
              })
              res.end(bytes)
              return
            }
          }
          throw new Error('bad image id')
        } catch (err) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
          res.end('bubble image unavailable')
        }
      },
    }))

    // ===== MOD 清单（GET）：扫描 assets/mods/<id>/mod.json（一个 MOD 一个文件夹）=====
    disposers.push(registerRoute({
      kind: 'exact',
      path: '/dsh-whale/mods.json',
      handler: async (req, res) => {
        const send = (code, payload) => {
          try { res.writeHead(code, JSON_HEADERS); res.end(JSON.stringify(payload)) } catch (err) {}
        }
        try {
          const method = String((req && req.method) || '').toUpperCase()
          if (method !== 'GET') { send(405, { ok: false, error: 'method not allowed' }); return }
          const mods = installedMods()
          send(200, { ok: true, mods })
        } catch (err) {
          send(500, { ok: false, error: String((err && err.message) || err).slice(0, 200) })
        }
      },
    }))

    // ===== 打开 MOD 文件夹（POST 仅本机写请求）：在系统文件管理器中定位 assets/mods =====
    disposers.push(registerRoute({
      kind: 'exact',
      path: '/dsh-whale/mods-folder.json',
      handler: async (req, res) => {
        const send = (code, payload) => {
          try { res.writeHead(code, JSON_HEADERS); res.end(JSON.stringify(payload)) } catch (err) {}
        }
        try {
          const method = String((req && req.method) || '').toUpperCase()
          if (method !== 'POST') { send(405, { ok: false, error: 'method not allowed' }); return }
          const modsDir = path.join(PACKAGE_ROOT, 'assets', 'mods')
          try { fs.mkdirSync(modsDir, { recursive: true }) } catch (err) {}
          if (String(process.env.DSHW_NO_OPEN || '') === '1') { send(200, { ok: true, path: modsDir, opened: false }); return }
          const args = process.platform === 'win32' ? ['explorer.exe', [modsDir]]
            : process.platform === 'darwin' ? ['open', [modsDir]]
              : ['xdg-open', [modsDir]]
          let lastErr = null
          await new Promise((resolve) => {
            try {
              // 不要隐藏子进程窗口：那会把 explorer 打开的文件管理器窗口一并隐藏，导致用户看不到窗口。
              // detached + ignore + unref：不阻塞宿主、不继承宿主 stdio。
              const child = spawn(args[0], args[1], {
                detached: process.platform !== 'win32',
                stdio: 'ignore',
              })
              child.on('error', (err) => {
                // 只把「找不到/无权限」当失败；explorer.exe 打开目录时常见非零退出码
                if (err && (err.code === 'ENOENT' || err.code === 'EACCES')) lastErr = err
                resolve()
              })
              child.on('spawn', () => {
                child.unref()
                resolve()
              })
            } catch (err) { lastErr = err; resolve() }
          })
          if (lastErr) {
            send(500, { ok: false, error: String((lastErr && lastErr.message) || lastErr).slice(0, 200), path: modsDir })
            return
          }
          send(200, { ok: true, path: modsDir, opened: true })
        } catch (err) {
          send(400, { ok: false, error: String((err && err.message) || err).slice(0, 200) })
        }
      },
    }))

          disposers.push(registerRoute({
      kind: 'exact',
      path: '/dsh-whale/widget.js',
      handler: (req, res) => {
        res.writeHead(200, {
          'Content-Type': 'application/javascript; charset=utf-8',
          'Cache-Control': 'no-store',
        })
        res.end(loadWidgetJs())
      },
    }))

    try { clock.configure(readUsageLedger().settings) } catch { clock.configure({networkClock:false}) }
    // 先迁移再重放未提交的批次，避免将待写记录混入旧档去重。
    function initializeLedgerTotals() {
      if (migrationPending()) return
      try {
        if (!fs.existsSync(USAGE_FILE_CANDIDATES[0]) && !fs.existsSync(usageArchivePath())) return
        withLedgerLock(() => {
          const led = readUsageLedger()
          if (led.lifetime || (!led.events?.length && !fs.existsSync(usageArchivePath()))) return
          migrateTotals(led, todayKey())
          if (!writeUsageLedger(led)) throw new Error('统计初始化保存失败')
        })
      } catch (err) { console.warn('[whale-ledger] 累计统计迁移未完成，保留原文件', err.message) }
    }
    initializeLedgerTotals()
    journal.flush()
    }
    }) // ← 结束 root.inject(['webServer','credentials','connection'], cb)
  },
}
