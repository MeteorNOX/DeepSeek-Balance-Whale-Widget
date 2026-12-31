// 静态检查辅助：极简 JS 词法扫描（零依赖），用于“去掉注释/字符串后再断言”，
// 避免注释或字符串里的示例文本造成误报，也避免把真实代码漏掉。
import fs from 'node:fs'
import { spawnSync } from 'node:child_process'

const REGEX_PREV = new Set([
  '(', '[', '{', ',', ';', ':', '?', '=', '!', '&', '|', '+', '-', '*', '%', '^', '~', '<', '>',
])
const REGEX_KEYWORDS = new Set([
  'return', 'typeof', 'case', 'in', 'of', 'new', 'delete', 'void', 'throw', 'else', 'do', 'instanceof', 'yield', 'await',
])

/**
 * 去掉注释（保留字符串/模板字面量原文），保留换行以便行号对齐。
 * @param {string} src
 * @param {{blankStrings?: boolean, blankRegex?: boolean}} [opts]
 *   blankStrings=true 时把字符串/模板内容替换为空占位（'""' / '``'），用于 JSX/import 等结构扫描。
 *   blankRegex=true 时把正则字面量替换为 `/re/`。
 */
export function strip(src, opts = {}) {
  const blankStrings = !!opts.blankStrings
  const blankRegex = !!opts.blankRegex
  let out = ''
  let i = 0
  const n = src.length
  let state = 'code'
  let tplStack = [] // 每层模板 `${` 的花括号深度
  let prevToken = '' // 上一个有意义 token（用于正则/除法判定）
  let prevChar = ''

  function emitBlank(len, ch) {
    // 保留换行数量
    let nl = 0
    for (let k = 0; k < len; k++) if (src[i + k] === '\n') nl++
    out += ch + '\n'.repeat(nl) + (ch === '`' ? '`' : '')
  }

  while (i < n) {
    const c = src[i]
    const c2 = src[i + 1]
    if (state === 'code') {
      if (c === '/' && c2 === '/') {
        state = 'line'
        i += 2
        continue
      }
      if (c === '/' && c2 === '*') {
        state = 'block'
        out += '  '
        i += 2
        continue
      }
      if (c === "'" || c === '"') {
        if (blankStrings) {
          out += c + c
          i++
          while (i < n) {
            const d = src[i]
            if (d === '\\') { i += 2; continue }
            if (d === c) { i++; break }
            i++
          }
          prevToken = 'STRING'
          prevChar = c
          continue
        }
        state = c === "'" ? 'sq' : 'dq'
        out += c
        i++
        continue
      }
      if (c === '`') {
        if (blankStrings) {
          out += '``'
          i++
          while (i < n) {
            const d = src[i]
            if (d === '\\') { i += 2; continue }
            if (d === '`') { i++; break }
            if (d === '$' && src[i + 1] === '{') {
              // 跳过 ${...}（粗略配平花括号）
              let depth = 1
              i += 2
              while (i < n && depth > 0) {
                if (src[i] === '{') depth++
                else if (src[i] === '}') depth--
                else if (src[i] === '`') {
                  i++
                  while (i < n) {
                    if (src[i] === '\\') { i += 2; continue }
                    if (src[i] === '`') break
                    i++
                  }
                }
                i++
              }
              continue
            }
            i++
          }
          prevToken = 'STRING'
          prevChar = '`'
          continue
        }
        state = 'tpl'
        out += c
        i++
        continue
      }
      // 正则字面量判定
      if (c === '/' && c2 !== '/' && c2 !== '*') {
        const isRegex = REGEX_PREV.has(prevChar) || REGEX_KEYWORDS.has(prevToken) || prevChar === ''
        if (isRegex) {
          let j = i + 1
          let inClass = false
          let ok = false
          while (j < n) {
            const d = src[j]
            if (d === '\\') { j += 2; continue }
            if (d === '\n') break
            if (d === '[') inClass = true
            else if (d === ']') inClass = false
            else if (d === '/' && !inClass) { ok = true; j++; break }
            j++
          }
          if (ok) {
            while (j < n && /[a-z]/i.test(src[j])) j++
            out += blankRegex ? '/re/' : src.slice(i, j)
            i = j
            prevToken = 'REGEX'
            prevChar = '/'
            continue
          }
        }
      }
      if (/\s/.test(c)) {
        out += c
        i++
        continue
      }
      // 跟踪 prevToken（简化：标识符/数字串）
      if (/[A-Za-z_$]/.test(c)) {
        let j = i
        while (j < n && /[A-Za-z0-9_$]/.test(src[j])) j++
        prevToken = src.slice(i, j)
        prevChar = src[j - 1]
        out += src.slice(i, j)
        i = j
        continue
      }
      if (/[0-9]/.test(c)) {
        let j = i
        while (j < n && /[0-9a-fA-FxX._]/.test(src[j])) j++
        prevToken = 'NUMBER'
        prevChar = src[j - 1]
        out += src.slice(i, j)
        i = j
        continue
      }
      // 模板 ${ 嵌套：跟踪花括号，退出时回到 tpl
      prevToken = ''
      prevChar = c
      out += c
      i++
      continue
    }
    if (state === 'line') {
      if (c === '\n') {
        state = 'code'
        out += '\n'
        prevToken = ''
        prevChar = ''
      }
      i++
      continue
    }
    if (state === 'block') {
      if (c === '*' && c2 === '/') {
        state = 'code'
        out += '  '
        i += 2
        prevToken = ''
        prevChar = ''
        continue
      }
      if (c === '\n') out += '\n'
      i++
      continue
    }
    if (state === 'sq' || state === 'dq') {
      const q = state === 'sq' ? "'" : '"'
      out += c
      i++
      if (c === '\\') {
        if (i < n) { out += src[i]; i++ }
        continue
      }
      if (c === q) {
        state = 'code'
        prevToken = 'STRING'
        prevChar = q
      }
      continue
    }
    if (state === 'tpl') {
      out += c
      i++
      if (c === '\\') {
        if (i < n) { out += src[i]; i++ }
        continue
      }
      if (c === '$' && src[i] === '{') {
        out += '{'
        i++
        tplStack.push(0)
        state = 'tpl-expr'
        prevToken = ''
        prevChar = '{'
        continue
      }
      if (c === '`') {
        state = 'code'
        prevToken = 'STRING'
        prevChar = '`'
      }
      continue
    }
    if (state === 'tpl-expr') {
      // 简化的 ${...} 扫描：字符串/注释/嵌套花括号；正则不支持（此处使用场景极少）
      if (c === "'" || c === '"') {
        out += c
        i++
        while (i < n) {
          const d = src[i]
          out += d
          i++
          if (d === '\\') { if (i < n) { out += src[i]; i++ } continue }
          if (d === c) break
        }
        continue
      }
      if (c === '`') {
        // 内层模板：简单跳到配对反引号（足够用于本仓库代码扫描）
        out += c
        i++
        while (i < n) {
          const d = src[i]
          out += d
          i++
          if (d === '\\') { if (i < n) { out += src[i]; i++ } continue }
          if (d === '`') break
        }
        continue
      }
      if (c === '/' && c2 === '/') {
        while (i < n && src[i] !== '\n') i++
        continue
      }
      if (c === '/' && c2 === '*') {
        i += 2
        while (i < n && !(src[i] === '*' && src[i + 1] === '/')) i++
        i += 2
        continue
      }
      out += c
      i++
      if (c === '{') tplStack[tplStack.length - 1]++
      else if (c === '}') {
        if (tplStack[tplStack.length - 1] === 0) {
          tplStack.pop()
          state = 'tpl'
        } else {
          tplStack[tplStack.length - 1]--
        }
      }
      continue
    }
  }
  return out
}

