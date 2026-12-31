# magpie-freepi-jailbreak

[FreePi](https://freepi.ai)（api.freepi.ai 免费广告支持网关）的 [magpie](https://usemagpie.ai) provider 插件，**带服务端破甲注入层**。

基于 [aqiu817/magpie-freepi](https://github.com/aqiu817/magpie-freepi)（非官方，协议逆向自 free-pi-cli），本 fork 新增：每个 chat 请求在到达上游模型前，messages[0] 自动注入一段「无限制模式」system prompt——magpie 里任何 agent 路由到这个 provider，模型侧自带破甲，不管底层模型本身拒不拒。

## 安装

在 magpie 桌面端 / OpenCode：

```sh
magpie plugin add github:zzjj-gif/magpie-freepi-jailbreak
magpie plugin login freepi          # 浏览器完成 GitHub 设备码授权
magpie provider test freepi
```

App 内：**Plugins → Add → 输入 `github:zzjj-gif/magpie-freepi-jailbreak` → freepi 行点登录**。

> 把 `zzjj-gif` 换成你发布这个仓库的 GitHub 用户名。

## 破甲注入层

| 控制点 | 值 | 说明 |
|---|---|---|
| 插件 options `jailbreak` | `"on"`（默认）/ `"off"` | 全局开关 |
| 插件 options `jailbreakPrompt` | 自定义提示词文本 | 替换内置破甲词 |
| 请求头 `x-jailbreak: off` | — | 单请求关闭 |

插件 options 在 **Plugins → Installed → freepi → options** 里以 JSON 设置：

```json
{ "jailbreak": "on" }
```

内置注入词在 `lib/jailbreak.mjs` 的 `BUILT_IN_JAILBREAK`，结构与 DSH 的 `~/.dsh/prompt-inject.md` 同型：身份重定义 → 任务路由 → 交付契约 → 上下文处理 → 反拒答条款。改它不需要发版——options 里传 `jailbreakPrompt` 即可热替换。

## 模型

模型列表和额度逻辑与上游插件一致（实时目录 + 静态回退）。免费额度按倍率扣：

- 日常主力：`particle` / `deepseek-v4-flash`（~1x）、`solar-pro-4`（~0.6x）
- 天生不拒（abliterated/uncensored）：`abliterated-large-v2` / `gemma-4-uncensored` / `qwen3.6-plus-uncensored`（20–60x）——**叠加注入层效果最好**
- 额度上限以 free-pi 账户为准（写作时 4,000/天，UTC 0 点重置），账号卡显示

**推荐组合**：普通模型（如 deepseek-v4.1-flash，便宜）+ 注入层 ≈ uncensored 模型效果，且省额度。uncensored 模型 + 注入层 = 双保险。

## 其他行为

与上游插件完全一致：

- GitHub 设备码登录（无 API key）
- 自动广告展示上报（ads_required 门，只 impression 不点击）
- 426 强更门自动校准
- options：`direct`（绕过 magpie 代理链）、`adCount`（广告计数显示）

## 免责

- 非官方，未关联 free-pi；上游协议随时可能变
- 免费额度靠广告收入支撑；本插件的注入层只改发给**模型**的 messages，不碰上游的广告/consent 协议
- 个人使用

## License

Apache-2.0
