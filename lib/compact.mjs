/**
 * dsh-token-saver / lib/compact.mjs
 * 纯函数压缩器：把工具输出的噪声压掉，原文由调用方负责存档。
 * 无第三方依赖，只用标准 JS。
 *
 * 管道顺序：去 ANSI → 折空行 → 折完全重复行 → 折近似重复行（骨架）→ 中段省略（带错误行回捞）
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

/**
 * 行骨架：把「每次都不一样」的部分换成占位符，剩下的骨架用于判断同构。
 * 时间戳 → «time»，UUID → «uuid»，长 hex → «hex»，其余数字 → #。
 */
export function skeletonOf(line) {
  const trimmed = line.trim()
  if (trimmed.length < 6) return ''
  if (trimmed.startsWith('\u21b3')) return ''
  let s = trimmed
  s = s.replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '\u00abuuid\u00bb')
  s = s.replace(/\b[0-9a-f]{8,}\b/gi, '\u00abhex\u00bb')
  s = s.replace(/\d{1,4}:\d{2}:\d{2}(?:[.,]\d+)?/g, '\u00abtime\u00bb')
  s = s.replace(/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?/g, '\u00abtime\u00bb')
  s = s.replace(/\d+/g, '#')
  s = s.replace(/\s+/g, ' ')
  return s
}

/**
 * 近似重复行折叠：连续 ≥ runMin 行骨架相同时，压成「首行 + 上一行 + 计数」。
 * 只有总省字达到 minSaving 才真动手（避免为几行小利改变格式）。
 */
function foldNearDuplicates(lines, cfg = {}) {
  const runMin = Math.max(3, num(cfg.nearDupRun, 5))
  const minSaving = Math.max(0, num(cfg.nearDupMinSaving, 2000))
  const groups = []
  let i = 0
  while (i < lines.length) {
    const key = skeletonOf(lines[i])
    if (!key) {
      i++
      continue
    }
    let j = i + 1
    while (j < lines.length && skeletonOf(lines[j]) === key) j++
    const run = j - i
    if (run >= runMin) groups.push({ start: i, end: j, key })
    i = j
  }
  if (groups.length === 0) return { lines, removed: 0, groups: 0, saving: 0 }

  const out = []
  let removed = 0
  let saving = 0
  let cursor = 0
  let used = 0
  for (const g of groups) {
    const chunk = lines.slice(g.start, g.end)
    const joined = chunk.reduce((sum, l) => sum + l.length + 1, 0)
    const preview = g.key.length > 56 ? `${g.key.slice(0, 56)}\u2026` : g.key
    const note = `  \u21b3 同上 ${chunk.length - 2} 行（骨架相同：${preview}）`
    const replacement = `${chunk[0]}\n${note}\n${chunk[chunk.length - 1]}`
    const gain = joined - replacement.length
    if (gain <= 0) continue
    for (const l of lines.slice(cursor, g.start)) out.push(l)
    out.push(chunk[0], note, chunk[chunk.length - 1])
    cursor = g.end
    removed += chunk.length - 2
    saving += gain
    used++
  }
  for (const l of lines.slice(cursor)) out.push(l)

  if (saving < minSaving) return { lines, removed: 0, groups: 0, saving: 0 }
  return { lines: out, removed, groups: used, saving }
}

function countLines(text) {
  let n = 0
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) n++
  return n
}

const ERROR_RE =
  /(?:^|\b)(?:error|errors|exception|traceback|panic|fatal|critical|failed|failure|denied|timeout|timed out|refused|enoent|eacces|eaddrinuse|segmentation fault|core dumped)(?:\b|:)/i

/**
 * 从即将被省略的中段里捞回错误行（各带 N 行后文），保证报错不会被位置型省略吃掉。
 * @returns {{lines: string[], count: number, shown: number, more: number}}
 */
export function extractErrorSignals(text, cfg = {}) {
  const context = Math.max(0, num(cfg.errorContext, 3))
  const maxLines = Math.max(1, num(cfg.errorMaxLines, 40))
  const src = text.split('\n')
  const picked = new Set()
  let count = 0
  for (let i = 0; i < src.length; i++) {
    if (!ERROR_RE.test(src[i])) continue
    count++
    const from = Math.max(0, i - 1)
    const to = Math.min(src.length, i + 1 + context)
    for (let k = from; k < to; k++) picked.add(k)
  }
  if (count === 0) return { lines: [], count: 0, shown: 0, more: 0 }
  const idx = [...picked].sort((a, b) => a - b)
  const clipped = idx.slice(0, maxLines)
  const lines = []
  let prev = -2
  for (const k of clipped) {
    if (k !== prev + 1) lines.push('  \u22ef')
    lines.push(`  ${src[k]}`)
    prev = k
  }
  return { lines, count, shown: clipped.length, more: Math.max(0, idx.length - clipped.length) }
}

