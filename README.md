# dsh-token-saver

[![ci](https://github.com/yangkaile123-del/dsh-token-saver/actions/workflows/ci.yml/badge.svg)](https://github.com/yangkaile123-del/dsh-token-saver/actions/workflows/ci.yml) [![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**DSH 插件 · 在工具输出进入上下文之前压缩它 · 全文自动归档 · 输入框实时省字小条**

跑一条构建、一次测试、一个 `curl`，输出动辄几万字进上下文，其中 90% 是重复行、ANSI 颜色码和没人看的中段。
这个插件挂在 `tools/post-execute` 瀑布上，把这类「噪声型输出」先去噪、再折叠、最后中段省略，**原文逐字存档**，模型需要细节时照旧 `read` / `grep` 回查。

- 只改模型看见的那份文本块，工具本身、返回值、错误码一概不动
- diff、PEM 私钥、证书**原样放行**，绝不改写
- 压缩过一次就留一行标注：省略了多少字、全文在哪个文件
- 输入框上方一条小条实时显示「本会话 原文 → 压缩后 · 省 X% ｜累计」，点开看每个会话省了多少，长按才是开关

---

## 实测（本机，DSH Mobile + 引擎 0.2.x）

| 场景 | 原文 | 压缩后 | 省 |
|---|---|---|---|
| 构建日志（26.5K 字） | 26,564 字 / ≈7,379 token | 4,377 字 / ≈1,231 token | **84%** |
| 900 行带 ANSI 的访问日志 | 64,139 字 | 4,375 字 | **93%** |
| smoke 测试样本（含重复行 119 行） | 34,819 字 / ≈9,672 token | 4,415 字 / ≈1,249 token | **87%** |
| 700 行日志，`FATAL: cannot connect to redis` 埋在第 250 行 | 39,376 字 | 4,633 字（FATAL 行被回捞保留） | **88%** |

对话本身、模型推理、`read`/`grep` 的精确输出都不在压缩范围内 —— 这是刻意的：省 token 不能以「模型看不见它需要的东西」为代价。

---

## 安装

前提：DSH 引擎（DeepSeek Harness）已装好，你能找到 profile 目录 `<DSH_HOME>/profiles/<profile>/`。

### 方式 A：插进 profile 补丁（最通用）

```sh
# 1. 放进 profile 的 node_modules
cd <DSH_HOME>/profiles/<profile>
git clone https://github.com/yangkaile123-del/dsh-token-saver node_modules/dsh-token-saver

# 2. 在 profile 的 cordis.patch.yml 末尾追加（注意是数组项，缩进两格）
```

```yaml
- insert:
    - id: token-saver
      name: dsh-token-saver
      config:
        enabled: true
        tools: [bash, pwsh, job_output]
```

```sh
# 3. 重启引擎：DSH 设置 → 重启引擎（中文界面：设置 → 重启引擎）
```

宿主端代码**不支持热重载**，改完必须重启引擎；输入框小条另需刷新一次 WebUI 页面。

### 方式 B：当 profile bundle 装

把包名写进 profile 的 `package.json`：

```json
{
  "dependencies": { "dsh-token-saver": "file:/path/to/token-saver" },
  "dsh": { "profile": { "bundles": ["dsh-token-saver", "...其它"] } }
}
```

两处都要写：`bundles` 决定它插不插进 loader 树，`dependencies` 决定插件管理器认不认它 ——
**只写 `bundles` 会出现在 `list_bundles` 里但 `installed` 是 `false`，设置页的「已安装的插件」就不显示它**
（踩过的坑）。loader 会读包里的 `dsh.bundle.patch`（即 `cordis.patch.yml`）自动插入，不用手写补丁条目；
从 npm 安装则 `dependencies` 里写版本号即可。

> 国内网络连不上 github.com 时：改用任意 GitHub 镜像站、或走代理，或直接从
> [Releases](https://github.com/yangkaile123-del/dsh-token-saver/releases) 下载 tar 包解压到
> `node_modules/dsh-token-saver`，内容一样。

### 验证

装好后工具表里会出现 `token_saver`，在对话里喊一句：

```
token_saver status
```

或者直接让模型跑一条长输出命令，看输入框上方小条有没有跳数字。

### 卸载

1. 删掉 `cordis.patch.yml` 里那条 `token-saver`（bundle 方式则从 `bundles` 移除）
2. 删掉 `node_modules/dsh-token-saver`
3. 重启引擎
4. 可选：删掉统计与存档 `rm -rf <DSH_HOME>/storages/token-saver`

---

## 配置

全部可选项，写进 `config:` 即可，缺省值如下。

| 键 | 默认 | 说明 |
|---|---|---|
| `enabled` | `true` | 总开关；运行中也能用 `token_saver on/off` 切 |
| `tools` | `["bash","pwsh","job_output"]` | 只处理这些工具的输出 |
| `minChars` | `1800` | 单个文本块短于这个字数直接跳过，不折腾 |
| `headChars` | `2200` | 保留开头多少字 |
| `tailChars` | `2200` | 保留结尾多少字 |
| `minGain` | `500` | 压完省不到这个字数就当作没压（避免白干） |
| `archive` | `true` | 中段被省略时把原文落盘 |
| `maxArchives` | `80` | 归档文件保留上限，超出按文件名（时间戳）删最旧 |
| `keepErrors` | `true` | 中段被省略前，把错误行（含后文）捞回来保留 |
| `errorContext` | `3` | 每条错误行后面带几行上下文 |
| `errorMaxLines` | `40` | 一次最多回捞多少行，防止错误太多反而变长 |
| `nearDup` | `true` | 近似重复行折叠（时间戳/id/耗时不同但骨架一样的行） |
| `nearDupRun` | `5` | 连续多少行同骨架才折 |
| `nearDupMinSaving` | `2000` | 近似重复总共省不到这个字数就不动手 |
| `htmlTools` | `["web_fetch"]` | 这些工具的输出先当 HTML 剥标签再压（`[]` 关闭） |

几个实用调法：

- 输出必须**逐行读完**（比如 `git diff`、编译错误清单）：把 `minChars` 调到 `8000`，或干脆从 `tools` 里去掉那个工具名
- 想更狠：`headChars: 1200`、`tailChars: 1200`
- 不想落盘：`archive: false`（代价是中段真的没了）
- 只想压日志、不想动网页正文：`htmlTools: []`
- 想让错误行回捞更狠：`errorContext: 6`、`errorMaxLines: 80`

---

## 工具 `token_saver`

| op | 作用 |
|---|---|
| `status` | 本会话 + 累计省下的字数/token、当前阈值、存档目录 |
| `sessions` | 列出每个会话各自的节省（标题 / 会话号 / 压缩次数 / 省字 / token），最近的在前 |
| `on` / `off` | 立即开关压缩，无需重启 |
| `preview` | `text=` 给一段原文，或 `path=` 给本地文件，只看压缩前后对比，不动上下文 |
| `logs` | 列归档文件（最近的在前，带字数） |
| `show` | `path=` 归档文件名，`from=` 起始行，`lines=` 读多少行（默认 1 / 120，上限 400） |
| `grep` | `path=` 归档文件名，`pattern=` 正则或关键词，`before=`/`after=` 上下文（默认 2/2），`limit=` 最多几处 |
| `reset` | 只清零**本会话**统计（其它会话与累计统计保留） |

```jsonc
// 例：拿一份日志试压，不真的改上下文
{ "op": "preview", "path": "/tmp/build.log" }
```

中段被省略后想知道里面发生了什么，不用重跑命令：

```jsonc
{ "op": "logs" }                                              // 先看有哪些归档
{ "op": "show", "path": "20261128-160055-833-bash.log", "from": 200, "lines": 80 }
{ "op": "grep", "path": "20261128-160055-833-bash.log", "pattern": "ECONNREFUSED|timeout" }
```

---

## 每个会话各自的节省

统计按会话分开记账（session id + 标题），落盘在 `stats.json` 的 `sessions` 字段里，最多留 120 个：

```
token_saver op=sessions

每个会话的总节省（共 3 个有记录，按最近活动排序）：
 1. 装插件（…a1b2c3d4） ← 本会话　压缩 2 次，省 59,516 字 ≈ 16,506 token（原文 68,478 字，省 87%）
 2. 写文案（…e5f6a7b8）　压缩 1 次，省 29,758 字 ≈ 8,253 token（原文 34,239 字，省 87%）
累计（自 2026-11-28）：省 89,274 字 ≈ 24,759 token
```

## 输入框小条

`conversation.input.dock` 槽位里注册了 `dsh-token-saver:pill`（order 28），显示内容：

```
本会话 原文 64.1k → 4.4k 字 · 省 93% ｜累计 142.3k
```

前半段是**当前这个对话**自己的总节省，横线后面是这台机器上所有会话的累计。悬停能看到本会话压缩次数、token 估算、回捞的错误行数；会话标题也会带出来。想逐条看每个会话，`token_saver op=sessions`。

- 每 2 秒轮询 `/api/token-saver/state`
- **点一下**：在小条正上方弹出一张明细浮层，列出最近 8 个会话各自的省字 / 百分比 / 压缩次数，当前会话带 ▸；再点一下或点到别处收起
- **长按 550ms**：`POST /api/token-saver/switch` 开关压缩；关闭后小条变灰显示「token-saver 已关」，长按再开。长按之后那次 click 会被吃掉，不会顺手把面板翻出来
- 小条主文案是**本会话**口径，竖线后是**累计**口径（`lifetime`，持久化在 `storages/token-saver/stats.json`），重启不清零；面板顶部那行汇总的是累计
- 不想要小条：删掉 `package.json` 里的 `dsh.client` 字段即可，压缩功能不受影响

---

## 压缩到底做了什么

按顺序：

1. **去 ANSI / OSC 控制序列** —— 颜色码、终端标题、光标控制
2. **CRLF → LF**，去掉行尾空白
3. **连续空行折叠**成一行
4. **连续完全重复行折叠**成一行，标注 `↳ 上一行重复 N 次`
5. **近似重复行折叠** —— 连续 ≥5 行「骨架」相同（时间戳、id、耗时、UUID、hex 换成占位符后一样），
   折成「首行 + `↳ 同上 N 行（骨架相同：…）` + 末行」，总省 ≥2000 字才动手
6. **中段省略** —— 超过 `headChars` + `tailChars` 的部分替换成
   `… （中间省略 54972 字 / 509 行，全文见归档） …`
7. **错误行回捞** —— 省略之前先把中段里的 `ERROR / FATAL / exception / traceback / panic / timeout /
   ENOENT / ECONNREFUSED …` 捞出来（每条带 3 行后文，上限 40 行），放在省略标记后面，
   于是「报错恰好落在中段」不会再被位置型压缩吃掉
8. 末尾追加一行标注：`[token-saver：原文 64,139 字 → ~/storages/token-saver/archive/....log]`

HTML / 网页结果（`htmlTools`）走另一条前处理：先删 `<script>/<style>/<svg>/注释`，
块级标签转换行，HTML 实体解码，然后再进上面这套文本管道。

### 原样放行的东西

- 命中 `diff --git`、`@@ -1,3 +1,3 @@`、`Index: xxx` 这类补丁内容
- PEM 私钥 / 证书块
- `read`、`write`、`edit`、`apply_patch`、`present`、`glob`、`grep`、`token_saver` 自己的输出

判定逻辑在 `lib/compact.mjs`，纯函数，没有副作用，`npm test` 里就是拿它做冒烟。

---

## 文件位置

| 东西 | 路径 |
|---|---|
| 归档全文 | `<DSH_HOME>/storages/token-saver/archive/<时间戳>-<工具名>.log` |
| 累计统计 | `<DSH_HOME>/storages/token-saver/stats.json` |
| 压缩逻辑 | `lib/compact.mjs` |
| 钩子 + 工具 + 桥 | `index.js` |
| 小条 | `client.js` |

`stats.json` 形如：

```json
{
  "plugin": "dsh-token-saver",
  "version": "0.1.0",
  "lifetime": {
    "compressed": 8,
    "savedChars": 142264,
    "savedTokens": 39396,
    "rawChars": 64139,
    "outChars": 4375,
    "archiveFiles": 8,
    "since": "2026-11-28T07:29:40.494Z"
  }
}
```

---

## 局限（先读再用）

- **只省工具输出**。长对话、长文档、模型自己的推理不在范围内 —— 那些要靠裁会话或换模型
- 中段省略对「必须逐行看完」的输出不友好。真需要时按标注路径 `read` 回来，或调大 `headChars`/`tailChars`
- token 数是**估算**：CJK 字符按 1 字 ≈ 1 token，其余按 3.6 字 ≈ 1 token。真实计费以模型 tokenizer 为准
- 宿主端（`index.js`）改动不热重载，改一次重启一次；客户端小条改动要刷页面
- 小条的数字是本会话累加，跟 `stats.json` 的 lifetime 不是同一个口径

---

## 开发

```sh
npm run check   # node --check 三个入口文件
npm test        # 冒烟：样本 → 压缩 → 断言省字率与保护规则
```

目录：

```
index.js           宿主插件：post-execute 钩子 / token_saver 工具 / /api 桥 / 统计
client.js          Web 客户端：输入框小条（conversation.input.dock）
lib/compact.mjs    纯函数压缩器
test/smoke.mjs     冒烟测试
cordis.patch.yml   bundle 自动插入用的补丁
```

---

## English

`dsh-token-saver` is a [DeepSeek Harness](https://github.com/deepseek-ai) (DSH) plugin that compacts noisy
tool output (build logs, test runs, `curl` dumps) before it reaches the model context: ANSI stripping,
blank/duplicate/近-duplicate line folding, middle-elision that **rescues error lines** from the elided part,
and HTML de-tagging for `web_fetch`. The full original is archived to disk and can be read back line by line
(`token_saver logs | show | grep`). Diffs, PEM keys and certificates pass through untouched. A small pill above
the composer shows cumulative savings.

Install: clone into `<DSH_HOME>/profiles/<profile>/node_modules/dsh-token-saver`, add the `token-saver`
insert entry to that profile's `cordis.patch.yml`, restart the engine.

MIT licensed.

---

## License

[MIT](LICENSE) © 2026 yangkaile123-del
