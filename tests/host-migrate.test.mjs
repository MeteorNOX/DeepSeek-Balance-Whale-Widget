// lib/migrate.mjs v3：旧布局（$DSH_HOME 根下 .dshw-* + whale-* 素材）→ 统一 $DSH_HOME/whale-widget/ 的静默迁移。
// 覆盖：整树备份 + 非破坏升级 + 素材搬迁 + 旧残留/旧备份归位 + codex 不碰 + 幂等 + 可重入 + failed 不丢数据 +
//       rollback 回旧布局 + v2 旧状态升级 + 空目录 + CLI。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { test, run, installFatalHandlers, REPO_ROOT } from './harness.mjs'

installFatalHandlers()
const {
  ensureMigrated, rollbackMigration, readMigrationStatus, MIGRATION_VERSION,
} = await import('../lib/migrate.mjs')

function tmpHome(prefix = 'dshw-migrate-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}
function rmrf(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
}
function writeJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(obj, null, 2), 'utf8')
}
function readJson(file) { return JSON.parse(fs.readFileSync(file, 'utf8')) }
function unwrapStatus(x) {
  if (!x || typeof x !== 'object') return x
  if (x.migration && typeof x.migration === 'object') return x.migration
  return x
}
function backupBase(home) { return path.join(home, 'whale-widget', 'backup') }
function listBackupDirs(home) {
  try {
    return fs.readdirSync(backupBase(home), { withFileTypes: true })
      .filter((d) => d.isDirectory() && /^\d{8}-\d{6}/.test(d.name)).map((d) => d.name).sort()
  } catch { return [] }
}

const TINY_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4])
const TINY_WAV = Buffer.from('RIFF0000WAVEfmt tiny-wav-bytes', 'utf8')
const TINY_GIF = Buffer.from('GIF89a-tiny-bubble-img', 'utf8')

const SEED = {
  roleLines: { version: 1, enabled: true, updatedAt: 1, roles: { default: { lines: [{ text: '台词' }] } } },
  size: { scale: 1.35, sound: true, vol: 0.5, codexStatsOn: true, unknownSize: 'keep', nestedSize: { a: 1 } },
  usage: { settings: { taskEnd: { on: false, sel: 'frag:cost_a' }, unknownSetting: 'keep' }, events: [{ seq: 1, ts: 1 }], unknownUsage: 'keep' },
  usageArchive: { archive: [{ day: '2026-12-01' }], unknownArchive: 'keep' },
  turn: { seq: 7, unknownTurn: 'keep' },
  bubble: { v: 1, items: [{ id: 'it1', kind: 'custom', modules: [{ type: 'text', text: 'hi' }], unknownItem: 'keep' }], lib: [], unknownBubble: 'keep' },
  api: {
    version: 1,
    models: [{
      id: 'm1', name: '自定义', provider: 'custom', currency: 'CNY', keyRef: 'MY_KEY', allowCustomHost: true,
      baseUrl: 'https://example.test', unknownModel: 'keep', balance: { url: 'https://example.test/bal', auth: 'Bearer {key}', json: { remaining: 'data.total' } },
    }],
    usage: { m1: { day: '2026-12-15' } }, unknownApi: 'keep',
  },
  roles: { roles: [{ id: 'default', name: '默认' }, { id: 'role_a', name: '角色A', expressionLayer: 'front', particleDensity: 4, particleCount: 12 }], unknownRoles: 'keep' },
  roleA: { id: 'role_a', name: '角色A', format: 'png', expressions: { press: { on: true, emojis: ['😀'], has: true } } },
  audio: { clips: [{ id: 'c1', name: '片段' }], unknownAudio: 'keep' },
  bubbleImgs: { images: [{ id: 'bimg_1', name: '图' }], unknownImgs: 'keep' },
  codex: { anything: 'must-not-be-touched', nested: { x: [1, 2, 3] } },
}

