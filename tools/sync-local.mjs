#!/usr/bin/env node
// tools/sync-local.mjs —— 把本仓库的运行时文件同步到「本机 DSH 实际加载的插件目录」
//
// 为什么需要它：桌面端（Electron）的插件目录由宿主自己管
//   （%USERPROFILE%\.dsh\profiles\desktop\node_modules\dsh-whale-widget），
//   `dsh plugin --profile desktop` 会被 CLI 明确拒绝，而开发期改完源码又必须落到这个目录
//   才会被加载 —— 于是用这个脚本手工搬运，替代「复制粘贴整个目录」这种会带上过期文件的做法。
//
// 同步范围（不是整仓复制）：
//   · lib/**        宿主侧本体；改完必须重启 DSH Web 才生效
//   · assets/**     前端本体与内置资源；宿主按 mtime 热读取，改完硬刷新页面即可
//   · package.json / cordis.patch.yml
//                   版号与挂载声明。漏同步会出现「菜单版号还是旧版」「检查更新认为当前是旧版」
//                   这类只看代码永远查不出来的假象，所以一起带上。
//
// 行为约定：
//   · 逐文件比对 size + mtimeMs，只拷贝有变化的文件；没变化的一律不碰，避免把宿主正在读的
//     whale-widget.js 反复换成新 inode。
//   · size 相同但 mtime 不同时再比一次内容哈希：npm 安装出来的资源文件 mtime 与仓库天然不同，
//     只按 mtime 判会把 15 个字节完全相同的 png/gif/wav 每轮重写一遍，报告也会虚报「变更 N 个」。
//   · 「原子」= 先写 `<目标>.tmp-<pid>` 再 rename 覆盖，宿主不会读到半截文件；
//     拷贝后把目标的 mtime 对齐源文件 —— 否则下次比对会把刚同步的文件又判成「变了」。
//   · --dry 只打印清单、不落盘。DSHW_TARGET 可覆盖目标目录；默认按 os.homedir() 推出来，
//     换用户名 / 换机器都不用改脚本。
//   · 目标目录必须已存在，且 package.json 的 name 必须是 dsh-whale-widget —— 这个脚本会覆盖
//     文件，写错地方代价太大，所以先验身再动手。
//   · 目标目录里「多出来的文件」（源仓库已删）只提示、不删除：宁可留垃圾，也不误删宿主资源。
//
// 用法：
//   node tools/sync-local.mjs              # 真实同步
//   node tools/sync-local.mjs --dry        # 预览：只打印会改哪些文件
//   node tools/sync-local.mjs --help
//   DSHW_TARGET=D:\somewhere\node_modules\dsh-whale-widget node tools/sync-local.mjs
//
// 退出码：0 = 同步完成（或无需同步）；1 = 前置检查 / 拷贝失败。
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SRC_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PKG_NAME = 'dsh-whale-widget'

// 目录按子树整棵同步，文件按单文件同步
const SYNC_DIRS = ['lib', 'assets']
const SYNC_FILES = ['package.json', 'cordis.patch.yml']

const argv = process.argv.slice(2)
if (argv.includes('--help') || argv.includes('-h')) {
  console.log(`用法：node tools/sync-local.mjs [--dry]
  默认目标：~${path.sep}.dsh${path.sep}profiles${path.sep}desktop${path.sep}node_modules${path.sep}${PKG_NAME}
  覆盖目标：DSHW_TARGET=<目录> node tools/sync-local.mjs
  --dry     只打印变更清单，不写入`)
  process.exit(0)
}
const DRY = argv.includes('--dry')

const TARGET = path.resolve(
  process.env.DSHW_TARGET || path.join(os.homedir(), '.dsh', 'profiles', 'desktop', 'node_modules', PKG_NAME),
)

function fail(msg, hint) {
  console.error('✗ ' + msg)
  if (hint) console.error('  ' + hint)
  process.exit(1)
}

// ── 前置检查：目标目录必须是「本插件的安装目录」 ───────────────────────────────
// 本机已经把这个插件改成本地目录依赖（node_modules 里是指向仓库的 junction）⇒ 目标就是仓库自己。
// 这时同步不但没意义，还会把文件 tmp+rename 到自己身上，直接退出。
try {
  if (fs.existsSync(TARGET) && fs.realpathSync(TARGET).toLowerCase() === fs.realpathSync(SRC_ROOT).toLowerCase()) {
    console.log('目标就是仓库本身（本机已用本地目录依赖 / junction），无需同步。')
    console.log('  改了代码直接重启 DSH Web（宿主改动）或 Ctrl+F5（assets 改动）即可。')
    process.exit(0)
  }
} catch (err) {}

