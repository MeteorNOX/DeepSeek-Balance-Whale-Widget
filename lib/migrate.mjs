// lib/migrate.mjs —— 数据迁移 v3：统一数据目录 $DSH_HOME/whale-widget/ + 旧布局（含素材整树）静默迁移 + 幂等 + 回滚 + CLI。
// 契约：
//   · 目标：$DSH_HOME/whale-widget/{size,usage,usage-archive,turn,bubble,role-lines,api}.json + roles/ + audio/ + bubble-imgs/
//     + backup/ + migration.json + usage.json.lock；
//   · 旧根布局（.dshw-*.json 7 文件、whale-roles/、whale-audio/、whale-bubble-imgs/、旧备份残留、whale-roles-backup-*）
//     首次迁移：先把旧相对结构整树备份到 whale-widget/backup/<YYYYMMDD-HHmmss>/ + manifest.json，再做 schema 升级
//     （size/bubble/api/usage；未知字段与旧键保留），最后搬入统一目录。优先 rename，跨卷退 copy+unlink；
//   · 任一升级文件解析失败：status failed + error，备份保留，旧文件一个字节不改，不向宿主抛错；
//   · .dshw-codex.json 永不读写/删除/移动，也不纳入备份与 files 清单；
//   · 目标已存在时保守处理：源保留不覆盖，记入 layout.skipped；目录逐项合并，幂等/可重入；
//   · rollback：把备份的旧相对结构复制回 $DSH_HOME 根（恢复旧布局），清掉统一目录里已迁数据（保留 backup/ 与 migration.json）；
//     之后 ensureMigrated 可重新迁移。兼容 v2 旧备份（内容即旧相对结构，manifest 可选）。
import fs from 'node:fs'
import { randomUUID, createHash } from 'node:crypto'
import { withUsageLock } from './ledger-store.mjs'
import { initializeTotals } from './token-totals.mjs'
import { isDeepStrictEqual } from 'node:util'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  normalizeSizeConfig, normalizeBubbleConfig, normalizeApiRegistry,
  mergeUsageSettings, USAGE_SETTINGS_DEFAULTS,
  deriveLegacyRequest, deriveLegacyResponse,
} from './config.mjs'

export const MIGRATION_VERSION = 3
export const MIGRATION_DIR_REL = 'whale-widget'
export const MIGRATION_FILE_REL = 'whale-widget/migration.json'
export const BACKUP_DIR_REL = 'whale-widget/backup'

// 旧根布局条目（相对 $DSH_HOME）。⚠️ 永远不包含 .dshw-codex.json 与 whale-widget/ 本身。
// 旧备份残留（.dshw-*.bak* / .corrupt-* / .before-* / .tmp-*）与 whale-roles-backup-* 为动态发现，不在此固定清单里。
export const MIGRATION_FILES = [
  '.dshw-size.json',
  '.dshw-usage.json',
  '.dshw-usage-archive.json',
  '.dshw-turn.json',
  '.dshw-bubble.json',
  '.dshw-role-lines.json',
  '.dshw-api.json',
  'whale-roles',
  'whale-audio',
  'whale-bubble-imgs',
]

