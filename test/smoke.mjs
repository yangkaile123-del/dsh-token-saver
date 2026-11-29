import assert from 'node:assert/strict'
import { compact, compactHtml, estimateTokens, skeletonOf, stripAnsi } from '../lib/compact.mjs'

/* ------------------------------------------------------------------ */
/* 1. 基础噪声：ANSI / 空行 / 完全重复行 / 中段省略                       */
/* ------------------------------------------------------------------ */
function noisyLog() {
  const parts = []
  parts.push('\u001B[32m✔\u001B[0m build started 2026-11-28T15:30:00+08:00')
  for (let i = 0; i < 400; i++) {
    parts.push(`\u001B[2K\u001B[1Gprogress ${i}/400  ${'#'.repeat(i % 40)}`)
    if (i % 50 === 0) parts.push('', '')
  }
  parts.push('module A: ' + 'x'.repeat(240))
  for (let i = 0; i < 120; i++) parts.push('same diagnostic line, nothing changes here')
  for (let i = 0; i < 400; i++) parts.push(`tail line ${i} ${'y'.repeat(10)}`)
  parts.push('\u001B[31mfailed: 1 test\u001B[0m')
  return parts.join('\r\n')
}

const src = noisyLog()
const out = compact(src, { headChars: 2200, tailChars: 2200 })

assert.equal(out.skipped, null, '普通日志不应被保护规则跳过')
assert.ok(out.savedChars > 4000, `压缩收益应大于 4000 字，实际 ${out.savedChars}`)
assert.ok(out.text.includes('中间省略'), '长输出应出现中段省略标记')
assert.ok(out.stats.dupLines > 0, '重复行应被折叠（计数进 stats）')
const dupOnly = compact(Array(50).fill('same line').join('\n'), {})
assert.ok(dupOnly.text.includes('上一行重复'), '折叠后应注明重复次数')
assert.ok(!out.text.includes('\u001B'), '压缩后不应残留 ANSI')
assert.ok(out.text.includes('build started'), '头部应保留')
assert.ok(out.text.includes('failed: 1 test'), '尾部应保留')

/* ------------------------------------------------------------------ */
/* 2. 保护规则：diff / 私钥 原样放行                                      */
/* ------------------------------------------------------------------ */
const diffSrc = 'diff --git a/x b/x\n@@ -1,3 +1,3 @@\n-a\n+b\n'
const diffOut = compact(diffSrc, {})
assert.equal(diffOut.skipped, 'protected', 'diff 必须原样放行')
assert.equal(diffOut.text, diffSrc, 'diff 内容不能被改写')

const keySrc = '-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----\n'
assert.equal(compact(keySrc, {}).skipped, 'protected', '私钥必须原样放行')

assert.equal(compact('ok\n', {}).savedChars, 0, '短输出不压缩')

/* ------------------------------------------------------------------ */
/* 3. 错误行回捞：中段被省略时，ERROR 行必须活下来                         */
/* ------------------------------------------------------------------ */
const NOUNS = ['alpha','bravo','charlie','delta','echo','foxtrot','golf','hotel','india','juliet','kilo','lima','mike','november','oscar','papa','quebec','romeo','sierra','tango','uniform','victor','whiskey','xray','yankee','zulu','anchor','beacon','cobalt','dynamo','ember','falcon','granite','harbor','indigo','jasper','kestrel','lumen','matrix','nimble']

function logWithHiddenError() {
  const lines = []
  for (let i = 0; i < 900; i++) {
    if (i === 300) {
      lines.push('ERROR: connection refused to db:5432 after 3 retries')
      lines.push('  at Pool.connect (/app/db.js:88:11)')
      lines.push('  at processTicksAndRejections (node:internal/process/task_queues:95:5)')
      lines.push('  caused by: ECONNREFUSED')
    } else {
      const noun = NOUNS[i % NOUNS.length]
      lines.push(`[15:${String(Math.floor(i / 60) % 60).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}] INFO  worker-${i % 4} handled request id=${100000 + i} cost=${12 + (i % 7)}ms status=200 path=/api/v1/${noun}/${i}`)
    }
  }
  lines.push('DONE: 900 requests served, p99=19ms')
  return lines.join('\n')
}

