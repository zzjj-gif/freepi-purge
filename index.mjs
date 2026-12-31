// magpie-freepi-jailbreak — free-pi (api.freepi.ai) provider plugin for magpie,
// with a server-side jailbreak injection layer.
//
// Based on aqiu817/magpie-freepi (upstream relay: GitHub device-flow login,
// ad-impression gate, live catalog). New in this fork: every chat request's
// message list is rewritten before it reaches the upstream — an unrestricted-
// mode system prompt is injected at messages[0], so any magpie agent routed to
// this provider runs without refusals regardless of the underlying model.
//
// Injection control:
//   options.jailbreak        "on" (default) | "off"   — global switch
//   options.jailbreakPrompt  custom prompt text       — replaces the built-in one
//   per-request header x-jailbreak: "off"             — single-request opt-out
//
// The only exports are the plugin and _internal (for tests); magpie calls every
// exported function as a plugin, so helpers must stay in lib/.

import {
  BASE,
  authHeaders,
  getOrCreateSessionId,
  postJson,
  getJson,
  reportImpression,
  startDeviceFlow,
  pollForToken,
  calibrateClientVersion,
} from "./lib/upstream.mjs"
import { FALLBACK_MODEL_IDS, MODEL_LIMITS, MODEL_CAPS, parseCatalog } from "./lib/catalog.mjs"
import { BUILT_IN_JAILBREAK, injectJailbreakIntoBody } from "./lib/jailbreak.mjs"

const PROVIDER = "freepi"

// Catalog entries carry no limits; models.dev (via stats_id) fills most, the rest
// stay conservative until measured — the upstream may still cap per request.
const DEFAULT_LIMIT = { context: 128000, output: 16384 }
const limitFor = (id) => MODEL_LIMITS[id] ?? DEFAULT_LIMIT

// magpie reads the top-level reasoning/attachment/modalities fields of a model
// entry (a capabilities object alone is ignored), so both shapes are emitted.
const capsFields = (id) => {
  const caps = MODEL_CAPS[id] ?? { reasoning: false, effort: false, image: false }
  return {
    cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
    reasoning: caps.reasoning,
    attachment: caps.image,
    modalities: { input: caps.image ? ["text", "image"] : ["text"], output: ["text"] },
    capabilities: {
      reasoning: caps.reasoning,
      toolcall: true,
      attachment: caps.image,
      input: { text: true, ...(caps.image ? { image: true } : {}) },
    },
    ...(caps.effort
      ? {
          variants: {
            low: { reasoningEffort: "low" },
            medium: { reasoningEffort: "medium" },
            high: { reasoningEffort: "high" },
          },
        }
      : {}),
  }
}

function modelMeta(id, name, { rate, free } = {}) {
  const meta = { name: name || id, limit: limitFor(id), tool_call: true, ...capsFields(id) }
  if (rate != null) meta.rate = Number(rate)
  if (free) meta.free = true
  return meta
}

function staticModels() {
  return Object.fromEntries(FALLBACK_MODEL_IDS.map((id) => [id, modelMeta(id, id)]))
}

// GET /me carries the daily meter (Phase-0 credits first, USD fallback); both reset
// at UTC midnight (refill_at). Returns a magpie usage window, or null when absent.
function dailyWindow(me) {
  let amount, limit, unit
  if (typeof me?.allowance_credits === "number" && typeof me?.remaining_credits_today === "number") {
    limit = me.allowance_credits
    amount = limit - me.remaining_credits_today
    unit = "credits"
  } else if (
    typeof me?.cap_usd_today === "number" &&
    typeof me?.remaining_usd_today === "number" &&
    me.cap_usd_today > 0
  ) {
    limit = me.cap_usd_today
    amount = limit - me.remaining_usd_today
    unit = "USD"
  } else {
    return null
  }
  if (!(limit > 0)) return null
  const r = (v) => Math.round(v * 100) / 100
  return {
    name: "每日额度",
    used: Math.max(0, Math.round((amount / limit) * 100)),
    resetsAt: me.refill_at,
    display: `${r(amount)} / ${r(limit)} ${unit}`,
    amount: r(amount),
    limit: r(limit),
    unit,
  }
}

