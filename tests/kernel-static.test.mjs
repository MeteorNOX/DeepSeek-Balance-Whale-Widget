// whale-widget.js（内核）静态检查：生命周期/API/菜单/新特性标记/ES5/不碰 body/无 /dsh-whale/ 硬编码。
// 按 lead 裁决：内核中 document.body.appendChild 与 `/dsh-whale/`（含注释）都必须 0 处。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test, run, installFatalHandlers, ASSETS } from './harness.mjs'
import { stripComments, stripForStructure, countOccurrences, nodeCheck, extractFunctionBody } from './static-util.mjs'

installFatalHandlers()
const KERNEL = `${ASSETS}/whale-widget.js`
const src = fs.readFileSync(KERNEL, 'utf8')
const code = stripComments(src)
const struct = stripForStructure(src)

test('kernel: node --check 通过', () => {
  const r = nodeCheck(KERNEL)
  assert.equal(r.ok, true, r.stderr)
})

test('kernel: 无 document.body.appendChild（全文件 0 处）；不向 body 增删节点', () => {
  assert.equal(countOccurrences(src, 'document.body.appendChild'), 0, '全文件（含注释）不得出现 document.body.appendChild')
  assert.equal(countOccurrences(code, 'document.body.appendChild'), 0)
  assert.equal(countOccurrences(code, 'document.body.append('), 0)
  assert.equal(countOccurrences(code, 'document.body.insertBefore'), 0)
  assert.equal(countOccurrences(code, 'document.body.removeChild'), 0)
  assert.equal(countOccurrences(code, 'document.body.prepend'), 0)
  assert.equal(countOccurrences(code, 'document.body.replaceChild'), 0)
  // 浮层 layer：固定在 container 内，且 dshwBodyAppend 函数体内不出现 document.body
  assert.ok(code.includes('dshwv-layer'), '应存在 container 内浮层 .dshwv-layer')
  const appendBody = extractFunctionBody(code, 'dshwBodyAppend')
  assert.ok(appendBody, '应存在 dshwBodyAppend 登记器')
  assert.equal(appendBody.includes('document.body'), false, 'dshwBodyAppend 不得挂到 document.body')
  assert.equal(appendBody.includes('appendChild'), true, 'dshwBodyAppend 应在登记器内 append 到自己的 layer')
  assert.match(appendBody, /layer|container|root/i, 'dshwBodyAppend 应挂到 layer/container/root')
  assert.equal(appendBody.includes('createElement'), true, 'dshwBodyAppend 应自行创建（或懒创建）层元素，不再依赖旧 body 容器')
})