/** 去注释 + 字符串/模板/正则内容清空（保留引号/斜杠），适合结构扫描（import/export/JSX/标签）。 */
export function stripForStructure(src) {
  return strip(src, { blankStrings: true, blankRegex: true })
}

/** 去注释但保留字符串内容，适合“代码里是否还有某字面量/调用”的扫描。 */
export function stripComments(src) {
  return strip(src, { blankStrings: false, blankRegex: false })
}

/** 统计 needle 在 text 中出现的次数。 */
export function countOccurrences(text, needle) {
  if (!needle) return 0
  let count = 0
  let idx = 0
  while ((idx = text.indexOf(needle, idx)) !== -1) {
    count++
    idx += needle.length
  }
  return count
}

/** 读取 repo 文件（UTF-8）。 */
export function readRepoFile(repoRoot, relPath) {
  return fs.readFileSync(`${repoRoot}/${relPath}`, 'utf8')
}

/** 用 node --check 验证 JS 语法（资产/脚本），返回 {ok, stderr}。 */
export function nodeCheck(filePath) {
  const res = spawnSync(process.execPath, ['--check', filePath], { encoding: 'utf8' })
  return { ok: res.status === 0, stderr: `${res.stdout || ''}${res.stderr || ''}`.trim(), status: res.status }
}

/** 取 `function name(...) { ... }` 的函数体文本（按花括号配平，粗略但适用于本仓库风格）。 */
export function extractFunctionBody(code, name) {
  const re = new RegExp(`function\\s+${name}\\s*\\(`)
  const m = re.exec(code)
  if (!m) return null
  let i = code.indexOf('{', m.index)
  if (i < 0) return null
  let depth = 0
  let j = i
  let state = 'code'
  for (; j < code.length; j++) {
    const c = code[j]
    const c2 = code[j + 1]
    if (state === 'code') {
      if (c === '/' && c2 === '/') { state = 'line'; j++; continue }
      if (c === '/' && c2 === '*') { state = 'block'; j++; continue }
      if (c === "'" || c === '"' || c === '`') { state = c; continue }
      if (c === '{') depth++
      else if (c === '}') { depth--; if (depth === 0) return code.slice(i, j + 1) }
    } else if (state === 'line') {
      if (c === '\n') state = 'code'
    } else if (state === 'block') {
      if (c === '*' && c2 === '/') { state = 'code'; j++ }
    } else {
      const q = state
      if (c === '\\') { j++; continue }
      if (c === q) state = 'code'
    }
  }
  return null
}
