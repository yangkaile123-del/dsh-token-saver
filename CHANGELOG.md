# Changelog

## v0.2.0 — 2026-11-28

被省略的中段里有什么，现在不用重跑命令也能知道。

### 新增

- **错误行回捞**（`keepErrors`）：中段省略前先扫 `ERROR / FATAL / exception / traceback / panic /
  timeout / ENOENT / ECONNREFUSED …`，命中行带 `errorContext`(3) 行后文抽出，上限 `errorMaxLines`(40) 行，
  放在省略标记后面。以前「报错恰好落在中段」会被位置型压缩一起删掉，这是最疼的一个坑。
- **近似重复行折叠**（`nearDup`）：连续 ≥`nearDupRun`(5) 行骨架相同（时间戳 / id / 耗时 / UUID / hex
  换成占位符后一样）就折成「首行 + `↳ 同上 N 行（骨架相同：…）` + 末行」，
  总省 ≥`nearDupMinSaving`(2000) 字才动手。
- **HTML 压缩**（`compactHtml` + `htmlTools`，默认 `["web_fetch"]`）：删 `<script>/<style>/<svg>/注释`，
  块级标签转换行，实体解码，再走文本管道。
- **归档检索**：`token_saver` 新增 `logs` / `show` / `grep` 三个 op，被省略的部分按行读回来；
  路径限制在 archive 目录内。
- **统计口径**：输入框小条改为累计（`lifetime`）口径，重启不再归零；启动时修复
  旧版本留下的 `rawChars < savedChars` 不一致。

### 变化

- `token_saver status` 增加错误行回捞数、近似重复折叠行数、HTML 工具列表。
- `preview` 显示回捞条数与近似重复统计。
- 会话统计新增 `errorLines`、`nearDupLines` 计数。

### 没变

- 受保护内容（diff / PEM / 证书）继续原样放行。
- 中段省略仍然落盘归档，删归档仍按时间戳删最旧。

## v0.1.0 — 2026-11-28

首个版本：ANSI 去噪、空行/完全重复行折叠、中段省略、全文归档、`token_saver` 工具、
输入框小条（`conversation.input.dock`，order 28）、`/api/token-saver/state|switch` 桥。
