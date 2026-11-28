# Changelog

## v0.3.4 — 2026-11-28

轮询不再靠 `document.hidden`，改成「没人操作就停」。

### 改动

- 手机上 App 退到后台后 WebView 主线程照跑、`document.hidden` 常仍是 `false`（实测切后台 25 秒里轮询照涨 17 次），
  所以 v0.3.3 那道后台门实际等于没有。
- 现在看**最后一次用户操作距今多久**：距上次输入 / 点按 / 滚动 / 按键超过 10 秒就暂停轮询，
  任何交互立刻恢复并马上拉一次；`pageshow` / `pagehide` 也会重新点火和熄火。
- 另有 15 秒兜底心跳，保证空闲结束后能自己醒过来。
- `op=status` 的轮询计数说明改成「10 秒没用户操作就该停住」。

## v0.3.3 — 2026-11-28

一轮自查：修 6 个真 bug，补齐边界处理。

### 修复

- **`enabled` 没落盘**：`off` 之后重启引擎又自己变回开。现在开关状态写进 `stats.json`，启动时读回。
- **会话淘汰会把当前会话踢掉**：超过 120 个会话时，`trimSessions()` 可能删掉正在用的那条，
  小条数字继续涨但 `op=sessions` 里找不到它。现在跳过当前会话，并按超出数量精确淘汰。
- **`stats.json` 写一半会整份损坏**：改成临时文件 + `rename` 原子写，`flush` 串行化，不会读到半个文件。
- **HTML 里的 `<pre>` 被压成一行**：抓技术文档时整段代码挤成一行。现在 `<pre>` 整块先摘出来，
  空白规整后再原样放回，缩进和换行都保住。
- **归档同名覆盖**：同一毫秒两次落盘会互相覆盖，现在加 `-2`、`-3` 后缀。
- **`preview` / `show` / `grep` 会把整份文件读进内存**：改成限长读，
  `preview` 最多 2MB、`show`/`grep` 最多 16MB，超了会明说「只读了前 N 字节」。

### 体验

- 未触发压缩的工具调用也会记账，`op=status` 的「处理 N 次」不再偏小。
- 启动瞬间的时序问题修掉：插件加载完成前到来的调用不会再用默认配置判一遍。
- 关掉压缩时也认会话（`bindSession` 提前），小条不会显示「本会话（未开始）」。
- 小条轮询：**10 秒没有任何用户操作就暂停**（输入 / 点按 / 滚动 / 按键都算操作），
  一有操作立刻恢复并马上拉一次；请求失败按 1.5 倍退避到最多 15 秒；
  小条可键盘聚焦（回车 / 空格展开），开关按钮带 `aria-label` / `aria-pressed`。
- `/api/token-saver/state` 只接受 GET / HEAD，其余返回 405。
- `op=status` 多一行「轮询：本进程已响应 N 次」，用来确认空闲暂停是否真的生效。
  手机上 `document.hidden` 在 App 退到后台后常常仍是 `false`（WebView 主线程照跑），
  所以这一版不靠它判断，改成看「最后一次用户操作距今多久」。

### 测试

- 新增 `test/host.mjs`：用桩 ctx 真跑 `apply()`，覆盖钩子压缩、开关持久化、会话淘汰、
  桥路由鉴权、限长读、路径越界拒绝。`npm test` 现在跑 smoke + host 两组。

## v0.3.2 — 2026-11-28

小条点开看明细，开关改成旁边一个小按钮。

### 改动

- **点击主体 = 明细浮层**：在小条正上方弹出最近 8 个会话的省字 / 百分比 / 压缩次数，当前会话带 ▸，
  顶部一行汇总累计；再点一次或点到别处收起。
- **右侧独立小开关**：`开` / `关` 小按钮，点一下切换压缩（`POST /api/token-saver/switch`），
  自带 `stopPropagation`，不会连带翻面板。原来打算用长按，实测容易误触——废掉。
- **跳过也绑会话**：`bindSession(exec)` 提到跳过判断之前，`read` / `edit` / `token_saver` 这类不压缩的工具
  也会认下当前会话，重启后不会一直显示「本会话（未开始）」。
- `/api/token-saver/state` 新增 `sessions` 字段（最近 8 条有压缩记录的会话），供面板使用。

### 文档

- README 从 296 行压到 90 行，细节全部移到 `docs/details.md`
- 顶部声明**目标平台是手机版 DSH（DSH Mobile / Android）**，并放上小条实际截图 `docs/assets/pill.jpg`
- 修掉安装示例里写死的本机路径（`file:../../yang2/token-saver` → `file:./node_modules/dsh-token-saver`）

## v0.3.0 — 2026-11-28

每个会话省了多少，现在分开算、分开展示。

### 新增

- **按会话记账**：钩子里从 `exec.agent.session.id` 取会话身份（顺带带上会话标题），
  每个会话一份统计，落盘到 `stats.json` 的 `sessions` 字段（最多 120 个）。
  以前只有一个「本会话」桶，重启或换对话就混在一起，也看不出哪个对话真的省了。
- **`token_saver op=sessions`**：按最近活动排序列出每个会话的压缩次数、省字、token 与比例，
  当前会话带 `← 本会话` 标记。
- **小条双口径**：`本会话 原文 64.1k → 4.4k 字 · 省 93% ｜累计 142.3k`；
  悬停显示本会话次数、token、回捞错误行数与会话标题。
- **`reset` 只清本会话**，其它会话与累计统计保留。
- 包本身就是 bundle（`dsh.bundle.patch`），装进 `dsh.profile.bundles` 后出现在「已安装的插件」列表里，可开关、可卸载；同时要写进 profile 的 `dependencies`，否则 `installed` 为 `false`，设置页不会显示。

### 兼容

- 旧的 `stats.json` 没有 `sessions` 字段也能读；缺失时从零开始记，`lifetime` 不动。
- `/api/token-saver/state` 增加 `sessionId / sessionLabel / sessionTitle / sessionCount`。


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
