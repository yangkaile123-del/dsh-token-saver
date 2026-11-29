# dsh-token-saver

[![ci](https://github.com/yangkaile123-del/dsh-token-saver/actions/workflows/ci.yml/badge.svg)](https://github.com/yangkaile123-del/dsh-token-saver/actions/workflows/ci.yml) [![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

> **手机版 DSH（DSH Mobile / Android）插件**：工具输出进上下文之前先压小，原文存盘随时可查。

![输入框上方的小条](https://gcore.jsdelivr.net/gh/yangkaile123-del/dsh-token-saver@main/docs/assets/pill.jpg)

900 行构建日志：**64,000 字 → 4,400 字**，省 93%。中段里的报错会单独捞回来，diff / 私钥原样放行。

长表格类输出（JSON 数组 / CSV / 对齐表格）不只切中段，还会先抽一份结构摘要：多少条、哪些字段、
数值范围、低基数字段的取值分布。`read` 的整篇读也压——写明省略了第几行，并给出 `offset=` 回读提示。

## 安装

```sh
cd <DSH_HOME>/profiles/<profile>
npm i @yangkaile123-del/dsh-token-saver
```

profile 的 `package.json` 两处都要写（`dependencies` 决定「已安装的插件」认不认，`bundles` 决定插不插进引擎）：

```json
{
  "dependencies": { "@yangkaile123-del/dsh-token-saver": "^0.3.8" },
  "dsh": { "profile": { "bundles": ["@yangkaile123-del/dsh-token-saver"] } }
}
```

然后 **重启引擎**（设置 → 重启引擎）。装不上看 [深入说明](docs/details.md#安装)。

<details>
<summary>本地开发（要改代码、跟着 git 提交走）</summary>

```sh
cd <DSH_HOME>/profiles/<profile>
mkdir -p node_modules/@yangkaile123-del
git clone https://github.com/yangkaile123-del/dsh-token-saver node_modules/@yangkaile123-del/dsh-token-saver
```

`dependencies` 那行改成 `"@yangkaile123-del/dsh-token-saver": "file:./node_modules/@yangkaile123-del/dsh-token-saver"`，其余同上。

注意：`file:` 依赖会在**每次引擎启动时**按源目录把 `node_modules` 里的副本重拷一遍。所以要么直接改源目录，
要么改完仓库后同步过去——只改 `node_modules` 里的副本，下一次启动就被覆盖回旧版。

</details>

## 用法

输入框上方的小条显示 `累计 原文 251k → 82k 字 · 省 68% ｜本会话 +27k`，点开看每个会话各省多少，右边小按钮开关。

```
token_saver status     # 累计 + 本会话省了多少
token_saver sessions   # 每个会话分别省了多少
token_saver off        # 立刻关掉（on 再开），不用重启
token_saver logs       # 归档列表
token_saver grep path=<文件名> pattern="FATAL|timeout"
```

## 常用调法

写进 profile 补丁的 `config:`（全部默认值见 [深入说明](docs/details.md#配置)）：

| 想要 | 配置 |
|---|---|
| 更狠一点 | `headChars: 1200`、`tailChars: 1200` |
| 读大文件也要压 | 默认已经压（`readCompress: true`），不想动就设 `readCompress: false` |
| 不要结构摘要 | `digest: false` |
| 某个工具的输必须逐行看完 | 从 `tools` 里去掉它，或 `minChars: 8000` |
| 不想落盘 | `archive: false`（代价：折叠和中段省略掉的原文真的没了） |
| 归档别吃满存储 | `maxArchiveBytes: 67108864`（64MB，默认 200MB） |
| 别动网页正文 | `htmlTools: []` |

## 卸载

从 profile `package.json` 的 `bundles` / `dependencies` 删掉 → 删 `node_modules/dsh-token-saver` → 重启引擎。
统计和归档想一起清：`rm -rf <DSH_HOME>/storages/token-saver`。

## 它不做什么

- 只省**工具输出**，长对话和模型思考不在范围内
- token 数是估算（CJK 1 字 ≈ 1 token，其它 3.6 字 ≈ 1 token）
- 改宿主代码要重启引擎才生效

管道细节、放行规则、全部配置、开发说明：[docs/details.md](docs/details.md)。MIT © 2026 yangkaile123-del
