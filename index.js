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
import { mkdir, readFile, readdir, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { compact, estimateTokens } from './lib/compact.mjs'

export const name = 'dsh-token-saver'
export const inject = ['tools']

const VERSION = '0.1.0'

const DEFAULTS = {
  enabled: true,
  tools: ['bash', 'pwsh', 'job_output'],
  minChars: 1800,
  headChars: 2200,
  tailChars: 2200,
  minGain: 500,
  archive: true,
  maxArchives: 80,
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
  for (const key of ['minChars', 'headChars', 'tailChars', 'minGain', 'maxArchives']) {
    const value = Number(cfg[key])
    cfg[key] = Number.isFinite(value) && value >= 0 ? Math.floor(value) : DEFAULTS[key]
  }
  cfg.archive = cfg.archive !== false

  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  const root = join(home, 'storages', 'token-saver')
  const archiveDir = join(root, 'archive')
  const statsFile = join(root, 'stats.json')

  const session = {
    calls: 0,
    compressed: 0,
    rawChars: 0,
    outChars: 0,
    savedChars: 0,
    savedTokens: 0,
    archived: 0,
    lastTool: null,
    lastAt: null,
  }
  const lifetime = {
    savedChars: 0,
    savedTokens: 0,
    rawChars: 0,
    outChars: 0,
    compressed: 0,
    since: null,
    archiveFiles: 0,
  }
  let enabled = cfg.enabled !== false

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
      const file = join(archiveDir, `${nowStamp()}-${tool.replace(/[^\w.-]/g, '_')}.log`)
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
  async function flush() {
    try {
      await mkdir(root, { recursive: true })
      await writeFile(
        statsFile,
        JSON.stringify(
          {
            plugin: name,
            version: VERSION,
            updatedAt: new Date().toISOString(),
            lifetime,
          },
          null,
          2,
        ) + '\n',
        'utf8',
      )
    } catch {}
  }
  function persist() {
    if (timer) return
    timer = setTimeout(() => {
      timer = null
      void flush()
    }, 2500)
    timer?.unref?.()
  }

  void (async () => {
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
      if (!enabled) return next()
      const tool = String(exec?.name ?? exec?.toolName ?? '')
      if (!tool || HARD_SKIP.has(tool) || !cfg.tools.includes(tool)) return next()

      const blocks = result?.content
      if (!Array.isArray(blocks) || blocks.length === 0) return next()

      session.calls++
      session.lastTool = tool
      session.lastAt = Date.now()

      const replaced = []
      let touched = false

      for (const block of blocks) {
        if (block?.type !== 'text' || typeof block.text !== 'string' || block.text.length < cfg.minChars) {
          replaced.push(block)
          continue
        }

        const out = compact(block.text, cfg)
        if (out.skipped || out.savedChars < cfg.minGain) {
          replaced.push(block)
          continue
        }

        let text = out.text
        if (out.truncated && cfg.archive) {
          const file = await saveArchive(tool, block.text)
          const where = file ? file.replace(home, '~') : '存档失败'
          text += `\n[token-saver：原文 ${int(block.text.length)} 字 → ${where}]`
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
        session.compressed++
        session.rawChars += block.text.length
        session.outChars += text.length
        session.savedChars += saved
        session.savedTokens += tokensSaved
        lifetime.compressed++
        lifetime.rawChars += block.text.length
        lifetime.outChars += text.length
        lifetime.savedChars += saved
        lifetime.savedTokens += tokensSaved
      }

      if (!touched) return next()
      persist()
      return { kind: 'accept', content: replaced }
    } catch {
      return next()
    }
  })

  // ---- 工具：token_saver ------------------------------------------------
  ctx.inject(['tools'], (sctx) =>
    sctx.tools.register({
      name: 'token_saver',
      description:
        'token-saver：op=status 看已省下多少字/token；on|off 立即开关输出压缩；preview 用 text 或 path 预览压缩效果；reset 清零会话统计。',
      parameters: {
        type: 'object',
        properties: {
          op: {
            type: 'string',
            enum: ['status', 'on', 'off', 'preview', 'reset'],
            description: '要执行的动作，默认 status',
          },
          text: { type: 'string', description: 'preview：直接给一段原文' },
          path: { type: 'string', description: 'preview：读取本地文件作为原文' },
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
        const op = String(args?.op ?? 'status')
        if (op === 'on' || op === 'off') {
          enabled = op === 'on'
          persist()
          return {
            report: `token-saver 已${enabled ? '开启' : '关闭'}（立即生效，无需重启）`,
          }
        }
        if (op === 'reset') {
          session.savedChars = 0
          session.savedTokens = 0
          session.compressed = 0
          session.calls = 0
          session.archived = 0
          return { report: 'token-saver 会话统计已清零（累计统计保留）' }
        }
        if (op === 'preview') {
          let source = typeof args?.text === 'string' ? args.text : ''
          const path = typeof args?.path === 'string' ? args.path : ''
          if (!source && path) {
            try {
              source = await readFile(path, 'utf8')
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
            `原文 ${int(source.length)} 字 ≈ ${int(estimateTokens(source))} token`,
            `压缩 ${int(out.text.length)} 字 ≈ ${int(estimateTokens(out.text))} token（省 ${pct(source.length, out.text.length)}）`,
            out.skipped
              ? `未压缩：命中保护规则（${out.skipped}）`
              : `去噪：ANSI ${int(out.stats.ansiChars)} 字 / 空行 ${int(out.stats.blankLines)} 行 / 重复行 ${int(out.stats.dupLines)} 行`,
            out.truncated ? `中段省略：${int(out.removedChars)} 字 / ${int(out.removedLines)} 行` : '中段未省略',
            '---- 压缩后开头 ----',
            sample,
          ]
          return { report: lines.join('\n') }
        }

        const since = lifetime.since ? lifetime.since.slice(0, 10) : '今日'
        return {
          report: [
            `token-saver v${VERSION}　状态：${enabled ? '开' : '关'}`,
            `生效工具：${cfg.tools.join('、')}（≥${int(cfg.minChars)} 字才处理，收益 ≥${int(cfg.minGain)} 字才替换）`,
            `本会话：处理 ${int(session.calls)} 次，压缩 ${int(session.compressed)} 次，省 ${int(session.savedChars)} 字 ≈ ${int(session.savedTokens)} token`,
            `累计（自 ${since}）：压缩 ${int(lifetime.compressed)} 次，省 ${int(lifetime.savedChars)} 字 ≈ ${int(lifetime.savedTokens)} token`,
            `存档：${archiveDir}（保留最近 ${int(cfg.maxArchives)} 个）`,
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
    minChars: cfg.minChars,
    minGain: cfg.minGain,
    compressed: session.compressed,
    calls: session.calls,
    rawChars: session.rawChars,
    outChars: session.outChars,
    savedChars: session.savedChars,
    savedTokens: session.savedTokens,
    archived: session.archived,
    lastTool: session.lastTool,
    lastAt: session.lastAt,
    lifetime: {
      compressed: lifetime.compressed,
      rawChars: lifetime.rawChars,
      outChars: lifetime.outChars,
      savedChars: lifetime.savedChars,
      savedTokens: lifetime.savedTokens,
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
