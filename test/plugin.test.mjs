import test from "node:test"
import assert from "node:assert/strict"
import { QianfanTokenPlanPlugin } from "../index.mjs"
import { API_BASE, RESOURCE_PATH, parseCookieString, buildCookieHeader, apiKeyOf } from "../src/qianfan.mjs"

const SAMPLE_KEY = "bce-v3/ALTAKTESTKEY0000/0000000000000000000000000000000000000000"
const SAMPLE_COOKIE =
  'newlogin=1; BDUSS=demo-bduss; bce-session=demo-session; bce-login-display-name=%E6%B5%8B%E8%AF%95%E7%94%A8%E6%88%B7; bce-login-accountid=demo-account-id; bce-login-expire-time="2030-01-01T00:00:00Z|demo"'

const resourceOk = {
  success: true,
  result: {
    totalCount: 1,
    items: [
      {
        resourceId: "tpp-DEMO0001",
        apiKey: SAMPLE_KEY,
        planType: "lite",
        resourceStatus: "Running",
        effectiveAt: "2026-12-01T00:00:00+08:00",
        expiresAt: "2027-01-01T00:00:00+08:00",
        autoRenew: false,
        billingMode: "credit",
        totalCredits: "10000.00",
        usedCredits: "2500.50",
        nextResetTime: "2027-01-01T00:00:00+08:00",
      },
    ],
  },
}

function mockFetch(handler) {
  const calls = []
  const impl = async (url, init = {}) => {
    calls.push({ url: String(url), init })
    const r = await handler(String(url), init)
    return new Response(typeof r.body === "string" ? r.body : JSON.stringify(r.body), {
      status: r.status ?? 200,
      headers: r.headers ?? { "content-type": "application/json; charset=utf-8" },
    })
  }
  impl.calls = calls
  return impl
}

test("parseCookieString tolerates Cookie: / curl -b paste and keeps values", () => {
  const plain = parseCookieString('a=1; b="x|y"; c=hello=world')
  assert.deepEqual(
    plain.map((c) => [c.name, c.value, c.domain]),
    [
      ["a", "1", ".bce.baidu.com"],
      ["b", '"x|y"', ".bce.baidu.com"],
      ["c", "hello=world", ".bce.baidu.com"],
    ],
  )
  assert.equal(buildCookieHeader(parseCookieString("Cookie: a=1; b=2")), "a=1; b=2")
  assert.equal(buildCookieHeader(parseCookieString("curl 'https://x' -b 'a=1; b=2'")), "a=1; b=2")
  assert.equal(apiKeyOf({ access: "k1" }), "k1")
  assert.equal(apiKeyOf({ apiKey: "k2", key: "k3" }), "k2")
})

test("config declares the OpenAI-compatible provider", async () => {
  const hooks = await QianfanTokenPlanPlugin({}, {})
  const cfg = {}
  await hooks.config(cfg)
  const p = cfg.provider["qianfan-token-plan"]
  assert.equal(p.npm, "@ai-sdk/openai-compatible")
  assert.equal(p.api, API_BASE)
  assert.equal(hooks.provider.id, "qianfan-token-plan")
  assert.equal(hooks.auth.provider, "qianfan-token-plan")
})

test("pasted console cookie signs in: picks apiKey, name and plan from resource API", async () => {
  const fetchImpl = mockFetch(async (url, init) => {
    assert.ok(url.startsWith("https://console.bce.baidu.com" + RESOURCE_PATH))
    assert.match(String(init.headers.Cookie), /bce-session=demo-session/)
    return { body: resourceOk }
  })
  const hooks = await QianfanTokenPlanPlugin({}, { fetchImpl })
  const methods = hooks.auth.methods
  assert.equal(methods.length, 2)
  const auth = await methods[0].authorize()
  assert.equal(auth.method, "code")
  const res = await auth.callback("Cookie: " + SAMPLE_COOKIE)
  assert.equal(res.type, "success")
  assert.equal(res.apiKey, SAMPLE_KEY)
  assert.equal(res.key, SAMPLE_KEY)
  assert.equal(res.access, SAMPLE_KEY)
  assert.equal(res.name, "测试用户")
  assert.equal(res.accountId, "测试用户")
  assert.equal(res.consoleAccountId, "demo-account-id")
  assert.equal(res.planType, "lite")
  assert.equal(res.cookieExpiresAt, "2030-01-01T00:00:00Z")
  assert.equal(res.cookies.length, 6)
  assert.ok(res.cookies.every((c) => c.domain === ".bce.baidu.com"))
})

test("login rejects cookies without Baidu Cloud sign-in fields and expired sessions", async () => {
  const hooks = await QianfanTokenPlanPlugin(
    {},
    { fetchImpl: mockFetch(async () => ({ status: 302, body: "", headers: { location: "https://login.bce.baidu.com" } })) },
  )
  const m = hooks.auth.methods[0]
  const bad = await (await m.authorize()).callback("foo=1; bar=2")
  assert.equal(bad.type, "failed")
  assert.match(bad.error, /缺少百度智能云登录字段/)
  const expired = await (await m.authorize()).callback(SAMPLE_COOKIE)
  assert.equal(expired.type, "failed")
  assert.match(expired.error, /登录态已过期/)
})