/** 头尾保真，中间省略；省略前把错误行捞回来。切点尽量落在换行处。 */
function elideMiddle(text, headChars, tailChars, cfg = {}) {
  if (text.length <= headChars + tailChars + 600) {
    return { text, truncated: false, removedChars: 0, removedLines: 0, errorLines: 0 }
  }
  let headEnd = text.lastIndexOf('\n', headChars)
  if (headEnd < Math.floor(headChars * 0.6)) headEnd = headChars
  let tailStart = text.indexOf('\n', text.length - tailChars)
  if (tailStart < 0 || tailStart > text.length - Math.floor(tailChars * 0.4)) {
    tailStart = text.length - tailChars
  }
  const removed = text.slice(headEnd, tailStart)
  if (removed.length < 400) {
    return { text, truncated: false, removedChars: 0, removedLines: 0, errorLines: 0 }
  }
  const removedLines = countLines(removed)
  let rescued = ''
  let errorLines = 0
  if (cfg.keepErrors !== false) {
    const sig = extractErrorSignals(removed, cfg)
    errorLines = sig.count
    if (sig.lines.length > 0) {
      const tail = sig.more > 0 ? `，另有 ${sig.more} 行未展示` : ''
      rescued = `\n\u26a0 中段命中 ${sig.count} 条错误行，已抽出保留${tail}：\n${sig.lines.join('\n')}\n`
    }
  }
  const marker =
    `\n\u2026 \uff08\u4e2d\u95f4\u7701\u7565 ${removed.length} \u5b57 / ${removedLines} \u884c，全文见归档\uff09 \u2026\n` +
    rescued
  return {
    text: text.slice(0, headEnd) + marker + text.slice(tailStart),
    truncated: true,
    removedChars: removed.length,
    removedLines,
    errorLines,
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
 *            removedLines: number, errorLines: number, skipped: string|null,
 *            stats: {ansiChars: number, blankLines: number, dupLines: number, nearDupLines: number}}}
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
    errorLines: 0,
    skipped: null,
    stats: { ansiChars: 0, blankLines: 0, dupLines: 0, nearDupLines: 0 },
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
  let nearDup = { lines: dedupe.lines, removed: 0, groups: 0 }
  if (cfg.nearDup !== false) nearDup = foldNearDuplicates(dedupe.lines, cfg)
  t = nearDup.lines.join('\n')

  const el = elideMiddle(t, headChars, tailChars, cfg)
  const outText = el.text

  return {
    text: outText,
    savedChars: rawLen - outText.length,
    truncated: el.truncated,
    removedChars: el.removedChars,
    removedLines: el.removedLines,
    errorLines: el.errorLines ?? 0,
    skipped: null,
    stats: {
      ansiChars,
      blankLines: blank.removed,
      dupLines: dedupe.removed,
      nearDupLines: nearDup.removed,
    },
  }
}

function decodeEntities(text) {
  const named = {
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    nbsp: ' ',
    mdash: '\u2014',
    ndash: '\u2013',
    hellip: '\u2026',
    ldquo: '\u201c',
    rdquo: '\u201d',
    lsquo: '\u2018',
    rsquo: '\u2019',
    middot: '\u00b7',
    copy: '\u00a9',
  }
  return text
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => safeChar(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => safeChar(parseInt(dec, 10)))
    .replace(/&([a-z]+);/gi, (m, name) => named[name.toLowerCase()] ?? m)
}

function safeChar(code) {
  if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return ''
  try {
    return String.fromCodePoint(code)
  } catch {
    return ''
  }
}

/**
 * HTML / 抓网页结果的压缩：先剥掉脚本、样式、注释、标签，再把块级标签换成换行，
 * 最后走同一套文本管道。用于 web_fetch 这类「半数是标签」的输出。
 */
export function compactHtml(html, cfg = {}) {
  if (typeof html !== 'string' || html.length === 0) {
    return { ...compact('', cfg), html: true }
  }
  // <pre> 里的缩进/换行是内容本身（代码块）：先整块摘出来，等空白规整完再放回去，
  // 否则代码会被压成一行，抓一篇技术文档回来全是废的。
  const preBlocks = []
  let t = html.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre\s*>/gi, (_, inner) => {
    const code = decodeEntities(inner.replace(/<[^>]+>/g, '')).replace(/^\n+|\n+$/g, '')
    preBlocks.push(code)
    return `\n\n\u0000pre${preBlocks.length - 1}\u0000\n\n`
  })
  t = t.replace(/<!--[\s\S]*?-->/g, '')
  t = t.replace(/<(script|style|noscript|svg|template|iframe|head)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
  t = t.replace(/<\s*(br|\/p|\/div|\/li|\/tr|\/h[1-6]|\/section|\/article|\/table|\/blockquote)\s*\/?>/gi, '\n')
  t = t.replace(/<\s*(p|div|section|article|h[1-6]|tr|table|blockquote)\b[^>]*>/gi, '\n')
  t = t.replace(/<\s*li\b[^>]*>/gi, '\n- ')
  t = t.replace(/<[^>]+>/g, '')
  t = decodeEntities(t)
  t = t.replace(/[ \t\u00a0]+/g, ' ')
  t = t.replace(/ *\n */g, '\n')
  t = t.replace(/\n{3,}/g, '\n\n')
  // 代码块原样放回（仍参与后面的中段省略，但内容不被改写）
  t = t.replace(/\u0000pre(\d+)\u0000/g, (_, i) => `\n${preBlocks[Number(i)] ?? ''}\n`)

  const out = compact(t, cfg)
  return { ...out, html: true, savedChars: html.length - out.text.length }
}