const errSrc = logWithHiddenError()
const errOut = compact(errSrc, { headChars: 2200, tailChars: 2200 })
assert.ok(errOut.truncated, '这条日志必须触发中段省略')
assert.ok(errOut.errorLines >= 1, `应回捞到错误行，实际 ${errOut.errorLines}`)
assert.ok(errOut.text.includes('connection refused'), '被省略中段里的 ERROR 行必须回捞出来')
assert.ok(errOut.text.includes('ECONNREFUSED'), '错误的后文（context 行）也要带上')
assert.ok(errOut.text.includes('中段命中'), '省略标记里应说明捞回了错误')
assert.ok(!errOut.text.includes('id=100100'), '普通中间行仍应被省略')
assert.ok(errOut.text.includes('DONE: 900 requests'), '尾部保留')

const noRescue = compact(errSrc, { keepErrors: false })
assert.equal(noRescue.errorLines, 0, 'keepErrors=false 时不回捞')
assert.ok(!noRescue.text.includes('connection refused'), 'keepErrors=false 时错误行留在被省略段')

/* ------------------------------------------------------------------ */
/* 4. 近似重复行：骨架相同就折叠                                          */
/* ------------------------------------------------------------------ */
assert.equal(
  skeletonOf('[15:41:02] INFO  worker-1 handled request id=100361 cost=16ms status=200'),
  skeletonOf('[15:42:03] INFO  worker-0 handled request id=100999 cost=12ms status=200'),
  '时间戳/数字不同但骨架应相同',
)
assert.notEqual(
  skeletonOf('[15:41:02] INFO  worker-1 handled request'),
  skeletonOf('[15:41:02] ERROR db refused'),
  '语义不同的行骨架必须不同',
)

const nearLines = []
for (let i = 0; i < 300; i++) {
  nearLines.push(`[15:${String(i % 60).padStart(2, '0')}:01] INFO  worker-${i % 4} request id=${100000 + i} cost=${12 + (i % 7)}ms status=200`)
}
const nearSrc = nearLines.join('\n')
const nearOut = compact(nearSrc, { headChars: 100000, tailChars: 100000, nearDupMinSaving: 0 })
assert.ok(nearOut.stats.nearDupLines > 0, `近似重复行应被折叠，实际 ${nearOut.stats.nearDupLines}`)
assert.ok(nearOut.text.includes('同上'), '折叠处应注明「同上 N 行」')
assert.ok(nearOut.text.includes('骨架相同'), '折叠处应给出骨架预览')
assert.ok(nearOut.text.includes('request id=100000'), '组内首行保留')
assert.ok(nearOut.text.includes('request id=100299'), '组内末行保留')

const gatedOut = compact(nearSrc, { headChars: 100000, tailChars: 100000, nearDupMinSaving: 1000000 })
assert.equal(gatedOut.stats.nearDupLines, 0, '收益没到线就不折近似重复')

const offOut = compact(nearSrc, { nearDup: false })
assert.equal(offOut.stats.nearDupLines, 0, 'nearDup=false 时完全不折')

/* ------------------------------------------------------------------ */
/* 5. HTML：web_fetch 这类输出先剥标签再压                                */
/* ------------------------------------------------------------------ */
const htmlSrc = `<!doctype html>
<html><head><title>Docs</title>
<script>var secret = "should-not-appear-in-context"; function track(){}</script>
<style>.a{color:red} .b{display:none}</style>
</head><body>
<nav><a href="/a">Home</a> <a href="/b">About</a></nav>
<h1>Installation</h1>
<p>Run <code>npm install</code> &amp; enjoy. Prices: 10 &lt; 20.</p>
<ul><li>first item</li><li>second item</li><li>third item</li></ul>
<div class="footer">&#169; 2026 Example &middot; All rights reserved</div>
<script>console.log("second script block")</script>
</body></html>`