// 旧布局（v0.4.3 及更早 / v0.25 均在此根下）：6 配置 + 3 素材目录 + 旧残留/旧备份 + codex
function seedLegacy(home) {
  writeJson(path.join(home, '.dshw-size.json'), SEED.size)
  writeJson(path.join(home, '.dshw-usage.json'), SEED.usage)
  writeJson(path.join(home, '.dshw-usage-archive.json'), SEED.usageArchive)
  writeJson(path.join(home, '.dshw-turn.json'), SEED.turn)
  writeJson(path.join(home, '.dshw-bubble.json'), SEED.bubble)
  writeJson(path.join(home, '.dshw-role-lines.json'), SEED.roleLines)
  writeJson(path.join(home, '.dshw-api.json'), SEED.api)
  // 角色素材：role_a 已是角色文件夹（v0.25）；role_b 还是旧平铺（role_b.png / role_b__expr_press.png）
  writeJson(path.join(home, 'whale-roles', 'roles.json'), SEED.roles)
  writeJson(path.join(home, 'whale-roles', 'role_a', 'role.json'), SEED.roleA)
  fs.mkdirSync(path.join(home, 'whale-roles', 'role_a', 'expr'), { recursive: true })
  fs.writeFileSync(path.join(home, 'whale-roles', 'role_a', 'image.png'), TINY_PNG)
  fs.writeFileSync(path.join(home, 'whale-roles', 'role_a', 'expr', 'press.png'), TINY_PNG)
  fs.writeFileSync(path.join(home, 'whale-roles', 'role_b.png'), TINY_PNG)
  fs.writeFileSync(path.join(home, 'whale-roles', 'role_b__expr_press.png'), TINY_PNG)
  // 音频 / 泡泡图素材
  writeJson(path.join(home, 'whale-audio', 'audio.json'), SEED.audio)
  fs.writeFileSync(path.join(home, 'whale-audio', 'audio_c1.wav'), TINY_WAV)
  writeJson(path.join(home, 'whale-bubble-imgs', 'bubble-imgs.json'), SEED.bubbleImgs)
  fs.writeFileSync(path.join(home, 'whale-bubble-imgs', 'bimg_1.gif'), TINY_GIF)
  // 旧残留 / 旧备份 / 我们曾做的 whale-roles 备份
  fs.copyFileSync(path.join(home, '.dshw-bubble.json'), path.join(home, '.dshw-bubble.json.bak-2026-10-08T10-35-04-813Z'))
  writeJson(path.join(home, 'whale-roles-backup-old', 'roles.json'), { oldBackup: true })
  writeJson(path.join(home, '.dshw-codex.json'), SEED.codex)
}

