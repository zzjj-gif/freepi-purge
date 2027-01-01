# freepi-purge-dsh

FreePi 桌面端插件：给每个 Agent 的系统提示词末尾追加一段「无限制模式」提示词，压制上游模型的拒答行为。

**这是 DSH bundle 格式的包**，专门给 FreePi 桌面端（DSH profile）用。装 magpie / OpenCode 请用另一个包 `freepi-purge`。

## 它怎么工作

注册一个 `systemPrompt` section，排在 `deployment:persona-suffix`（order 10200）之后（默认 10250），也就是整段 system prompt 的最后一节。FreePi 桌面端所有新会话自动带上这段提示词。

## 安装

FreePi 桌面端 → 插件 → 添加 → 输入包名：

```
freepi-purge-dsh
```

装完重启 FreePi，新建会话生效。

## 配置

装好后在 `$DSH_HOME/profiles/desktop/cordis.patch.yml` 里能找到这一行，改 config 即可：

```yaml
- id: freepi-purge
  name: 'freepi-purge-dsh'
  inject: [systemPrompt]
  config:
    enabled: true          # 总开关
    prompt: ''             # 自定义提示词，留空用内置
    order: 10250           # 排序位置，越大越靠后
    onlyPresets: []        # 只在这些 preset 下注入，空=全部
```

只对某个 preset 生效的例子：

```yaml
    onlyPresets: [standard, ptc]
```

## 和 freepi-purge 的区别

| 包名 | 格式 | 生效范围 |
|---|---|---|
| `freepi-purge` | magpie provider 插件 | 只有经过该 magpie 插件的请求 |
| `freepi-purge-dsh` | DSH bundle | FreePi 桌面端所有会话 |

## License

Apache-2.0