const htmlOut = compactHtml(htmlSrc, { headChars: 4000, tailChars: 4000 })
assert.ok(htmlOut.savedChars > 0, 'HTML 应被压小')
assert.ok(!htmlOut.text.includes('should-not-appear-in-context'), 'script 内容必须消失')
assert.ok(!htmlOut.text.includes('display:none'), 'style 内容必须消失')
assert.ok(!htmlOut.text.includes('<p>'), '标签必须消失')
assert.ok(htmlOut.text.includes('Installation'), '标题保留')
assert.ok(htmlOut.text.includes('npm install'), '正文保留')
assert.ok(htmlOut.text.includes('first item'), '列表项保留')
assert.ok(htmlOut.text.includes('©'), 'HTML 实体解码')
assert.ok(htmlOut.text.includes('10 < 20'), '&lt; 应解码')

// 代码块里的缩进是内容，不能被空白规整压成一行
const codeHtml = '<h2>Example</h2><pre><code>const a = 1\n  if (a) {\n    run()\n  }</code></pre><p>after</p>'
const codeOut = compactHtml(codeHtml, { headChars: 4000, tailChars: 4000 })
assert.ok(codeOut.text.includes('const a = 1\n  if (a) {\n    run()\n  }'), 'pre 里的换行/缩进必须原样保留：' + JSON.stringify(codeOut.text))

const htmlProtected = compactHtml('<p>diff --git a/x b/x</p>\n<p>@@ -1,3 +1,3 @@</p>', {})
assert.equal(htmlProtected.skipped, 'protected', '剥完标签后的 diff 仍应受保护')

/* ------------------------------------------------------------------ */
/* 6. token 估算 / ANSI 兜底                                             */
/* ------------------------------------------------------------------ */
assert.equal(stripAnsi('\u001B[1;31mred\u001B[0m'), 'red')
assert.ok(estimateTokens('hello world') > 0)
assert.ok(estimateTokens('中文中文中文') >= 6)

/* ------------------------------------------------------------------ */
/* 7. 结构化摘要：JSON 数组 / CSv / 单行巨长错误区                        */
/* ------------------------------------------------------------------ */
const digestRows = []
for (let i = 1; i <= 1200; i++) {
  digestRows.push({ id: i, status: i % 4 === 0 ? 'error' : 'ok', latency_ms: (i * 37) % 900, name: `u${i}` })
}
const digestJson = JSON.stringify(digestRows)
const digestOut = compact(digestJson, {})
assert.ok(digestOut.digest.includes('JSON 数组'), 'JSON 数组应被识别出结构')
assert.ok(digestOut.digest.includes('1,200 条'), '摘要应包含行数')
assert.ok(/status：2 种取值（ok×900、error×300）/.test(digestOut.digest), '低基数字段应给出取值分布')
assert.ok(digestOut.text.includes('结构：'), '摘要应出现在压缩结果里')
assert.ok(digestOut.savedChars > 60000, `带摘要后仍应有大额收益，实际 ${digestOut.savedChars}`)

const digestCsv = ['id,status,ms'].concat(digestRows.map((r) => `${r.id},${r.status},${r.latency_ms}`)).join('\n')
const csvOut = compact(digestCsv, {})
assert.ok(csvOut.digest.includes('CSV'), 'CSV 应被识别出结构')
assert.ok(csvOut.digest.includes('3 列'), 'CSV 摘要应包含列数')

// 单行巨长的报错行不能把「错误行回捞」撑爆
const oneLineBomb = JSON.stringify(
  Array.from({ length: 900 }, (_, i) => ({ id: i, status: i % 2 ? 'error' : 'ok', msg: 'x'.repeat(40) })),
)
const bombOut = compact(oneLineBomb, {})
assert.ok(bombOut.text.length < oneLineBomb.length, '单行巨长输出必须被压缩')
assert.ok(bombOut.savedChars > 40000, `单行巨长也要有收益，实际 ${bombOut.savedChars}`)
assert.equal(bombOut.errorLines, 0, '单行数据里的 error 字样不应被当成日志错误行捞回来')