if (!fs.existsSync(TARGET)) {
  fail(`目标目录不存在：${TARGET}`,
    `先确认桌面端已安装本插件（或把 DSHW_TARGET 指到实际的 node_modules/${PKG_NAME}）`)
}
if (!fs.statSync(TARGET).isDirectory()) fail(`目标不是目录：${TARGET}`)

const srcPkg = JSON.parse(fs.readFileSync(path.join(SRC_ROOT, 'package.json'), 'utf8'))
const destPkgFile = path.join(TARGET, 'package.json')
if (!fs.existsSync(destPkgFile)) {
  fail(`目标目录里没有 package.json：${destPkgFile}`, '这不是插件安装目录，已中止（避免覆盖无关文件）')
}
let destPkg
try {
  destPkg = JSON.parse(fs.readFileSync(destPkgFile, 'utf8'))
} catch (err) {
  fail(`目标 package.json 读不出来：${err.message}`)
}
const destVersion = String(destPkg.version || '')
if (destPkg.name !== PKG_NAME) {
  fail(`目标 package.json 的 name 是 ${JSON.stringify(destPkg.name)}，不是 ${PKG_NAME}`, '已中止（避免覆盖无关文件）')
}

// ── 收集源文件（相对路径，统一用 / 分隔，便于打印） ───────────────────────────
function walk(dirAbs, prefix) {
  const out = []
  for (const ent of fs.readdirSync(dirAbs, { withFileTypes: true })) {
    const rel = prefix + '/' + ent.name
    const abs = path.join(dirAbs, ent.name)
    if (ent.isDirectory()) out.push(...walk(abs, rel))
    else if (ent.isFile()) out.push({ rel, abs })
  }
  return out
}

const sources = []
for (const d of SYNC_DIRS) {
  const abs = path.join(SRC_ROOT, d)
  if (!fs.existsSync(abs)) fail(`源目录缺失：${abs}`, '仓库不完整，先确认 lib/ 与 assets/ 都在')
  sources.push(...walk(abs, d))
}
for (const f of SYNC_FILES) {
  const abs = path.join(SRC_ROOT, f)
  if (!fs.existsSync(abs)) fail(`源文件缺失：${abs}`)
  sources.push({ rel: f, abs })
}
sources.sort((a, b) => a.rel.localeCompare(b.rel, 'en'))

// ── 逐文件比对 ────────────────────────────────────────────────────────────────
// mtime 的精度在不同文件系统上不一样（FAT 2s、NTFS 100ns），留 1ms 容差够用；
// 真正判「变了」的主要依据是 size —— 源码改动几乎必然改大小，mtime 只做补充。
const MTIME_TOLERANCE_MS = 1

function sha1(file) {
  return crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex')
}

const changed = []
const unchanged = []
const touched = [] // 内容相同、只是 mtime 与源不一致（对齐时间戳即可，不重写内容）
for (const s of sources) {
  const dest = path.join(TARGET, s.rel)
  const sst = fs.statSync(s.abs)
  let dst = null
  try { dst = fs.statSync(dest) } catch { /* 目标还没有这个文件 */ }
  if (!dst || !dst.isFile()) {
    changed.push({ ...s, dest, kind: 'add', srcSize: sst.size, dstSize: undefined })
    continue
  }
  if (dst.size !== sst.size) {
    changed.push({ ...s, dest, kind: 'update', srcSize: sst.size, dstSize: dst.size })
    continue
  }
  if (Math.abs(dst.mtimeMs - sst.mtimeMs) <= MTIME_TOLERANCE_MS) {
    unchanged.push(s.rel)
    continue
  }
  let same = false
  try { same = sha1(dest) === sha1(s.abs) } catch { same = false }
  if (same) touched.push({ ...s, dest, srcStat: sst })
  else changed.push({ ...s, dest, kind: 'update', srcSize: sst.size, dstSize: dst.size })
}

// ── 目标目录里多出来的文件（源仓库已删）：只提示，不删除 ─────────────────────
const known = new Set(sources.map((s) => s.rel.replace(/\\/g, '/')))
const stale = []
for (const d of SYNC_DIRS) {
  const abs = path.join(TARGET, d)
  if (!fs.existsSync(abs)) continue
  for (const s of walk(abs, d)) {
    if (!known.has(s.rel)) stale.push(s.rel)
  }
}