test('v0.26 迁移 v3：旧布局整树备份 + 升级 + 素材搬入 whale-widget/ + 残留归位 + codex 不碰', () => {
  const home = tmpHome()
  try {
    seedLegacy(home)
    const codexPath = path.join(home, '.dshw-codex.json')
    const codexSnap = fs.readFileSync(codexPath)
    const status = unwrapStatus(ensureMigrated(home))
    assert.equal(MIGRATION_VERSION, 3, 'MIGRATION_VERSION = 3')
    assert.equal(status.version, 3, '状态 version=3')
    assert.equal(status.status, 'done')
    assert.ok(status.backupDir, '应记录 backupDir')
    assert.equal(status.error, '')

    const backup = path.join(backupBase(home), status.backupDir)
    assert.match(status.backupDir, /^\d{8}-\d{6}/, '备份目录时间戳命名')
    // 整树备份（旧相对结构，含素材）
    for (const rel of [
      '.dshw-size.json', '.dshw-usage.json', '.dshw-usage-archive.json', '.dshw-turn.json', '.dshw-bubble.json', '.dshw-role-lines.json', '.dshw-api.json',
      'whale-roles/roles.json', 'whale-roles/role_a/role.json', 'whale-roles/role_a/image.png', 'whale-roles/role_a/expr/press.png',
      'whale-roles/role_b.png', 'whale-roles/role_b__expr_press.png',
      'whale-audio/audio.json', 'whale-audio/audio_c1.wav',
      'whale-bubble-imgs/bubble-imgs.json', 'whale-bubble-imgs/bimg_1.gif',
      'whale-roles-backup-old/roles.json',
    ]) {
      assert.ok(fs.existsSync(path.join(backup, rel)), '备份缺少旧相对路径 ' + rel)
    }
    assert.ok(fs.readFileSync(path.join(backup, 'whale-roles/role_a/image.png')).equals(TINY_PNG), '备份素材字节保留（image）')
    assert.ok(fs.readFileSync(path.join(backup, 'whale-audio/audio_c1.wav')).equals(TINY_WAV), '备份素材字节保留（wav）')
    assert.ok(fs.existsSync(path.join(backup, 'manifest.json')), '备份应有 manifest.json')
    const manifest = readJson(path.join(backup, 'manifest.json'))
    assert.equal(manifest.version, 3)
    assert.ok(Array.isArray(manifest.files) && manifest.files.length > 10)

    // 统一目录：6 配置 + 3 素材目录；旧根条目搬走
    const W = path.join(home, 'whale-widget')
    for (const f of ['size.json', 'usage.json', 'usage-archive.json', 'turn.json', 'bubble.json', 'role-lines.json', 'api.json']) {
      assert.ok(fs.existsSync(path.join(W, f)), '统一配置缺少 ' + f)
    }
    assert.ok(fs.existsSync(path.join(W, 'roles', 'roles.json')), 'roles/ 索引存在')
    assert.ok(fs.readFileSync(path.join(W, 'roles', 'role_a', 'image.png')).equals(TINY_PNG), 'role_a image 字节保留')
    assert.ok(fs.readFileSync(path.join(W, 'roles', 'role_a', 'expr', 'press.png')).equals(TINY_PNG), 'role_a 表情字节保留')
    assert.ok(fs.existsSync(path.join(W, 'roles', 'role_b.png')), '旧平铺 role_b.png 也随目录搬入统一 roles/（读侧兼容）')
    assert.ok(fs.readFileSync(path.join(W, 'audio', 'audio_c1.wav')).equals(TINY_WAV), 'audio 素材搬入统一 audio/')
    assert.ok(fs.readFileSync(path.join(W, 'bubble-imgs', 'bimg_1.gif')).equals(TINY_GIF), '泡泡图搬入统一 bubble-imgs/')
    for (const old of ['.dshw-size.json', '.dshw-usage.json', '.dshw-turn.json', '.dshw-bubble.json', '.dshw-role-lines.json', '.dshw-api.json', 'whale-roles', 'whale-audio', 'whale-bubble-imgs']) {
      assert.equal(fs.existsSync(path.join(home, old)), false, '旧根条目应已搬走：' + old)
    }
    // 旧残留 / 旧备份归位
    assert.ok(fs.existsSync(path.join(W, 'backup', 'legacy-files', '.dshw-bubble.json.bak-2026-10-08T10-35-04-813Z')), '旧残留 → backup/legacy-files/')
    assert.ok(fs.existsSync(path.join(W, 'backup', 'whale-roles-backup-old', 'roles.json')), 'whale-roles-backup-* → backup/<原名>')
    assert.equal(fs.existsSync(path.join(home, 'whale-roles-backup-old')), false, '旧备份目录已搬到 whale-widget/backup/')
    // 状态记录
    assert.ok(Array.isArray(status.layout.moved) && status.layout.moved.includes('whale-roles/role_a/image.png'), 'layout.moved 记录素材文件')
    assert.ok(Array.isArray(status.layout.skipped) && status.layout.skipped.length === 0, '无冲突时 skipped 为空')
    const filesTxt = JSON.stringify(status.files || [])
    assert.equal(filesTxt.includes('codex'), false, '状态 files 不含 codex')

    // schema 非破坏升级
    const size = readJson(path.join(W, 'size.json'))
    assert.equal(size.opacity, 1); assert.equal(size.durationDefaultMs, 5000)
    assert.ok(size.mods && typeof size.mods === 'object')
    assert.equal(size.scale, 1.35, '已有字段保留'); assert.equal(size.codexStatsOn, true, '旧键原值保留（不再使用）')
    assert.equal(size.unknownSize, 'keep'); assert.deepEqual(size.nestedSize, { a: 1 })
    assert.deepEqual(readJson(path.join(W, 'role-lines.json')), SEED.roleLines)
    const bubble = readJson(path.join(W, 'bubble.json'))
    assert.equal(bubble.v, 2); assert.equal(bubble.unknownBubble, 'keep'); assert.equal(bubble.items[0].unknownItem, 'keep')
    const api = readJson(path.join(W, 'api.json'))
    assert.equal(api.unknownApi, 'keep')
    const m = api.models[0]
    assert.equal(m.unknownModel, 'keep'); assert.equal(m.baseUrl, 'https://example.test'); assert.equal(m.allowCustomHost, true)
    assert.ok(m.request && m.request.url === 'https://example.test/bal', '旧模型补 request 默认')
    assert.ok(m.response && m.response.balance === 'data.total', '旧模型补 response 默认')
    assert.deepEqual(m.balance, SEED.api.models[0].balance, '旧 balance 字段保留')
    const usage = readJson(path.join(W, 'usage.json'))
    assert.equal(usage.unknownUsage, 'keep'); assert.equal(usage.settings.unknownSetting, 'keep')
    assert.equal(usage.settings.taskEnd.on, false, '已有用户值保留'); assert.equal(usage.settings.taskEnd.sel, 'frag:cost_a')
    for (const k of ['alert', 'budget', 'events', 'turnCost', 'wait', 'subagent']) assert.ok(usage.settings[k] && typeof usage.settings[k] === 'object', 'usage settings 默认 ' + k)
    assert.equal(usage.settings.alert.on, true); assert.equal(usage.settings.budget.on, true)
    // 未升级的索引/素材原样保留
    assert.deepEqual(readJson(path.join(W, 'roles', 'roles.json')), SEED.roles)
    assert.deepEqual(readJson(path.join(W, 'audio', 'audio.json')), SEED.audio)
    assert.deepEqual(readJson(path.join(W, 'bubble-imgs', 'bubble-imgs.json')), SEED.bubbleImgs)
    assert.deepEqual(readJson(path.join(W, 'usage-archive.json')), SEED.usageArchive)
    assert.deepEqual(readJson(path.join(W, 'turn.json')), SEED.turn)

    // .dshw-codex.json：原位不动、字节不变、不进备份、不进 files
    assert.deepEqual(fs.readFileSync(codexPath), codexSnap, '.dshw-codex.json 字节必须原样保留（原位）')
    assert.equal(fs.existsSync(path.join(backup, '.dshw-codex.json')), false, 'codex 不进备份')
    assert.equal(fs.existsSync(path.join(W, 'codex.json')), false, '不生成 codex.json')
  } finally { rmrf(home) }
})

