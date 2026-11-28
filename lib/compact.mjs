/**
 * dsh-token-saver / lib/compact.mjs
 * 纯函数压缩器：把工具输出的噪声压掉，原文由调用方负责存档。
 * 无第三方依赖，只用标准 JS。
 */

const ANSI_CSI = /\u001B\[[0-9;?]*[ -/]*[@-~]/g
const ANSI_OSC = /\u001B\][^\u0007\u001B]*(?:\u0007|\u001B\\)/g
const ANSI_2CH = /\u001B[@-Z\\-_]/g

/** 去掉终端颜色/光标控制序列。 */
export function stripAnsi(text) {
  if (!text.includes('\u001B')) return text
  return text.replace(ANSI_CSI, '').replace(ANSI_OSC, '').replace(ANSI_2CH, '')
}

function isCjk(c) {
  return (
    (c >= 0x2e80 && c <= 0xa4cf) || // CJK 部首 ~ 注音/假名/汉字
    (c >= 0xac00 && c <= 0xd7af) || // 韩文
    (c >= 0xf900 && c <= 0xfaff) || // 兼容汉字
    (c >= 0xff00 && c <= 0xffef) // 全角标点/字母
  )
}

/** 粗估 token：CJK 按 1 字 1 token，其它按 3.6 字 1 token。只用于看趋势。 */
export function estimateTokens(text) {
  if (!text) return 0
  let cjk = 0
  let other = 0
  for (const ch of text) {
    const c = ch.codePointAt(0)
    if (c < 0x20) {
      other++
    } else if (isCjk(c)) {
      cjk++
    } else {
      other++
    }
  }
  return Math.ceil(cjk + other / 3.6)
}

function num(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback
}

/** 连续空行折叠到最多 keep 行。 */
function collapseBlank(lines, keep = 1) {
  const out = []
  let removed = 0
  let blanks = 0
  for (const line of lines) {
    if (line.trim() === '') {
      blanks++
      if (blanks <= keep) out.push('')
      else removed++
    } else {
      blanks = 0
      out.push(line)
    }
  }
  return { lines: out, removed }
}

/** 连续完全相同的行折叠成「上一行重复 N 次」，只有净省字时才动手。 */
function dedupeRuns(lines) {
  const out = []
  let removed = 0
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    let j = i + 1
    while (j < lines.length && lines[j] === line) j++
    const run = j - i
    if (line !== '' && run >= 2) {
      const note = `  \u21b3 上一行重复 ${run - 1} 次`
      const saved = (run - 1) * (line.length + 1)
      if (saved > note.length + 20) {
        out.push(line, note)
        removed += run - 1
        i = j
        continue
      }
    }
    for (let k = i; k < j; k++) out.push(line)
    i = j
  }
  return { lines: out, removed }
}

function countLines(text) {
  let n = 0
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) n++
  return n
}

/** 头尾保真，中间省略。切点尽量落在换行处。 */
function elideMiddle(text, headChars, tailChars) {
  if (text.length <= headChars + tailChars + 600) {
    return { text, truncated: false, removedChars: 0, removedLines: 0 }
  }
  let headEnd = text.lastIndexOf('\n', headChars)
  if (headEnd < Math.floor(headChars * 0.6)) headEnd = headChars
  let tailStart = text.indexOf('\n', text.length - tailChars)
  if (tailStart < 0 || tailStart > text.length - Math.floor(tailChars * 0.4)) {
    tailStart = text.length - tailChars
  }
  const removed = text.slice(headEnd, tailStart)
  if (removed.length < 400) {
    return { text, truncated: false, removedChars: 0, removedLines: 0 }
  }
  const removedLines = countLines(removed)
  const marker = `\n\u2026 \uff08\u4e2d\u95f4\u7701\u7565 ${removed.length} \u5b57 / ${removedLines} \u884c\uff0c\u5168\u6587\u89c1\u5f52\u6863\uff09 \u2026\n`
  return {
    text: text.slice(0, headEnd) + marker + text.slice(tailStart),
    truncated: true,
    removedChars: removed.length,
    removedLines,
  }
}

const PROTECTED = [
  /^diff --git /m,
  /^@@ -\d+(?:,\d+)? \+\d+/m,
  /^Index: .*\n={3,}/m,
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
  /-----BEGIN CERTIFICATE-----/,
]

/**
 * 压缩一段工具输出。
 * @returns {{text: string, savedChars: number, truncated: boolean, removedChars: number,
 *            removedLines: number, skipped: string|null,
 *            stats: {ansiChars: number, blankLines: number, dupLines: number}}}
 */
export function compact(text, cfg = {}) {
  const headChars = num(cfg.headChars, 2200)
  const tailChars = num(cfg.tailChars, 2200)
  const empty = {
    text,
    savedChars: 0,
    truncated: false,
    removedChars: 0,
    removedLines: 0,
    skipped: null,
    stats: { ansiChars: 0, blankLines: 0, dupLines: 0 },
  }
  if (typeof text !== 'string' || text.length === 0) return empty

  for (const re of PROTECTED) {
    if (re.test(text)) return { ...empty, skipped: 'protected' }
  }

  const rawLen = text.length
  let t = text.replace(/\r\n?/g, '\n')
  t = stripAnsi(t)
  const ansiChars = rawLen - t.length

  const blank = collapseBlank(t.split('\n'))
  const dedupe = dedupeRuns(blank.lines)
  t = dedupe.lines.join('\n')

  const el = elideMiddle(t, headChars, tailChars)
  const outText = el.text

  return {
    text: outText,
    savedChars: rawLen - outText.length,
    truncated: el.truncated,
    removedChars: el.removedChars,
    removedLines: el.removedLines,
    skipped: null,
    stats: { ansiChars, blankLines: blank.removed, dupLines: dedupe.removed },
  }
}