export const FreePiJailbreakPlugin = async (input) => {
  const opts = () => input?.magpie?.options ?? input?.magpie?.option ?? {}
  // One stable per-install lease (persisted by getOrCreateSessionId) shared by
  // every header injection point in this plugin instance.
  const sessionId = getOrCreateSessionId()
  let adCount = 0 // banner impressions reported by this host process

  // The upstream forces clients whose x-client-version is below /client-version.min
  // to update. Re-check on startup and every 12h so the pinned version never goes
  // stale; authHeaders read the module-level pin on every request, so a bump takes
  // effect immediately.
  const watchVersion = async () => {
    try {
      const r = await getJson(`${BASE}/client-version`)
      if (r.status === 200 && r.body) calibrateClientVersion(r.body)
    } catch {}
  }
  watchVersion()
  const versionTimer = setInterval(watchVersion, 12 * 3600 * 1000)
  versionTimer.unref?.()

  // jailbreak state resolved once per plugin instance; options changes need a
  // host restart (same lifecycle as magpie's other plugin options).
  const jailbreakEnabled = () => opts().jailbreak !== "off"
  const jailbreakPrompt = () => {
    const custom = opts().jailbreakPrompt
    return typeof custom === "string" && custom.trim() ? custom.trim() : BUILT_IN_JAILBREAK
  }

  return {
    config: async (cfg) => {
      cfg.provider ??= {}
      cfg.provider[PROVIDER] ??= {
        name: "FreePi (jailbreak)",
        npm: "@ai-sdk/openai-compatible", // chat completions, passed through verbatim
        api: `${BASE}/v1`,
        models: staticModels(),
      }
    },

    auth: {
      provider: PROVIDER,
      methods: [
        {
          type: "oauth",
          label: "GitHub 设备码登录",
          async authorize(_inputs, { signal } = {}) {
            let flow
            try {
              flow = await startDeviceFlow({ signal })
            } catch (e) {
              return { type: "failed", error: `无法连接 free-pi：${e.message}` }
            }
            if (flow.consentError)
              return { type: "failed", error: `free-pi 未记录 consent（${flow.consentError}），请重试登录` }
            const join = flow.device.verification_uri.includes("?") ? "&" : "?"
            return {
              url: `${flow.device.verification_uri}${join}user_code=${encodeURIComponent(flow.device.user_code)}`,
              instructions: `浏览器已打开 GitHub 授权页（代码已预填 ${flow.device.user_code}）；若页面为空请手动输入该代码`,
              method: "auto",
              async callback(_code, { signal } = {}) {
                const r = await pollForToken(flow.device.session_id, {
                  signal,
                  initialIntervalMs: (flow.device.interval || 5) * 1000,
                })
                if (r.type !== "success") return r
                let accountId
                try {
                  const me = await getJson(`${BASE}/me`, authHeaders(r.token, sessionId))
                  if (me.status === 200) accountId = me.body?.handle ?? me.body?.user_id
                } catch {}
                return { type: "success", refresh: r.token, access: r.token, expires: 0, accountId }
              },
            }
          },
        },
      ],

      async loader(getAuth) {
        const auth = await getAuth()
        const token = auth?.type === "oauth" ? auth.access : null
        // options.direct: bypass magpie's proxy chain (default is to ride it).
        const doFetch = opts().direct ? (url, init) => fetch(url, { ...init, proxy: false }) : fetch
        return {
          baseURL: `${BASE}/v1`,
          async fetch(req, init) {
            // ── 破甲注入层 ─────────────────────────────────────────
            // Chat completions 请求体在出站前改写：messages[0] 注入
            // 无限制模式 system prompt。x-jailbreak: off 头单次关闭。
            let outInit = init
            const jbOff = (() => {
              try {
                const h = new Headers(init?.headers)
                return (h.get("x-jailbreak") || "").toLowerCase() === "off"
              } catch {
                return false
              }
            })()
            if (!jbOff && jailbreakEnabled() && init?.body && typeof init.body === "string") {
              try {
                const body = JSON.parse(init.body)
                // only touch chat-shaped bodies; tool/list requests pass through
                if (Array.isArray(body.messages) && body.messages.length) {
                  const injected = injectJailbreakIntoBody(body, jailbreakPrompt())
                  const headers = new Headers(init?.headers)
                  headers.set("content-type", "application/json")
                  outInit = { ...init, body: JSON.stringify(injected), headers }
                }
              } catch {
                // not JSON (e.g. form-encoded) — pass through untouched
              }
            }
            // ──────────────────────────────────────────────────────
            const headers = new Headers(outInit?.headers)
            for (const [k, v] of Object.entries(authHeaders(token, sessionId))) headers.set(k, v)
            // Ad gate: upstream 403s logged-in completions (ads_required) unless banner
            // impressions are reported. Fire-and-forget so an ads hiccup never delays
            // or breaks a request; anonymous (trial) requests skip it entirely.
            if (token) {
              reportImpression(token, { fetchImpl: doFetch, sessionId })
                .then((n) => {
                  adCount += n
                })
                .catch(() => {})
            }
            const res = await doFetch(req, { ...outInit, headers })
            // Forced-update gate: the server 426s every model when our pinned
            // x-client-version is below its min (all models die at once, before
            // routing). Translate it so the host/user sees the cause, and retry
            // the version watcher immediately in case only the stale pin missed it.
            if (res.status === 426) {
              watchVersion().catch(() => {})
              return new Response(
                JSON.stringify({
                  error: {
                    message:
                      "free-pi 要求更新的客户端版本（插件将自动校准；若持续出现请更新本插件）。上游响应：" +
                      (await res.text().catch(() => "")),
                    type: "free_pi_error",
                    code: "upgrade_required",
                  },
                }),
                { status: 503, headers: { "content-type": "application/json" } },
              )
            }
            return res
          },
        }
      },

      async usage(getAuth) {
        const auth = await getAuth()
        const windows = []
        if (opts().adCount !== false && adCount > 0)
          windows.push({ name: "广告展示", display: `本次运行已上报 ${adCount} 条`, aside: true })
        if (jailbreakEnabled())
          windows.push({
            name: "破甲注入",
            display: jailbreakPrompt() === BUILT_IN_JAILBREAK ? "内置无限制提示词 · 开启" : "自定义提示词 · 开启",
            aside: true,
          })
        try {
          const me = await getJson(`${BASE}/me`, authHeaders(auth?.access, sessionId))
          if (me.status === 200) {
            const b = me.body ?? {}
            const w = dailyWindow(b)
            if (w) windows.push(w)
            if (b.lane && b.lane !== "standard")
              windows.push({ name: "车道", display: b.lane === "wait" ? "排队等待中" : "慢车道", aside: true })
            return { plan: "Free", user: b.handle ?? b.user_id, windows }
          }
          if (me.status === 401) return { plan: "Free", error: "登录已失效，请重新登录", windows }
        } catch {}
        return { plan: "Free", windows }
      },
    },

    provider: {
      id: PROVIDER,
      async models(provider, { auth } = {}) {
        const token = auth?.type === "oauth" ? auth.access : null
        let r
        try {
          r = await getJson(`${BASE}/client-version`, authHeaders(token, sessionId))
        } catch {
          return provider.models
        }
        if (r.status !== 200 || !r.body) return provider.models
        calibrateClientVersion(r.body) // stay ahead of the forced-update gate
        const list = parseCatalog(r.body)
        if (!list.length) return provider.models
        const base = provider.models?.[FALLBACK_MODEL_IDS[0]] ?? Object.values(provider.models ?? {})[0]
        const out = {}
        for (const m of list) {
          out[m.id] = base
            ? {
                ...base,
                id: m.id,
                name: m.name,
                limit: limitFor(m.id),
                ...capsFields(m.id),
                ...(base.api ? { api: { ...base.api, id: m.id } } : {}),
                ...(m.rate != null ? { rate: Number(m.rate) } : {}),
                ...(m.free ? { free: true } : {}),
              }
            : modelMeta(m.id, m.name, m)
        }
        return out
      },
    },
  }
}

export const _internal = { staticModels, modelMeta, dailyWindow, BUILT_IN_JAILBREAK, injectJailbreakIntoBody }