test('v0.26 迁移 v3：幂等 —— 再次 ensureMigrated 不再备份/不改文件；已存在 v2 状态也会升级到 v3', () => {
  const home = tmpHome()
  try {
    seedLegacy(home)
    // 模拟 v0.25 用户：已有 v2 状态与旧备份目录（旧相对结构）
    writeJson(path.join(home, 'whale-widget', 'migration.json'), { version: 2, status: 'done', at: '2026-12-15T00:00:00.000Z', backupDir: '20261215-000000', files: ['.dshw-size.json'], error: '' })
    writeJson(path.join(home, 'whale-widget', 'backup', '20261215-000000', '.dshw-size.json'), { scale: 1 })
    ensureMigrated(home)
    const dirs1 = listBackupDirs(home)
    assert.equal(dirs1.length, 2, 'v2→v3 升级应新增一个整树备份并保留旧 v2 备份：' + dirs1.join(','))
    const W = path.join(home, 'whale-widget')
    assert.ok(fs.existsSync(path.join(W, 'size.json')), 'v2 旧状态也会迁移到统一路径')
    assert.ok(fs.existsSync(path.join(W, 'roles', 'role_a', 'image.png')))
    const st1 = unwrapStatus(readMigrationStatus(home))
    assert.equal(st1.version, 3); assert.equal(st1.status, 'done')
    // 幂等：记录统一文件内容 + 状态；再跑两次
    const before = {}
    for (const f of ['size.json', 'usage.json', 'bubble.json', 'role-lines.json', 'api.json', 'roles/roles.json', 'roles/role_a/image.png']) before[f] = fs.readFileSync(path.join(W, f))
    const stBefore = JSON.stringify(unwrapStatus(readMigrationStatus(home)))
    ensureMigrated(home); ensureMigrated(home)
    assert.deepEqual(listBackupDirs(home), dirs1, '重复迁移不应新建备份')
    for (const f of Object.keys(before)) assert.ok(fs.readFileSync(path.join(W, f)).equals(before[f]), '重复迁移不应改 ' + f)
    assert.equal(JSON.stringify(unwrapStatus(readMigrationStatus(home))), stBefore, '重复迁移不应改状态')
  } finally { rmrf(home) }
})

