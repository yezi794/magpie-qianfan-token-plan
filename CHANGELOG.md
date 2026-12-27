# Changelog

## 0.1.0 — 2026-12-27

Initial public release.

- `config` hook: declares the `qianfan-token-plan` provider (`@ai-sdk/openai-compatible`, `https://qianfan.baidubce.com/v2/tokenplan/personal`).
- Sign-in method 1: paste the `console.bce.baidu.com` cookie → validates it against `tokenPlanPersonal/resource`, picks up the plan's dedicated API key, display name and plan info, and unlocks the balance card.
- Sign-in method 2: paste the dedicated Token Plan API key only (models + chat, no balance card).
- `provider.models`: live list from `GET /v2/tokenplan/personal/models` with a curated metadata table (context / output limits, reasoning, tool calls, input modalities) and safe defaults for unknown models. The console-only `auto` option is intentionally excluded (the Token Plan API rejects it with `403 token_plan_person_model_not_supported`).
- `auth.usage`: Magpie balance card built from the console `resource` API — plan type, expiry (and non-Running status), account name, auto-renew, used/total credits with percentage and reset time, remaining credits. Honest error messages when the short-lived console session expires; the saved API key keeps working.
- Zero runtime dependencies; unit tests via `node --test` with a mocked fetch.
