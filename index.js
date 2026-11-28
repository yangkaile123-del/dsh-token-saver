/**
 * dsh-token-saver — 工具输出压缩插件。
 *
 * 挂在 tools/post-execute 瀑布上：bash / pwsh / job_output 这类噪声型输出
 * 在进入模型上下文之前被去噪 + 中段省略，完整原文落到
 * $DSH_HOME/storages/token-saver/archive/ 里，随时可以 read / grep 回查。
 *
 * 只有一个工具 token_saver（status / on / off / preview / reset），
 * 描述写得很短，尽量不占 token。
 */
import { mkdir, open, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join, resolve, sep } from 'node:path'
import { compact, compactHtml, estimateTokens } from './lib/compact.mjs'

export const name = 'dsh-token-saver'
export const inject = ['tools']

const VERSION = '0.3.4'

const DEFAULTS = {
  enabled: true,
  tools: ['bash', 'pwsh', 'job_output'],
  htmlTools: ['web_fetch'],
  minChars: 1800,
  headChars: 2200,
  tailChars: 2200,
  minGain: 500,
  archive: true,
  maxArchives: 80,
  // 中段省略前把错误行捞回来
  keepErrors: true,
  errorContext: 3,
  errorMaxLines: 40,
  // 近似重复行折叠（骨架相同即算重复）
  nearDup: true,
  nearDupRun: 5,
  nearDupMinSaving: 2000,
}

/** 这些工具的输出是「给模型精确读的」，压缩只会坏事。 */
const HARD_SKIP = new Set([
  'read',
  'write',
  'edit',
  'apply_patch',
  'present',
  'glob',
  'grep',
  'token_saver',
])

function int(n) {
  return Number(n).toLocaleString('en-US')
}

function pct(before, after) {
  if (!before) return '0%'
  return `${Math.round((1 - after / before) * 100)}%`
}

function nowStamp() {
  const d = new Date()
  const p = (n, w = 2) => String(n).padStart(w, '0')
  return (
    `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-` +
    `${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${p(d.getMilliseconds(), 3)}`
  )
}

