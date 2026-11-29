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
  // 组大到一定程度就两头各留 2 行：只留首尾两行时，中间那些「独立取值」（id、路径、耗时）
  // 在上下文里彻底消失，模型连抽样都看不到。
  const edgeRun = 40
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
    const edges = chunk.length >= edgeRun ? 2 : 1
    const head = chunk.slice(0, edges)
    const tail = chunk.slice(chunk.length - edges)
    const dropped = chunk.length - edges * 2
    const note = `  \u21b3 同上 ${dropped} 行（骨架相同：${preview}）`
    const replacement = [...head, note, ...tail].join('\n')
    const gain = joined - replacement.length
    if (gain <= 0) continue
    for (const l of lines.slice(cursor, g.start)) out.push(l)
    out.push(...head, note, ...tail)
    cursor = g.end
    removed += dropped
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
  // 单行巨长（压缩过的 JSON / 一整行日志）会让「一行」变成几万字：
  // 既限制每条的长度，也限制整块错误区的总字数。
  const lineMax = Math.max(80, num(cfg.errorLineMax, 300))
  const maxChars = Math.max(400, num(cfg.errorMaxChars, 4000))
  const src = text.split('\n')
  const picked = new Set()
  let count = 0
  for (let i = 0; i < src.length; i++) {
    // 整行超过整块预算的，是「数据」不是「日志行」（压缩过的 JSON 一行几十万字），
    // 把它当错误行捞回来纯属浪费，直接跳过。
    if (src[i].length > maxChars) continue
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
  let used = 0
  for (const k of clipped) {
    const line = src[k].length > lineMax ? `${src[k].slice(0, lineMax)}\u2026（本行共 ${src[k].length} 字）` : src[k]
    if (used + line.length > maxChars) break
    used += line.length
    if (k !== prev + 1) lines.push('  \u22ef')
    lines.push(`  ${line}`)
    prev = k
  }
  return { lines, count, shown: lines.filter((l) => !l.trim().startsWith('\u22ef')).length, more: Math.max(0, idx.length - clipped.length) }
}

// ---- 结构化摘要：长表格类输出只切掉中段太浪费，先抽出「形状」 ----------
const NUM_RE = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/
const DIGEST_MAX_ROWS = 3000
const DIGEST_MAX_COLS = 12

function toNum(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value !== 'string') return null
  const s = value.replace(/,/g, '').trim()
  if (!s || !NUM_RE.test(s)) return null
  const n = Number(s)
  return Number.isFinite(n) ? n : null
}

function shortValue(value, max = 26) {
  if (value === null) return 'null'
  if (value === undefined) return ''
  const s = typeof value === 'object' ? JSON.stringify(value) ?? '' : String(value)
  return s.length > max ? `${s.slice(0, max)}\u2026` : s
}

function fmtNum(n) {
  if (!Number.isFinite(n)) return String(n)
  if (Number.isInteger(n)) return n.toLocaleString('en-US')
  return n.toFixed(Math.abs(n) < 10 ? 2 : 1).replace(/\.?0+$/, '')
}

/** 一行按分隔符切成单元格，支持双引号包起来的字段。 */
function splitDelimited(line, delim) {
  const out = []
  let cur = ''
  let quoted = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (quoted) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"'
          i++
        } else quoted = false
      } else cur += ch
    } else if (ch === '"' && cur === '') {
      quoted = true
    } else if (ch === delim) {
      out.push(cur)
      cur = ''
    } else cur += ch
  }
  out.push(cur)
  return out
}

