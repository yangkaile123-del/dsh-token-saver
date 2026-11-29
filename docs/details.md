# 深入说明

README 只留了最短的路径；这里是全部细节。

## 平台

- **目标平台：手机版 DSH（DSH Mobile / Android）**，引擎跑在手机本地（Android 原生 bionic，Node 24），本插件在该环境下实测可用
- 压缩钩子（`tools/post-execute`）与平台无关；小条依赖 Web 客户端的 `conversation.input.dock` 槽位，桌面版 DSH 若提供该槽位同样能用（未实测）
- 文件都是纯 ESM、无原生依赖，不需要编译

## 安装

### 方式 B：当 profile bundle 装（推荐）

```json
{
  "dependencies": { "@yangkaile123-del/dsh-token-saver": "^0.3.8" },
  "dsh": { "profile": { "bundles": ["@yangkaile123-del/dsh-token-saver", "...其它已有"] } }
}
```

- `bundles` 决定插不插进 loader 树：loader 会读包里的 `dsh.bundle.patch`（`cordis.patch.yml`）自动插入，不用手写补丁条目
- `dependencies` 决定插件管理器认不认：`readBundles()` 里 `const installed = dependencies.includes(name)`。**只写 `bundles` 会 `installed: false`**，设置页「已安装的插件」里看不见它
- `file:` 相对路径按 profile 目录解析（clone 在别处就写那个真实路径）；从 npm 安装就写版本号

### 方式 A：插进 profile 补丁（最通用，不需要 packaging）

```sh
cd <DSH_HOME>/profiles/<profile>
mkdir -p node_modules/@yangkaile123-del
git clone https://github.com/yangkaile123-del/dsh-token-saver node_modules/@yangkaile123-del/dsh-token-saver
```

在该 profile 的 `cordis.patch.yml` 末尾追加：

```yaml
- insert:
    - id: token-saver
      name: @yangkaile123-del/dsh-token-saver
      config:
        enabled: true
        tools: [bash, pwsh, job_output]
```

注意是数组项、缩进两格。这种方式不会出现在插件管理器的已安装列表里（它只是 loader 里的一行 insert）。

### 没网 / 连不上 github.com

