---
document:
  type: "analysis"
  id: "ANALYSIS-AGY-1.5.28-DELTA"
  title: "agy 1.5.28 delta for the antigravity provider"
  description: "What the 1.5.28 upstream release and live 2026-12-10/2026-12-13 captures change for pi-auth-plus"
  status: "published"
  revision: 1
  created_at: "2026-12-13T17:06:16+01:00"
  updated_at: "2026-12-13T17:06:16+01:00"
  created_by: "omp"
  updated_by: "omp"
  changelog:
    - revision: 1
      reason: "bump the pinned client from 1.5.15 to 1.5.28"
      changes:
        - "identity: version 1.5.28 and observed wire cl=1040625269"
        - "live consumer catalogue refreshed: Carbon available (3 levels), Argon removed, Neon/Hydrogen 4 levels, Claude Opus/Sonnet 5.5 3 levels"
        - "terminal quota error NON_RETRYABLE_QUOTA_EXCEEDED and disabled-row skip"
---

# agy 1.5.28 — delta for the antigravity provider

## Identity

| field | value |
|---|---|
| version | `1.5.28` (`agy --version`) |
| binary size | 327,418,880 bytes |
| sha256 | `ac7c7ffdd49aad6a38cf7c71177782c29d2e8d6d7c7508951ba8674cca3dfb16` |
| wire UA | `antigravity/cli/1.5.28 (aidev_client; os_type=linux; arch=amd64; cl=1040625269; auth_method=consumer)` |
| KB reference | `/mnt/shared/.agents/knowledge-base/antigravity-internals/` (`RES-AG-0001` rev 9, `REF-AG-0008` rev 2) |

## What moved (1.5.15 -> 1.5.28)

| surface | 1.5.28 state | effect on us |
|---|---|---|
| wire UA & `cl` | `antigravity/cli/1.5.28 (aidev_client; os_type=linux; arch=amd64; cl=1040625269; auth_method=consumer)` observed across every `v1internal` and `aicode` request (`wire-headers-2026-12-10.txt`) | bump `AGY_VERSION` to `1.5.28` and `AGY_CHANGE_LIST` to `1040625269` in `src/families/google/transport.ts` |
| consumer header set | `Authorization`, `Content-Type` (POST) and `User-Agent` only; `X-Goog-User-Project` etc. are non-consumer modes | unchanged; matches `cliHeaders` |
| OAuth clients & redirect | consumer/gcp clients and `https://antigravity.google/oauth-callback` unchanged | unchanged |
| consumer catalogue | 35 model keys on 2026-12-13, 20 recommended ids in `agentModelSorts`: `gemini-4-neon` (low/medium/high/xhigh, 1M/262k), `gemini-4-carbon` (low/medium/high, 1M/262k — previously disabled), `gemini-4-hydrogen` (low/medium/high/xhigh, 1M/262k), `claude-opus-5-5` and `claude-sonnet-5-5` (low/medium/high, 1M/128k). `gemini-4-argon` and `gpt-oss-120b` are absent from recommended | replace `assets/antigravity/models.json` with sanitized 1.5.28 live capture; add `tests/fixtures/antigravity/models-1.5.28.json`; skip rows with `disabled: true` in `parseCatalog` |
| `xhigh` encoding | still `thinkingLevel: 100` | unchanged |
| quota summary | two groups, four buckets (`gemini-weekly`, `gemini-5h`, `3p-weekly`, `3p-5h`); missing remaining count is unknown, never 0 | already handled by `parseAntigravityQuota`; refreshed fixture `tests/fixtures/quotas/antigravity-quota-2026-12-13.json` |
| error reasons | `NON_RETRYABLE_QUOTA_EXCEEDED` is terminal (1.5.28) | add recovery entry in `src/families/google/errors.ts` |
| third-party terms | Google clause 6 bans third-party OAuth token reuse and permits ACP / `agy -p` wrapping | recorded in KB; direct provider maintained per user decision |

## Changes in this repo

- `src/families/google/transport.ts`: `AGY_VERSION = "1.5.28"`, `AGY_CHANGE_LIST = "1040625269"`.
- `src/families/google/catalog.ts`: skip rows with `disabled === true`.
- `src/families/google/errors.ts`: add `NON_RETRYABLE_QUOTA_EXCEEDED` recovery guidance.
- `assets/antigravity/models.json` and `tests/fixtures/antigravity/models-1.5.28.json`: refreshed from live 2026-12-13 `fetchAvailableModels` response (sanitized, no project/user/experiment ids).
- `tests/fixtures/quotas/antigravity-quota-2026-12-13.json`: refreshed from live 2026-12-13 `retrieveUserQuotaSummary` response.