test('kernel: 无 /dsh-whale/ 硬编码（全文件含注释 0 处）；dshwUrl 用相对 base', () => {
  assert.equal(countOccurrences(src, '/dsh-whale/'), 0, '全文件（含注释）不得出现 /dsh-whale/ 子串')
  assert.equal(countOccurrences(code, '/dsh-whale/'), 0)
  assert.match(code, /function\s+dshwUrl\s*\(/)
  assert.ok(code.includes('__dshWhaleBase'), 'dshwUrl 应优先用 window.__dshWhaleBase')
  assert.match(code, /new URL\(\s*['"]dsh-whale\/['"]\s*,\s*document\.baseURI\s*\)/, '兜底应相对 document.baseURI 计算 base')
  // URL 构造处不得残留直接 fetch 硬编码路径
  assert.doesNotMatch(code, /fetch\(\s*['"]['"]\s*\+\s*['"]dsh-whale\//, '不应拼接带前导斜杠的旧路径')
})

test('kernel: __dshWhaleKernel 暴露 mount/unmount/isMounted/widget 及全部 widget 方法', () => {
  assert.match(code, /window\.__dshWhaleKernel\s*=/)
  for (const key of ['mount', 'unmount', 'isMounted']) {
    assert.match(code, new RegExp(`\\b${key}\\s*:\\s*function|\\b${key}\\s*:\\s*\\(`), `kernel API 缺少 ${key}`)
  }
  for (const m of ['triggerPress', 'triggerRelease', 'triggerBeat', 'triggerTyping', 'setText', 'getState', 'getRoot']) {
    assert.match(code, new RegExp(`\\b${m}\\s*:\\s*function|\\b${m}\\s*:\\s*\\(`), `widget API 缺少 ${m}`)
  }
  assert.match(code, /\bwidget\s*:\s*\{/, 'kernel API 缺少 widget 对象')
})

test('kernel: 菜单回退——保留 透明度/MOD，音效与气泡入口回主菜单，不再挂 全局音量/更多设置、不再调 __dshWhaleOpenSettings', () => {
  const order = [...code.matchAll(/menuBox\.appendChild\((\w+)\)/g)].map((m) => m[1])
  assert.ok(order.length >= 10, `menuBox 挂载项过少: ${order.join(',')}`)
  const idx = (name) => order.indexOf(name)
  for (const r of ['rowRole', 'row1', 'rowOpacity', 'row2', 'row6', 'rowSnap', 'rowHide', 'rowRes', 'rowMod']) {
    assert.ok(idx(r) >= 0, `主菜单应挂载 ${r}（当前: ${order.join(',')}）`)
  }
  assert.equal(idx('row9'), -1, '「避让滚动条」行不得再挂到主菜单（已移入吸附与翻转弹窗）')
  assert.ok(idx('rowOpacity') < idx('rowMod'), '透明度应排在 MOD 之前')
  assert.ok(idx('row2') > idx('rowOpacity') && idx('row2') < idx('rowSnap'), 'row2（音效与提示）应在透明度之后、rowSnap 之前')
  assert.ok(idx('row6') > idx('row2') && idx('row6') < idx('rowSnap'), 'row6（气泡全局开关）应在 row2 之后、rowSnap 之前')
  assert.ok(idx('rowMod') > idx('rowRes'), 'MOD 应排在资源管理之后')
  for (const r of ['rowVol', 'rowMore', 'row7']) assert.equal(idx(r), -1, `旧行 ${r} 不得再挂到主菜单（当前: ${order.join(',')}）`)
  // v0.12 弹窗顺序（用户要求）：标题 → 避让滚动条 → 翻转线（对话界面）→ 吸附全局开关小节（dshwvFoldEntry，默认收起）→ 预览
  assert.match(code, /snapCard\.appendChild\(row9\)[\s\S]*snapCard\.appendChild\(snapFlipRow\)[\s\S]*dshwvFoldEntry\(snapCard, '吸附全局开关'/, 'row9 后先挂翻转线行，再挂「吸附全局开关」折叠入口')
  assert.match(code, /dshwvFoldEntry\(snapCard, '吸附全局开关'[\s\S]*snapFold\.body\.appendChild\(snapCands\)[\s\S]*collapseSet\(snapFold\.body, false, true\)/, '吸附全局开关小节默认收起')
  assert.match(code, /row9\.style\.background\s*=\s*'rgba\(32,49,112,\.05\)'/, '避让滚动条行背景应参考提示与音效设置小节（rgba(32,49,112,.05)）')
// 吸附开关折叠体位于翻转线之后、预览之前；v0.10 不再有档位单选；v0.11 小节默认收起
assert.match(code, /collapseSet\(snapFold\.body, false, true\)[\s\S]*snapCard\.appendChild\(snapGrid\)/, '吸附开关折叠体（默认收起）在预览之前')
  assert.match(code, /snapFlipRow\.style\.background\s*=\s*'rgba\(32,49,112,\.05\)'/, '翻转线行背景应与避让滚动条行同色')
  assert.match(code, /snapFlipRow\.style\.justifyContent\s*=\s*'flex-start'/, '翻转线行应左对齐')
  assert.match(code, /row9\.style\.margin\s*=\s*'0 0 6px'/, '避让滚动条行与吸附开关之间间距应缩小')
  assert.equal(countOccurrences(code, 'snapModes'), 0, 'v0.10 不再保留比例/像素/关闭档位单选')
  assert.equal(countOccurrences(code, 'snapRuleHint'), 0, 'v0.10 不再显示吸附规则长说明')
  assert.equal(countOccurrences(src, '__dshWhaleOpenSettings'), 0, '内核不得再出现 __dshWhaleOpenSettings（含注释）')
  assert.equal(countOccurrences(code, 'openSettings'), 0, '内核不得再调用 openSettings')
  assert.equal(code.includes('更多设置'), false, '主菜单不再有「更多设置」行')
  assert.equal(code.includes('全局音量'), false, '主菜单不再有「全局音量」行')
  for (const label of ['角色', '大小', '透明度', '音效与提示', '气泡全局开关', '避让滚动条', '吸附与翻转', '隐藏菜单按钮', '资源管理', 'MOD 管理', '小鲸鱼记账', '版号']) {
    assert.ok(code.includes(label), `缺少菜单文案: ${label}`)
  }
  assert.match(code, /soundPanelBtn\.addEventListener\('click',[^\n]*openSoundSettingsPanel\(\)/, 'row2 音效入口应打开旧音效面板')
  assert.match(code, /bubbleCustomBtn\.addEventListener\('click',[^\n]*openBubbleEditor\(\)/, 'row6 气泡入口应打开旧气泡编辑器')
  assert.match(code, /function\s+openSoundSettingsPanel\s*\(/, '应保留旧音效面板函数')
  assert.match(code, /function\s+openBubbleEditor\s*\(/, '应保留旧气泡编辑器函数')
})

test('kernel: MOD 管理为居中弹窗（保留 dshwModDrawerEnsure）——图片/首字回退、悬停简介/上浮/单行渐隐/标题滚动、启用/编辑/删除', () => {
  assert.match(code, /function\s+dshwModDrawerEnsure\s*\(/, '应保留 dshwModDrawerEnsure')
  assert.match(code, /function\s+dshwModBuildCard\s*\(/, '应有 MOD 卡片构建')
  assert.match(code, /modOpenBtn\.addEventListener\('click',[^\n]*toggleModDrawer\(\)/, 'MOD 行按钮应打开管理弹窗')
  assert.match(code, /'\.dshwv-modmask\{[^']*position:fixed[^']*display:none[^']*align-items:center[^']*justify-content:center[^']*'/, 'MOD 遮罩应 fixed 全屏并 flex 居中')
  assert.match(code, /'\.dshwv-moddrawer\{[^']*position:relative[^']*width:min\(420px,92vw\)[^']*'/, 'MOD 弹窗应作为遮罩子元素相对居中（脱离 fixed 偏移）')
  assert.match(code, /modMaskEl\.appendChild\(modDrawerEl\)/, 'MOD 弹窗应挂在遮罩内')
  assert.match(code, /dshwFadeShow\(modMaskEl,\s*'flex'\)/, 'MOD 打开应走公共渐显')
  assert.match(code, /dshwFadeHide\(modMaskEl,\s*function \(\) \{ if \(modMaskEl\) modMaskEl\.style\.display = 'none' \}\)/, 'MOD 关闭应走公共渐隐后再隐藏')
  assert.match(code, /setAttribute\('role',\s*'dialog'\)/, '应声明 dialog 角色')
  assert.match(code, /setAttribute\('aria-modal',\s*'true'\)/, '应声明 aria-modal')
  assert.match(code, /setAttribute\('aria-label',\s*'MOD 管理'\)/, '弹窗应有可访问名「MOD 管理」')
  assert.ok(code.includes("modTitleEl.textContent = 'MOD 管理'"), '标题应为「MOD 管理」')
  for (const cls of ['dshwv-modcard', 'dshwv-modavatar', 'dshwv-modavatar-fb', 'dshwv-modname', 'dshwv-moddesc', 'dshwv-modactions', 'dshwv-modicon']) {
    assert.ok(code.includes(cls), `缺少 MOD 卡片类 ${cls}`)
  }
  assert.match(code, /\.dshwv-modcard:hover\s+\.dshwv-moddesc[^']*opacity:1/, '简介应在悬停卡片时渐显（opacity 过渡）')
  assert.match(code, /\.dshwv-modcard:hover\s+\.dshwv-modname[^']*translateY\(-10px\)/, '悬停时标题应上浮，为简介让位')
  assert.match(code, /\.dshwv-modname\{[^']*white-space:nowrap[^']*mask-image/, 'MOD 名称应单行显示、超长渐隐')
  assert.match(code, /\.dshwv-moddesc\{[^']*white-space:nowrap[^']*mask-image/, 'MOD 简介应单行显示、超长渐隐')
  assert.match(code, /makeNameCell\('dshwv-modname'/, 'MOD 名称应使用可滚动名称轨道（悬停循环滚动）')
  assert.match(code, /bindNameMarquee\(card,\s*nm\)/, 'MOD 卡片应绑定悬停名称滚动')
  assert.match(code, /descTxt\.split\(\/\\r\?\\n\/\)\[0\]/, '简介含换行时只取第一行')
  assert.match(code, /dshwModInitial\s*\(/, '应支持首字回退')
  assert.match(code, /dshwModImageSrc\s*\(/, '应支持 MOD 图片')
  assert.ok(code.includes("document.createElement('img')"), '应渲染 MOD 图片')
  assert.match(code, /function\s+dshwModSetEnabled\s*\(/, '应有启用/停用函数')
  assert.match(code, /function\s+dshwModOpenEdit\s*\(/, '应有编辑入口')
  assert.match(code, /function\s+dshwModDelete\s*\(/, '应有删除入口')
  const openEdit = extractFunctionBody(code, 'dshwModOpenEdit')
  assert.match(openEdit, /mountSettings\s*\(\s*id\s*,\s*modEditWrap\s*\)/, '编辑应通过 runtime.mountSettings 挂载 MOD 设置')
  const del = extractFunctionBody(code, 'dshwModDelete')
  assert.match(del, /dshwModSetEnabled\(id, false\)/, '禁用应走保留设置的开关')
  assert.doesNotMatch(del, /clearSettings/, '禁用后必须保留设置')
  assert.match(extractFunctionBody(code,'saveConfig'), /delete out\.mods/, '普通设置保存不得写回过时的 MOD 快照')
  assert.match(code, /\.subscribe\s*\(/, '应订阅 MOD runtime 变化以刷新弹窗')
  assert.match(code, /addEventListener\('dshw:mods-changed'/, '应监听 dshw:mods-changed 刷新')
  // v0.24b（task-30 P1-5）：Esc 改为按可见层从高到低分层分派；MOD 抽屉层「开着才关，未开时不透传下层」
  assert.match(code, /e\.key !== 'Escape'/, 'Esc 分层分派应先过滤非 Escape 键')
  assert.ok(
    /if \(modMaskEl && modMaskEl\.style\.display !== 'none'\) \{[\s\S]{0,120}?if \(!modDrawerOpen\) return[\s\S]{0,80}?closeModDrawer\(\)/.test(code),
    'Esc 应关闭 MOD 弹窗（分层分派：MOD 可见且抽屉开着 → closeModDrawer）'
  )
  assert.match(code, /e\.target === modMaskEl/, '点遮罩应关闭 MOD 弹窗')
})

test('kernel: MOD 管理文案改为「禁用」、标题旁打开文件夹按钮、加载转圈图标、MOD 设置默认样式', () => {
  // 禁用保留设置，文案统一为「禁用」
  assert.ok(code.includes('禁用该 MOD？'), '确认文案应为「禁用该 MOD？」')
  assert.ok(code.includes('已禁用 MOD'), '成功提示应为「已禁用 MOD」')
  assert.ok(code.includes('禁用 MOD 失败'), '失败提示应为「禁用 MOD 失败」')
  assert.equal(code.includes("dshwModIconSvg('trash')"), false, '不应再用垃圾桶图标')
  assert.match(code, /dshwModIconSvg\('disable'\)/, '卡片按钮应使用禁用图标')
  assert.match(code, /dshwModIconSvg\('folder'\)/, '标题旁应使用文件夹图标')
  // 卡片内不再出现「删除」文案（函数名 dshwModDelete 保留以兼容测试/调用）
  const card = extractFunctionBody(code, 'dshwModBuildCard')
  assert.ok(card, '应能提取 dshwModBuildCard')
  assert.equal(card.includes('删除'), false, 'MOD 卡片不应再出现「删除」文案')

  // 标题旁打开文件夹按钮
  assert.ok(code.includes('modFolderBtn'), '应有打开文件夹按钮引用')
  assert.ok(code.includes("modFolderBtn.className = 'dshwv-modfolder'"), '文件夹按钮应有类名')
  assert.match(code, /modFolderBtn\.addEventListener\('click',[^\n]*dshwModOpenFolder\(\)/, '点击打开文件夹应调用 dshwModOpenFolder')
  assert.match(code, /function\s+dshwModOpenFolder\s*\(/, '应有 dshwModOpenFolder 函数')
  assert.match(code, /fetch\(dshwUrl\('mods-folder\.json'\)/, '打开文件夹应 POST mods-folder.json 路由')
  const ensure = extractFunctionBody(code, 'dshwModDrawerEnsure')
  assert.ok(ensure.includes('head.appendChild(modFolderBtn)'), '文件夹按钮应插入标题栏')
  const openEdit = extractFunctionBody(code, 'dshwModOpenEdit')
  assert.match(openEdit, /modFolderBtn\.style\.display = 'none'/, '编辑视图应隐藏文件夹按钮')
  const closeEdit = extractFunctionBody(code, 'dshwModCloseEdit')
  assert.match(closeEdit, /modFolderBtn\.style\.display = ''/, '返回列表应恢复文件夹按钮')

  // 标题旁刷新 MOD 列表按钮
  assert.ok(code.includes('modRefreshBtn'), '应有刷新按钮引用')
  assert.ok(code.includes("modRefreshBtn.className = 'dshwv-modrefresh'"), '刷新按钮应有类名')
  assert.match(code, /modRefreshBtn\.addEventListener\('click',[^\n]*dshwModRefreshList\(\)/, '点击刷新应调用 dshwModRefreshList')
  assert.match(code, /function\s+dshwModRefreshList\s*\(/, '应有 dshwModRefreshList 函数')
  assert.match(ensure, /head\.appendChild\(modRefreshBtn\)/, '刷新按钮应插入标题栏')
  assert.match(openEdit, /modRefreshBtn\.style\.display = 'none'/, '编辑视图应隐藏刷新按钮')
  assert.match(closeEdit, /modRefreshBtn\.style\.display = ''/, '返回列表应恢复刷新按钮')
  assert.match(code, /rt\.refresh\(\)/, '刷新应调用 runtime.refresh')

  // 加载提示：转圈图标替代文字
  assert.ok(code.includes('dshwv-modloading'), '应有加载转圈样式类')
  assert.ok(code.includes('dshwvModSpin'), '应有旋转动画 keyframes')
  assert.ok(code.includes('dshwv-modloading-out'), '应有加载圈淡出类')
  assert.match(code, /dshwv-modloading\.dshwv-modloading-out\{[^']*opacity:0[^']*max-height:0/, '加载圈应渐隐并收起高度，让下方内容平滑上移')
  assert.ok(code.includes('MutationObserver'), '应监听内容出现以结束加载圈')
  assert.match(openEdit, /dshwv-modloading/, '加载提示应使用转圈类')
  assert.equal(openEdit.includes('正在加载 MOD 设置…'), false, '加载提示不再显示文字行')
  assert.match(openEdit, /dshwv-modloading svg|role', 'status'/, '加载提示应为状态元素')
  assert.ok(code.includes('该 MOD 没有可配置项，启用后即可直接使用。'), '加载结束仍应提示无可配置项')

  // MOD 设置默认样式：零特异性 :where 作用域，沿用挂件配色
  assert.ok(code.includes(':where(.dshwv-modsetwrap) :where(.dshw-mod-schema-form)'), '应提供 MOD 自动表单默认样式')
  assert.ok(code.includes(':where(.dshwv-modsetwrap) :where(.dshw-mod-schema-row)'), '应提供 MOD 表单行默认样式')
  assert.ok(code.includes(':where(.dshwv-modsetwrap) :where(input[type="text"]'), '应提供 MOD 输入框默认样式')
  assert.ok(!code.includes('.dshw-mod-sample-pulse'), '不应残留已移除示例的样式')
  assert.ok(code.includes('#203170') && code.includes('#f8fafd'), '默认样式应沿用挂件配色')
  // 原生 number 微调箭头隐藏 + 暗色模式焦点环沿用挂件配色
  assert.match(code, /::-webkit-inner-spin-button/, '应隐藏 number 原生上/下微调箭头')
  assert.match(code, /::-webkit-outer-spin-button/, '应隐藏 number 原生上/下微调箭头（outer）')
  assert.match(code, /appearance:\s*textfield/, 'number 输入应为 textfield 外观')
  assert.match(code, /:where\(\.dshwv-modsetwrap\)[^\n]*:focus\{[^\n]*outline:none!important/, 'MOD 设置输入应覆盖默认黑色焦点外框')
  assert.match(code, /:where\(\.dshwv-modsetwrap\)[^\n]*:focus-visible\{/, 'MOD 设置输入应有 focus-visible 样式')
  assert.match(code, /color-scheme:\s*light/, 'MOD 设置区应使用 light 原生控件配色，避免暗色模式变黑')
})

test('kernel: 按压视觉修复——松手立即复位（无延迟定时器；短按先提交压扁起点再回弹）', () => {
  assert.match(code, /var\s+PRESS_VISUAL_TAP_MS\s*=\s*\d+/, '应有短按阈值常量')
  const up = extractFunctionBody(code, 'pressUp')
  assert.ok(up, '应存在 pressUp')
  assert.equal(up.includes('setTimeout'), false, 'pressUp 不得用定时器延迟回弹')
  assert.equal(up.includes('requestAnimationFrame'), false, 'pressUp 不得用 rAF 延迟回弹')
  assert.ok(up.includes("body.style.transform = 'scaleY(1) scaleX(1)'"), '松手应立即复位为 scaleY(1) scaleX(1)')
  assert.match(up, /pressVisualStartedAt < PRESS_VISUAL_TAP_MS/, '短按需判断是否不足阈值')
  assert.match(up, /body\.style\.transform = pressTransform/, '短按先提交当前按压幅度的起点')
  assert.match(up, /void body\.offsetWidth/, '应先提交样式（读 offsetWidth）再复位')
  assert.equal(countOccurrences(code, 'pressVisualReleaseT'), 0, '旧延迟回弹定时器标记应移除')
  const down = extractFunctionBody(code, 'pressDown')
  assert.match(down, /pressVisualStartedAt = performance\.now\(\)/, '按压应记录起始时间')
  assert.match(down, /body\.style\.transform = SQUISH/, '按压应压扁')
})

test('kernel: 4.2 随机泡泡（kind:random + entries）、4.3 durationMs/deadline/visibilitychange、4.4 token 模块标记', () => {
  assert.ok(code.includes("'random'") || code.includes('"random"'), '应含 random 类型')
  assert.ok(code.includes('entries'), '随机泡泡新结构应有 entries')
  assert.match(code, /\bentries\s*:/, '应存在 entries 结构定义/读取')
  assert.ok(code.includes('durationMs'), '应支持 durationMs')
  assert.ok(code.includes('durationDefaultMs'), '应读取全局 durationDefaultMs')
  assert.ok(code.includes('deadline'), '应按 deadline 计算泡泡关闭')
  assert.ok(code.includes('visibilitychange'), '应监听 visibilitychange 立即检查到期')
  assert.ok(code.includes('token-usage.json'), 'token 模块应读取 token-usage.json')
  assert.ok(code.includes("'token'") || code.includes('"token"'), '应支持 token 模块类型')
  assert.ok(code.includes('showBreakdown'), 'token 模块应有 showBreakdown 字段')
  assert.ok(code.includes('showCost'), 'token 模块应有 showCost 字段')
  assert.match(code, /scope/, 'token 模块应有 scope 字段')
  assert.ok(code.includes('last-turn.json'), '应兼容 last-turn.json 的 usage 降级')
})

test('kernel: MOD 钩子（事件总线 8 类事件 + widget API + settings-changed 监听）', () => {
  assert.ok(code.includes('__dshWhaleEventBus'), 'kernel 应通过 window.__dshWhaleEventBus 发事件')
  for (const ev of ['press', 'release', 'turnEnd', 'cost', 'balance', 'theme', 'settings', 'bubble']) {
    assert.ok(new RegExp(`['"]${ev}['"]`).test(code), `事件总线应发布 ${ev}`)
  }
  assert.ok(code.includes("'dshw:settings-changed'") || code.includes('"dshw:settings-changed"'), '应监听 dshw:settings-changed')
  assert.match(code, /addEventListener\(\s*['"]dshw:settings-changed['"]/, '应注册 dshw:settings-changed 监听')
})

test('kernel: 旧模型面板自定义 HTTP 全手填（请求/响应字段、回填、保存载荷、探针、redirect 提示）', () => {
  const panel = extractFunctionBody(code, 'openApiModelPanel')
  assert.ok(panel, '应存在 openApiModelPanel')
  // 旧子菜单入口：记账 → 模型 → 密钥 / 接口 → openApiModelPanel(modelId)
  assert.match(code, /apiBtn\('密钥 \/ 接口',[^\n]*openApiModelPanel\(modelId\)/, '旧子菜单「密钥 / 接口」应能打开模型面板')
  // 请求区块：全部手填
  for (const label of ['请求设置', '响应解析', 'JSON 路径', '请求方法', '请求地址', '超时(ms)', '发送凭据', '自定义地址', '请求头', '查询参数', '请求体类型', '请求体']) {
    assert.ok(panel.includes(label), `模型面板缺少字段/文案: ${label}`)
  }
  for (const m of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']) {
    assert.ok(panel.includes(`['${m}', '${m}']`), `请求方法下拉应含 ${m}（与 host API_METHODS 对齐）`)
  }
  for (const bt of ['json', 'form', 'raw', 'none']) {
    assert.ok(new RegExp(`\\['${bt}', '`).test(panel), `请求体类型下拉应含 ${bt}`)
  }
  // 请求头/查询参数：动态行编辑器
  assert.match(panel, /makeKvEditor\(preq\.headers \|\| \[\][^\n]*'\+ 添加请求头'\)/, '请求头应为动态行编辑器')
  assert.match(panel, /makeKvEditor\(preq\.query \|\| \[\][^\n]*'\+ 添加查询参数'\)/, '查询参数应为动态行编辑器')
  // 响应映射 8 字段
  for (const label of ['余额字段', '币种字段', '列表路径', '单项余额', '单项币种', '总量字段', '已用字段', '数值乘数']) {
    assert.ok(panel.includes(label), `响应映射缺少字段: ${label}`)
  }
  for (const k of ['balance', 'currency', 'items', 'itemBalance', 'itemCurrency', 'total', 'used', 'scale']) {
    assert.ok(panel.includes(`respInput('${k}'`) || panel.includes(`'${k}'`), `响应映射应含 ${k}`)
  }
  // 回填：显式 request 优先，否则 derived；新建用模板 derivedRequest/derivedResponse；response 同理
  assert.match(panel, /m\.requestExplicit && m\.request/, '编辑态应优先回填显式 request')
  assert.match(panel, /m\.derivedRequest/, '编辑态回填应兼容 host 派生的 derivedRequest')
  assert.match(panel, /m\.derivedResponse/, '编辑态回填应兼容 host 派生的 derivedResponse')
  assert.match(panel, /tpl0 && tpl0\.derivedRequest/, '新建态应按模板 derivedRequest 预填')
  assert.match(panel, /tpl0 && tpl0\.derivedResponse/, '新建态应按模板 derivedResponse 预填')
  // 发送凭据勾选（默认 false 语义由 host 门禁兜底；UI 有 checkbox 且随回填）
  assert.match(panel, /sendCred\.type = 'checkbox'/, '发送凭据应为 checkbox')
  assert.match(panel, /sendCred\.checked = /, '发送凭据勾选态应随回填设置')
  // 模板切换重置未保存草稿
  assert.match(panel, /function applyTpl\(\)/, '新增态应有模板切换回填')
  assert.match(panel, /tplSel\.addEventListener\('change', applyTpl\)/, '切换模板应重置请求/响应草稿')
  // 保存载荷：显式手填 request/response（含 headers/query 数组、bodyType、body、timeoutMs、sendCredentials、redirect:'error'），
  // 不携带 derivedFromLegacy；旧字段保留
  const collect = extractFunctionBody(code, 'collect')
  assert.ok(collect, '面板内应有 collect()')
  assert.match(collect, /action:\s*'save'/, '保存 action 应为 save')
  assert.match(collect, /delete req\.derivedFromLegacy/, '请求不得携带 derivedFromLegacy')
  assert.match(collect, /req\.method = methodSel\.value/, '请求应显式带 method')
  assert.match(collect, /req\.url = url/, '请求应显式带 url')
  assert.match(collect, /req\.headers = hdrEd\.read\(\)/, '请求应显式带 headers 数组')
  assert.match(collect, /req\.query = queryEd\.read\(\)/, '请求应显式带 query 数组')
  assert.match(collect, /req\.bodyType = bodyType/, '请求应显式带 bodyType')
  assert.match(collect, /req\.body = bodyType === 'none' \? '' : String\(bodyInp\.value/, '请求应显式带 body（none 时为空串）')
  assert.match(collect, /req\.timeoutMs = [^\n]*Math\.min\(120000, Math\.max\(100, tmo\)\)/, 'timeoutMs 应夹紧到 100–120000')
  assert.match(collect, /req\.sendCredentials = !!sendCred\.checked/, '请求应显式带 sendCredentials')
  assert.match(collect, /req\.redirect = 'error'/, "请求应固定 redirect:'error'")
  assert.match(collect, /request: req/, '保存载荷应带 model.request')
  assert.match(collect, /response: resp/, '保存载荷应带 model.response')
  assert.match(collect, /keys = \['balance', 'currency', 'items', 'itemBalance', 'itemCurrency', 'total', 'used', 'scale'\]/, 'response 应覆盖 8 个映射字段')
  for (const f of ['name:', 'provider:', 'currency:', 'keyRef:', 'baseUrl:', 'allowCustomHost:', 'params:', 'matchIds:', 'price:', 'id:']) {
    assert.ok(collect.includes(f), `保存载荷应保留旧字段 ${f}`)
  }
  assert.match(collect, /body\.model\.sendCredentials = !!\(req && req\.sendCredentials\)/, '顶层 sendCredentials 应与显式请求同步（兼容旧 host 字段）')
  // 保存/删除后刷新模型列表；探针保留
  const save = extractFunctionBody(code, 'saveModel')
  assert.ok(save, '面板内应有 saveModel()')
  assert.match(save, /postApiModels\(collect\(\), function/, '保存应发 collect() 的载荷')
  assert.match(save, /postApiModels\(\{ action: 'probe', id: savedId \}/, '保存并测试应对已保存模型发 probe')
  assert.match(save, /refreshModelList\(\)/, '保存后应刷新模型列表')
  // 新建模型缺请求地址应阻止保存并提示（编辑态允许清空 URL 退回旧配置）
  assert.match(save, /if \(isNew && !reqUrl\)/, '新建态应校验请求地址非空')
  assert.match(save, /请先填写请求地址（不能为空）/, '新建态缺 URL 应提示错误')
  assert.match(save, /urlInp\.focus\(\)/, '缺 URL 应聚焦请求地址输入框')
  assert.match(panel, /apiBtn\('测试连通性'/, '编辑态应保留测试连通性按钮')
  assert.match(panel, /postApiModels\(\{ action: 'probe', id: m\.id \}/, '测试连通性应对当前模型发 probe')
  assert.match(panel, /'保存并测试'/, '应保留保存并测试按钮')
  assert.match(panel, /'删除模型'/, '编辑态应保留删除模型按钮')
  // redirect 只读提示（无输入控件）
  assert.match(panel, /重定向[^'\n]{0,90}(error|不跟随)/, '面板应有「重定向固定 error / 不跟随 3xx」只读提示')
  assert.equal(/redirectInp|redirectSel|redirectInput/.test(panel), false, 'redirect 不应有可编辑输入控件')
})

test('kernel: 纯 ES5（无 import/export/class/let/const/箭头函数/模板字符串/async）', () => {
  assert.doesNotMatch(struct, /(^|\n)\s*import\s+/)
  assert.doesNotMatch(struct, /(^|\n)\s*export\s+/)
  assert.doesNotMatch(struct, /\bclass\s+[A-Za-z_$]/)
  assert.doesNotMatch(struct, /\b(?:let|const)\s+[A-Za-z_$[{]/)
  assert.doesNotMatch(struct, /=>/)
  assert.doesNotMatch(struct, /\basync\s+function\b/)
  assert.doesNotMatch(struct, /\bawait\s+/)
  // 模板字符串：去注释后保留字符串原文，不应出现反引号
  assert.equal(code.includes('`'), false, '不应使用模板字符串')
  assert.equal(struct.includes('`'), false)
  assert.doesNotMatch(struct, /\?\./, '不应使用可选链')
  assert.doesNotMatch(struct, /\?\?/, '不应使用空值合并')
})

test('kernel: 老菜单/老弹窗渐显渐隐（与 MOD 弹窗同款）工具与样式', () => {
  // 所有弹窗/菜单共用的 fade 关键帧与工具类（MOD 管理弹窗同样走这一套）
  for (const s of ['@keyframes dshwvFadeIn', '@keyframes dshwvFadeOut', '.dshwv-fade-in', '.dshwv-fade-out', '.dshwv-fade-closing']) {
    assert.ok(code.includes(s), `缺少渐显渐隐样式: ${s}`)
  }
  for (const s of [
    '.dshwv-fade-in{animation:dshwvFadeIn .12s ease-out both}',
    '.dshwv-fade-in > *{animation:dshwvPopIn .16s cubic-bezier(.22,.8,.3,1) both}',
    '.dshwv-fade-out{animation:dshwvFadeOut .12s ease-in both;pointer-events:none!important}',
    '.dshwv-fade-out > *{animation:dshwvPopOut .1s ease-in both;pointer-events:none!important}',
  ]) {
    assert.ok(code.includes(s), `渐显渐隐节奏应加快并与 MOD 弹窗统一: ${s}`)
  }
  assert.match(code, /'\.dshwv-modmask\{[^']*display:none[^']*align-items:center[^']*justify-content:center/, 'MOD 遮罩应以 flex 居中承载弹窗')
  assert.match(code, /modMaskEl\.appendChild\(modDrawerEl\)/, 'MOD 弹窗应位于遮罩内以复用 > * 子元素动画')
  assert.match(code, /dshwFadeShow\(modMaskEl,\s*'flex'\)/, 'MOD 管理弹窗打开应使用与老菜单相同的渐显')
  assert.match(code, /dshwFadeHide\(modMaskEl,/, 'MOD 管理弹窗关闭应使用与老菜单相同的渐隐')
  // 公共 helper
  for (const f of ['dshwFadeShow', 'dshwFadeHide', 'dshwFadeDetach', 'dshwDropAnimClose', 'dshwDropAnimCancel']) {
    assert.match(code, new RegExp(`function\\s+${f}\\s*\\(`), `缺少渐显渐隐工具函数: ${f}`)
  }
  // 静态遮罩：打开用 FadeShow、关闭用 FadeHide（以资源管理为例）
  assert.match(code, /dshwFadeShow\(resMaskEl\)/, '资源管理遮罩打开应渐显')
  assert.match(code, /dshwFadeHide\(resMaskEl, function \(\) \{ if \(resMaskEl\) resMaskEl\.style\.display = 'none' \}\)/, '资源管理遮罩关闭应渐隐后再隐藏')
  // 动态遮罩：关闭走 FadeDetach
  assert.match(code, /dshwFadeDetach\(mask\)/, '动态遮罩关闭应渐隐后再摘除')
  // 下拉/浮层列表：收起走 dshwv-fade-closing
  assert.match(code, /dshwDropAnimClose\(rolePanel,/, '角色列表面板关闭应带渐隐')
  assert.match(code, /dshwDropAnimClose\(audioGroupPanel,/, '音效组列表面板关闭应带渐隐')
  // 渐隐定时器统一登记并在 unmount 清理
  assert.match(code, /var dshwFadeTimers = \[\]/, '应有渐隐定时器登记数组')
  assert.match(code, /dshwFadeTimers\[fi\]/, 'unmount 清理应包含 dshwFadeTimers')
})

test('kernel: 文字层按设计坐标布局并整体缩放（挂件缩小时不超泡泡框）', () => {
  // 文字层 CSS：固定设计尺寸 + --dshw-u:1px + scale(--dshw-k)，避免小字号被浏览器最小字号钳制而超框
  assert.match(code, /\.dshwv-text\{[^}]*width:677px;height:448px;--dshw-u:1px;transform:translate\(-50%,-50%\) scale\(var\(--dshw-k,1\)\)/, '文字层应以设计坐标 + --dshw-k 整体缩放')
  assert.match(code, /\.dshwv-root\.dshwv-left \.dshwv-text\{transform:translate\(-50%,-50%\) scaleX\(-1\) scale\(var\(--dshw-k,1\)\) scale\(var\(--dshw-fit,1\)\)\}/, '翻转态文字层同样应带 --dshw-k 缩放')
  assert.equal(/\.dshwv-text\{[^}]*transition:opacity[^}]*transform/.test(code), false, '文字层不应再过渡 transform（避免缩放不同步）')
  // 同步函数与调用点
  assert.match(code, /function dshwSetTextScale\(w\)\s*\{/, '应有 dshwSetTextScale 同步文字缩放')
  assert.match(code, /root\.style\.setProperty\('--dshw-k', String\(w \/ FRAME_W\)\)/, '应把当前宽度比写入 --dshw-k')
  assert.match(code, /root\.style\.setProperty\('--dshw-inv', String\(FRAME_W \/ w\)\)/, '应同步反向缩放比 --dshw-inv')
  assert.ok((code.match(/dshwSetTextScale\(/g) || []).length >= 4, 'settle/setScale/初始挂载应同步文字缩放')
  // 预览同样设置 --dshw-k（与内核文字层设计坐标一致）
  assert.match(code, /stage\.style\.setProperty\('--dshw-k', String\(frameEditU\)\)/, '边框编辑预览应设置 --dshw-k')
  assert.match(code, /container\.style\.setProperty\('--dshw-k', String\(W \/ 1026\)\)/, '气泡编辑器预览应设置 --dshw-k')
  // 文字层内原本的屏幕 px 圆角/内边距必须乘反向缩放比，挂件缩小时底色圆角不被缩成直角
  assert.match(code, /stage\.style\.setProperty\('--dshw-inv', String\(1 \/ frameEditU\)\)/, '边框编辑预览应设置 --dshw-inv')
  assert.match(code, /container\.style\.setProperty\('--dshw-inv', String\(1026 \/ W\)\)/, '气泡编辑器预览应设置 --dshw-inv')
  assert.ok(code.includes("row.style.borderRadius = 'calc(var(--dshw-inv, 1) * 7px)'"), '文字模块底色圆角应按 --dshw-inv 缩放补偿')
  assert.ok(code.includes("row.style.padding = 'calc(var(--dshw-inv, 1) * 1px) calc(var(--dshw-inv, 1) * 6px)'"), '文字模块底色内边距应按 --dshw-inv 缩放补偿')
  // 安全区几何改为画布设计 px（与文字层设计坐标一致）
  const fts = extractFunctionBody(code, 'frameTextStyleOf')
  assert.ok(fts, '应有 frameTextStyleOf')
  assert.match(fts, /width:\s*s\.w \+ 'px'/, '安全区宽应以设计 px 给出')
  assert.match(fts, /height:\s*s\.h \+ 'px'/, '安全区高应以设计 px 给出')
})

test('kernel: 挂件锚点落盘顺序与菜单补读不覆盖（右键开菜单挂件不再位移）', () => {
  const gapOn = extractFunctionBody(code, 'setScrollGapOn')
  const gapPx = extractFunctionBody(code, 'setScrollGapPx')
  const setScale = extractFunctionBody(code, 'setScale')
  for (const [name, body] of [['setScrollGapOn', gapOn], ['setScrollGapPx', gapPx]]) {
    assert.ok(body, name)
    const si = body.indexOf('settle()')
    const ci = body.indexOf('saveConfig()')
    assert.ok(si >= 0 && ci > si, name + ' 应先 settle 再 saveConfig（避免把旧位置写回）')
  }
  assert.ok(setScale, 'setScale')
  const ei = setScale.indexOf('express()')
  const ci = setScale.indexOf('saveConfig()')
  assert.ok(ei >= 0 && ci > ei, 'setScale 应先 express 再 saveConfig（避免位置不同步）')
  const snap = extractFunctionBody(code, 'snapCheck')
  assert.ok(snap && /saveAnchorPos\(\)/.test(snap), 'snapCheck 吸附后应同步锚点')
  const apply = extractFunctionBody(code, 'sizeCfgApply')
  assert.ok(apply && /var firstLoad = !configLoaded/.test(apply), 'sizeCfgApply 应区分首次加载')
  assert.match(apply, /if \(firstLoad && applyAnchorPos\(\)\)/, '补读配置不应再次恢复旧锚点')
  // 回归：缩放固定角点后会改写 left/top，锚定偏移必须同步为新坐标；否则下次 settle 按旧偏移挪回
  assert.match(setScale, /state\.h === 'left'\) state\.hOff = state\.left/, 'setScale 应同步左锚偏移')
  assert.match(setScale, /state\.h === 'right'\) state\.hOff = Math\.max/, 'setScale 应同步右锚偏移')
  assert.match(setScale, /state\.v === 'top'\) state\.vOff = state\.top/, 'setScale 应同步上锚偏移')
  assert.match(setScale, /state\.v === 'bottom'\) state\.vOff = Math\.max/, 'setScale 应同步下锚偏移')
  // v0.9：snapCheck 改为 bongo magnetize 计划（单一候选）；自由/锚点字段由 apply 计划统一写入
  assert.match(snap, /dshwMagnetPlan\(/, 'snapCheck 应按 bongo 候选计算吸附计划')
  assert.match(snap, /dshwApplyMagnetPlan\(/, 'snapCheck 应应用吸附计划')
  const planApply = extractFunctionBody(code, 'dshwApplyMagnetPlan')
  assert.ok(planApply, '应有 dshwApplyMagnetPlan')
  assert.match(planApply, /state\.cardH = null/, '非卡片吸附/自由时应清空卡片横向锚点')
  assert.match(planApply, /plan\.kind === 'cardTop' \|\| plan\.kind === 'cardBottom'/, '应处理卡片上/下沿与上沿中心点')
})

test('kernel: resize 恢复锚点后仍须 settle 同步文字缩放（缩小时文字不超框）', () => {
  // code 已去注释，按「含 applyAnchorPos 的 resize 监听」定位（文件里还有其他 resize 监听）
  const handlers = [...code.matchAll(/window\.addEventListener\('resize', function \(\) \{([\s\S]*?)\n\}\)/g)].map((m) => m[1])
  const handler = handlers.find((h) => /applyAnchorPos\(\)/.test(h))
  assert.ok(handler, '应有带锚点恢复的 resize 监听')
  assert.ok(!/applyAnchorPos\(\)\) return/.test(handler), 'resize 不可在恢复锚点后提前 return 跳过 settle')
  // v0.10：吸附全局关闭时自由摆放不重新按 dshw-pos 锚定；其余情况仍在恢复锚点后执行 settle
  assert.match(handler, /if \(state\.h === null && state\.v === null && \(!snapConfig \|\| snapConfig\.enabled !== false\)\) applyAnchorPos\(\)\s*settle\(\)/, 'resize 应恢复锚点后执行 settle（吸附全局关闭时除外）')
assert.match(handler, /snapConfig\.enabled !== false/, '吸附全局关闭/自由摆放时 resize 不应重新锚定')
})

test('kernel: v0.16 点按强制余额刷新加最小时间间隔（3s）；点按反馈不受限、自动/保存后刷新照旧', () => {
  assert.match(code, /var MANUAL_REFRESH_MIN_MS = 3000/, '应有 3s 最小间隔常量')
  const helper = extractFunctionBody(code, 'manualRefreshAllowed')
  assert.ok(helper, '应有 manualRefreshAllowed() 节流判定')
  assert.match(helper, /if \(busy\) return false/, '自动刷新在途时不占用间隔')
  assert.match(helper, /if \(manualRefreshAt && now - manualRefreshAt < MANUAL_REFRESH_MIN_MS\) return false/, '最小间隔判定')
  assert.match(helper, /manualRefreshAt = now\s*return true/, '允许时才记录本次强制刷新时刻')
  const ed = extractFunctionBody(code, 'endDrag')
  assert.match(ed, /whaleClick\(\)\s*if \(manualRefreshAllowed\(\)\) refresh\(true\)/, '点按路径的 refresh(true) 必须经过节流')
  assert.equal(/whaleClick\(\)\s*refresh\(true\)/.test(ed), false, '点按路径不再无条件 refresh(true)')
  // 点按反馈在 pressDown/pressUp 与 whaleClick 里，不经过 refresh 节流
  assert.match(extractFunctionBody(code, 'pressDown'), /body\.style\.transform = SQUISH/, '按压反馈与余额刷新无关')
  // 其它 refresh(true)（模型调整保存后）不节流：整份代码仅点按（节流）+ 保存后（照旧）两处
  assert.equal((code.match(/refresh\(true\)/g) || []).length, 2, 'refresh(true) 调用点：点按（经节流）+ 模型调整保存后（照旧）')
  // 60s 自动刷新走 refresh(false)，不受节流影响
  assert.match(code, /setInterval\(function \(\) \{ refresh\(false\);/, '60s 自动刷新不受影响')
})

test('切入特效和圆形控件在 DSH 超椭圆主题下保留圆角轮廓', () => {
  const effects = ['jelly-blob','jelly-blob::before','jelly-shadow','jelly-bit','jelly-puff','jelly-ray',
    'ripple-aura','ripple-ring','ripple-flash','ripple-horizon','snow-swirl','snow-dot','snow-mist',
    'glitch-sweep','waltz-halo','waltz-mist','waltz-ribbon','waltz-petal','firefly','feather','osmanthus.is-leaf']
  const controls = ['dualrange-thumb','snaphandle','snapdot','libdel','pool-remove',
    'qedit .dshwv-qedit-row>.dshwv-askq','coldot','tplq','comboright .dshwv-askq']
  for (const name of [...effects.map(id => 'pt-' + id), ...controls]) {
    const rule = src.split('.dshwv-' + name + '{')[1]?.split('}')[0]
    assert.ok(rule?.includes('corner-shape:round'), name)
  }
  for (const marker of ['hd.style.cssText', "addEl('dshwv-snappointzone'", 'pt.style.cssText']) {
    const line = src.split('\n').find(s => s.includes(marker) && s.includes('border-radius:50%'))
    assert.ok(line?.includes('corner-shape:round'), marker)
  }
  assert.ok(!src.includes('--dsw-corner-shape'))
})

await run({ name: 'kernel-static' })