/** 单元格矩阵 → 每列统计。 */
function columnDigest(rows, columns, label) {
  const lines = []
  const sample = rows.slice(0, DIGEST_MAX_ROWS)
  for (const [index, name] of columns.slice(0, DIGEST_MAX_COLS).entries()) {
    const values = sample.map((r) => (Array.isArray(r) ? r[index] : r[name]))
    const present = values.filter((v) => v !== '' && v != null)
    if (present.length === 0) {
      lines.push(`  ${name}：全空`)
      continue
    }
    const nums = []
    let allNumeric = true
    for (const v of present) {
      const n = toNum(v)
      if (n === null) {
        allNumeric = false
        break
      }
      nums.push(n)
    }
    if (allNumeric) {
      let min = Infinity
      let max = -Infinity
      let sum = 0
      for (const n of nums) {
        if (n < min) min = n
        if (n > max) max = n
        sum += n
      }
      const mean = sum / nums.length
      const zero = nums.filter((n) => n === 0).length
      const zeroRatio = nums.length ? zero / nums.length : 0
      const extra = zeroRatio >= 0.05 ? `，${(zeroRatio * 100).toFixed(0)}% 是 0` : ''
      lines.push(`  ${name}：数字 ${fmtNum(min)} \u2013 ${fmtNum(max)}（均 ${fmtNum(mean)}${extra}）`)
      continue
    }
    const counts = new Map()
    for (const v of present) {
      const key = shortValue(v, 40)
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    const kind = counts.size
    if (kind <= 1) {
      lines.push(`  ${name}：恒为 ${shortValue(present[0])}`)
    } else if (kind <= 8) {
      const top = [...counts.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(([k, v]) => `${k}\u00d7${v}`)
        .join('、')
      lines.push(`  ${name}：${kind} 种取值（${top}）`)
    } else if (kind <= Math.max(20, present.length * 0.02)) {
      const top = [...counts.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([k, v]) => `${k}\u00d7${v}`)
        .join('、')
      lines.push(`  ${name}：${kind} 种取值，最常见 ${top}`)
    } else {
      const sample2 = [...counts.keys()].slice(0, 3).join('、')
      lines.push(`  ${name}：${kind} 种取值，例：${sample2}`)
    }
  }
  if (columns.length > DIGEST_MAX_COLS) lines.unshift(`  \u2026 另有 ${columns.length - DIGEST_MAX_COLS} 个字段`)
  return [`\u24d8 结构：${label}`, ...lines]
}

/** 尝试把文本识别成 JSON 数组 / JSONL / CSV/TSV / 对齐表格 / key=value 记录。 */
function shapeOfArray(data, fragment) {
  if (!Array.isArray(data) || data.length === 0) return null
  const suffix = fragment ? '\uff08\u7247\u6bb5\uff09' : ''
  const first = data.find((r) => r && typeof r === 'object' && !Array.isArray(r))
  if (first) {
    const keys = []
    for (const row of data.slice(0, 50)) {
      for (const k of Object.keys(row ?? {})) if (!keys.includes(k)) keys.push(k)
    }
    return { rows: data, columns: keys, label: `JSON \u6570\u7ec4${suffix} \u00b7 ${fmtNum(data.length)} \u6761 \u00b7 ${keys.length} \u4e2a\u5b57\u6bb5` }
  }
  if (Array.isArray(data[0])) {
    const columns = data[0].map((_, i) => `\u5217${i + 1}`)
    return { rows: data, columns, label: `JSON \u6570\u7ec4\uff08\u6570\u7ec4\u884c\uff09${suffix} \u00b7 ${fmtNum(data.length)} \u6761` }
  }
  return null
}

function tryJsonArray(trimmed) {
  try {
    return shapeOfArray(JSON.parse(trimmed), false)
  } catch {
    return null
  }
}

/**
 * 救回「被截断的 JSON 片段」：bash 长输出只留尾部，开头的 `[` 和第一条记录都可能没了。
 * 从第一个 `{` 到最后一个 `}` 包成数组再解析，不成就截到最后一条完整记录。
 */
function salvageJsonArray(text) {
  const open = text.indexOf('{')
  if (open < 0) return null
  const close = text.lastIndexOf('}')
  if (close <= open) return null
  const body = text.slice(open, close + 1)
  const attempts = [body]
  const cut = body.lastIndexOf('},{')
  if (cut > 0) attempts.push(body.slice(0, cut + 1))
  for (const piece of attempts) {
    try {
      const shape = shapeOfArray(JSON.parse('[' + piece + ']'), true)
      if (shape) return shape
    } catch {}
  }
  return null
}

function detectShape(text) {
  const trimmed = text.trim()
  // JSON 数组
  if (trimmed.length <= 8 * 1024 * 1024 && trimmed.includes('{')) {
    const direct = tryJsonArray(trimmed)
    if (direct) return direct
    const salvaged = salvageJsonArray(trimmed)
    if (salvaged) return salvaged
  }
  const lines = text.split('\n').filter((l) => l.trim() !== '')
  // JSONL
  if (lines.length >= 20) {
    const sample = lines.slice(0, 60)
    let ok = 0
    const keys = []
    const rows = []
    for (const line of sample) {
      try {
        const obj = JSON.parse(line)
        if (!obj || typeof obj !== 'object' || Array.isArray(obj)) break
        for (const k of Object.keys(obj)) if (!keys.includes(k)) keys.push(k)
        rows.push(obj)
        ok++
      } catch {
        break
      }
    }
    if (ok >= 20 && ok >= sample.length * 0.8) {
      return { rows, columns: keys, label: `JSONL \u00b7 ${fmtNum(lines.length)} 行 \u00b7 ${keys.length} 个字段` }
    }
  }
  // CSV / TSV
  if (lines.length >= 20) {
    for (const delim of [',', '\t', ';', '|']) {
      const counts = new Map()
      for (const line of lines.slice(0, 40)) counts.set(line, splitDelimited(line, delim).length)
      const widths = [...new Set(counts.values())]
      if (widths.length !== 1) continue
      const width = widths[0]
      if (width < 2) continue
      const rows = lines.map((line) => splitDelimited(line, delim))
      const header = rows[0].map((h) => shortValue(h, 24) || `\u5217${rows[0].indexOf(h) + 1}`)
      const looksHeader = rows[0].every((h) => toNum(h) === null)
      const columns = header.map((h, i) => (looksHeader ? h : `\u5217${i + 1}`))
      const body = looksHeader ? rows.slice(1) : rows
      const guess = delim === '\t' ? 'TSV' : delim === ',' ? 'CSV' : `分隔符 ${JSON.stringify(delim)}`
      return { rows: body, columns, label: `${guess} \u00b7 ${fmtNum(body.length)} 行 \u00b7 ${width} 列` }
    }
  }
  // 对齐表格：多空格分列，列数稳定
  if (lines.length >= 20) {
    const probe = lines.slice(0, 40).map((l) => l.trim().split(/\s{2,}|\t+/).length)
    const widths = [...new Set(probe)]
    // 两列同样按多空格切分的日志（`[15:04:59] INFO  worker-3 handled ...`）会误判成表格，
    // 所以对齐表格至少三列才算数。
    if (widths.length === 1 && widths[0] >= 3) {
      const rows = lines.map((l) => l.trim().split(/\s{2,}|\t+/))
      const width = widths[0]
      const head = rows[0]
      const looksHeader = head.every((h) => toNum(h) === null && /[A-Za-z\u4e00-\u9fa5]/.test(h))
      const columns = head.map((h, i) => (looksHeader ? shortValue(h, 20) : `\u5217${i + 1}`))
      const body = looksHeader ? rows.slice(1) : rows
      return { rows: body, columns, label: `对齐表格 \u00b7 ${fmtNum(body.length)} 行 \u00b7 ${width} 列` }
    }
  }
  // key=value 记录
  if (lines.length >= 20) {
    const keys = new Set()
    let hits = 0
    for (const line of lines.slice(0, 40)) {
      const pairs = line.match(/[A-Za-z_][\w.-]*=/g)
      if (pairs && pairs.length >= 2) {
        hits++
        for (const p of pairs) keys.add(p.slice(0, -1))
      }
    }
    if (hits >= 20 && keys.size >= 2) {
      return { kind: 'kv', label: `key=value 记录 \u00b7 ${fmtNum(lines.length)} 行 \u00b7 ${keys.size} 个键：${[...keys].slice(0, 8).join('、')}` }
    }
  }
  return null
}

/**
 * 结构化摘要：识别 JSON 数组 / JSONL / CSV / TSV / 对齐表格 / key=value，
 * 输出「多少行、哪些字段、数值范围、低基数字段的取值分布」，代替纯位置型截断。
 * @returns {string} 摘要文本，识别不出来返回 ''
 */
export function structureDigest(text, cfg = {}) {
  const maxChars = Math.max(200, num(cfg.digestMaxChars, 900))
  if (typeof text !== 'string' || text.length < 2000) return ''
  const shape = detectShape(text)
  if (!shape) return ''
  if (shape.kind === 'kv') {
    return `\u24d8 结构：${shape.label}`
  }
  if (!shape.rows || shape.rows.length === 0) return ''
  const lines = columnDigest(shape.rows, shape.columns ?? [], shape.label)
  let out = lines.join('\n')
  if (out.length > maxChars) out = `${out.slice(0, maxChars)}\u2026（摘要已截断）`
  return out
}

/** 单行数据（压缩过的 JSON、一整行日志）没有换行可对齐，就往记录边界 `},{` / `}\n` 挪。 */
function snapForward(text, pos) {
  const win = text.slice(pos, Math.min(text.length, pos + 400))
  const brace = win.indexOf('},{')
  if (brace >= 0) return pos + brace + 1
  const nl = win.indexOf('}\n')
  if (nl >= 0) return pos + nl + 1
  const end = win.indexOf('],')
  if (end >= 0) return pos + end + 1
  return pos
}

function snapBackward(text, pos) {
  const from = Math.max(0, pos - 400)
  const win = text.slice(from, pos)
  const brace = win.lastIndexOf('},{')
  if (brace >= 0) return from + brace + 1
  const nl = win.lastIndexOf('}\n')
  if (nl >= 0) return from + nl + 1
  return pos
}

/** 头尾保真，中间省略；省略前把错误行捞回来。切点尽量落在换行处。 */
function elideMiddle(text, headChars, tailChars, cfg = {}, digest = '') {
  if (text.length <= headChars + tailChars + 600) {
    return { text, truncated: false, removedChars: 0, removedLines: 0, errorLines: 0, digest: '' }
  }
  let headEnd = text.lastIndexOf('\n', headChars)
  if (headEnd < Math.floor(headChars * 0.6)) headEnd = headChars
  let tailStart = text.indexOf('\n', text.length - tailChars)
  if (tailStart < 0 || tailStart > text.length - Math.floor(tailChars * 0.4)) {
    tailStart = text.length - tailChars
  }
  let removedLines = countLines(text.slice(headEnd, tailStart))
  if (removedLines < 3) {
    headEnd = snapForward(text, headEnd)
    tailStart = snapBackward(text, tailStart)
    removedLines = countLines(text.slice(headEnd, tailStart))
  }
  const removed = text.slice(headEnd, tailStart)
  if (removed.length < 400) {
    return { text, truncated: false, removedChars: 0, removedLines: 0, errorLines: 0, digest: '' }
  }
  // 摘要本身也要划算：最多吃掉省略量的 10%，否则宁可不加
  const useDigest = digest && digest.length <= Math.max(200, Math.floor(removed.length * 0.1)) ? digest : ''
  const digestBlock = useDigest ? `\n${useDigest}\n` : ''
  // 表格类数据的「error」往往只是一个取值（status=error），取值分布摘要里已经写清楚了，
  // 再捞 40 行只是浪费；这种情形只留 3 行当样本。key=value 那种更像日志，照常捞。
  const tabular = useDigest && /CSV|TSV|JSON \u6570\u7ec4|\u5bf9\u9f50\u8868\u683c/.test(useDigest)
  const rescueCfg = tabular ? { ...cfg, errorMaxLines: Math.min(Math.max(1, num(cfg.errorMaxLines, 40)), 3) } : cfg
  let rescued = ''
  let errorLines = 0
  if (cfg.keepErrors !== false) {
    const sig = extractErrorSignals(removed, rescueCfg)
    errorLines = sig.count
    if (sig.lines.length > 0) {
      const tail = sig.more > 0 ? `，另有 ${sig.more} 行未展示` : ''
      rescued = `\n\u26a0 中段命中 ${sig.count} 条错误行，已抽出保留${tail}：\n${sig.lines.join('\n')}\n`
    }
  }
  const blob = removedLines < 3
  const shape = blob
    ? `\uff08\u539f\u6587\u662f\u5355\u884c\u6570\u636e\uff0c\u6309\u8bb0\u5f55\u8fb9\u754c\u5207\u5206\uff09`
    : ` / ${removedLines} \u884c`
  const headText = text.slice(0, headEnd).replace(/,$/, '')
  const tailText = text.slice(tailStart).replace(/^,/, '')
  const marker =
    `\n\u2026 \uff08\u4e2d\u95f4\u7701\u7565 ${removed.length} \u5b57${shape}\uff0c\u5168\u6587\u89c1\u5f52\u6863\uff09 \u2026\n` +
    digestBlock +
    rescued
  return {
    text: headText + marker + tailText,
    truncated: true,
    removedChars: removed.length,
    removedLines,
    errorLines,
    digest: useDigest,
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
    digest: '',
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

  // 摘要必须从「折叠前」的文本里抽：折叠会往中间插「↳ 同上 N 行」注释行，
  // JSONL 的逐行解析和 CSV 的等宽列当场就断了，摘要会静默变成空字符串。
  const digest = cfg.digest === false ? '' : structureDigest(t, cfg)

  const blank = collapseBlank(t.split('\n'))
  const dedupe = dedupeRuns(blank.lines)
  let nearDup = { lines: dedupe.lines, removed: 0, groups: 0 }
  if (cfg.nearDup !== false) nearDup = foldNearDuplicates(dedupe.lines, cfg)
  t = nearDup.lines.join('\n')

  const el = elideMiddle(t, headChars, tailChars, cfg, digest)
  let outText = el.text
  let usedDigest = el.digest ?? ''
  // 折叠/去重把文本压到不再触发「中段省略」时，摘要本来会被丢掉；可这时模型看到的
  // 只有「↳ 同上 19996 行」，正需要结构摘要说明被压掉的到底是什么。
  const foldedChars = rawLen - outText.length
  if (!el.truncated && digest && foldedChars > 0) {
    const budget = Math.max(200, Math.floor(foldedChars * 0.1))
    if (digest.length <= budget) {
      outText += `\n\n${digest}`
      usedDigest = digest
    }
  }

  return {
    text: outText,
    savedChars: rawLen - outText.length,
    truncated: el.truncated,
    removedChars: el.removedChars,
    removedLines: el.removedLines,
    errorLines: el.errorLines ?? 0,
    digest: usedDigest,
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