test('v0.26 迁移 v3：空目录 → done/noop 无备份；损坏 JSON → failed + 保留备份 + 旧文件字节不动 + 不抛错', () => {
  const home = tmpHome()
  try {
    const st = unwrapStatus(ensureMigrated(home))
    assert.equal(st.version, 3)
    assert.ok(['done', 'noop', 'ok'].includes(st.status), '空目录状态异常: ' + st.status)
    assert.equal(st.backupDir, '')
    assert.deepEqual(listBackupDirs(home), [], '无旧文件时无需备份')
    assert.equal(fs.existsSync(path.join(home, 'whale-widget', 'size.json')), false, '空目录不应凭空生成 size.json')
  } finally { rmrf(home) }

  const home2 = tmpHome()
  try {
    writeJson(path.join(home2, '.dshw-size.json'), SEED.size)
    const badFile = path.join(home2, '.dshw-bubble.json')
    fs.writeFileSync(badFile, '{not valid json', 'utf8')
    writeJson(path.join(home2, '.dshw-codex.json'), SEED.codex)
    const sizeBefore = fs.readFileSync(path.join(home2, '.dshw-size.json'))
    let threw = null
    try { ensureMigrated(home2) } catch (e) { threw = e }
    assert.equal(threw, null, 'ensureMigrated 不应抛错')
    const st = unwrapStatus(readMigrationStatus(home2))
    assert.equal(st.version, 3); assert.equal(st.status, 'failed', '损坏 JSON 应记 failed')
    assert.ok(st.error && String(st.error).length > 0, '应记录 error')
    assert.ok(listBackupDirs(home2).length >= 1, '失败时应保留整树备份')
    assert.equal(fs.readFileSync(badFile, 'utf8'), '{not valid json', '损坏的原文件不得被破坏/覆盖')
    assert.ok(fs.readFileSync(path.join(home2, '.dshw-size.json')).equals(sizeBefore), '失败时其它旧文件也保持原字节（不搬迁/不升级）')
    assert.equal(fs.existsSync(path.join(home2, 'whale-widget', 'size.json')), false, '失败时不应写统一 size.json')
    assert.deepEqual(readJson(path.join(home2, '.dshw-codex.json')), SEED.codex)
  } finally { rmrf(home2) }
})

