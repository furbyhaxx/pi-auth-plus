---
document:
  type: "analysis"
  id: "ANALYSIS-AGY-TRACKING"
  title: "Antigravity CLI — upstream client tracking"
  description: "Pinned agy version, the client surface we imitate, and the live-verification log"
  status: "published"
  revision: 6
  created_at: "2026-10-27T09:59:34+01:00"
  updated_at: "2026-12-13T17:06:16+01:00"
  created_by: "pi"
  updated_by: "pi"
  changelog:
    - revision: 1
      at: "2026-10-27T09:59:34+01:00"
      note: "Initial analysis of agy 1.4.8."
    - revision: 2
      at: "2026-10-27T10:20:00+01:00"
      note: "Filled in the observed user agent and header surface, added the wire-capture verification row, and narrowed the static-only note to the inference path."
    - revision: 3
      at: "2026-10-27T10:28:00+01:00"
      note: "Added the observed inference and telemetry request heads, including the Bearer scheme and the finding that the x-goog-* header set is not sent. Narrowed the static-only note to request bodies."
    - revision: 4
      at: "2026-10-27T13:08:00+01:00"
      note: "families/google landed: pinned-in row filled, pi-auth-plus request heads captured on both runtimes, deliberate deltas listed, live-verification row added."
    - revision: 5
      at: "2026-11-23T17:00:00+01:00"
      note: "Bumped the pin to agy 1.5.15: identity, xhigh catalogue levels, the XHIGH-to-HIGH wire mapping, and the unverified change-list value; delta in 1.5.15/report.md."
    - revision: 6
      at: "2026-12-13T17:06:16+01:00"
      note: "Bumped the pin to agy 1.5.28 with observed wire cl=1040625269, refreshed the bundled 1.5.28 catalogue (Carbon enabled, Argon gone) and quota fixture, added disabled-row skip and NON_RETRYABLE_QUOTA_EXCEEDED recovery; delta in 1.5.28/report.md."
---

# Antigravity CLI — upstream client tracking

We imitate Google's Antigravity CLI (`agy`) in the `antigravity` provider. It changes
without notice, so this file records what we are pinned to, what we imitate, and when we
last proved it still works.

Full reverse-engineering dossier: [`1.4.8/`](1.4.8/README.md).

## Pinned version

| field | value |
|---|---|
| client | Google Antigravity CLI (`agy`) |
| pinned version | **1.5.28** |
| binary sha256 | `ac7c7ffdd49aad6a38cf7c71177782c29d2e8d6d7c7508951ba8674cca3dfb16` |
| binary size | 327,418,880 bytes |
| observed via | knowledge-base `antigravity-internals` (`REF-AG-0008`, 2026-12-10 wire capture) and live Cloud Code probes (2026-12-13) |
| pinned in `src/` | `src/families/google/transport.ts` (`AGY_VERSION`, `AGY_CHANGE_LIST`, `BASE_URL`, `cliHeaders`); OAuth client and redirect in `src/families/google/oauth.ts` |
| analysis baseline | [`1.4.8/`](1.4.8/README.md) for binary and wire values; [`1.5.28/report.md`](1.5.28/report.md) for the 1.5.15 -> 1.5.28 delta |

## Surface we imitate