// 旧文件 → 统一目录内的新文件名
const FILE_MAP = {
  '.dshw-size.json': 'size.json',
  '.dshw-usage.json': 'usage.json',
  '.dshw-usage-archive.json': 'usage-archive.json',
  '.dshw-turn.json': 'turn.json',
  '.dshw-bubble.json': 'bubble.json',
  '.dshw-role-lines.json': 'role-lines.json',
  '.dshw-api.json': 'api.json',
}
// 旧目录 → 统一目录内的新目录名
const DIR_MAP = {
  'whale-roles': 'roles',
  'whale-audio': 'audio',
  'whale-bubble-imgs': 'bubble-imgs',
}
const LEGACY_LOCK_REL = '.dshw-usage.json.lock'
const UNIFIED_LOCK_REL = 'usage.json.lock'
const CODEX_NAME = '.dshw-codex.json'
const UPGRADE_FILES = new Set(['.dshw-size.json', '.dshw-usage.json', '.dshw-bubble.json', '.dshw-api.json'])
const BACKUP_STAMP_RE = /^\d{8}-\d{6}(?:-.+)?$/
// 旧备份/临时残留：.dshw-*.bak* / .dshw-*.corrupt-* / .dshw-*.before-* / .dshw-*.tmp-*
const LEGACY_RESIDUE_RE = /^\.dshw-.*(?:\.bak|\.corrupt-|\.before-|\.tmp-)/i
const WHALE_ROLES_BACKUP_RE = /^whale-roles-backup-/
// 旧 Web 目录只处理账本与用量归档。
const WEB_USAGE = {
  'profiles/web/.dshw-usage.json': 'usage.json',
  'profiles/web/.dshw-usage-archive.json': 'usage-archive.json',
}
function sameLedger(old, now) {
  return Array.isArray(old?.events) && old.events.length > 0 &&
    old.events.every((row,i) => isDeepStrictEqual(row,now?.events?.[i]))
}
function webUsageEntries(home, previous) {
  const web = Object.keys(WEB_USAGE).filter(rel => fs.existsSync(path.join(home, rel)))
  if (!web.length) return []
  const main = path.join(dataBase(home), 'usage.json')
  const archive = path.join(dataBase(home), 'usage-archive.json')
  // 不混合不同来源。迁移失败期间可能已从 web 主账本续写到统一目录。
  if (Object.keys(WEB_USAGE).some(rel => fs.existsSync(path.join(home, path.basename(rel))))) return []
  if (fs.existsSync(archive)) return []
  if (fs.existsSync(main)) {
    if (previous.status === 'failed' && previous.layout.moved.includes('profiles/web/.dshw-usage.json')) return web.map(rel => ({rel, kind:'file'}))
    if (web.length !== 2) return []
    const old = JSON.parse(fs.readFileSync(path.join(home, web[0]), 'utf8'))
    const now = JSON.parse(fs.readFileSync(main, 'utf8'))
    // 旧测试版可能已创建主账本，却跳过了 web 归档。仅在能确认明细同源时补迁。
    if (!sameLedger(old, now)) return []
  }
  return web.map(rel => ({rel, kind:'file'}))
}

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)))

function homeOf(dshHome) {
  const h = String(dshHome || process.env.DSH_HOME || path.join(os.homedir(), '.dsh'))
  return path.resolve(h)
}
function statePath(home) { return path.join(home, ...MIGRATION_FILE_REL.split('/')) }
function backupBase(home) { return path.join(home, ...BACKUP_DIR_REL.split('/')) }
function dataBase(home) { return path.join(home, MIGRATION_DIR_REL) }

function defaultStatus() {
  return { version: 0, status: 'none', at: null, backupDir: '', files: [], layout: { moved: [], skipped: [] }, error: '' }
}

function normLayout(raw) {
  const src = isObj(raw) ? raw : {}
  return {
    moved: Array.isArray(src.moved) ? src.moved.map((x) => String(x)) : [],
    skipped: Array.isArray(src.skipped) ? src.skipped.map((x) => String(x)) : [],
  }
}

// 兼容 v2 状态字段（无 layout）与 v3（带 layout）
function normalizeStatus(raw, home) {
  const src = isObj(raw) ? raw : {}
  return {
    version: Number.isFinite(Number(src.version)) ? Number(src.version) : 0,
    status: String(src.status || 'none'),
    at: src.at || null,
    backupDir: String(src.backupDir || ''),
    files: Array.isArray(src.files) ? src.files.map((x) => String(x)) : [],
    layout: normLayout(src.layout),
    error: String(src.error || ''),
  }
}

export function readMigrationStatus(dshHome) {
  const home = homeOf(dshHome)
  try {
    const parsed = JSON.parse(fs.readFileSync(statePath(home), 'utf8'))
    return normalizeStatus(parsed, home)
  } catch (err) {
    return defaultStatus()
  }
}