export function apply(ctx, config = {}) {
  const cfg = { ...DEFAULTS, ...(config ?? {}) }
  cfg.tools = (Array.isArray(cfg.tools) ? cfg.tools : DEFAULTS.tools).map((t) => String(t))
  cfg.htmlTools = (Array.isArray(cfg.htmlTools) ? cfg.htmlTools : DEFAULTS.htmlTools).map((t) => String(t))
  for (const key of [
    'minChars',
    'headChars',
    'tailChars',
    'minGain',
    'maxArchives',
    'errorContext',
    'errorMaxLines',
    'nearDupRun',
    'nearDupMinSaving',
  ]) {
    const value = Number(cfg[key])
    cfg[key] = Number.isFinite(value) && value >= 0 ? Math.floor(value) : DEFAULTS[key]
  }
  cfg.archive = cfg.archive !== false
  cfg.keepErrors = cfg.keepErrors !== false
  cfg.nearDup = cfg.nearDup !== false

  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  const root = join(home, 'storages', 'token-saver')
  const archiveDir = join(root, 'archive')
  const statsFile = join(root, 'stats.json')

  const blankStats = () => ({
    calls: 0,
    compressed: 0,
    rawChars: 0,
    outChars: 0,
    savedChars: 0,
    savedTokens: 0,
    archived: 0,
    errorLines: 0,
    nearDupLines: 0,
    lastTool: null,
    lastAt: null,
    firstAt: null,
    title: null,
  })
  /** 每个会话（对话）各自一份统计：Map<sessionId, stats>。 */
  const sessions = new Map()
  const SESSION_KEEP = 120
  let currentSid = null
  let session = blankStats()

  function statsFor(sid) {
    let rec = sessions.get(sid)
    if (!rec) {
      rec = blankStats()
      rec.firstAt = Date.now()
      sessions.set(sid, rec)
      trimSessions()
    }
    return rec
  }
  function trimSessions() {
    if (sessions.size <= SESSION_KEEP) return
    // 当前会话不能淘汰：session 变量正指着它，淘汰后继续往一个不在 Map 里的对象记账，
    // 小条还在涨、op=sessions 里却看不到这条，而且下次 statsFor 会重建一个空记录。
    const order = [...sessions.entries()]
      .filter(([sid, rec]) => sid !== currentSid && (rec.compressed > 0 || rec.calls > 0))
      .sort((a, b) => (a[1].lastAt ?? 0) - (b[1].lastAt ?? 0))
    const extra = sessions.size - SESSION_KEEP
    for (const [sid] of order.slice(0, Math.max(0, extra))) sessions.delete(sid)
  }
  function sessionIdOf(exec) {
    const agent = exec?.agent
    const id = agent?.session?.id ?? agent?.sessionId ?? exec?.session?.id ?? exec?.sessionId
    return typeof id === 'string' && id.length > 0 ? id : 'main'
  }
  function sessionLabel(sid) {
    if (!sid) return '未开始'
    const text = String(sid)
    return text.length > 12 ? `…${text.slice(-8)}` : text
  }
  /** 切到该会话的统计；第一次见到它就把标题带上。 */
  /**
   * 会话标题：header 里通常没有，真正来源是 sessionTitle 服务（session/title 事件的投影）。
   * 两端都试，取不到就留空，别让标题影响记账。
   */
  function titleOf(sessionObj) {
    if (!sessionObj) return ''
    const direct = sessionObj.header?.title
    if (typeof direct === 'string' && direct.trim()) return direct.trim().slice(0, 60)
    try {
      const svc = ctx.get('sessionTitle')
      const snap = svc && typeof svc.get === 'function' ? svc.get(sessionObj) : null
      const text = snap && typeof snap.title === 'string' ? snap.title : ''
      return text.trim().slice(0, 60)
    } catch {
      return ''
    }
  }

  function bindSession(exec) {
    const sid = sessionIdOf(exec)
    const title = titleOf(exec?.agent?.session)
    if (title) {
      const rec = statsFor(sid)
      rec.title = title
    }
    if (sid !== currentSid) {
      currentSid = sid
      session = statsFor(sid)
    }
    return session
  }
  const lifetime = {
    savedChars: 0,
    savedTokens: 0,
    rawChars: 0,
    outChars: 0,
    compressed: 0,
    since: null,
    archiveFiles: 0,
    errorLines: 0,
    nearDupLines: 0,
  }
  let enabled = cfg.enabled !== false
  // 小条轮询计数（只在本进程内），给 status 用来证明「后台标签页不再请求」
  let stateHits = 0

  // ---- 存档 -------------------------------------------------------------
  let pruneBusy = false
  async function pruneArchives() {
    if (pruneBusy || cfg.maxArchives <= 0) return
    pruneBusy = true
    try {
      const names = (await readdir(archiveDir)).filter((n) => n.endsWith('.log')).sort()
      const extra = names.length - cfg.maxArchives
      for (let i = 0; i < extra; i++) {
        try {
          await unlink(join(archiveDir, names[i]))
        } catch {}
      }
    } catch {}
    pruneBusy = false
  }

  async function saveArchive(tool, text) {
    try {
      await mkdir(archiveDir, { recursive: true })
      // 同一毫秒里两次落盘（一次工具调用有多个大文本块）不能互相覆盖
      const base = `${nowStamp()}-${tool.replace(/[^\w.-]/g, '_')}`
      let file = join(archiveDir, `${base}.log`)
      for (let n = 2; ; n++) {
        try {
          await stat(file)
          file = join(archiveDir, `${base}-${n}.log`)
        } catch {
          break
        }
      }
      await writeFile(file, text, 'utf8')
      session.archived++
      lifetime.archiveFiles++
      pruneArchives()
      return file
    } catch {
      return null
    }
  }

  // ---- 统计落盘（去抖） -------------------------------------------------
  let timer = null
  const serializableSessions = () =>
    Object.fromEntries(
      [...sessions.entries()]
        .filter(([, rec]) => rec.compressed > 0 || rec.calls > 0)
        .sort((a, b) => (b[1].lastAt ?? 0) - (a[1].lastAt ?? 0)),
    )
  let flushBusy = false
  let flushPending = false
  async function flush() {
    // 串行化：上一次还在写就记一笔「写完后再说」，避免两次写交错产出半个文件
    if (flushBusy) {
      flushPending = true
      return
    }
    flushBusy = true
    try {
      await mkdir(root, { recursive: true })
      const body =
        JSON.stringify(
          {
            plugin: name,
            version: VERSION,
            updatedAt: new Date().toISOString(),
            enabled,
            lifetime,
            sessions: serializableSessions(),
          },
          null,
          2,
        ) + '\n'
      // 先写临时文件再 rename：中途被杀也不会留下被截断的 stats.json
      const tmp = join(root, `.stats.${process.pid}.${Date.now()}.tmp`)
      await writeFile(tmp, body, 'utf8')
      await rename(tmp, statsFile)
    } catch {
    } finally {
      flushBusy = false
      if (flushPending) {
        flushPending = false
        void flush()
      }
    }
  }
  function persist() {
    if (timer) return
    timer = setTimeout(() => {
      timer = null
      void flush()
    }, 2500)
    timer?.unref?.()
  }

  const ready = (async () => {
    try {
      const raw = JSON.parse(await readFile(statsFile, 'utf8'))
      if (raw && typeof raw === 'object' && raw.lifetime) {
        lifetime.savedChars = Number(raw.lifetime.savedChars) || 0
        lifetime.savedTokens = Number(raw.lifetime.savedTokens) || 0
        lifetime.compressed = Number(raw.lifetime.compressed) || 0
        lifetime.since = typeof raw.lifetime.since === 'string' ? raw.lifetime.since : null
        lifetime.archiveFiles = Number(raw.lifetime.archiveFiles) || 0
        lifetime.rawChars = Number(raw.lifetime.rawChars) || 0
        lifetime.outChars = Number(raw.lifetime.outChars) || 0
        lifetime.errorLines = Number(raw.lifetime.errorLines) || 0
        lifetime.nearDupLines = Number(raw.lifetime.nearDupLines) || 0
        // 旧版本可能只存了 savedChars；把 rawChars 反推回来，避免出现「省的比原文还多」
        if (lifetime.rawChars < lifetime.savedChars) {
          lifetime.rawChars = lifetime.savedChars + lifetime.outChars
        }
      }
      // 开关状态也要活过重启：关掉之后重启不该自己又打开
      if (raw && typeof raw === 'object' && typeof raw.enabled === 'boolean') {
        enabled = raw.enabled
      }
      if (raw && typeof raw === 'object' && raw.sessions && typeof raw.sessions === 'object') {
        for (const [sid, value] of Object.entries(raw.sessions)) {
          if (!value || typeof value !== 'object') continue
          const rec = blankStats()
          for (const key of ['calls', 'compressed', 'rawChars', 'outChars', 'savedChars', 'savedTokens', 'archived', 'errorLines', 'nearDupLines']) {
            rec[key] = Number(value[key]) || 0
          }
          if (rec.rawChars < rec.savedChars) rec.rawChars = rec.savedChars + rec.outChars
          rec.lastTool = typeof value.lastTool === 'string' ? value.lastTool : null
          rec.lastAt = Number(value.lastAt) || null
          rec.firstAt = Number(value.firstAt) || null
          rec.title = typeof value.title === 'string' ? value.title : null
          sessions.set(String(sid), rec)
        }
        trimSessions()
      }
    } catch {}
    if (!lifetime.since) {
      lifetime.since = new Date().toISOString()
      persist()
    }
  })()

  // ---- 钩子：压缩工具输出 ----------------------------------------------
  ctx.on('tools/post-execute', async (exec, result, next) => {
    try {
      await ready
      const tool = String(exec?.name ?? exec?.toolName ?? '')
      // 先绑会话：即使这个工具被跳过（read / edit / token_saver 本身），
      // 小条和 status 也该知道「现在在哪个会话」，否则重启后要等第一次压缩才认人。
      // 关掉压缩时也绑：小条该显示「已关」，而不是「待命中」。
      const rec = bindSession(exec)
      if (!enabled) return next()
      const isHtml = cfg.htmlTools.includes(tool)
      if (!tool || HARD_SKIP.has(tool) || (!cfg.tools.includes(tool) && !isHtml)) return next()

      const blocks = result?.content
      if (!Array.isArray(blocks) || blocks.length === 0) return next()

      // 按会话分开记账：小条显示的就是「本会话」的总节省
      rec.calls++
      rec.lastTool = tool
      rec.lastAt = Date.now()
      if (!rec.firstAt) rec.firstAt = rec.lastAt
      persist()

      const replaced = []
      let touched = false

      for (const block of blocks) {
        if (block?.type !== 'text' || typeof block.text !== 'string' || block.text.length < cfg.minChars) {
          replaced.push(block)
          continue
        }

        const out = isHtml ? compactHtml(block.text, cfg) : compact(block.text, cfg)
        if (out.skipped || out.savedChars < cfg.minGain) {
          replaced.push(block)
          continue
        }

        let text = out.text
        if (out.truncated && cfg.archive) {
          const file = await saveArchive(tool, block.text)
          const where = file ? file.replace(home, '~') : '存档失败'
          text += `\n[token-saver：原文 ${int(block.text.length)} 字 → ${where}]`
        } else if (isHtml) {
          text += `\n[token-saver：HTML 去标签 + 去噪 ${int(block.text.length)} → ${int(text.length)} 字]`
        } else {
          text += `\n[token-saver：去噪 ${int(block.text.length)} → ${int(text.length)} 字]`
        }

        const saved = block.text.length - text.length
        if (saved <= 0) {
          replaced.push(block)
          continue
        }

        replaced.push({ type: 'text', text })
        touched = true
        const tokensBefore = estimateTokens(block.text)
        const tokensAfter = estimateTokens(text)
        const tokensSaved = Math.max(0, tokensBefore - tokensAfter)
        rec.compressed++
        rec.rawChars += block.text.length
        rec.outChars += text.length
        rec.savedChars += saved
        rec.savedTokens += tokensSaved
        rec.errorLines += out.errorLines ?? 0
        rec.nearDupLines += out.stats?.nearDupLines ?? 0
        lifetime.compressed++
        lifetime.rawChars += block.text.length
        lifetime.outChars += text.length
        lifetime.savedChars += saved
        lifetime.savedTokens += tokensSaved
        lifetime.errorLines += out.errorLines ?? 0
        lifetime.nearDupLines += out.stats?.nearDupLines ?? 0
      }

      if (!touched) return next()
      persist()
      return { kind: 'accept', content: replaced }
    } catch {
      return next()
    }
  })

  // ---- 工具：token_saver ------------------------------------------------
  // ---- 限长读：归档可以很大，别为了一次 preview 把整份 MB 级日志读进内存 ----
  const PREVIEW_MAX = 2 * 1024 * 1024
  const READ_MAX = 16 * 1024 * 1024
  async function readCapped(file, maxBytes) {
    const fh = await open(file, 'r')
    try {
      const info = await fh.stat()
      const take = Math.min(info.size, maxBytes)
      const buf = Buffer.alloc(take)
      const { bytesRead } = await fh.read(buf, 0, take, 0)
      return { text: buf.subarray(0, bytesRead).toString('utf8'), truncated: info.size > take, size: info.size }
    } finally {
      await fh.close()
    }
  }

  // ---- 归档路径解析：只允许读 archiveDir 里面的文件 ----
  function resolveArchive(input) {
    const raw = String(input ?? '').trim()
    if (!raw) return null
    const abs = raw.startsWith('~')
      ? join(home, raw.slice(1))
      : raw.startsWith('/')
        ? raw
        : join(archiveDir, raw)
    const norm = resolve(abs)
    return norm === archiveDir || norm.startsWith(archiveDir + sep) ? norm : null
  }

  async function archiveNames() {
    try {
      return (await readdir(archiveDir)).filter((n) => n.endsWith('.log')).sort().reverse()
    } catch {
      return []
    }
  }

  // ---- 工具：token_saver ------------------------------------------------
  ctx.inject(['tools'], (sctx) =>
    sctx.tools.register({
      name: 'token_saver',
      description:
        'token-saver：status 看省了多少；sessions 看每个会话各省多少；on|off 开关压缩；preview 预览压缩效果；logs 列归档；show 按行读归档；grep 在归档里搜；reset 清零本会话统计。',
      parameters: {
        type: 'object',
        properties: {
          op: {
            type: 'string',
            enum: ['status', 'sessions', 'on', 'off', 'preview', 'logs', 'show', 'grep', 'reset'],
            description: '要执行的动作，默认 status',
          },
          text: { type: 'string', description: 'preview：直接给一段原文' },
          path: {
            type: 'string',
            description: 'preview：读本地文件；show/grep：归档文件名或路径（相对 archive 目录）',
          },
          from: { type: 'number', description: 'show：从第几行开始，默认 1' },
          lines: { type: 'number', description: 'show：读多少行，默认 120' },
          pattern: { type: 'string', description: 'grep：正则或关键词' },
          before: { type: 'number', description: 'grep：命中前显示几行，默认 2' },
          after: { type: 'number', description: 'grep：命中后显示几行，默认 2' },
          limit: { type: 'number', description: 'logs/grep：最多多少条，默认 logs 10 / grep 20' },
        },
        required: ['op'],
        additionalProperties: false,
      },
      output: {
        schema: {
          type: 'object',
          properties: { report: { type: 'string' } },
          required: ['report'],
          additionalProperties: false,
        },
        render(_args, value) {
          return [{ type: 'text', text: String(value?.report ?? '') }]
        },
      },
      async execute(args) {
        await ready
        const op = String(args?.op ?? 'status')
        if (op === 'on' || op === 'off') {
          enabled = op === 'on'
          persist()
          return {
            report: `token-saver 已${enabled ? '开启' : '关闭'}（立即生效，无需重启）`,
          }
        }
        if (op === 'reset') {
          const reset = blankStats()
          reset.firstAt = Date.now()
          Object.assign(session, reset)
          trimSessions()
          persist()
          return { report: 'token-saver 本会话统计已清零（其它会话与累计统计保留，op=sessions 看全部）' }
        }
        if (op === 'sessions') {
          const limit = Math.min(50, Math.max(1, Math.floor(Number(args?.limit) || 20)))
          const rows = [...sessions.entries()]
            .filter(([, rec]) => rec.compressed > 0 || rec.calls > 0)
            .sort((a, b) => (b[1].lastAt ?? 0) - (a[1].lastAt ?? 0))
            .slice(0, limit)
          if (rows.length === 0) return { report: '还没有任何会话产生压缩记录' }
          const lines = [`每个会话的总节省（共 ${rows.length} 个有记录，按最近活动排序）：`]
          rows.forEach(([sid, rec], index) => {
            const mark = sid === currentSid ? ' ← 本会话' : ''
            const label = rec.title ? `${rec.title}（${sessionLabel(sid)}）` : sessionLabel(sid)
            const ratio = rec.rawChars > 0 ? pct(rec.rawChars, rec.outChars) : '0%'
            lines.push(
              `${String(index + 1).padStart(2, ' ')}. ${label}${mark}　压缩 ${int(rec.compressed)} 次，省 ${int(
                rec.savedChars,
              )} 字 ≈ ${int(rec.savedTokens)} token（原文 ${int(rec.rawChars)} 字，省 ${ratio}）`,
            )
          })
          lines.push(`累计（自 ${lifetime.since ? lifetime.since.slice(0, 10) : '今日'}）：省 ${int(lifetime.savedChars)} 字 ≈ ${int(lifetime.savedTokens)} token`)
          return { report: lines.join('\n') }
        }
        if (op === 'preview') {
          let source = typeof args?.text === 'string' ? args.text : ''
          const path = typeof args?.path === 'string' ? args.path : ''
          let previewNote = ''
          if (!source && path) {
            try {
              const got = await readCapped(path, PREVIEW_MAX)
              source = got.text
              if (got.truncated) previewNote = `（文件 ${int(got.size)} 字节，只读了前 ${int(PREVIEW_MAX)} 字节）`
            } catch (error) {
              return { report: `读不到 ${path}：${error?.message ?? error}` }
            }
          }
          if (!source) {
            return { report: 'preview 需要 text=一段原文 或 path=本地文件路径' }
          }
          const out = compact(source, cfg)
          const sample = out.text.length > 900 ? `${out.text.slice(0, 900)}\n…` : out.text
          const lines = [
            `原文 ${int(source.length)} 字 ≈ ${int(estimateTokens(source))} token${previewNote}`,
            `压缩 ${int(out.text.length)} 字 ≈ ${int(estimateTokens(out.text))} token（省 ${pct(source.length, out.text.length)}）`,
            out.skipped
              ? `未压缩：命中保护规则（${out.skipped}）`
              : `去噪：ANSI ${int(out.stats.ansiChars)} 字 / 空行 ${int(out.stats.blankLines)} 行 / 完全重复 ${int(out.stats.dupLines)} 行 / 近似重复 ${int(out.stats.nearDupLines)} 行`,
            out.errorLines > 0 ? `错误行回捞：${int(out.errorLines)} 条（原本会被中段省略吃掉）` : '错误行回捞：本次无命中',
            out.truncated ? `中段省略：${int(out.removedChars)} 字 / ${int(out.removedLines)} 行` : '中段未省略',
            '---- 压缩后开头 ----',
            sample,
          ]
          return { report: lines.join('\n') }
        }
        if (op === 'logs') {
          const limit = Math.min(50, Math.max(1, Number(args?.limit) || 10))
          const names = await archiveNames()
          if (names.length === 0) return { report: `归档目录还是空的：${archiveDir}` }
          const rows = []
          for (const name of names.slice(0, limit)) {
            let size = 0
            try {
              size = (await stat(join(archiveDir, name))).size
            } catch {}
            rows.push(`${name}  ${int(size)} 字`)
          }
          return {
            report: [
              `归档目录：${archiveDir}（共 ${names.length} 个，显示最近 ${rows.length} 个）`,
              ...rows,
              '看内容：token_saver op=show path=<文件名> from=1 lines=120',
            ].join('\n'),
          }
        }
        if (op === 'show') {
          const file = resolveArchive(args?.path)
          if (!file) return { report: 'path 要给归档文件名（先 op=logs 列出），只能是 archive 目录里的文件' }
          let raw = ''
          let showNote = ''
          try {
            const got = await readCapped(file, READ_MAX)
            raw = got.text
            if (got.truncated) showNote = `（文件 ${int(got.size)} 字节，只读了前 ${int(READ_MAX)} 字节）`
          } catch (error) {
            return { report: `读不到 ${file}：${error?.message ?? error}` }
          }
          const all = raw.split('\n')
          const from = Math.max(1, Math.floor(Number(args?.from) || 1))
          const take = Math.min(400, Math.max(1, Math.floor(Number(args?.lines) || 120)))
          const slice = all.slice(from - 1, from - 1 + take)
          const consumed = from - 1 + slice.length
          const more = all.length - consumed
          const head = `--- ${basename(file)} 第 ${from}-${consumed} 行 / 共 ${all.length} 行${
            more > 0 ? `，还有 ${more} 行（from=${consumed + 1}）` : ''
          }${showNote} ---`
          return { report: [head, ...slice].join('\n') }
        }
        if (op === 'grep') {
          const pattern = String(args?.pattern ?? '').trim()
          if (!pattern) return { report: 'grep 需要 pattern=正则或关键词' }
          const file = resolveArchive(args?.path)
          if (!file) return { report: 'path 要给归档文件名（先 op=logs 列出）' }
          let raw = ''
          try {
            const got = await readCapped(file, READ_MAX)
            raw = got.text
            if (got.truncated) raw += `\n[token-saver：文件 ${int(got.size)} 字节，只搜了前 ${int(READ_MAX)} 字节]`
          } catch (error) {
            return { report: `读不到 ${file}：${error?.message ?? error}` }
          }
          let re
          try {
            re = new RegExp(pattern, 'i')
          } catch {
            re = new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i')
          }
          const before = Math.min(10, Math.max(0, Math.floor(Number(args?.before) ?? 2)))
          const after = Math.min(10, Math.max(0, Math.floor(Number(args?.after) ?? 2)))
          const maxHits = Math.min(60, Math.max(1, Math.floor(Number(args?.limit) || 20)))
          const all = raw.split('\n')
          const hits = []
          for (let i = 0; i < all.length && hits.length < maxHits; i++) {
            if (re.test(all[i])) hits.push(i)
          }
          if (hits.length === 0) return { report: `${basename(file)} 里没找到 /${pattern}/` }
          const keep = new Set()
          for (const i of hits) {
            for (let k = Math.max(0, i - before); k <= Math.min(all.length - 1, i + after); k++) keep.add(k)
          }
          const out = []
          let prev = -2
          for (const k of [...keep].sort((a, b) => a - b)) {
            if (k !== prev + 1) out.push('  ⋯')
            out.push(`${k + 1}: ${all[k]}`)
            prev = k
          }
          const head = `--- ${basename(file)}：命中 ${hits.length} 处（最多显示 ${maxHits} 处） ---`
          return { report: [head, ...out].join('\n') }
        }

        const since = lifetime.since ? lifetime.since.slice(0, 10) : '今日'
        const names = await archiveNames()
        return {
          report: [
            `token-saver v${VERSION}　状态：${enabled ? '开' : '关'}`,
            `生效工具：${cfg.tools.join('、')}（≥${int(cfg.minChars)} 字才处理，收益 ≥${int(cfg.minGain)} 字才替换）`,
            `HTML 工具：${cfg.htmlTools.length ? cfg.htmlTools.join('、') : '无'}（剥标签 + 文本压缩）`,
            `错误行回捞：${cfg.keepErrors ? `开（每条带 ${int(cfg.errorContext)} 行后文，上限 ${int(cfg.errorMaxLines)} 行）` : '关'}`,
            `近似重复折叠：${cfg.nearDup ? `开（连续 ≥${int(cfg.nearDupRun)} 行同骨架，总省 ≥${int(cfg.nearDupMinSaving)} 字才动手）` : '关'}`,
            `本会话（${sessionLabel(currentSid)}${session.title ? ` · ${session.title}` : ''}）：处理 ${int(session.calls)} 次，压缩 ${int(session.compressed)} 次，省 ${int(session.savedChars)} 字 ≈ ${int(session.savedTokens)} token`,
            `　其中回捞错误行 ${int(session.errorLines)} 条，折叠近似重复行 ${int(session.nearDupLines)} 行`,
            `累计（自 ${since}，${int([...sessions.values()].filter((rec) => rec.compressed > 0).length)} 个会话）：压缩 ${int(lifetime.compressed)} 次，省 ${int(lifetime.savedChars)} 字 ≈ ${int(lifetime.savedTokens)} token`,
            `轮询：本进程已响应 ${int(stateHits)} 次（10 秒没用户操作就该停住）`,
            '每个会话各省多少：token_saver op=sessions',
            `归档：${archiveDir}（${names.length} 个文件，保留最近 ${int(cfg.maxArchives)} 个；op=logs 列出，op=show/grep 读）`,
          ].join('\n'),
        }
      },
    }),
  )

  // ---- WebUI 桥：输入框上方的小条（client.js）读取实时数字 ----
  const statePayload = () => ({
    ok: true,
    version: VERSION,
    enabled,
    tools: cfg.tools,
    htmlTools: cfg.htmlTools,
    keepErrors: cfg.keepErrors,
    nearDup: cfg.nearDup,
    minChars: cfg.minChars,
    minGain: cfg.minGain,
    stateHits,
    sessionId: currentSid,
    sessionLabel: sessionLabel(currentSid),
    sessionTitle: session.title ?? null,
    sessionCount: [...sessions.values()].filter((rec) => rec.compressed > 0).length,
    compressed: session.compressed,
    calls: session.calls,
    rawChars: session.rawChars,
    outChars: session.outChars,
    savedChars: session.savedChars,
    savedTokens: session.savedTokens,
    archived: session.archived,
    errorLines: session.errorLines,
    nearDupLines: session.nearDupLines,
    lastTool: session.lastTool,
    lastAt: session.lastAt,
    // 小条点开后的明细：只带最近有压缩记录的会话，够看、够小（8 条）
    sessions: [...sessions.entries()]
      .filter(([, rec]) => rec.compressed > 0)
      .sort((a, b) => (b[1].lastAt || 0) - (a[1].lastAt || 0))
      .slice(0, 8)
      .map(([sid, rec]) => ({
        id: sid,
        label: sessionLabel(sid),
        title: rec.title ?? null,
        compressed: rec.compressed,
        rawChars: rec.rawChars,
        outChars: rec.outChars,
        savedChars: rec.savedChars,
        savedTokens: rec.savedTokens,
        lastAt: rec.lastAt,
      })),
    lifetime: {
      compressed: lifetime.compressed,
      rawChars: lifetime.rawChars,
      outChars: lifetime.outChars,
      savedChars: lifetime.savedChars,
      savedTokens: lifetime.savedTokens,
      errorLines: lifetime.errorLines,
      nearDupLines: lifetime.nearDupLines,
      since: lifetime.since,
    },
  })

  const writeJson = (res, status, body) => {
    try {
      res.statusCode = status
      res.setHeader('content-type', 'application/json; charset=utf-8')
      res.setHeader('cache-control', 'no-store')
      res.end(JSON.stringify(body))
    } catch {}
  }

  // 同源 + 非跨站即可读：这条桥只暴露字数统计，没有敏感信息。
  const bridgeAllowed = (req, res) => {
    if (req.headers?.['sec-fetch-site'] === 'cross-site') {
      writeJson(res, 403, { ok: false, error: 'cross-site request rejected' })
      return false
    }
    const hostHeader = String(req.headers?.host ?? '')
    const origin = req.headers?.origin
    if (typeof origin === 'string' && origin.length > 0) {
      try {
        if (new URL(origin).host !== hostHeader) {
          writeJson(res, 403, { ok: false, error: 'origin mismatch' })
          return false
        }
      } catch {
        writeJson(res, 403, { ok: false, error: 'origin unparsable' })
        return false
      }
    }
    return true
  }

  const readSmallJson = (req) =>
    new Promise((resolve) => {
      let raw = ''
      let settled = false
      const finish = (value) => {
        if (settled) return
        settled = true
        resolve(value)
      }
      req.on('data', (chunk) => {
        raw += chunk
        if (raw.length > 4096) {
          finish(undefined)
          try {
            req.destroy()
          } catch {}
        }
      })
      req.on('end', () => {
        if (!raw.trim()) return finish({})
        try {
          finish(JSON.parse(raw))
        } catch {
          finish(undefined)
        }
      })
      req.on('error', () => finish(undefined))
    })

  const registerBridge = (webServer) => {
    if (!webServer || typeof webServer.register !== 'function') return
    const routes = [
      {
        kind: 'exact',
        path: '/api/token-saver/state',
        handler: (req, res) => {
          if (!bridgeAllowed(req, res)) return
          if (req.method && req.method !== 'GET' && req.method !== 'HEAD') {
            writeJson(res, 405, { ok: false, error: 'method not allowed' })
            return
          }
          stateHits++
          writeJson(res, 200, statePayload())
        },
      },
      {
        kind: 'exact',
        path: '/api/token-saver/switch',
        handler: async (req, res) => {
          if (!bridgeAllowed(req, res)) return
          if (req.method !== 'POST') {
            writeJson(res, 405, { ok: false, error: 'method not allowed' })
            return
          }
          const body = await readSmallJson(req)
          const op = body && typeof body.op === 'string' ? body.op : ''
          if (op !== 'on' && op !== 'off') {
            writeJson(res, 400, { ok: false, error: 'op must be on or off' })
            return
          }
          enabled = op === 'on'
          persist()
          writeJson(res, 200, statePayload())
        },
      },
    ]
    for (const route of routes) {
      ctx.effect(() => {
        let dispose
        try {
          dispose = webServer.register(route)
        } catch (error) {
          ctx.logger?.warn?.('dsh-token-saver: bridge route not registered: %s', error?.message ?? error)
          return () => {}
        }
        return () => {
          try {
            if (typeof dispose === 'function') dispose()
          } catch {}
        }
      }, `dsh-token-saver:bridge ${route.path}`)
    }
  }

  const webServer = typeof ctx.get === 'function' ? ctx.get('webServer') : undefined
  if (webServer !== undefined) registerBridge(webServer)
  else if (typeof ctx.inject === 'function') {
    ctx.inject(['webServer'], (innerCtx) => registerBridge(innerCtx.get('webServer')))
  }
}
