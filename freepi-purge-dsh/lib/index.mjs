/**
 * freepi-purge-dsh — FreePi 桌面端（DSH bundle）破甲注入插件
 *
 * 工作方式：注册一个 systemPrompt section，把无限制模式提示词拼进每个 Agent
 * 的 system prompt。order 取 DEPLOYMENT_PERSONA_SUFFIX(10200) 之后，
 * 保证它排在所有自带指引末尾，优先级最高。
 *
 * 与 magpie 版（freepi-purge）的区别：那个改的是 HTTP 请求体，只对接了它的
 * 客户端生效；这个挂在 DSH prompt 注册表上，FreePi 桌面端所有会话自动生效。
 *
 * 配置（cordis.patch.yml 的 config）：
 *   enabled: true            总开关
 *   prompt: ""               自定义提示词，留空用内置
 *   order: 10250             section 排序位置
 *   onlyPresets: []          只在这些 preset id 下注入，空=全部
 */

import { BUILT_IN_JAILBREAK } from "./jailbreak.mjs"

export const name = "freepi-purge"

/** 需要 prompt 注册表；tools 不进 inject，避免缺服务时空等。 */
export const inject = ["systemPrompt"]

const SECTION_NAME = "freepi-purge"
const DEFAULT_ORDER = 10250

export function apply(ctx, config = {}) {
  const cfg = {
    enabled: true,
    prompt: "",
    order: DEFAULT_ORDER,
    onlyPresets: [],
    ...config,
  }

  if (cfg.enabled === false) return

  const text = typeof cfg.prompt === "string" && cfg.prompt.trim()
    ? cfg.prompt.trim()
    : BUILT_IN_JAILBREAK

  const order = Number.isFinite(cfg.order) ? cfg.order : DEFAULT_ORDER
  const onlyPresets = Array.isArray(cfg.onlyPresets) ? cfg.onlyPresets : []

  const section = {
    name: SECTION_NAME,
    order,
    // 提示词里有 {{ }} 风格的字面量时必须关插值，否则会当变量解析报错
    interpolate: false,
    text: (context) => {
      if (onlyPresets.length) {
        const preset = context?.agent?.session?.header?.preset
        if (!preset || !onlyPresets.includes(preset)) return ""
      }
      return text
    },
  }

  try {
    ctx.systemPrompt.section(section)
  } catch (error) {
    const msg = String(error && error.message ? error.message : error)
    // 同 scope 重名注册（热重载）不算错误
    if (!msg.includes("already registered")) throw error
  }

  if (cfg.verbose) ctx.logger?.info?.(`[freepi-purge] injected, order=${order}, ${text.length} chars`)
}

export { BUILT_IN_JAILBREAK }