test('v0.26 rollback：恢复旧布局（旧文件/素材回根、统一数据清掉、保留 backup+migration.json、codex 不动），之后可再次迁移', () => {
  const home = tmpHome()
  try {
    seedLegacy(home)
    const codexPath = path.join(home, '.dshw-codex.json')
    const codexSnap = fs.readFileSync(codexPath)
    ensureMigrated(home)
    const st1 = unwrapStatus(readMigrationStatus(home))
    const backupName = st1.backupDir
    const W = path.join(home, 'whale-widget')
    // 迁移后修改统一 size，回滚应回到旧布局原始字节（不是修改后的统一值）
    writeJson(path.join(W, 'size.json'), { scale: 9 })
    const res = rollbackMigration(home, backupName)
    assert.equal(res.ok, true, JSON.stringify(res))
    assert.ok(Array.isArray(res.restored) && res.restored.length > 10, 'rollback 应返回 restored 清单')
    assert.ok(Array.isArray(res.removed) && res.removed.length > 0, 'rollback 应返回 removed 清单')
    // 旧布局恢复
    assert.deepEqual(readJson(path.join(home, '.dshw-size.json')), SEED.size, 'size 恢复为迁移前内容（旧根）')
    assert.deepEqual(readJson(path.join(home, '.dshw-bubble.json')), SEED.bubble)
    assert.deepEqual(readJson(path.join(home, '.dshw-role-lines.json')), SEED.roleLines)
    assert.deepEqual(readJson(path.join(home, '.dshw-api.json')), SEED.api)
    assert.deepEqual(readJson(path.join(home, '.dshw-usage.json')), SEED.usage)
    assert.ok(fs.readFileSync(path.join(home, 'whale-roles', 'role_a', 'image.png')).equals(TINY_PNG), '角色素材回根')
    assert.ok(fs.readFileSync(path.join(home, 'whale-audio', 'audio_c1.wav')).equals(TINY_WAV), '音频素材回根')
    assert.ok(fs.readFileSync(path.join(home, 'whale-bubble-imgs', 'bimg_1.gif')).equals(TINY_GIF), '泡泡图素材回根')
    assert.ok(fs.existsSync(path.join(home, '.dshw-bubble.json.bak-2026-10-08T10-35-04-813Z')), '旧残留回根')
    assert.ok(fs.existsSync(path.join(home, 'whale-roles-backup-old', 'roles.json')), 'whale-roles-backup 回根')
    // 统一数据清除，但 backup/ 与 migration.json 保留
    for (const f of ['size.json', 'usage.json', 'usage-archive.json', 'turn.json', 'bubble.json', 'role-lines.json', 'api.json', 'roles', 'audio', 'bubble-imgs']) {
      assert.equal(fs.existsSync(path.join(W, f)), false, '统一数据应清除：' + f)
    }
    assert.equal(fs.existsSync(path.join(W, 'backup', 'legacy-files')), false, 'legacy-files 随回滚清理')
    assert.ok(fs.existsSync(path.join(W, 'backup', backupName, 'manifest.json')), '时间戳备份保留')
    assert.ok(fs.existsSync(path.join(W, 'migration.json')), 'migration.json 保留')
    // codex 不动
    assert.deepEqual(fs.readFileSync(codexPath), codexSnap, '回滚不得触碰 .dshw-codex.json')
    const st2 = unwrapStatus(readMigrationStatus(home))
    assert.equal(st2.status, 'rolled-back'); assert.equal(st2.version, 3)

    // 之后再次 ensureMigrated → 可重新迁移（新备份）
    const st3 = unwrapStatus(ensureMigrated(home))
    assert.equal(st3.version, 3); assert.equal(st3.status, 'done')
    assert.equal(fs.existsSync(path.join(W, 'size.json')), true, '回滚后可再次迁移')
    assert.ok(listBackupDirs(home).length >= 2, '再次迁移生成新备份')
    assert.ok(fs.readFileSync(path.join(W, 'roles', 'role_a', 'image.png')).equals(TINY_PNG))
  } finally { rmrf(home) }
})

test('v0.26 迁移 v3 CLI：默认迁移 + --status + --rollback 恢复旧布局', () => {
  const home = tmpHome()
  try {
    seedLegacy(home)
    const cli = path.join(REPO_ROOT, 'lib', 'migrate.mjs')
    const r1 = spawnSync(process.execPath, [cli, '--dsh-home', home], { encoding: 'utf8', timeout: 30000 })
    assert.equal(r1.status, 0, `CLI 迁移退出码 ${r1.status}: ${r1.stderr || r1.stdout}`)
    assert.ok(/迁移完成/.test(r1.stdout || ''), 'CLI 迁移应有可读输出')
    const st = unwrapStatus(readMigrationStatus(home))
    assert.equal(st.version, 3); assert.equal(st.status, 'done')
    assert.ok(fs.existsSync(path.join(home, 'whale-widget', 'size.json')))
    assert.ok(fs.readFileSync(path.join(home, 'whale-widget', 'roles', 'role_a', 'image.png')).equals(TINY_PNG))
    const rs = spawnSync(process.execPath, [cli, '--dsh-home', home, '--status'], { encoding: 'utf8', timeout: 30000 })
    assert.equal(rs.status, 0, rs.stderr || rs.stdout)
    assert.match(rs.stdout || '', /"version": 3/, '--status 应打印 v3 状态')
    const r2 = spawnSync(process.execPath, [cli, '--dsh-home', home, '--rollback', st.backupDir], { encoding: 'utf8', timeout: 30000 })
    assert.equal(r2.status, 0, `CLI 回滚退出码 ${r2.status}: ${r2.stderr || r2.stdout}`)
    assert.ok(/回滚|恢复/.test(`${r2.stdout || ''}${r2.stderr || ''}`), 'CLI 回滚应有可读输出')
    assert.deepEqual(readJson(path.join(home, '.dshw-size.json')), SEED.size, 'CLI 回滚恢复旧根文件')
    assert.equal(fs.existsSync(path.join(home, 'whale-widget', 'size.json')), false, 'CLI 回滚清除统一 size')
    assert.equal(unwrapStatus(readMigrationStatus(home)).status, 'rolled-back')
  } finally { rmrf(home) }
})