function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = file + '.tmp-' + process.pid + '-' + Math.random().toString(36).slice(2, 8)
  fs.writeFileSync(tmp, text, 'utf8')
  try {
    fs.renameSync(tmp, file)
  } catch (err) {
    try { fs.unlinkSync(tmp) } catch (e2) {}
    throw err
  }
}

function writeState(home, state) {
  const out = {
    version: MIGRATION_VERSION,
    status: String(state.status || 'none'),
    at: state.at || new Date().toISOString(),
    backupDir: String(state.backupDir || ''),
    files: Array.isArray(state.files) ? state.files : [],
    layout: normLayout(state.layout),
    error: String(state.error || ''),
  }
  writeAtomic(statePath(home), JSON.stringify(out, null, 2) + '\n')
  return out
}

function pad2(n) { return String(n).padStart(2, '0') }
function stampOf(d) {
  return '' + d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) + '-' + pad2(d.getHours()) + pad2(d.getMinutes()) + pad2(d.getSeconds())
}

// 只把时间戳命名的目录当迁移备份（backup/ 下还有 legacy-files、whale-roles-backup-* 等非备份目录）
function listBackupNames(home) {
  try {
    return fs.readdirSync(backupBase(home), { withFileTypes: true })
      .filter((d) => d.isDirectory() && BACKUP_STAMP_RE.test(d.name))
      .map((d) => d.name)
      .sort()
  } catch (err) { return [] }
}

function nextBackupName(home) {
  const base = new Date()
  for (let i = 0; i < 120; i++) {
    const name = stampOf(new Date(base.getTime() + i * 1000))
    if (!fs.existsSync(path.join(backupBase(home), name))) return name
  }
  return stampOf(base) + '-' + Math.random().toString(36).slice(2, 6)
}

/* ------------------------------ schema 升级（沿用 v2 规则） ------------------------------ */

function upgradeSize(parsed) { return normalizeSizeConfig(parsed) }
function upgradeBubble(parsed) { return normalizeBubbleConfig(parsed) }
// 部分早期测试版在旧归档到位前已写入累计。只对同源、明细仍完整的账本重建一次。
function prepareLateArchive(dataDir, backupDir, old) {
  const file = path.join(dataDir,'usage.json')
  if (!old || !fs.existsSync(file) || fs.existsSync(path.join(dataDir,'usage-archive.json'))) return
  const now = JSON.parse(fs.readFileSync(file,'utf8'))
  const stats = now.lifetime
  if (stats?.version !== 1 || stats.migration?.archived !== 0 || !sameLedger(old,now)) return
  const all = initializeTotals({events:now.events},[],now.date).all
  if (!isDeepStrictEqual(JSON.parse(JSON.stringify(all)),stats.all)) return
  fs.copyFileSync(file,path.join(backupDir,'before-archive-usage.json'),fs.constants.COPYFILE_EXCL)
  delete now.lifetime
  writeAtomic(file,JSON.stringify(now,null,2)+'\n')
}

function upgradeUsage(parsed) {
  const src = isObj(parsed) ? clone(parsed) : {}
  src.settings = mergeUsageSettings(USAGE_SETTINGS_DEFAULTS, isObj(src.settings) ? src.settings : {})
  return src
}
function upgradeApi(parsed) {
  const src = isObj(parsed) ? clone(parsed) : {}
  if (Array.isArray(src.models)) {
    src.models = src.models.map((raw) => {
      if (!isObj(raw)) return raw
      const m = clone(raw)
      // 旧模型补 request/response 默认（由旧 balance 配置推导；旧字段与未知字段全部保留）。
      // 注意：推导出的 request 带 derivedFromLegacy 标记且不写 sendCredentials，运行时仍走旧目的地白名单。
      if (!isObj(m.request)) m.request = deriveLegacyRequest(m)
      if (!isObj(m.response)) m.response = deriveLegacyResponse(m)
      return m
    })
  } else if (src.models === undefined) {
    src.models = []
  }
  return src
}

