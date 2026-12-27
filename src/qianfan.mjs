// magpie-qianfan-token-plan — core hooks (unofficial)
//
// Magpie / OpenCode provider plugin for Baidu Qianfan Token Plan (百度千帆 Token Plan 个人版).
//
// - Models + chat: OpenAI-compatible endpoint https://qianfan.baidubce.com/v2/tokenplan/personal
//   authenticated with the plan's dedicated API key (Authorization: Bearer <key>).
// - Balance card: console API
//   GET https://console.bce.baidu.com/api/qianfan/charge/tokenPlanPersonal/resource
//   authenticated with the console (bce.baidu.com) web cookies pasted from the browser.
//   That same response also carries the plan's dedicated apiKey, so one pasted console cookie
//   signs in both the model list and the balance card.
//
// The console login session cookie is short-lived (bce-login-expire-time, about half an hour).
// When it expires, model calls keep working on the saved API key; the balance card then says
// so and asks for a freshly copied cookie.

export const DEFAULT_PROVIDER_ID = "qianfan-token-plan"
export const PROVIDER_NAME = "百度千帆 Token Plan"
export const API_BASE = "https://qianfan.baidubce.com/v2/tokenplan/personal"
export const CONSOLE_ORIGIN = "https://console.bce.baidu.com"
export const RESOURCE_PATH = "/api/qianfan/charge/tokenPlanPersonal/resource"
export const CONSOLE_PAGE = "https://console.bce.baidu.com/qianfan/resource/token-plan"
export const PLUGIN_ICON =
  "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA2NCA2NCI+PGRlZnM+PGxpbmVhckdyYWRpZW50IGlkPSJnIiB4MT0iMCIgeTE9IjAiIHgyPSIxIiB5Mj0iMSI+PHN0b3Agb2Zmc2V0PSIwIiBzdG9wLWNvbG9yPSIjM0I4MkY2Ii8+PHN0b3Agb2Zmc2V0PSIxIiBzdG9wLWNvbG9yPSIjMUQ0RUQ4Ii8+PC9saW5lYXJHcmFkaWVudD48L2RlZnM+PHJlY3Qgd2lkdGg9IjY0IiBoZWlnaHQ9IjY0IiByeD0iMTYiIGZpbGw9InVybCgjZykiLz48cGF0aCBkPSJNMTQgNDQgTDUwIDE4IEw0MCA1MCBMMzEgMzggWiIgZmlsbD0iI2ZmZiIvPjxwYXRoIGQ9Ik0zMSAzOCBMNTAgMTggTDI3IDMzIFoiIGZpbGw9IiNCRkRCRkUiLz48L3N2Zz4="

const MODEL_CACHE_TTL_MS = 10 * 60 * 1000
const USAGE_CACHE_TTL_MS = 30 * 1000
const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0"

// Display names as the Token Plan console's model/list gives them; limits/capabilities
// follow the published models.dev entries for these model ids.
const MODEL_INFO = {
  "glm-5.4": { name: "GLM-5.4", context: 1000000, output: 131072, reasoning: true, tool_call: true, input: ["text", "image", "video"] },
  "glm-5.3": { name: "GLM-5.3", context: 1000000, output: 131072, reasoning: true, tool_call: true, input: ["text"] },
  "glm-5.3-flash": { name: "GLM-5.3-Flash", context: 1000000, output: 131072, reasoning: true, tool_call: true, input: ["text", "image", "video"] },
  "glm-5.2": { name: "GLM-5.2", context: 1000000, output: 131072, reasoning: true, tool_call: true, input: ["text"] },
  "glm-5.1": { name: "GLM-5.1", context: 202752, output: 131072, reasoning: true, tool_call: true, input: ["text"] },
  "deepseek-v4.1-flash-1214": { name: "DeepSeek-V4.1-Flash-1214", context: 1000000, output: 384000, reasoning: true, tool_call: true, input: ["text", "image"] },
  "deepseek-v4.1-flash-1017": { name: "DeepSeek-V4.1-Flash-1017", context: 1000000, output: 384000, reasoning: true, tool_call: true, input: ["text", "image"] },
  "deepseek-v4.1-flash": { name: "DeepSeek-V4.1-Flash", context: 1000000, output: 384000, reasoning: true, tool_call: true, input: ["text", "image"] },
  "deepseek-v4-pro": { name: "DeepSeek-V4-Pro", context: 1000000, output: 384000, reasoning: true, tool_call: true, input: ["text"] },
  "deepseek-v4-pro-0813": { name: "DeepSeek-V4-Pro-0813", tag: "1.8x", context: 1000000, output: 384000, reasoning: true, tool_call: true, input: ["text"] },
  "deepseek-v4-flash-0731": { name: "DeepSeek-V4-Flash-0731", context: 1000000, output: 384000, reasoning: true, tool_call: true, input: ["text"] },
  "ernie-5.5-flash-preview": { name: "ERNIE-5.5-Flash-Preview", context: 1048576, output: 1024000, reasoning: true, tool_call: true, input: ["text"] },
  "ernie-light-dt-1.0": { name: "ERNIE-Light-DT-1.0", context: 1048576, output: 131072, reasoning: true, tool_call: true, input: ["text"] },
  "unlimited-ocr-2": { name: "Unlimited-OCR-2", context: 0, output: 0, reasoning: false, tool_call: false, input: ["text", "image", "pdf"] },
}