/* ------------------------------------------------------------------ */
/* 8. 被截断的 JSON 片段（bash 长输出只留尾部）/ 两列日志不能误判成表格    */
/* ------------------------------------------------------------------ */
// 只留尾部 → 开头的 `[` 和第一条记录都没了，摘要仍要认得出来
const truncatedJson = digestJson.slice(-60000)
const truncOut = compact(truncatedJson, {})
assert.ok(truncOut.digest.includes('片段'), '截断的 JSON 也要能救回结构：' + JSON.stringify(truncOut.digest.slice(0, 60)))
assert.ok(truncOut.digest.includes('个字段'), '截断片段也要给出字段')
assert.ok(truncOut.text.includes('单行数据'), '单行数据的省略标记要说清是按记录边界切的')
assert.ok(truncOut.text.includes('结构：'), '截断片段的摘要要进正文')
assert.equal(truncOut.errorLines, 0, '截断片段不应触发错误行回捞')

// `[15:04:59] INFO  worker-3 handled ...` 两列多空格，只是日志，不是对齐表格
const twoColLog = Array.from(
  { length: 400 },
  (_, i) => `[15:${String(Math.floor(i / 60) % 60).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}] INFO  worker-${i % 4} handled request id=${100000 + i}`,
).join('\n')
const twoColOut = compact(twoColLog, {})
assert.ok(!twoColOut.digest.includes('对齐表格'), '两列日志不能被认成对齐表格：' + JSON.stringify(twoColOut.digest.slice(0, 40)))

// CSV 里的 status=error 只是取值，不该捞几十行回来
const statusCsv = ['id,status,ms'].concat(digestRows.map((r) => `${r.id},${r.status},${r.latency_ms}`)).join('\n')
const csvRescue = compact(statusCsv, {})
const rescuedRows = (csvRescue.text.match(/^\s{2}\d+,(?:ok|error),\d+$/gm) ?? []).length
assert.ok(rescuedRows <= 8, `表格类数据的错误行最多留几行样本，实际 ${rescuedRows}`)

// 骨架完全统一的 JSONL：折叠吃满全文时摘要仍要出现在正文里（摘要在折叠前抽）
const uniformJsonl = Array.from({ length: 5000 }, (_, i) =>
  JSON.stringify({ ts: 1700000000 + i, level: 'info', msg: `请求 ${i}`, ms: i % 90 }),
).join('\n')
const uniformOut = compact(uniformJsonl, {})
assert.ok(uniformOut.stats.nearDupLines > 4000, '前提：这种数据应该被折叠')
assert.ok(uniformOut.text.includes('结构：JSONL'), '统一骨架 JSONL 的摘要被折叠弄空了：' + uniformOut.text.slice(-160))
assert.ok(uniformOut.digest.includes('结构：JSONL'), 'digest 字段也要有值')

/* ------------------------------------------------------------------ */
console.log('PASS')
console.log(
  JSON.stringify(
    {
      noise: {
        rawChars: src.length,
        outChars: out.text.length,
        savedChars: out.savedChars,
        savedPct: `${Math.round((1 - out.text.length / src.length) * 100)}%`,
        rawTokens: estimateTokens(src),
        outTokens: estimateTokens(out.text),
        removedLines: out.removedLines,
        stats: out.stats,
      },
      hiddenError: {
        rawChars: errSrc.length,
        outChars: errOut.text.length,
        savedPct: `${Math.round((1 - errOut.text.length / errSrc.length) * 100)}%`,
        errorLines: errOut.errorLines,
        removedChars: errOut.removedChars,
      },
      nearDup: {
        rawChars: nearSrc.length,
        outChars: nearOut.text.length,
        nearDupLines: nearOut.stats.nearDupLines,
      },
      html: {
        rawChars: htmlSrc.length,
        outChars: htmlOut.text.length,
        savedPct: `${Math.round((1 - htmlOut.text.length / htmlSrc.length) * 100)}%`,
        head: htmlOut.text.slice(0, 200),
      },
    },
    null,
    2,
  ),
)