function upgradeByRel(rel, parsed) {
  switch (rel) {
    case '.dshw-size.json': return upgradeSize(parsed)
    case '.dshw-bubble.json': return upgradeBubble(parsed)
    case '.dshw-usage.json': return upgradeUsage(parsed)
    case '.dshw-api.json': return upgradeApi(parsed)
    default: return parsed
  }
}

/* ------------------------------ 检测 / 备份 / 搬运 helpers ------------------------------ */

function detectLegacyEntries(home) {
  const out = []
  const seen = new Set()
  const push = (rel, kind) => {
    if (seen.has(rel) || rel === CODEX_NAME || rel === MIGRATION_DIR_REL) return
    seen.add(rel)
    out.push({ rel, kind })
  }
  for (const rel of Object.keys(FILE_MAP)) {
    try { if (fs.statSync(path.join(home, rel)).isFile()) push(rel, 'file') } catch (err) {}
  }
  for (const rel of Object.keys(DIR_MAP)) {
    try { if (fs.statSync(path.join(home, rel)).isDirectory()) push(rel, 'dir') } catch (err) {}
  }
  try { if (fs.statSync(path.join(home, LEGACY_LOCK_REL)).isFile()) push(LEGACY_LOCK_REL, 'file') } catch (err) {}
  let ents = []
  try { ents = fs.readdirSync(home, { withFileTypes: true }) } catch (err) { return out }
  for (const ent of ents) {
    const n = ent.name
    if (n === CODEX_NAME || n === MIGRATION_DIR_REL || seen.has(n)) continue
    if (WHALE_ROLES_BACKUP_RE.test(n)) { push(n, ent.isDirectory() ? 'dir' : 'file'); continue }
    if (LEGACY_RESIDUE_RE.test(n)) push(n, ent.isDirectory() ? 'dir' : 'file')
  }
  return out
}

// 遍历目录下所有文件（返回相对 dir 的 '/' 分隔相对路径）
function walkFiles(dir, prefix, out) {
  const ents = fs.readdirSync(dir, { withFileTypes: true })
  for (const ent of ents) {
    const rel = prefix ? prefix + '/' + ent.name : ent.name
    if (ent.isDirectory()) walkFiles(path.join(dir, ent.name), rel, out)
    else if (ent.isFile()) out.push(rel)
  }
  return out
}

function copyTree(src, dst) {
  const st = fs.lstatSync(src)
  if (st.isSymbolicLink()) throw new Error('备份中遇到链接，已停止操作')
  if (st.isDirectory()) {
    fs.mkdirSync(dst, { recursive: true })
    for (const ent of fs.readdirSync(src, { withFileTypes: true })) copyTree(path.join(src, ent.name), path.join(dst, ent.name))
  } else if (st.isFile()) {
    fs.mkdirSync(path.dirname(dst), { recursive: true })
    fs.copyFileSync(src, dst)
  }
}

// 整树备份旧相对结构 + manifest.json；返回 { files, at }（files 为备份内文件相对路径，不含 manifest.json）
function digest(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}
function backupLegacy(home, entries, backupDir) {
  fs.mkdirSync(backupDir, { recursive: true })
  for (const ent of entries) {
    const src = path.join(home, ...ent.rel.split('/'))
    const dst = path.join(backupDir, ...ent.rel.split('/'))
    copyTree(src, dst)
  }
  const files = walkFiles(backupDir, '', []).filter((rel) => rel !== 'manifest.json')
  const at = new Date().toISOString()
  fs.writeFileSync(path.join(backupDir, 'manifest.json'), JSON.stringify({
    version: MIGRATION_VERSION,
    at,
    files,
    hashes: Object.fromEntries(files.map(rel => [rel, digest(path.join(backupDir, rel))])),
    note: '迁移前备份（%DSH_HOME 相对旧结构；不含 whale-widget/ 与 .dshw-codex.json）',
  }, null, 2) + '\n', 'utf8')
  return { files, at }
}