| surface | what we reproduce | analysis |
|---|---|---|
| OAuth clients | `consumer` client id + secret, `gcp` client id + secret, PKCE S256, `prompt=consent`, remote redirect `https://antigravity.google/oauth-callback` | [`02-auth.md`](1.4.8/02-auth.md) §2–4 |
| OAuth scopes | the 7-scope set (`cloud-platform`, `userinfo.email`, `userinfo.profile`, `cclog`, `experimentsandconfigs`, `aicode`, `openid`) | [`02-auth.md`](1.4.8/02-auth.md) §4 |
| token lifecycle | `expires_in 3599`, `expiry = now + 3599` | [`02-auth.md`](1.4.8/02-auth.md) §6 |
| model ids | `<family>-<thinking-level>` with `low`, `medium`, `high` and, on four-level families, `xhigh`; Vertex ids `gpt-oss-120b-maas`, `gpt-oss-20b-maas`; `anthropic_version vertex-2023-10-16` | [`03-models.md`](1.4.8/03-models.md), [`04-api.md`](1.4.8/04-api.md) §7.3 |
| endpoints | `daily-cloudcode-pa.googleapis.com` `:loadCodeAssist`, `:fetchAvailableModels`, `:retrieveUserQuotaSummary`; Vertex `publishers/anthropic/models/{model}:streamRawPredict`; Vertex MaaS `endpoints/openapi/chat/completions` | [`04-api.md`](1.4.8/04-api.md) §2–4 |
| body shape | `GetChatMessageRequest` → `GenerateContentRequest`; Anthropic Messages wire for Claude, OpenAI chat-completions wire for GPT-OSS; SSE decode | [`04-api.md`](1.4.8/04-api.md) §6–7 |
| request metadata | `exa.codeium_common_pb.Metadata` (`ide_name`, `extension_version`, `session_id`, `device_fingerprint`, `user_tier_id`, `product_name`, `environment_type`, …) | [`04-api.md`](1.4.8/04-api.md) §6.2 |
| quota caching | 300 s cache, 60 s floor, 5 s repaint; `reset_time` authoritative, `window` display-only | [`05-quota.md`](1.4.8/05-quota.md) §8 |
| user agent / headers | `antigravity/cli/1.5.28 (aidev_client; os_type=linux; arch=amd64; cl=1040625269; auth_method=consumer)` (observed on the wire 2026-12-10); `Authorization: Bearer <oauth token>`; `Content-Type: application/json`; consumer sessions send only those application headers and **none** of the `x-goog-*` set; `X-Cloudaicompanion-Trace-Id` is response-only; no quota or rate-limit headers exist | [`04-api.md`](1.4.8/04-api.md) §8.1, [`1.5.28/report.md`](1.5.28/report.md) |

## Last live verification

| date | what was verified | evidence |
|---|---|---|
| 2026-10-27 | binary identity, `agy --version` 1.4.8, `agy models` catalogue (13 of 26 advertised ids), updater manifest for `linux_amd64`, `install.sh` contents, on-disk state layout, 107 klog call sites | [`1.4.8/evidence/`](1.4.8/evidence/) |
| 2026-10-27 | **wire data**: exact `User-Agent`, response header set, and full bodies of `loadCodeAssist`, `fetchUserInfo`, `fetchAvailableModels`, `retrieveUserQuotaSummary` from `agy -v=5`; real context windows, output caps and thinking budgets; five quota buckets across three groups with their reset times | [`1.4.8/evidence/live-2026-10-27/`](1.4.8/evidence/live-2026-10-27/) |
| 2026-11-23 | `agy --version` 1.5.15, `agy --help` byte-identical to 1.5.6, `agy changelog` 1.0.0 → 1.5.15; live `fetchAvailableModels` (22 ids, Hydrogen/Neon xhigh at `thinkingLevel: 100`); live Pi-Bolt turns `gemini-4-argon:low` and `gemini-4-hydrogen:xhigh` returned `ok` after the harness-prompt shaping | [`1.5.15/report.md`](1.5.15/report.md), [`1.5.15/identity-block.md`](1.5.15/identity-block.md), [`1.5.15/evidence/`](1.5.15/evidence/) |
| 2026-10-27 | **inference and telemetry request heads**, captured behind a local TLS-terminating proxy during one `agy -p` turn: the seven-header inference request with `Authorization: Bearer`, the Clearcut batch to `play.googleapis.com/log`, `aicode.googleapis.com/v1alpha:fetchConfig`, `www.googleapis.com/oauth2/v2/userinfo` | [`inference-request-headers.txt`](1.4.8/evidence/live-2026-10-27/inference-request-headers.txt), [`all-request-heads-masked.txt`](1.4.8/evidence/live-2026-10-27/all-request-heads-masked.txt) |
| 2026-12-13 | `antigravity/cli/1.5.28` with observed `cl=1040625269`: live `loadCodeAssist` (200, `free-tier`), `fetchAvailableModels` (200, 35 keys / 20 recommended ids: Neon/Hydrogen 4-level, Carbon/Claude 5.5 3-level), `retrieveUserQuotaSummary` (200, 2 groups / 4 buckets); live `omp` turn on `antigravity/gemini-4-neon:xhigh` executed a real `bash` tool call (`toolUse` -> `stop`) and recorded `deferrable: false`; live `pi-bolt` turn on `antigravity/gemini-4-carbon` returned `ok` | [`1.5.28/report.md`](1.5.28/report.md), `assets/antigravity/models.json`, `tests/fixtures/antigravity/models-1.5.28.json` |

