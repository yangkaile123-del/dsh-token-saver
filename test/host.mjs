// 宿主侧的回归测试：钩子记账、开关持久化、会话淘汰、桥路由、限长读。
// 用桩 ctx 真跑 apply()，不依赖引擎；DSH_HOME 指向临时目录，不碰真实 stats.json。
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const HOME = mkdtempSync(join(tmpdir(), 'token-saver-host-'))
process.env.DSH_HOME = HOME

const { apply } = await import('../index.js')

function makeCtx() {
  const state = { handler: null, tool: null, routes: [], webServer: null }
  const ws = {
    register(route) {
      state.routes.push(route)
      return () => {}
    },
  }
  state.webServer = ws
  const ctx = {
    logger: { warn: (...a) => console.error('WARN', ...a) },
    on(channel, fn) {
      if (channel === 'tools/post-execute') state.handler = fn
      return () => {}
    },
    effect(fn) {
      return fn()
    },
    get(name) {
      if (name === 'webServer') return ws
      return undefined
    },
    inject(_deps, fn) {
      fn({
        tools: { register(def) { state.tool = def; return () => {} } },
        get: (n) => ctx.get(n),
      })
      return () => {}
    },
  }
  return { ctx, state }
}

const { ctx, state } = makeCtx()
apply(ctx, { enabled: true, tools: ['bash', 'pwsh', 'job_output'], htmlTools: ['web_fetch'] })
assert.equal(typeof state.handler, 'function', 'post-execute 没注册上')
assert.equal(typeof state.tool, 'object', 'token_saver 工具没注册上')
assert.equal(state.routes.length, 2, '桥应该有两条路由')

const next = async () => ({ kind: 'accept' })
const big = (tag) => {
  const nouns = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot']
  return Array.from({ length: 400 }, (_, i) =>
    `[${tag}] INFO worker-${i % 4} GET /api/${nouns[i % nouns.length]}/${i} 200 ${10 + (i % 5)}ms id=${900000 + i}`,
  ).join('\n')
}
const execOf = (sid, title) => ({ name: 'bash', agent: { session: { id: sid, header: { title } } } })

// 1) 钩子：压大输出 → accept + 落归档
const decision = await state.handler(execOf('sess-A', '装插件'), { content: [{ type: 'text', text: big('a') }] }, next)
assert.equal(decision.kind, 'accept')
assert.ok(decision.content[0].text.length < big('a').length, '内容没被压小')
assert.ok(decision.content[0].text.includes('token-saver：'), '缺少压缩尾注')

// 2) 小输出原样放行
const small = await state.handler(execOf('sess-A', '装插件'), { content: [{ type: 'text', text: 'ok' }] }, next)
assert.equal(small.kind, 'accept')
assert.equal(small.content, undefined, '小输出不该替换内容')

// 3) 关掉开关 → 写入 stats.json → 重新 apply 后仍是关（重启不该自己打开）
await state.tool.execute({ op: 'off' })
await new Promise((r) => setTimeout(r, 2800)) // 等一次去抖落盘
const statsPath = join(HOME, 'storages', 'token-saver', 'stats.json')
const stats = JSON.parse(readFileSync(statsPath, 'utf8'))
assert.equal(stats.enabled, false, 'enabled 没落盘')
assert.ok(stats.sessions && Object.keys(stats.sessions).length > 0, '会话没落盘')

const second = makeCtx()
apply(second.ctx, { enabled: true })
const reopened = await second.state.tool.execute({ op: 'status' })
assert.ok(reopened.report.includes('状态：关'), '重启后开关没恢复：' + reopened.report.split('\n')[0])

// 4) 会话淘汰：造 130 个会话，当前会话必须活下来，总数被压到 120
await second.state.tool.execute({ op: 'on' })
for (let i = 0; i < 130; i++) {
  await second.state.handler(execOf(`bulk-${i}`, `批量${i}`), { content: [{ type: 'text', text: 'ok' }] }, next)
}
await new Promise((r) => setTimeout(r, 2800))
const after = JSON.parse(readFileSync(statsPath, 'utf8'))
const keep = Object.keys(after.sessions ?? {})
assert.ok(keep.length <= 120, `会话没淘汰到上限：${keep.length}`)
assert.ok(keep.includes('bulk-129'), '当前会话被淘汰了')

// 5) 桥：state 只收 GET；switch 改开关并返回最新状态
const route = (p) => state.routes.find((r) => r.path === p).handler
const call = async (handler, { method = 'GET', headers = {}, body = '' } = {}) => {
  const req = { method, headers: { host: '127.0.0.1:3080', ...headers } }
  const chunks = []
  const res = {
    statusCode: 0,
    headers: {},
    setHeader(k, v) { this.headers[k] = v },
    end(chunk) { if (chunk) chunks.push(chunk) },
  }
  if (body) {
    req.on = (ev, fn) => { if (ev === 'data') fn(body); if (ev === 'end') fn() }
    req.destroy = () => {}
  }
  await handler(req, res)
  return { status: res.statusCode, headers: res.headers, body: chunks.join('') ? JSON.parse(chunks.join('')) : null }
}

const gotState = await call(route('/api/token-saver/state'))
assert.equal(gotState.status, 200)
assert.equal(gotState.body.ok, true)
assert.equal(gotState.headers['cache-control'], 'no-store', 'state 不该被缓存')

const badMethod = await call(route('/api/token-saver/state'), { method: 'POST', body: '{}' })
assert.equal(badMethod.status, 405)