function pruneEmptyDirs(absDir) {
  let ents = []
  try { ents = fs.readdirSync(absDir, { withFileTypes: true }) } catch (err) { return }
  for (const ent of ents) {
    if (ent.isDirectory()) pruneEmptyDirs(path.join(absDir, ent.name))
  }
  try { if (!fs.readdirSync(absDir).length) fs.rmdirSync(absDir) } catch (err) {}
}

// 搬一个文件/整棵目录到 dstAbs：目标已存在 → 'skipped'（源保留不覆盖）；优先 rename，失败退 copy(+校验)+unlink
function moveUnit(home, rel, dstAbs) {
  const src = path.join(home, ...rel.split('/'))
  try { if (fs.existsSync(dstAbs)) return 'skipped' } catch (err) {}
  fs.mkdirSync(path.dirname(dstAbs), { recursive: true })
  try { fs.renameSync(src, dstAbs); return 'moved' } catch (err) {}
  const st = fs.statSync(src)
  if (st.isDirectory()) {
    copyTree(src, dstAbs)
    const srcFiles = walkFiles(src, '', [])
    for (const f of srcFiles) {
      if (!fs.existsSync(path.join(dstAbs, ...f.split('/')))) throw new Error('复制校验失败: ' + rel)
    }
    try { fs.rmSync(src, { recursive: true, force: true }) } catch (err) {}
    return 'moved'
  }
  fs.copyFileSync(src, dstAbs)
  let ok = false
  try { ok = fs.statSync(dstAbs).size === fs.statSync(src).size } catch (err) {}
  if (!ok) throw new Error('复制校验失败: ' + rel)
  try { fs.unlinkSync(src) } catch (err) {}
  return 'moved'
}

/**
 * 确保数据已迁移到 v3（统一目录）。幂等、不抛错（失败只记录 status:'failed' + error 并保留备份）。
 * 返回 migration 状态对象 {version,status,at,backupDir,files,layout,error}。
 */