test("api-key-only method checks the key against /models", async () => {
  const fetchImpl = mockFetch(async (url, init) => {
    assert.equal(url, API_BASE + "/models")
    assert.equal(init.headers.Authorization, "Bearer " + SAMPLE_KEY)
    return { body: { object: "list", data: [{ id: "glm-5.4" }, { id: "glm-5.1" }] } }
  })
  const hooks = await QianfanTokenPlanPlugin({}, { fetchImpl })
  const m = hooks.auth.methods[1]
  const out = await (await m.authorize()).callback(SAMPLE_KEY)
  assert.equal(out.type, "success")
  assert.equal(out.type === "success" && out.source, "apikey")
  assert.equal(out.apiKey, SAMPLE_KEY)
})

test("provider.models lists the vendor models and never adds auto", async () => {
  const fetchImpl = mockFetch(async (url) => {
    assert.equal(url, API_BASE + "/models")
    return {
      body: {
        object: "list",
        data: [{ id: "glm-5.4" }, { id: "deepseek-v4-pro-0813" }, { id: "some-new-model" }],
      },
    }
  })
  const hooks = await QianfanTokenPlanPlugin({}, { fetchImpl })
  const list = await hooks.provider.models({ models: {} }, { auth: { type: "oauth", apiKey: SAMPLE_KEY } })
  assert.deepEqual(Object.keys(list), ["glm-5.4", "deepseek-v4-pro-0813", "some-new-model"])
  assert.equal("auto" in list, false)
  assert.equal(list["glm-5.4"].name, "GLM-5.4")
  assert.deepEqual(list["glm-5.4"].modalities.input, ["text", "image", "video"])
  assert.equal(list["deepseek-v4-pro-0813"].tag, "1.8x")
  // unknown ids fall back to sane chat defaults
  assert.equal(list["some-new-model"].name, "some-new-model")
  assert.equal(list["some-new-model"].tool_call, true)
})

test("auth.loader exposes the OpenAI-compatible base URL and the plan key", async () => {
  const hooks = await QianfanTokenPlanPlugin({}, {})
  const out = await hooks.auth.loader(async () => ({ type: "oauth", apiKey: SAMPLE_KEY }))
  assert.deepEqual(out, { baseURL: API_BASE, apiKey: SAMPLE_KEY })
  await assert.rejects(() => hooks.auth.loader(async () => null))
})

test("usage builds the balance card from the resource endpoint", async () => {
  let n = 0
  const fetchImpl = mockFetch(async () => {
    n += 1
    return { body: resourceOk }
  })
  const hooks = await QianfanTokenPlanPlugin({}, { fetchImpl })
  const usage = await hooks.auth.usage(async () => ({
    type: "oauth",
    apiKey: SAMPLE_KEY,
    cookies: parseCookieString(SAMPLE_COOKIE),
    name: "测试用户",
  }))
  assert.equal(usage.plan, "Token Plan Lite · 到期 2027-01-01 00:00")
  assert.equal(usage.user, "测试用户")
  assert.equal(usage.until, "2027-01-01T00:00:00+08:00")
  assert.equal(usage.renew, "off")
  assert.equal(usage.balance, "7,499.50 积分")
  assert.equal(usage.signIn, "kept")
  assert.equal(usage.windows.length, 1)
  const w = usage.windows[0]
  assert.equal(w.display, "2,500.50 / 10,000.00 积分")
  assert.equal(w.amount, 2500.5)
  assert.equal(w.limit, 10000)
  assert.equal(w.balance, 7499.5)
  assert.equal(w.unit, "credits")
  assert.equal(w.resetsAt, "2027-01-01T00:00:00+08:00")
  assert.ok(Math.abs(w.used - 25.005) < 1e-9)
  // second call inside the short cache window hits memory
  await hooks.auth.usage(async () => ({ type: "oauth", apiKey: SAMPLE_KEY, cookies: parseCookieString(SAMPLE_COOKIE), name: "测试用户" }))
  assert.equal(n, 1)
})

test("usage reports an honest error when the console session expired (api key stays usable)", async () => {
  const fetchImpl = mockFetch(async () => ({
    status: 200,
    body: "<!doctype html><html><body>login</body></html>",
    headers: { "content-type": "text/html" },
  }))
  const hooks = await QianfanTokenPlanPlugin({}, { fetchImpl })
  const usage = await hooks.auth.usage(async () => ({
    type: "oauth",
    apiKey: SAMPLE_KEY,
    cookies: parseCookieString(SAMPLE_COOKIE),
    name: "测试用户",
  }))
  assert.equal(usage.signIn, "kept")
  assert.match(usage.error, /登录态已失效/)
  assert.equal(usage.windows, undefined)
})

test("usage without cookies explains that the card needs a cookie", async () => {
  const hooks = await QianfanTokenPlanPlugin({}, {})
  const usage = await hooks.auth.usage(async () => ({ type: "oauth", apiKey: SAMPLE_KEY, name: "仅 Key 用户" }))
  assert.equal(usage.signIn, "kept")
  assert.match(usage.error, /需要百度智能云控制台 Cookie/)
})