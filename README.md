# dsh-token-saver

[![ci](https://github.com/yangkaile123-del/dsh-token-saver/actions/workflows/ci.yml/badge.svg)](https://github.com/yangkaile123-del/dsh-token-saver/actions/workflows/ci.yml) [![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

> **手机版 DSH（DSH Mobile / Android）插件**：在工具输出进入上下文之前把它压小，全文存盘随时可查。

![输入框上方的小条](https://gcore.jsdelivr.net/gh/yangkaile123-del/dsh-token-saver@main/docs/assets/pill.jpg)

<sub>图在 `docs/assets/pill.jpg`；国内直连 GitHub 的图片域名（`raw.githubusercontent.com`）常被墙，
所以这里用 jsDelivr 的 gcore 节点渲染，仓库文件本身还在原位。</sub>

本插件是为手机版 DSH 写的、在 DSH Mobile 上实测可用（引擎跑在手机本地，bionic / Node 24）。
压缩钩子本身与平台无关，桌面版 DSH 只要提供 `conversation.input.dock` 槽位，小条也能用（未实测）。

跑一次构建、一次测试、一个 `curl`，几万字进上下文，其中大半是重复行、颜色码和没人看的中段。
这个插件把它们去噪、折叠、省略中段，**原文一字不丢地存到硬盘**，需要细节时 `read` / `grep` 回查。

- 一条 900 行的构建日志：**6.4 万字 → 4.4 千字**（省 93%）
- 中段里的报错会被专门捞回来，不会因为「在中间」被删掉
- diff、私钥、证书原样放行
- 输入框上方一条小条（就是上图），实时显示**这个对话**省了多少

---

## 安装

把仓库放进 profile 的 `node_modules`，再让 profile 认它：

```sh
cd <DSH_HOME>/profiles/<profile>
git clone https://github.com/yangkaile123-del/dsh-token-saver node_modules/dsh-token-saver
```

profile 的 `package.json` 里两处都要写：

```json
{
  "dependencies": { "dsh-token-saver": "file:./node_modules/dsh-token-saver" },
  "dsh": { "profile": { "bundles": ["dsh-token-saver"] } }
}
```

`dependencies` 里的路径指向你 clone 的位置（放在别处就写那个路径），它决定插件管理器认不认（设置页的「已安装的插件」）；`bundles` 决定它插不插进引擎；
只写 `bundles` 会出现 `installed: false`。最后 **重启引擎**（设置 → 重启引擎）。

装不上/没网看 [深入说明](docs/details.md#安装)，还有「手写补丁条目」的老办法。

---

## 用法

**小条**：输入框上方显示 `本会话 原文 82k → 27k 字 · 省 68% ｜累计 251k`。
点主体看每个会话各省多少；右边 `开 / 关` 小按钮切换压缩。

**工具**：对话里直接说，或让模型调用。

```
token_saver status     # 本会话 + 累计省了多少
token_saver sessions   # 每个会话分别省了多少
token_saver off        # 立刻关掉（on 再开），不用重启
```

中段被省略后想知道里面写了什么，不用重跑命令：

```
token_saver logs                                    # 有哪些归档
token_saver grep path=20261128-160532-558-bash.log pattern="FATAL|timeout"
token_saver show path=20261128-160532-558-bash.log from=200 lines=80
```

---

## 常用调法

写进 profile 补丁的 `config:` 里（默认值见 [深入说明](docs/details.md#配置)）：

| 想要 | 配置 |
|---|---|
| 更狠一点 | `headChars: 1200`、`tailChars: 1200` |
| 某个输出必须逐行看完 | 从 `tools` 里去掉那个工具名，或 `minChars: 8000` |
| 不想落盘 | `archive: false`（代价：中段真的没了） |
| 别动网页正文 | `htmlTools: []` |

---

## 卸载

1. 从 profile `package.json` 的 `bundles` / `dependencies` 里删掉 `dsh-token-saver`
2. 删 `node_modules/dsh-token-saver`
3. 重启引擎；想连统计和归档一起清掉：`rm -rf <DSH_HOME>/storages/token-saver`

---

## 它不做什么

- 只省**工具输出**。长对话、长文档、模型自己的思考不在范围内
- token 数是**估算**（CJK 1 字 ≈ 1 token，其它 3.6 字 ≈ 1 token），真实计费以模型 tokenizer 为准
- 宿主代码改动不热重载，改一次重启一次；小条改动要刷一次页面

更多细节（压缩管道、全部配置、放行规则、文件位置、开发）：[docs/details.md](docs/details.md)

MIT © 2026 yangkaile123-del
