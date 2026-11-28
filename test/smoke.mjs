import assert from 'node:assert/strict'
import { compact, estimateTokens, stripAnsi } from '../lib/compact.mjs'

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

const diffSrc = 'diff --git a/x b/x\n@@ -1,3 +1,3 @@\n-a\n+b\n'
const diffOut = compact(diffSrc, {})
assert.equal(diffOut.skipped, 'protected', 'diff 必须原样放行')
assert.equal(diffOut.text, diffSrc, 'diff 内容不能被改写')

const keySrc = '-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----\n'
assert.equal(compact(keySrc, {}).skipped, 'protected', '私钥必须原样放行')

const shortSrc = 'ok\n'
assert.equal(compact(shortSrc, {}).savedChars, 0, '短输出不压缩')

assert.equal(stripAnsi('\u001B[1;31mred\u001B[0m'), 'red')
assert.ok(estimateTokens('hello world') > 0)
assert.ok(estimateTokens('中文中文中文') >= 6)

console.log('PASS')
console.log(
  JSON.stringify(
    {
      rawChars: src.length,
      outChars: out.text.length,
      savedChars: out.savedChars,
      savedPct: `${Math.round((1 - out.text.length / src.length) * 100)}%`,
      rawTokens: estimateTokens(src),
      outTokens: estimateTokens(out.text),
      removedLines: out.removedLines,
      stats: out.stats,
      head: out.text.slice(0, 160),
    },
    null,
    2,
  ),
)