export function ensureMigrated(dshHome) {
  const home = homeOf(dshHome)
  let backupName = ''
  let backupFiles = []
  let moved = []
  let skipped = []
  try {
    const prev = readMigrationStatus(home)
    // 幂等：已完成 v3（done/noop）→ 不动任何文件、不再备份
    const complete = prev.version >= MIGRATION_VERSION && (prev.status === 'done' || prev.status === 'noop')
    const web = webUsageEntries(home, prev)
    if (complete && !web.length) return prev
    const entries = (complete ? [] : detectLegacyEntries(home)).concat(web)
    // 空目录 / 已是统一目录且无旧条目 → 直接记录 v3 done（无备份）
    if (!entries.length) {
      return writeState(home, {
        version: MIGRATION_VERSION, status: 'done', at: new Date().toISOString(),
        backupDir: '', files: [], layout: { moved: [], skipped: [] }, error: '',
      })
    }

    // 1) 先整树备份旧相对结构（含素材目录全树、旧备份残留、whale-roles-backup-*）
    backupName = nextBackupName(home)
    const backupDir = path.join(backupBase(home), backupName)
    fs.mkdirSync(dataBase(home), { recursive: true })
    const backupInfo = backupLegacy(home, entries, backupDir)
    backupFiles = backupInfo.files

    // 2) 在内存里解析 + 升级（任一失败 → 抛到外层 catch：备份保留、旧文件一个字节不动、不移动）
    const upgradeMap = new Map()
    for (const {rel} of entries) {
      if (!UPGRADE_FILES.has(rel) && !WEB_USAGE[rel]) continue
      const abs = path.join(home, rel)
      let raw
      try { raw = fs.readFileSync(abs, 'utf8') } catch (err) {
        if (err && err.code === 'ENOENT') continue
        throw new Error('读取 ' + rel + ' 失败: ' + String((err && err.message) || err).slice(0, 120))
      }
      let parsed
      try { parsed = JSON.parse(raw) } catch (err) {
        throw new Error('解析 ' + rel + ' 失败: ' + String((err && err.message) || err).slice(0, 120))
      }
      const file = path.basename(rel)
      if (WEB_USAGE[rel] && file === '.dshw-usage.json' && isObj(parsed)) delete parsed.settings
      upgradeMap.set(rel, UPGRADE_FILES.has(file) ? upgradeByRel(file, parsed) : parsed)
    }

    // 3) 搬迁/升级写入统一目录
    const dataDir = dataBase(home)
    const archive = entries.find(ent => path.basename(ent.rel) === '.dshw-usage-archive.json')
    if (archive) prepareLateArchive(dataDir, backupDir, upgradeMap.get(archive.rel.replace('-archive.json','.json')))
    for (const ent of entries) {
      const rel = ent.rel
      if (rel === LEGACY_LOCK_REL) {
        const r = moveUnit(home, rel, path.join(dataDir, UNIFIED_LOCK_REL))
        if (r === 'moved') moved.push(rel); else skipped.push(rel)
        continue
      }
      if (Object.hasOwn(FILE_MAP, rel) || Object.hasOwn(WEB_USAGE, rel)) {
        const dstAbs = path.join(dataDir, FILE_MAP[rel] || WEB_USAGE[rel])
        if (upgradeMap.has(rel)) {
          try { if (fs.existsSync(dstAbs)) { skipped.push(rel); continue } } catch (err) {}
          // 先把升级后的内容原子写到统一路径，成功后再删旧文件（旧文件字节在失败时不受影响）
          writeAtomic(dstAbs, JSON.stringify(upgradeMap.get(rel), null, 2) + '\n')
          try { fs.unlinkSync(path.join(home, rel)) } catch (err) { if (err && err.code !== 'ENOENT') throw new Error('移除旧文件失败: ' + rel) }
          moved.push(rel)
        } else {
          const r = moveUnit(home, rel, dstAbs)
          if (r === 'moved') moved.push(rel); else skipped.push(rel)
        }
        continue
      }
      if (Object.prototype.hasOwnProperty.call(DIR_MAP, rel)) {
        // 目录合并：逐文件搬到统一目录（目标已存在同名文件 → 源保留并记 skipped），最后清掉空源目录
        const srcDir = path.join(home, rel)
        const targetDir = path.join(dataDir, DIR_MAP[rel])
        const files = walkFiles(srcDir, rel, [])
        for (const f of files) {
          const sub = f.slice(rel.length + 1)
          const dstAbs = path.join(targetDir, ...sub.split('/'))
          let r
          try { r = moveUnit(home, f, dstAbs) } catch (err) {
            throw new Error('移动 ' + f + ' 失败: ' + String((err && err.message) || err).slice(0, 120))
          }
          if (r === 'moved') moved.push(f); else skipped.push(f)
        }
        pruneEmptyDirs(srcDir)
        continue
      }
      if (WHALE_ROLES_BACKUP_RE.test(rel)) {
        // whale-roles-backup-* → backup/<原目录名>
        const r = moveUnit(home, rel, path.join(dataDir, 'backup', rel))
        if (r === 'moved') moved.push(rel); else skipped.push(rel)
        continue
      }
      // 旧备份/临时残留 → backup/legacy-files/<原文件名>
      const r = moveUnit(home, rel, path.join(dataDir, 'backup', 'legacy-files', rel))
      if (r === 'moved') moved.push(rel); else skipped.push(rel)
    }
    // 清理空旧顶层目录（有 skipped 残留文件时保留）
    for (const rel of Object.keys(DIR_MAP)) { try { pruneEmptyDirs(path.join(home, rel)) } catch (err) {} }

    // 把本次真正写入的路径保存在对应备份中，后续迁移不能覆盖该清单。
    const manifestPath = path.join(backupDir, 'manifest.json')
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
    manifest.layout = { moved, skipped }
    writeAtomic(manifestPath, JSON.stringify(manifest, null, 2))
    return writeState(home, {
      version: MIGRATION_VERSION,
      status: 'done',
      at: new Date().toISOString(),
      backupDir: backupName,
      files: backupFiles,
      layout: { moved, skipped },
      error: '',
    })
  } catch (err) {
    // 失败：保留备份、记录 failed + error、不抛出（宿主启动只告警）；旧文件未被破坏
    const msg = String((err && err.message) || err).slice(0, 240)
    try {
      return writeState(home, {
        version: MIGRATION_VERSION,
        status: 'failed',
        at: new Date().toISOString(),
        backupDir: backupName,
        files: backupFiles,
        layout: { moved, skipped },
        error: msg,
      })
    } catch (e2) {
      return { version: 0, status: 'failed', at: new Date().toISOString(), backupDir: '', files: [], layout: { moved: [], skipped: [] }, error: msg }
    }
  }
}