const PLAN_LABELS = { lite: "Lite", pro: "Pro", standard: "Standard", basic: "Basic", free: "Free" }

// ---------------------------------------------------------------------------
// small helpers

const textOf = (v) => (typeof v === "string" ? v.trim() : "")

export function parseCookieString(raw) {
  let s = String(raw ?? "").trim()
  // tolerate "Cookie: a=b; c=d" or a pasted `curl ... -b '…'` line
  s = s
    .replace(/^curl\b[\s\S]*?-b\s+'?/i, "")
    .replace(/^cookie\s*:\s*/i, "")
    .replace(/^['"]|['"]$/g, "")
  const out = []
  for (const part of s.split(/;\s*/)) {
    const p = part.trim()
    if (!p) continue
    const eq = p.indexOf("=")
    if (eq <= 0) continue
    const name = p.slice(0, eq).trim()
    const value = p.slice(eq + 1).trim()
    if (!name) continue
    out.push({ name, value, domain: ".bce.baidu.com" })
  }
  return out
}

export function buildCookieHeader(cookies) {
  return (Array.isArray(cookies) ? cookies : [])
    .filter((c) => c && c.name)
    .map((c) => `${c.name}=${c.value ?? ""}`)
    .join("; ")
}

function cookieValue(cookies, name) {
  const hit = (Array.isArray(cookies) ? cookies : []).find((c) => c && c.name === name)
  return hit ? String(hit.value ?? "") : ""
}

function consoleDisplayName(cookies) {
  const raw = cookieValue(cookies, "bce-login-display-name")
  if (!raw) return ""
  try {
    return decodeURIComponent(raw.replace(/^"|"$/g, ""))
  } catch {
    return raw
  }
}

function cookieExpiresAt(cookies) {
  const raw = cookieValue(cookies, "bce-login-expire-time")
  if (!raw) return ""
  return raw.replace(/^"|"$/g, "").split("|")[0] || ""
}

export function apiKeyOf(auth) {
  if (!auth || typeof auth !== "object") return ""
  return textOf(auth.apiKey) || textOf(auth.key) || textOf(auth.access) || ""
}

function fmt2(n) {
  const v = Number(n)
  if (!Number.isFinite(v)) return "0.00"
  return v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

function fmtTime(iso) {
  // "2027-01-15T19:12:10+08:00" -> "2027-01-15 19:12", in the vendor's own wall clock
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(String(iso || ""))
  if (m) return `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}`
  return textOf(iso)
}

function planLabel(planType) {
  const t = textOf(planType).toLowerCase()
  if (!t) return "Token Plan"
  return `Token Plan ${PLAN_LABELS[t] || planType}`
}

// ---------------------------------------------------------------------------
// model list

export function toMagpieModel(id, fallbackModels = {}) {
  const info =
    MODEL_INFO[id] || (fallbackModels?.[id] && typeof fallbackModels[id] === "object" ? fallbackModels[id] : null)
  const input = Array.isArray(info?.modalities?.input)
    ? info.modalities.input
    : Array.isArray(info?.input)
      ? info.input
      : ["text"]
  const context = Number(info?.limit?.context ?? info?.context ?? 0) || 0
  const output = Number(info?.limit?.output ?? info?.output ?? 0) || 0
  return {
    id,
    name: info?.name || id,
    ...(info?.tag ? { tag: info.tag } : {}),
    limit: { context, output },
    reasoning: info ? info.reasoning !== false && info.reasoning !== undefined : true,
    tool_call: info ? info.tool_call !== false && info.tool_call !== undefined : true,
    modalities: { input, output: ["text"] },
    cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
  }
}

// ---------------------------------------------------------------------------
// plugin

export function createQianfanTokenPlanHooks(input = {}, options = {}) {
  const providerId = String(options.providerId || DEFAULT_PROVIDER_ID)
  const fetchImpl = options.fetchImpl || globalThis.fetch
  const modelCache = new Map()
  const usageCache = new Map()

  const listVendorModels = async (apiKey, signal) => {
    const res = await fetchImpl(`${API_BASE}/models`, {
      method: "GET",
      headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
      signal,
    })
    if (!res.ok) {
      throw Object.assign(new Error(`Token Plan 模型列表请求失败：HTTP ${res.status}`), { status: res.status })
    }
    const json = await res.json()
    const rows = Array.isArray(json?.data) ? json.data : Array.isArray(json?.models) ? json.models : []
    return rows.map((r) => (typeof r === "string" ? r : r?.id || r?.model || "")).filter(Boolean)
  }

  const readResource = async (cookieHeader, { signal } = {}) => {
    let res
    try {
      res = await fetchImpl(`${CONSOLE_ORIGIN}${RESOURCE_PATH}`, {
        method: "GET",
        headers: {
          Cookie: cookieHeader,
          Accept: "application/json, text/plain, */*",
          "X-Requested-With": "XMLHttpRequest",
          Referer: CONSOLE_PAGE,
          Origin: CONSOLE_ORIGIN,
          "User-Agent": BROWSER_UA,
        },
        redirect: "manual",
        signal,
      })
    } catch (err) {
      throw Object.assign(new Error(`无法连接百度智能云控制台：${err?.message || err}`), { kind: "network" })
    }
    if (res.status >= 300 && res.status < 400) {
      throw Object.assign(new Error("控制台登录态已过期（被重定向到登录页），请重新粘贴 Cookie"), { kind: "auth" })
    }
    const raw = await res.text()
    let json = null
    try {
      json = JSON.parse(raw)
    } catch {
      throw Object.assign(
        new Error(
          res.status === 200
            ? "控制台返回了登录页而不是余额数据，登录态已失效，请重新粘贴 Cookie"
            : `控制台接口返回 HTTP ${res.status}`,
        ),
        { kind: res.status === 401 || res.status === 403 || res.status === 200 ? "auth" : "http", status: res.status },
      )
    }
    if (json?.success === true) return json.result || {}
    const code = textOf(json?.code) || textOf(json?.errorCode) || textOf(json?.message) || `HTTP ${res.status}`
    const msg = textOf(json?.message) || textOf(json?.msg) || textOf(json?.error_msg) || ""
    const authy = res.status === 401 || res.status === 403 || /auth|login|session|certificate|token/i.test(`${code} ${msg}`)
    throw Object.assign(new Error(`控制台接口返回失败：${code}${msg && msg !== code ? `（${msg}）` : ""}`), {
      kind: authy ? "auth" : "api",
      status: res.status,
    })
  }

  const buildUsage = (item, auth) => {
    const total = Number(item?.totalCredits) || 0
    const used = Number(item?.usedCredits) || 0
    const remain = Math.max(0, total - used)
    const pct = total > 0 ? Math.max(0, (used / total) * 100) : null
    const user =
      textOf(auth?.name) || consoleDisplayName(auth?.cookies) || textOf(auth?.accountId) || "千帆 Token Plan"
    const until = textOf(item?.expiresAt)
    const resetAt = textOf(item?.nextResetTime) || until
    const status = textOf(item?.resourceStatus)
    const planBits = [planLabel(item?.planType)]
    if (status && status !== "Running") planBits.push(`状态 ${status}`)
    if (until) planBits.push(`到期 ${fmtTime(until)}`)
    return {
      plan: planBits.join(" · "),
      user,
      ...(until ? { until } : {}),
      renew: item?.autoRenew ? "auto" : "off",
      balance: `${fmt2(remain)} 积分`,
      windows: [
        {
          name: "套餐余量",
          ...(pct != null ? { used: pct } : {}),
          ...(resetAt ? { resetsAt: resetAt } : {}),
          display: `${fmt2(used)} / ${fmt2(total)} 积分`,
          amount: used,
          limit: total,
          unit: "credits",
          balance: remain,
          balanceText: `剩 ${fmt2(remain)} 积分`,
        },
      ],
      signIn: "kept",
    }
  }

  const readUsage = async (getAuth, { signal } = {}) => {
    let auth
    try {
      auth = await getAuth()
    } catch (err) {
      return { error: String(err?.message || "登录态读取失败").slice(0, 220), signIn: "kept" }
    }
    const apiKey = apiKeyOf(auth)
    const cookies = Array.isArray(auth?.cookies) ? auth.cookies : []
    const userLabel = textOf(auth?.name) || consoleDisplayName(cookies) || textOf(auth?.accountId) || undefined
    if (!cookies.length) {
      return {
        ...(userLabel ? { user: userLabel } : {}),
        error: "余额卡片需要百度智能云控制台 Cookie：请用「粘贴控制台 Cookie」重新登录（模型调用不受影响）",
        signIn: "kept",
      }
    }
    const cookieHeader = buildCookieHeader(cookies)
    const cacheKey = `${providerId}\n${cookieHeader}`
    const cached = usageCache.get(cacheKey)
    if (cached && Date.now() - cached.at < USAGE_CACHE_TTL_MS) return cached.data
    try {
      const result = await readResource(cookieHeader, { signal })
      const item = Array.isArray(result?.items) ? result.items[0] : null
      if (!item) {
        return {
          ...(userLabel ? { user: userLabel } : {}),
          error: "该控制台账号下没有 Token Plan 个人版套餐（接口返回 0 条）",
          signIn: "kept",
        }
      }
      // a fresh key may have rotated on the vendor side: keep what the console says
      const data = buildUsage(item, { ...auth, ...(item.apiKey ? { apiKey: item.apiKey } : {}) })
      usageCache.set(cacheKey, { at: Date.now(), data })
      return data
    } catch (err) {
      const message = String(err?.message || "余额读取失败").slice(0, 220)
      if (err?.kind === "network" && cached) {
        return { ...cached.data, error: `网络异常，显示的是刚才读到的余额：${message}` }
      }
      return {
        ...(userLabel ? { user: userLabel } : {}),
        error: `${message}${apiKey ? "（模型调用仍可用，重新粘贴 Cookie 可恢复余额显示）" : ""}`,
        signIn: "kept",
      }
    }
  }

  return {
    async config(cfg) {
      cfg.provider ??= {}
      const existing = cfg.provider[providerId] ?? {}
      cfg.provider[providerId] = {
        name: PROVIDER_NAME,
        npm: "@ai-sdk/openai-compatible",
        api: API_BASE,
        ...existing,
        models: { ...(existing.models ?? {}) },
      }
    },

    provider: {
      id: providerId,
      async models(infoOrGetAuth, ctx = {}) {
        const fallback =
          infoOrGetAuth && typeof infoOrGetAuth === "object" && infoOrGetAuth.models ? infoOrGetAuth.models : {}
        let auth
        try {
          if (typeof infoOrGetAuth === "function") auth = await infoOrGetAuth()
          else if (typeof ctx?.getAuth === "function") auth = await ctx.getAuth()
          else if (typeof ctx?.auth === "function") auth = await ctx.auth()
          else if (ctx?.auth && typeof ctx.auth === "object") auth = ctx.auth
        } catch {
          return fallback
        }
        if (!auth) return fallback
        const apiKey = apiKeyOf(auth)
        if (!apiKey) return fallback

        let ids
        const hit = modelCache.get(apiKey)
        if (hit && Date.now() - hit.at < MODEL_CACHE_TTL_MS) {
          ids = hit.ids
        } else {
          try {
            ids = await listVendorModels(apiKey, ctx?.signal)
            modelCache.set(apiKey, { at: Date.now(), ids })
          } catch (err) {
            if (err?.status === 401 || err?.status === 403) {
              throw Object.assign(new Error("Token Plan 专属 API Key 被拒绝，请重新登录千帆 Token Plan"), {
                signIn: "expired",
              })
            }
            return fallback
          }
        }
        if (!ids?.length) return fallback

        // Only the ids /models gives: the console UI's "auto" option is refused by the
        // Token Plan API (token_plan_person_model_not_supported), so it is not listed.
        const entries = {}
        for (const id of ids) {
          if (!id) continue
          entries[id] = toMagpieModel(id, fallback)
        }
        return entries
      },
    },

    auth: {
      provider: providerId,
      icon: PLUGIN_ICON,

      loader: async (getAuth) => {
        let auth
        try {
          auth = await getAuth()
        } catch {
          auth = null
        }
        const apiKey = apiKeyOf(auth)
        if (!apiKey) throw new Error("尚未登录百度千帆 Token Plan")
        return { baseURL: API_BASE, apiKey }
      },

      async usage(getAuth) {
        return readUsage(getAuth)
      },

      methods: [
        {
          type: "oauth",
          label: "粘贴控制台 Cookie（同时解锁余额卡片与模型，推荐）",
          authorize: async () => ({
            url: CONSOLE_PAGE,
            instructions:
              "1. 在浏览器登录并打开 https://console.bce.baidu.com/qianfan/resource/token-plan （能看到套餐余量）。\n" +
              "2. 按 F12 打开开发者工具 → Network（网络），刷新页面，点任意一个 console.bce.baidu.com 的请求（如 resource、model/list、pack/list）。\n" +
              "3. 在 Request Headers 里找到 Cookie（或右键该请求 → Copy → Copy as cURL），把整段 Cookie 值（name=value; name2=value2; ...）粘贴到下方输入框。\n" +
              "说明：控制台登录态约半小时过期；到期后模型照常可用，余额卡片会提示重新粘贴最新 Cookie。",
            method: "code",
            async callback(rawCookie) {
              const cookies = parseCookieString(rawCookie)
              if (!cookies.length) {
                return { type: "failed", error: "没有识别到 Cookie。请粘贴形如 name=value; name2=value2 的完整 Cookie 字符串。" }
              }
              const cookieHeader = buildCookieHeader(cookies)
              const names = new Set(cookies.map((c) => c.name))
              if (!names.has("bce-session") && !names.has("bce-sessionid") && !names.has("BDUSS")) {
                return {
                  type: "failed",
                  error: "Cookie 里缺少百度智能云登录字段（bce-session / bce-sessionid / BDUSS），请确认复制的是 console.bce.baidu.com 请求头里的完整 Cookie。",
                }
              }
              let result
              try {
                result = await readResource(cookieHeader)
              } catch (err) {
                return { type: "failed", error: String(err?.message || "Cookie 验证失败，请重新登录后复制最新 Cookie") }
              }
              const item = Array.isArray(result?.items) ? result.items[0] : null
              if (!item) {
                return { type: "failed", error: "Cookie 验证通过，但该账号下没有 Token Plan 个人版套餐（接口返回 0 条）。" }
              }
              const apiKey = textOf(item.apiKey)
              if (!apiKey) {
                return { type: "failed", error: "套餐存在，但控制台没有返回专属 API Key，请到 Token Plan 页面确认套餐状态后再试。" }
              }
              const name = consoleDisplayName(cookies) || ""
              const consoleAccountId = textOf(cookieValue(cookies, "bce-login-accountid"))
              const accountId = name || consoleAccountId || "千帆 Token Plan"
              return {
                type: "success",
                refresh: "",
                access: apiKey,
                expires: 0,
                key: apiKey,
                apiKey,
                cookies,
                source: "cookie",
                accountId,
                consoleAccountId,
                name,
                planType: textOf(item.planType),
                resourceId: textOf(item.resourceId),
                resourceStatus: textOf(item.resourceStatus),
                cookieExpiresAt: cookieExpiresAt(cookies),
                savedAt: Date.now(),
              }
            },
          }),
        },
        {
          type: "oauth",
          label: "只粘贴专属 API Key（仅解锁模型；余额仍需 Cookie）",
          authorize: async () => ({
            url: CONSOLE_PAGE,
            instructions:
              "1. 打开 https://console.bce.baidu.com/qianfan/resource/token-plan ，在“专属 API Key”一栏复制 key（形如 bce-v3/ALTAK...）。\n" +
              "2. 粘贴到下方输入框。\n" +
              "注意：只填 API Key 能正常列出模型和对话，但余额卡片需要控制台 Cookie 才能读取。",
            method: "code",
            async callback(code) {
              const key = textOf(code).replace(/^bearer\s+/i, "").replace(/^["'`]|["'`]$/g, "")
              if (!key) return { type: "failed", error: "请粘贴 Token Plan 专属 API Key。" }
              if (!/^bce-v3\//i.test(key)) {
                return { type: "failed", error: "看起来不像千帆 Token Plan 专属 API Key（应以 bce-v3/ 开头）。" }
              }
              try {
                const ids = await listVendorModels(key)
                if (!ids.length) return { type: "failed", error: "API Key 校验通过，但 /models 返回为空，请确认套餐 Key 是否正确。" }
              } catch (err) {
                if (err?.status === 401 || err?.status === 403) {
                  return { type: "failed", error: `API Key 被拒绝（HTTP ${err.status}），请确认是 Token Plan 个人版的专属 API Key。` }
                }
                return { type: "failed", error: String(err?.message || "API Key 校验请求失败，请稍后再试。") }
              }
              return {
                type: "success",
                refresh: "",
                access: key,
                expires: 0,
                key,
                apiKey: key,
                source: "apikey",
                accountId: "Token Plan",
                name: "千帆 Token Plan",
                savedAt: Date.now(),
              }
            },
          }),
        },
      ],
    },
  }
}