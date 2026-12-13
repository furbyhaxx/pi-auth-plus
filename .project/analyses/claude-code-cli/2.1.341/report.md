---
document:
  type: "analysis"
  id: "ANALYSIS-CC-2.1.341-DELTA"
  title: "Claude Code 2.1.341 delta for the claude provider"
  description: "What Claude Code 2.1.341 establishes in the knowledge base and what changed in pi-auth-plus"
  status: "published"
  revision: 1
  created_at: "2026-12-13T17:06:16+01:00"
  updated_at: "2026-12-13T17:06:16+01:00"
  created_by: "omp"
  updated_by: "omp"
  changelog:
    - revision: 1
      reason: "bump the pinned client from 2.1.306 to 2.1.341 and align OAuth scopes"
      changes:
        - "pinned version bumped to 2.1.341"
        - "OAuth authorize scopes aligned with the live 2.1.341 union"
        - "documented served model catalogue and policy notes from the KB"
---

# Claude Code 2.1.341 — delta for the claude provider

## Identity

| field | value |
|---|---|
| version | `2.1.341` (build `2026-12-09T15:37:43Z`) |
| binary size | 300,528,488 bytes |
| sha256 | `7ed575937424744e244f16560d71438c1f4e77f3d1487b24d153d2750eb4baaa` |
| KB reference | `/mnt/shared/.agents/knowledge-base/claude-code-internals/` (`RES-CCI-0001` rev 4, `REF-CCI-0006` rev 2, `REF-CCI-0007` rev 1) |

## What moved (2.1.311 -> 2.1.341)

| surface | 2.1.341 state | effect on us |
|---|---|---|
| CLI version | `2.1.341`; `user-agent` grammar `claude-cli/2.1.341 (external, cli)` unchanged | bump `PINNED_VERSION` in `src/families/anthropic/version.ts` from `2.1.306` to `2.1.341` (important on hosts without `claude` installed) |
| OAuth constants | client id `9d1c250a-e61b-44d9-88ed-5944d1962f5e`, token endpoint `https://platform.claude.com/v1/oauth/token`, manual redirect `https://platform.claude.com/oauth/code/callback`, beta `oauth-2025-04-20` unchanged; `claude.com/cai/oauth/authorize` 307-redirects to `claude.ai/oauth/authorize` | unchanged |
| OAuth scopes | live 2.1.341 authorize expansion requests `org:create_api_key user:profile user:inference user:sessions:claude_code user:mcp_servers user:file_upload user:plugins user:privacy_consents:write org:desktop_config` | add `user:plugins`, `user:privacy_consents:write`, `org:desktop_config` to `SCOPES` in `src/families/anthropic/oauth.ts`; refresh omits `scope` so older tokens keep their granted scopes |
| opaque `z-` handle | CLI prints `https://claude.ai/oauth/authorize?z-<challenge>`, which redirects to the standard `/oauth/authorize?...` query; generic authorize template remains in the binary | keep standard PKCE authorize URL |
| request identity | `x-app: cli`, `You are Claude Code, Anthropic's official CLI for Claude.`, `/v1/messages?beta=true`, `oauth-2025-04-20` all present | unchanged |
| model catalogue | CLI added a signed weekly picker catalogue at `downloads.claude.ai/model-catalog/v1/catalog.json` (14 `cc` picker rows, no pricing); `/v1/models` remains the authenticated API listing | keep `/v1/models?limit=1000` + models.dev pricing so API-key and OAuth listings keep prices and full model ids |
| quota contract | `403` and `429` both rate-limit; 1 h TTL, 60 s floor, 5 min default failure hold | `src/families/anthropic/quota.ts` already folds `403`/`429` and keeps a 5 min floor |
| third-party policy | Anthropic legal/SDK docs forbid third-party claude.ai OAuth routing | recorded in KB; existing provider maintained per user direction |

## Changes in this repo

- `src/families/anthropic/version.ts`: `PINNED_VERSION = "2.1.341"`.
- `src/families/anthropic/oauth.ts`: `SCOPES` updated to the live 2.1.341 scope set.
- `tests/families/anthropic/version.test.ts` and `tests/families/anthropic/oauth.test.ts`: updated to match 2.1.341.