function rollbackTarget(rel) {
  if (Object.hasOwn(FILE_MAP, rel)) return FILE_MAP[rel]
  if (Object.hasOwn(WEB_USAGE, rel)) return WEB_USAGE[rel]
  const [top, ...rest] = rel.split('/')
  if (Object.hasOwn(DIR_MAP, top) && rest.length) return [DIR_MAP[top], ...rest].join('/')
  if (WHALE_ROLES_BACKUP_RE.test(top)) return 'backup/' + rel
  if (LEGACY_RESIDUE_RE.test(top)) return 'backup/legacy-files/' + rel
  return ''
}

function checkedPath(root, rel) {
  let file = root
  for (const part of rel.split('/')) {
    if (!part || part === '.' || part === '..' || /[\\:]/.test(part)) throw new Error('无效的备份路径')
    file = path.join(file, part)
    if (fs.lstatSync(file, {throwIfNoEntry:false})?.isSymbolicLink()) throw new Error('不能回滚链接文件')
  }
  return file
}

// 先验证整个清单，再保存现场。只撤销清单中真正搬过的文件，不整树删除用户目录。
export function rollbackMigration(dshHome, backupName) {
  const home = homeOf(dshHome)
  const data = dataBase(home)
  try {
    const previous = readMigrationStatus(home)
    const name = String(backupName || previous.backupDir || listBackupNames(home).at(-1) || '')
    if (!BACKUP_STAMP_RE.test(name) || /[\\/]/.test(name)) throw new Error('没有可回滚的备份')
    const dir = checkedPath(backupBase(home), name)
    const manifest = JSON.parse(fs.readFileSync(checkedPath(dir, 'manifest.json'), 'utf8'))
    const layout = manifest.layout || (name === previous.backupDir && previous.layout)
    if (!layout || !Array.isArray(layout.moved) || !Array.isArray(manifest.files) || !manifest.files.length)
      throw new Error('缺少有效的迁移清单，已停止回滚')
    if (name === previous.backupDir && previous.files.length &&
        JSON.stringify(previous.files) !== JSON.stringify(manifest.files)) throw new Error('备份清单不完整')
    const moved = new Set(layout.moved)
    const plan = []
    for (const rel of manifest.files) {
      const source = checkedPath(dir, rel)
      if (!fs.statSync(source).isFile() || (manifest.hashes && digest(source) !== manifest.hashes[rel]))
        throw new Error('备份校验失败：' + rel)
      const target = rollbackTarget(rel)
      if (!target || (!moved.has(rel) && !moved.has(rel.split('/')[0]))) continue
      plan.push({rel, source, dest:checkedPath(home,rel), target, current:checkedPath(data,target)})
    }
    if (!plan.length) throw new Error('该备份没有可撤回的迁移文件')
    return withUsageLock(data, () => {
      const snapshot = 'before-rollback-' + stampOf(new Date()) + '-' + randomUUID()
      const dst = path.join(backupBase(home), snapshot)
      for (const file of fs.readdirSync(data)) {
        if (file !== 'backup' && file !== UNIFIED_LOCK_REL)
          copyTree(path.join(data,file), path.join(dst,'whale-widget',file))
      }
      for (const {dest,rel,target,current} of plan) {
        if (fs.existsSync(dest)) copyTree(dest,path.join(dst,rel))
        if (target.startsWith('backup/') && fs.existsSync(current)) copyTree(current,path.join(dst,'whale-widget',target))
      }
      const restored = [], removed = []
      for (const {source,dest,rel} of plan) {
        writeAtomic(dest,fs.readFileSync(source))
        restored.push(rel)
      }
      for (const {current,target} of plan) {
        if (!fs.existsSync(current)) continue
        fs.unlinkSync(current)
        removed.push(target)
        let parent = path.dirname(current)
        while (parent !== data && parent !== backupBase(home)) {
          try { fs.rmdirSync(parent) } catch { break }
          parent = path.dirname(parent)
        }
      }
      const at = new Date().toISOString()
      writeState(home, {status:'rolled-back',at,backupDir:name,files:manifest.files,layout:{moved:[],skipped:[]}})
      return {ok:true,restored,removed,backupDir:name,snapshot,at}
    })
  } catch (err) {
    return {ok:false,restored:[],removed:[],backupDir:'',error:String(err.message || err).slice(0,240)}
  }
}