## pi-auth-plus as sent (2026-10-27)

Captured with a raw-head logging proxy: a preloaded extension rewrote
`https://daily-cloudcode-pa.googleapis.com` to `http://127.0.0.1:18472`, and the proxy forwarded
to the real host. Host and Connection are the proxy hop's; the token is redacted at capture.

Pi-Bolt (Bun `fetch`), inference:

```text
POST /v1internal:streamGenerateContent?alt=sse HTTP/1.1
Accept-Encoding: gzip
Authorization: Bearer <redacted>
Content-Type: application/json
User-Agent: antigravity/cli/1.4.8 (aidev_client; os_type=linux; arch=amd64; cl=1007749967; auth_method=consumer)
Connection: keep-alive
Accept: */*
Host: 127.0.0.1:18472
Content-Length: 9251
[body keys: project,requestId,request,model,userAgent,requestType]
```

Stock Pi (Node `fetch`) sends the same four headers we set, plus `accept: */*`,
`accept-language: *` and `sec-fetch-mode: cors`, lower-cased by undici.
`loadCodeAssist` and `fetchAvailableModels` carry the same header set.

Deliberate deltas against the CLI, all accepted by the server:

- The runtimes' `fetch` adds `Accept: */*` (both) and `accept-language`, `sec-fetch-mode` (Node).
  The fork's raw TLS client stays unported, per the review decision "fetch first".
- Bodies go out with `Content-Length`; the CLI streams them chunked.
- No `writeTrajectoryAcls` before inference, no Clearcut `play.googleapis.com/log`, no
  `aicode:fetchConfig`, no `userinfo` call.
- One `loadCodeAssist` per Pi session and token, cached in memory; the project id is never stored.

| date | what was verified | evidence |
|---|---|---|
| 2026-10-27 | Pi 1.4.0 on Pi-Bolt and stock Pi, stored `/login antigravity` OAuth: startup catalog refresh (5 families, levels in `thinkingLevelMap`, stored in `models-store.json`, footer `$0.000 (sub)`); print-mode `bash` tool loops on `gemini-4-argon:high`, `claude-sonnet-5-5:low`, `gemini-3.8-flash:medium`, `gpt-oss-120b`; RPC sessions switching level high → low → medium and model argon → opus → argon, sonnet → flash → opus, each recalling earlier tool output; HTTP 200 on every request | the heads above; runs in this session, not kept |

Test-harness trap: a fresh `PI_CODING_AGENT_DIR` has no `trust.json`, so in a repository with
`.pi/` interactive Pi waits on the "Trust project folder?" dialog before `session_start` and
the catalog refresh. Answer it (tmux `send-keys`) instead of sending Ctrl+C, which races exit
against the refresh.

Still static: the request *bodies* (converter output, streaming encode) and everything about how
the loopback language-server hop is framed. Request and response **heads** are observed. See
[`08-integration-notes.md`](1.4.8/08-integration-notes.md) §4 for the exact split.

## Change discipline

Per `AGENTS.md`: bumping the pinned version requires, in the same change,

1. a `1.5.16/report.md`-style delta recording what changed (or an updated revision of
   `1.4.8/` if only our understanding changed),
2. refreshed fixtures (`tests/fixtures/`),
3. a live verification with captured evidence,
4. the row above updated.

Regenerating the symbol inventory after a bump is one command:

```bash
python3 .project/analyses/antigravity-cli/1.4.8/tools/goresym.py --bin ~/.local/bin/agy init
```