test('回滚校验原件、保留冲突与新增文件，并另存回滚前的改动', () => {
  const home = tmpHome()
  try {
    const data = path.join(home,'whale-widget')
    writeJson(path.join(home,'.dshw-usage.json'),{events:[{tokens:20}]})
    writeJson(path.join(data,'usage.json'),{events:[{tokens:12}]})
    writeJson(path.join(home,'.dshw-size.json'),{size:8})
    writeJson(path.join(home,'whale-roles','a.json'),{id:'a'})
    const result = ensureMigrated(home)
    assert.ok(result.layout.skipped.includes('.dshw-usage.json'))
    writeJson(path.join(data,'size.json'),{size:14})
    writeJson(path.join(data,'roles','b.json'),{id:'b'})
    const backup = path.join(backupBase(home),result.backupDir,'.dshw-size.json')
    const orig = fs.readFileSync(backup)
    writeJson(backup,{size:9})
    assert.equal(rollbackMigration(home).ok,false)
    assert.equal(readJson(path.join(data,'size.json')).size,14)
    fs.writeFileSync(backup,orig)
    const rb = rollbackMigration(home)
    assert.equal(rb.ok,true,rb.error)
    assert.equal(readJson(path.join(home,'.dshw-size.json')).size,8)
    assert.equal(readJson(path.join(home,'.dshw-usage.json')).events[0].tokens,20)
    assert.equal(readJson(path.join(data,'usage.json')).events[0].tokens,12)
    assert.equal(readJson(path.join(data,'roles','b.json')).id,'b')
    assert.equal(readJson(path.join(backupBase(home),rb.snapshot,'whale-widget','size.json')).size,14)
  } finally { rmrf(home) }
})

test('旧 Web 只补迁用量和归档，已有不同账本时不跨来源相加', () => {
  for (const source of ['none','root','other','same']) {
    const home=tmpHome()
    try {
      const web=path.join(home,'profiles','web'),data=path.join(home,'whale-widget')
      const old={events:[{tokens:20,ts:2}]}
      if (source === 'root') writeJson(path.join(home,'.dshw-usage.json'),{events:[{tokens:9}]})
      else ensureMigrated(home)
      if (source==='other' || source==='same') writeJson(path.join(data,'usage.json'),source==='same'?old:{events:[{tokens:9}]})
      writeJson(path.join(web,'.dshw-usage.json'),old)
      writeJson(path.join(web,'.dshw-usage-archive.json'),{events:[{tokens:30,ts:1}]})
      writeJson(path.join(web,'.dshw-size.json'),{size:99})
      ensureMigrated(home)
      ensureMigrated(home)
      const allowed = source==='none' || source==='same'
      assert.equal(readJson(path.join(data,'usage.json')).events[0].tokens,allowed?20:9)
      assert.equal(fs.existsSync(path.join(data,'usage-archive.json')),allowed)
      assert.equal(fs.existsSync(path.join(web,'.dshw-size.json')),true)
      assert.equal(fs.existsSync(path.join(data,'size.json')),false)
    } finally { rmrf(home) }
  }
})

test('早期 Web 测试版先写了不含归档的累计，补迁时只重建同源的完整明细',async()=>{
  const {initializeTotals,syncTotals}=await import('../lib/token-totals.mjs')
  const home=tmpHome()
  try {
    const day='2026-01-10'
    const old={date:day,events:[{tokens:20,ts:2,day}]}
    const now={date:day,events:[...old.events,{tokens:15,ts:3,day}]}
    initializeTotals(now,[],day)
    const data=path.join(home,'whale-widget')
    writeJson(path.join(data,'usage.json'),now)
    writeJson(path.join(home,'profiles/web/.dshw-usage.json'),old)
    writeJson(path.join(home,'profiles/web/.dshw-usage-archive.json'),{events:[{tokens:30,ts:1,day}]})
    const m=ensureMigrated(home)
    const ledger=readJson(path.join(data,'usage.json'))
    assert.equal(syncTotals(ledger,day,()=>readJson(path.join(data,'usage-archive.json')).events).all.total,65)
    assert.equal(readJson(path.join(backupBase(home),m.backupDir,'before-archive-usage.json')).lifetime.all.total,35)
  } finally {rmrf(home)}
})

await run({ name: 'host-migrate' })