const switched = await call(route('/api/token-saver/switch'), { method: 'POST', body: JSON.stringify({ op: 'off' }) })
assert.equal(switched.status, 200)
assert.equal(switched.body.enabled, false)

const badOp = await call(route('/api/token-saver/switch'), { method: 'POST', body: JSON.stringify({ op: 'nope' }) })
assert.equal(badOp.status, 400)

const crossSite = await call(route('/api/token-saver/state'), { headers: { 'sec-fetch-site': 'cross-site' } })
assert.equal(crossSite.status, 403)

// 6) preview path 限长：3MB 文件只读前 2MB
const archiveDir = join(HOME, 'storages', 'token-saver', 'archive')
mkdirSync(archiveDir, { recursive: true })
const hugePath = join(archiveDir, 'huge.log')
writeFileSync(hugePath, 'x'.repeat(3 * 1024 * 1024))
const previewed = await state.tool.execute({ op: 'preview', path: hugePath })
assert.ok(previewed.report.includes('只读了前'), 'preview 没限长：' + previewed.report.split('\n')[0])

// 6b) preview 得认 `~` 和相对路径（真机上就是这么用的）
const tildeFile = join(HOME, 'tilde-sample.log')
writeFileSync(tildeFile, Array.from({ length: 400 }, (_, i) => `line ${i} 都是一样的内容 ${'x'.repeat(40)}`).join('\n'))
const tildePreview = await state.tool.execute({ op: 'preview', path: '~/tilde-sample.log' })
assert.ok(!tildePreview.report.startsWith('读不到'), '`~` 没展开：' + tildePreview.report.split('\n')[0])
assert.ok(tildePreview.report.includes('原文'), 'preview 应该拿到内容：' + tildePreview.report.split('\n')[0])
const relPreview = await state.tool.execute({ op: 'preview', path: 'tilde-sample.log' })
assert.ok(!relPreview.report.startsWith('读不到'), '相对路径没解析：' + relPreview.report.split('\n')[0])

// 7) 归档路径越界要被拒
const escape = await state.tool.execute({ op: 'show', path: '../../etc/passwd' })
assert.ok(escape.report.includes('只能是 archive'), '越界路径没被拦住：' + escape.report)

// 8) read 整篇读会被按行压缩，并明确说出省略了第几行
await state.tool.execute({ op: 'on' }) // 上面桥测试把开关关了，这里打开
const readLines = Array.from({ length: 600 }, (_, i) => `${i + 1}: const value${i + 1} = compute(${i + 1})`)
const readText = readLines.join('\n')
const readExec = {
  name: 'read',
  arguments: { file_path: '/tmp/big-source.js' },
  agent: { session: { id: 'sess-read', header: { title: '读大文件' } } },
}
const readOut = await state.handler(readExec, { content: [{ type: 'text', text: readText }] }, next)
assert.equal(readOut.kind, 'accept', 'read 大输出应该被压缩')
assert.ok(readOut.content[0].text.length < readText.length / 2, 'read 没被压小')
assert.ok(readOut.content[0].text.includes('第 61–560 行'), 'read 压缩要说出省略的行号：' + readOut.content[0].text.slice(0, 200))
assert.ok(readOut.content[0].text.includes('offset=61'), 'read 压缩要给出回读提示')
assert.ok(readOut.content[0].text.includes('1: const value1'), 'read 开头要保留')
assert.ok(readOut.content[0].text.includes('600: const value600'), 'read 结尾要保留')

// 9) 指定 offset/limit 的 read 不能动（用户点名要那一段）
const targeted = await state.handler(
  { ...readExec, arguments: { file_path: '/tmp/big-source.js', offset: 300, limit: 50 } },
  { content: [{ type: 'text', text: readText }] },
  next,
)
assert.equal(targeted.kind, 'accept')
assert.equal(targeted.content, undefined, '带 offset/limit 的 read 不该被压缩')

// 10) 小 read 放行 + 出错结果放行
const smallRead = await state.handler(
  { ...readExec, arguments: { file_path: '/tmp/small.js' } },
  { content: [{ type: 'text', text: '1: ok\n2: ok' }] },
  next,
)
assert.equal(smallRead.content, undefined, '小 read 不该被压缩')
const failedRead = await state.handler(
  readExec,
  { isError: true, content: [{ type: 'text', text: readText }] },
  next,
)
assert.equal(failedRead.content, undefined, '失败的 read 不该被压缩')

// 11) 结构化摘要会计数
const csvText = ['id,status,ms']
  .concat(Array.from({ length: 500 }, (_, i) => `${i + 1},${i % 3 ? 'ok' : 'error'},${(i * 13) % 400}`))
  .join('\n')
const csvOut = await state.handler(execOf('sess-A', '装插件'), { content: [{ type: 'text', text: csvText }] }, next)
assert.equal(csvOut.kind, 'accept')
assert.ok(csvOut.content[0].text.includes('结构：CSV'), 'CSV 摘要没进输出')
const statusWithDigest = await state.tool.execute({ op: 'status' })
assert.ok(/结构化摘要 \d+ 次/.test(statusWithDigest.report), 'status 没统计摘要次数')
assert.ok(/read 压缩 \d+ 次/.test(statusWithDigest.report), 'status 没统计 read 压缩次数')

console.log('PASS host: 钩子 / 开关持久化 / 会话淘汰 / 桥路由 / 限长读 / 路径越界 / read 压缩 / 结构化摘要')