// ── 拷贝 ──────────────────────────────────────────────────────────────────────
function copyAtomic(src, dest, srcStat) {
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  const tmp = dest + '.tmp-' + process.pid
  try {
    fs.copyFileSync(src, tmp)
    // 对齐 mtime：否则下次比对会把刚拷贝的文件又判成「变了」
    fs.utimesSync(tmp, srcStat.atime, srcStat.mtime)
    fs.renameSync(tmp, dest) // Windows 上 rename 覆盖同名文件是原子替换
  } catch (err) {
    try { fs.rmSync(tmp, { force: true }) } catch { /* 清理失败不影响结论 */ }
    throw err
  }
}

const done = []
const failed = []
// 先对齐「内容相同」的时间戳：不重写内容，只让下次比对安静下来
if (!DRY) {
  for (const t of touched) {
    try { fs.utimesSync(t.dest, t.srcStat.atime, t.srcStat.mtime) } catch { /* 对齐失败只影响下次判断，不算同步失败 */ }
  }
}
for (const c of changed) {
  if (DRY) continue
  try {
    copyAtomic(c.abs, c.dest, fs.statSync(c.abs))
    done.push(c.rel)
  } catch (err) {
    failed.push({ rel: c.rel, error: err.message })
  }
}

// ── 报告 ──────────────────────────────────────────────────────────────────────
console.log('仓库：' + SRC_ROOT)
console.log('目标：' + TARGET)
console.log('')

if (changed.length === 0) {
  console.log(`✓ 无变化：${sources.length} 个文件全部一致（目标已是仓库当前内容）`)
  if (touched.length) console.log(`  （${touched.length} 个文件内容相同、仅对齐了 mtime，未重写内容）`)
} else {
  console.log(`${DRY ? '将变更' : '已变更'} ${changed.length} 个文件（共 ${sources.length} 个，未变 ${unchanged.length} 个）：`)
  for (const c of changed) {
    const size = c.kind === 'add' ? '新增 ' + c.srcSize + 'B' : c.dstSize + 'B → ' + c.srcSize + 'B'
    const mark = c.rel.startsWith('lib/') ? '[宿主]' : c.rel.startsWith('assets/') ? '[前端]' : '[元数据]'
    console.log(`  ${c.kind === 'add' ? '+' : '~'} ${mark} ${c.rel}  (${size})`)
  }
  if (touched.length) {
    console.log(`另 ${touched.length} 个文件内容相同（仅 mtime 与仓库不同）${DRY ? '，真实同步时只对齐时间戳' : '，已对齐时间戳、未重写'}：`)
    for (const t of touched) console.log('  = ' + t.rel)
  }
}

if (stale.length) {
  console.log('')
  console.log(`! 目标目录里多出 ${stale.length} 个源仓库没有的文件（不自动删除，确认无用后手动清理）：`)
  for (const s of stale.slice(0, 20)) console.log('  - ' + s)
  if (stale.length > 20) console.log(`  … 另有 ${stale.length - 20} 个`)
}

if (failed.length) {
  console.log('')
  console.log(`✗ ${failed.length} 个文件拷贝失败：`)
  for (const f of failed) console.log(`  - ${f.rel}: ${f.error}`)
}

console.log('')
if (DRY) console.log('（--dry 预览：未写入任何文件；去掉 --dry 才会真正拷贝）')
if (failed.length) console.log('同步未完成，先按上面的错误处理，再重跑一次本脚本。')
// 目标版号与仓库不同 ⇒ 说明这个目录被「按 npm 上已发布的旧版重装」覆盖过了
//   （桌面端只要跑一次插件安装/更新/修复，pnpm 就会按 lockfile 把 0.4.2 的 tarball 铺回来，
//    仓库里这些本地改动全部消失）。这种"用着用着又变回 DeepSeek 余额"必须显式喊出来。
if (!DRY && destVersion && destVersion !== srcPkg.version) {
  console.log('')
  console.log(`⚠ 目标目录原来是 ${destVersion}，仓库是 ${srcPkg.version} —— 这次同步把被 npm 旧版覆盖的文件改回来了。`)
  console.log('  原因：桌面端插件安装/更新/修复会按 profile 的 lockfile 重铺 node_modules（仓库改动不参与）。')
  console.log('  以后每做完一次插件更新，重跑一次本脚本（再重启 DSH Web）即可恢复。')
}
console.log('宿主改动需重启 DSH Web；assets/** 改动硬刷新（Ctrl+F5）即可。')
process.exit(failed.length ? 1 : 0)