用任意 GitHub 镜像，或从 [Releases](https://github.com/yangkaile123-del/dsh-token-saver/releases)
下载 tar 包解压到 `node_modules/dsh-token-saver`，内容一样。

### 装完验证

工具表里出现 `token_saver`；对话里跑一条长输出命令，看小条跳不跳数字。

## 配置

全部可选项，默认值：

| 键 | 默认 | 说明 |
|---|---|---|
| `enabled` | `true` | 总开关；运行中也能用 `token_saver on/off` 切 |
| `tools` | `["bash","pwsh","job_output"]` | 只处理这些工具的输出 |
| `minChars` | `1800` | 单个文本块短于这个字数直接跳过 |
| `headChars` | `2200` | 保留开头多少字 |
| `tailChars` | `2200` | 保留结尾多少字 |
| `minGain` | `500` | 压完省不到这个字数就当作没压 |
| `archive` | `true` | 只要压缩动过手就把原文落盘（含只做了近似重复折叠、没触发中段省略的情况） |
| `maxArchives` | `80` | 归档文件个数上限，超出按时间戳删最旧 |
| `maxArchiveBytes` | `209715200`（200MB） | 归档总量上限，超出继续从最旧的删；单份超过这个值直接不存 |
| `keepErrors` | `true` | 省略前把错误行（含后文）捞回来 |
| `errorContext` | `3` | 每条错误行后面带几行上下文 |
| `errorMaxLines` | `40` | 一次最多回捞多少行 |
| `nearDup` | `true` | 近似重复行折叠 |
| `nearDupRun` | `5` | 连续多少行同骨架才折 |
| `nearDupMinSaving` | `2000` | 近似重复总共省不到这个字数就不动手 |
| `maxInputChars` | `4000000` | 单个文本块超过这个字数就只切头尾，跳过结构摘要与 JSON 解析（防止几十 MB 的日志把手机拖死） |
| `errorLineMax` | `300` | 回捞的单行最多留多少字（防止一行几万字的输出把错误区撑爆） |
| `errorMaxChars` | `4000` | 回捞区块的总字数上限 |
| `digest` | `true` | 结构化摘要：识别 JSON 数组 / JSONL / CSV / 表格，输出字段、行数、数值范围、取值分布 |
| `digestMaxChars` | `900` | 摘要最多多少字 |
| `readCompress` | `true` | `read` 的**整篇**读也按行压缩（带 offset/limit 的调用不动） |
| `readMinChars` | `6000` | read 输出短于这个字数跳过 |
| `readHeadLines` | `60` | read 保留开头多少行 |
| `readTailLines` | `40` | read 保留结尾多少行 |
| `htmlTools` | `["web_fetch"]` | 这些工具的输出先当 HTML 剥标签再压（`[]` 关闭） |

## 工具 `token_saver`

| op | 作用 |
|---|---|
| `status` | 本会话 + 累计省下的字数/token、当前阈值、存档目录 |
| `sessions` | 每个会话各自的节省（标题 / 会话号 / 次数 / 省字 / token），最近的在前 |
| `on` / `off` | 立即开关压缩，无需重启 |
| `preview` | `text=` 一段原文，或 `path=` 本地文件，只看压缩前后对比，不动上下文 |
| `logs` | 列归档文件（最近在前，带字数） |
| `show` | `path=` 归档文件名，`from=` 起始行，`lines=` 读多少行（默认 1 / 120，上限 400） |
| `grep` | `path=` 归档文件名，`pattern=` 正则或关键词，`before=`/`after=` 上下文（默认 2/2），`limit=` 最多几处 |
| `reset` | 只清零**本会话**统计（其它会话与累计保留） |

```jsonc
// 拿一份日志试压，不真的改上下文
{ "op": "preview", "path": "/tmp/build.log" }
```

## 压缩管道

按顺序：

1. **去 ANSI / OSC 控制序列** —— 颜色码、终端标题、光标控制
2. **CRLF → LF**，去行尾空白
3. **连续空行折叠**成一行
4. **连续完全重复行折叠**成一行，标 `↳ 上一行重复 N 次`
5. **近似重复行折叠** —— 连续 ≥5 行「骨架」相同（时间戳、id、耗时、UUID、hex 换成占位符后一样），
   折成「首行 + `↳ 同上 N 行（骨架相同：…）` + 末行」，总省 ≥2000 字才动手；
   连续组 ≥40 行时两头各留 2 行（只留首尾两行的话，中间那些独立取值模型连抽样都看不到）
6. **结构化摘要** —— 认出 JSON 数组 / JSONL / CSV / TSV / 对齐表格 / `key=value` 记录时，
   在省略标记后面补一段「`ⓘ 结构：JSON 数组 · 1,200 条 · 5 个字段`」加每个字段的统计：
   数值字段给范围与均值，低基数字段给取值分布（`ok×900、error×300`），
   高基数字段给「N 种取值，例：…」。摘要最多吃掉省略量的 10%，否则不加。
   摘要从**折叠之前**的文本里抽（折叠会插入 `↳ 同上` 注释行，JSONL/CSV 当场解析失败）；
   折叠把全文吃满、不再触发中段省略时，摘要会附在正文末尾，不会丢。
   表格类形状最多捞 3 行错误样本（取值分布里已经写明 `error×356`）；`key=value` 那种日志照常捞满。
   `bash` 只留尾部导致 JSON 被截断时，会从第一个 `{` 到最后一个 `}` 包成数组救回来，摘要标「（片段）」。
7. **错误行回捞** —— 省略之前先把中段里的 `ERROR / FATAL / exception / traceback / panic / timeout /
   ENOENT / ECONNREFUSED …` 捞出来（每条带 3 行后文，上限 40 行；单行最多留 300 字，整块最多 4000 字）。
   整行超过整块预算（4000 字）的算「数据」不算「日志行」，直接跳过——否则 `cat` 一份压缩过的 JSON，
   里面一个 `error` 字样就能把几万字搬回正文。
8. **中段省略** —— 超过 `headChars` + `tailChars` 的部分替换成
   `… （中间省略 54972 字 / 509 行，全文见归档） …`；原文是单行数据（压缩过的 JSON）时改成
   `… （中间省略 59,584 字（原文是单行数据，按记录边界切分），全文见归档） …`，
   切点会挪到 `},{` 这种记录边界，不会切在字段中间。
9. 末尾追加 `[token-saver：去噪 64,139 → 1,240 字，全文 ~/storages/token-saver/archive/....log]`；
   关掉 `archive` 时给的是 `[token-saver：去噪 64,139 → 1,240 字]`，**压缩过的块一定带这一行**

HTML / 网页结果（`htmlTools`）走另一条前处理：删 `<script>/<style>/<svg>/注释`，
块级标签转换行，HTML 实体解码，再进上面这套文本管道。

### read 的按行压缩

`read` 不走进上面那套「按字数切」的管道，它有自己的一条：

- 只处理**整篇读**（调用里没写 `offset`/`limit`）且输出 ≥ `readMinChars` 的；
  指定了 `offset`/`limit` 说明是点名要那一段，一律不动。
- 保留前 `readHeadLines` 行与后 `readTailLines` 行，中间替换成
  `… （中间省略 500 行，第 61–560 行） …`，并附一行
  `[token-saver：read 共 600 行，第 61–560 行 未展示。要看这段：read 同一路径 offset=61 limit=400]`
- 行数不够、压不动的时候（一行 JSON、minified js、200 行但每行 1KB）退回通用管道：
  按记录边界切头尾，标记写「原文是单行数据，按记录边界切分」，不再原样放行。
- 原文照样落归档，尾注给出路径。

### 原样放行

- 命中 `diff --git`、`@@ -1,3 +1,3 @@`、`Index: xxx` 这类补丁内容
- PEM 私钥 / 证书块
- `write`、`edit`、`apply_patch`、`present`、`glob`、`grep`、`token_saver` 自己的输出
- `read` 的出错结果、指定了 `offset`/`limit` 的 read

判定逻辑在 `lib/compact.mjs`，纯函数，无副作用；`npm test` 拿它做冒烟。

## 小条

`conversation.input.dock` 槽位里注册 `dsh-token-saver:pill`（order 28），每 2 秒轮询 `/api/token-saver/state`。
**10 秒没有任何用户操作（输入 / 点按 / 滚动 / 按键）就暂停轮询**，一有交互立刻恢复并马上拉一次；
请求失败按 1.5 倍退避到最多 15 秒。手机上 `document.hidden` 在 App 退到后台后常仍是 `false`，
所以不用它判断，用的是「最后一次用户操作距今多久」。
`op=status` 里的「轮询：本进程已响应 N 次」就是这个计数，用来确认暂停是否真的生效。

```
◉ 本会话 原文 82k → 27k 字 · 省 68% ｜累计 251k  │  ▪ 开
```

- 点**主体**：正上方弹出明细浮层，最近 8 个会话的省字 / 百分比 / 次数，当前会话带 ▸；再点或点别处收起
- 点**右侧小开关**：切换压缩（`POST /api/token-saver/switch`），自带 `stopPropagation`，不会连带翻面板
- 主文案是**本会话**口径，竖线后是**累计**口径（`storages/token-saver/stats.json`），重启不清零
- 不想要小条：删掉 `package.json` 里的 `dsh.client` 字段，压缩功能不受影响

## 每个会话的统计

按会话分开记账（session id + 标题），落盘在 `stats.json` 的 `sessions`，最多 120 个（淘汰最久没活动的，但永远不淘汰当前会话）；`enabled` 也在同一个文件里，所以开关状态跨重启保留：

```
每个会话的总节省（共 3 个有记录，按最近活动排序）：
 1. 装插件（…a1b2c3d4） ← 本会话　压缩 2 次，省 59,516 字 ≈ 16,506 token（原文 68,478 字，省 87%）
 2. 写文案（…e5f6a7b8）　压缩 1 次，省 29,758 字 ≈ 8,253 token（原文 34,239 字，省 87%）
累计（自 2026-11-28）：省 89,274 字 ≈ 24,759 token
```

标题取自 `sessionTitle` 服务（`session/title` 事件投影），不是 `session.header.title`（后者常年为空）。

## 文件位置

| 东西 | 路径 |
|---|---|
| 归档全文 | `<DSH_HOME>/storages/token-saver/archive/<时间戳>-<工具名>.log` |
| 统计 | `<DSH_HOME>/storages/token-saver/stats.json` |
| 压缩逻辑 | `lib/compact.mjs` |
| 钩子 + 工具 + 桥 | `index.js` |
| 小条 | `client.js` |

## 局限

- 只省工具输出；长对话、长文档、模型推理不在范围内
- 中段省略对「必须逐行看完」的输出不友好，按标注路径 `read` 回来，或调大 `headChars`/`tailChars`
- token 是估算：CJK 1 字 ≈ 1 token，其余 3.6 字 ≈ 1 token
- 宿主端改动不热重载；客户端小条改动要刷页面

## 开发

```sh
npm run check   # node --check 三个入口文件
npm test        # 两组：压缩函数冒烟 + test/host.mjs（桩 ctx 跑 apply：记账/开关持久化/会话淘汰/桥路由/限长读/越界）
```

```
index.js           宿主插件：post-execute 钩子 / token_saver 工具 / /api 桥 / 统计
client.js          Web 客户端：输入框小条（conversation.input.dock）
lib/compact.mjs    纯函数压缩器
test/smoke.mjs     冒烟测试
cordis.patch.yml   bundle 自动插入用的补丁
```

## English

`dsh-token-saver` compacts noisy tool output (build logs, test runs, `curl` dumps) before it reaches the
model context: ANSI stripping, blank/duplicate/near-duplicate line folding, middle elision that **rescues
error lines** from the elided part, and HTML de-tagging for `web_fetch`. The full original is archived to
disk and can be read back with `token_saver logs | show | grep`. Diffs, PEM keys and certificates pass
through untouched. A small pill above the composer shows per-session and lifetime savings.

Install: clone into `<DSH_HOME>/profiles/<profile>/node_modules/dsh-token-saver`, then list it in that
profile's `dsh.profile.bundles` **and** `dependencies`, and restart the engine.

MIT licensed.