/* ------------------------------ CLI ------------------------------ */

function usageText() {
  return [
    '用法: node lib/migrate.mjs [--dsh-home <dir>] [--status | --rollback [备份目录名]]',
    '  （无参数）        执行迁移（v3：旧布局静默迁入 whale-widget/，整树备份 + schema 升级，幂等）',
    '  --status          只读打印当前迁移状态',
    '  --rollback [name] 从最近（或指定）备份恢复旧布局',
    '  --dsh-home <dir>  指定 DSH_HOME（默认 $DSH_HOME 或 ~/.dsh）',
  ].join('\n')
}

function main(argv) {
  const args = Array.isArray(argv) ? argv.slice() : []
  let home = ''
  let doRollback = false
  let rollbackName = undefined
  let statusOnly = false
  for (let i = 0; i < args.length; i++) {
    const a = String(args[i])
    if (a === '--dsh-home' || a === '--home') { home = String(args[++i] || ''); continue }
    if (a === '--rollback') {
      doRollback = true
      const next = args[i + 1]
      if (next !== undefined && !String(next).startsWith('--')) { rollbackName = String(next); i++ }
      continue
    }
    if (a === '--status') { statusOnly = true; continue }
    if (a === '--help' || a === '-h') { process.stdout.write(usageText() + '\n'); return 0 }
  }
  if (!home) home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  try {
    if (doRollback) {
      const r = rollbackMigration(home, rollbackName)
      if (r.ok) {
        process.stdout.write('已回滚（rolled-back）：从备份 ' + r.backupDir + ' 恢复 ' + r.restored.length + ' 个文件\n')
        for (const f of r.restored) process.stdout.write('  - ' + f + '\n')
        return 0
      }
      process.stderr.write('回滚失败: ' + (r.error || '未知错误') + '\n')
      return 1
    }
    if (statusOnly) {
      process.stdout.write(JSON.stringify(readMigrationStatus(home), null, 2) + '\n')
      return 0
    }
    const st = ensureMigrated(home)
    if (st.status === 'failed') {
      process.stderr.write('迁移失败（failed）: ' + (st.error || '未知错误') + '\n')
      return 1
    }
    process.stdout.write('迁移完成（' + st.status + '）：' + (st.backupDir ? '备份 ' + st.backupDir + '；' : '无需备份；') + '检查 ' + (st.files || []).length + ' 个文件\n')
    return 0
  } catch (err) {
    process.stderr.write('执行失败: ' + String((err && err.message) || err) + '\n')
    return 1
  }
}

const isMain = (() => {
  try {
    return !!process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))
  } catch (err) { return false }
})()
if (isMain) {
  process.exitCode = main(process.argv.slice(2))
}
