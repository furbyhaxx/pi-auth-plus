# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.8.13] - 2026-12-25

### Fixed

- **Background quota refreshes and file replacements on Windows could fail or crash oh-my-pi with
  `EPERM`.** `renameReplacing` and `renameReplacingSync` (`src/core/fs/index.ts`) now retry
  transient Windows `rename`/`renameSync` errors (`EPERM`, `EACCES`, `EBUSY`) with short backoff
  across `atomicWriteFile`, model override saves (`src/models/overrides/index.ts`), and quota
  history marker publishing (`src/quotas/migrate/history.ts`). `atomicWriteFile` ignores temp-file
  cleanup errors so the original error is preserved, and `agent_end` now catches rejections from its
  background `quotas.refresh` calls so a cache write error never escapes as an unhandled rejection.

## [0.8.12] - 2026-12-23

### Changed

- **On oh-my-pi, Claude now defers provider registration and native `/usage` to oh-my-pi's
  built-in `anthropic` provider (`ompBuiltin: "provider"`).** oh-my-pi only attaches its
  `tier:fable` block scoping, automatic block healing, and reset-credit handling to its built-in
  `anthropic` id, so an HTTP 429 on Fable under custom `claude` wrote a provider-wide block across
  all Claude models. `pi-auth-plus` keeps `/auth`, `/quotas`, and the quota line reading `omp`'s
  `anthropic` OAuth login first (with `claude` fallback), while Pi, Pi-Bolt, and Pig keep the
  `claude` provider unchanged.

## [0.8.11] - 2026-12-23

### Fixed

- **Exhausted Claude Fable quota caused oh-my-pi to trigger reserve fallback on Opus, Sonnet, and
  Haiku.** oh-my-pi only evaluates `scope.tier` and `scope.shared` for its built-in `anthropic`
  provider; for `claude`, it filters limits by `scope.modelId` alone. `ompUsageReport` now
  projects `QuotaSource.ompWindowScopes`, and `claude` expands `scoped:<tier>` windows (and the
  `7d_oi` header alias when `scoped:fable` is absent) to matching `claude-<tier>*` model IDs while
  marking `5h`, `7d`, and `scoped:oauth apps` as `shared: true` and dropping duplicate `7d_oi` when
  `scoped:fable` is present. `USAGE_CACHE_VERSION` is bumped to `2` so oh-my-pi drops older
  unscoped cached reports.

## [0.8.10] - 2026-12-20

### Fixed

- **Antigravity rejected `gemini-helium` (and other unversioned `gemini-*` models) with
  `Function call is missing a thought_signature`.** `signsFunctionCalls` only matched numeric
  major versions (`gemini-3+`), so unversioned Gemini model IDs sent foreign tool calls without
  `skip_thought_signature_validator`. Unversioned `gemini-*` models now get the bypass on the
  first unsigned call of each step, matching Gemini 3+; `gemini-1.x`/`2.x`, `claude-*`, and
  `gpt-oss-*` stay bare.

## [0.8.9] - 2026-12-14

### Fixed

- **`claude` turns on oh-my-pi crashed with `undefined is not an object (evaluating 'message.role')`.**
  `legacyProviderConfig` registered `claude` under the custom API id
  `pi-auth-plus-anthropic-messages` with a `streamSimple` wrapper that delegated back into omp's
  `anthropicMessagesApi()`, which dispatched on `model.api` and re-entered our wrapper recursively.
  `claude` now declares `ompBuiltinApi: true` so omp uses its built-in `anthropic-messages`
  streamer directly (with full KDL `compat` and native OAuth shaping) while keeping our catalog,
  OAuth login/refresh, quota and token counting.

## [0.8.8] - 2026-12-14

### Fixed

- **oh-my-pi OAuth preflight refresh threw `undefined is not an object (evaluating 'signal.throwIfAborted')`.**
  `legacyOAuth.refreshToken` forwarded `signal` without a default, and omp's preflight refresher
  calls `refreshToken(credentials)` with no second argument, which caused omp to block local
  `antigravity` and `claude` credentials under `oauth-refresh-failure`. `refreshToken` now
  defaults an omitted `signal` to a fresh `AbortController().signal`.

## [0.8.7] - 2026-12-13

### Fixed

- **oh-my-pi deferred `pi-auth-plus` past startup, hiding `antigravity` and `claude` at boot.**
  `ompRuntime` called `pi.runtime.registerProvider` directly, bypassing `pi.registerProvider`,
  so omp never marked the extension as registering providers and cached it as deferrable in
  `agent.db`. Registrations and usage providers now go through `pi.registerProvider` when
  available.
- **Failed or unauthenticated dynamic refreshes on oh-my-pi no longer overwrite the cached
  Antigravity catalog with bundled models.** When `fetchDynamicModels` runs without an OAuth
  token, it now throws so omp keeps its prior live catalog or static overlays and retries instead
  of persisting the fallback list as authoritative.

### Changed

- **Antigravity updated to agy 1.5.28.** Bumped the wire identity to `antigravity/cli/1.5.28`
  with the observed `cl=1040625269`, refreshed the bundled catalog snapshot to the current
  families (`gemini-4-neon`, `gemini-4-carbon`, `gemini-4-hydrogen`, `claude-opus-5-5`,
  `claude-sonnet-5-5`), skipped `disabled: true` rows in catalog parsing, and added recovery
  guidance for `NON_RETRYABLE_QUOTA_EXCEEDED`.
- **Claude updated to Claude Code 2.1.341.** Bumped the pinned CLI floor from `2.1.306` to
  `2.1.341` and expanded OAuth authorize scopes to match the live 2.1.341 set (`user:plugins`,
  `user:privacy_consents:write`, `org:desktop_config`).

## [0.8.6] - 2026-12-02

### Fixed

- **Antigravity on oh-my-pi fell back to another model** with `400 INVALID_ARGUMENT: Requests
  ending with a model turn are not supported`. omp sends background-job results, reminders and
  auto-continue prompts as `developer` messages, and the Antigravity stream dropped them, so a
  turn that followed a finished answer ended on the model's reply. They now go out as user
  turns, like omp's own Google providers send them. omp's directory-rule and date reminders
  reach the model for the same reason. Update the extension; nothing else to do.

## [0.8.5] - 2026-11-27

### Changed

- **Antigravity quotas show the current pools.** Google replaced the Argon pool with two
  pools that each have a 5-hour and a weekly window: Gemini models and Claude/GPT models.
  The quota line now reads `ag: gem 5h/3% 7d/12% cla 5h/0% 7d/40%` through the new
  `{antigravity:groups}` template field; the Argon field showed `?`. A saved copy of the old
  default template upgrades by itself; a hand-written template names
  `window-5h-gemini`, `window-7d-claude` and so on.

### Added

- **`quotas.antigravityGroups`** (`both`, `gemini`, `claude`) picks which Antigravity pools the
  quota line shows. Set it in `/auth` › Settings.

## [0.8.4] - 2026-11-26

### Fixed

- **oh-my-pi 19.2 refused to load the extension** ("imports @earendil-works/pi-tui, which omp
  no longer provides"). omp now loads its own entry, `src/omp.ts`, built on omp's TUI helpers;
  Pi, Pi-Bolt and Pig keep pi-tui. omp 19.1 and older can no longer load pi-auth-plus: run
  `omp update`. On omp the `below-editor-last` quota line shows as a widget below the editor.

## [0.8.3] - 2026-11-24

### Fixed

- **Antigravity rejected a turn with "Function call is missing a thought_signature" after
  another model made a tool call in it.** A fallback model's call (or any call Google did not
  sign) reached Gemini 3+ without a signature, and the 400 sent the turn to the next fallback.
  The first unsigned call of each step now carries Google's documented
  `skip_thought_signature_validator`, on every host; later parallel calls stay bare, real
  signatures are unchanged.

## [0.8.2] - 2026-11-24

### Fixed

- **Antigravity on oh-my-pi failed with `429 RESOURCE_EXHAUSTED` and fell back to another
  model.** Google's backend now rejects omp's system prompt (its identity line and edit-tool
  rules) with a 429 that looks like quota exhaustion. The host prompt now travels verbatim at
  the head of the first user turn, which the backend does not scan; the system instruction
  holds agy's identity line. Pi and Pi-Bolt use the same path.
- **Tools with a nullable parameter broke Antigravity requests (`400 INVALID_ARGUMENT`, "Proto
  field is not repeating").** JSON Schema type lists such as `["integer", "null"]` now become
  one type plus `nullable`, or an `anyOf` of the remaining types.

### Changed

- **agy's Orchestrator models stay agy-only.** They are a client-side plan-and-execute mode
  and the server rejects their ids; choose the planner or executor model directly.

## [0.8.1] - 2026-11-24

### Fixed

- **Antigravity and Claude on oh-my-pi lost their tools and system prompt.** omp hands a
  provider its prompt and tools beside the messages; our own streams read them from Pi's
  system message, so every request went out without either and models answered that they had
  no tool access. The prompt and tools now reach the request. Restart running omp sessions after
  `omp plugin upgrade @furbyhaxx/pi-auth-plus`.

## [0.8.0] - 2026-11-24

### Changed

- **On oh-my-pi, omp's own Synthetic and OpenCode providers take over.** omp ships both with
  its own login, catalogue and web search, so pi-auth-plus no longer registers `synthetic`,
  `synthetic_web_search` or the OpenCode patch there. Synthetic models now run over omp's
  route; our Synthetic quota and `hf:` token counts still apply. Nothing changes on Pi,
  Pi-Bolt or Pig.

### Added

- **omp's status line and `/usage` show our quotas.** Claude, Antigravity, OpenRouter and
  DeepSeek readings are served to omp from the shared quota cache, so omp needs no extra
  polling for them.
- **Quotas read omp's own logins.** The Claude quota falls back to omp's `/login anthropic`
  subscription and the xAI quota reads `/login xai-oauth`; no second login is needed.

### Fixed

- **`/auth` showed every provider as signed out on oh-my-pi.** omp keeps logins in its
  database instead of `auth.json`; `/auth` now reads them from omp.

## [0.7.1] - 2026-11-24

### Fixed

- **Synthetic quota and the first request work on oh-my-pi.** omp sent the registered key
  reference `SYNTHETIC_API_KEY` as the key itself, ahead of your `/login synthetic` key, so
  the quota showed HTTP 401 and every turn started with a 401 retry. On omp the reference is
  now left out and omp's own credential lookup serves the key. Update the plugin and restart
  open omp sessions; the 401 backoff clears within a minute.
- **oh-my-pi lists the full Antigravity catalogue with `xhigh`.** omp never runs Pi's
  catalog refresh, so it showed only the five bundled first-run models. The refresh now
  runs through omp's own model discovery (cached 24 h; `omp models refresh` forces it),
  and each model's thinking levels, including Hydrogen's and Neon's `xhigh`, reach omp's
  `--thinking` and model picker.
- **Antigravity turns on oh-my-pi no longer fail once before succeeding.** omp hands the
  OAuth token to the stream as an API key and drops the level map from cached models; both
  now reach the provider the way Pi passes them.

## [0.7.0] - 2026-11-23

### Added

- **oh-my-pi (`omp`) support.** Providers, `/login`, `/auth`, quotas and token counts work
  on omp with the same model ids: its `~/.omp/agent` tree and `.omp` project settings are
  followed, native providers are registered through its runtime under namespaced API ids,
  and its theme is adapted for the quota line. Model groups, custom session-entry rendering
  and visibility rules for providers another extension registered need a fuller Pi host
  and say so. Install with `omp plugin install git:github.com/furbyhaxx/pi-auth-plus@dev`.

### Changed

- **Antigravity is pinned to `agy` 1.5.15.** Four-level families such as Gemini 4 Hydrogen
  and Neon now appear as Pi models with an `xhigh` level; the wire `thinkingConfig` maps
  XHIGH to HIGH while the envelope model keeps the xhigh level id. The change-list number
  in the user agent is unchanged because 1.5.15 does not expose a new one. The provider
  also sends agy's own identity line and a neutral docs note instead of Pi's harness
  wording, because the backend answered that prefix with a misleading HTTP 429 while the
  account still had quota.
- **Host helper imports no longer break on newer Pi releases.** `hasApi`, `Type`,
  `createProvider`, `lazyStream`, `isModelType` and `InMemoryCredentialStore` came from
  pi-ai exports that newer hosts changed or removed; local equivalents keep Pi, Pi-Bolt,
  Pig and omp on one code path.

## [0.6.2] - 2026-11-09

### Fixed

- **New Claude models show up right after updating.** The model store that Pi and pig share
  still held the old bundled Claude list, stamped with a recent check time, so the account
  listing was skipped for up to four hours and Fable 5.2 stayed hidden. Stored listings now
  carry a format version; an older stored list refreshes on the next online `/model`. An
  undated alias of an unpriced model is also kept unpriced, so it stays hidden from API keys.

## [0.6.1] - 2026-11-09

### Fixed

- **Undated Claude aliases survive the account catalog.** After the first live refresh,
  `claude-opus-4-5` and `claude-haiku-4-5` disappeared because the listing reports only dated
  ids, which broke saved selections and `--model` values. Bundled undated aliases of a listed
  active model are kept; deprecated listings (such as Sonnet 4.5) are still dropped.

## [0.6.0] - 2026-11-09

### Added

- **Claude's account model catalog refreshes automatically.** Active models newly available
  to your account appear without waiting for a Pi catalog update. Open `/model` online to
  refresh; offline and `--list-models` use Pi's saved catalog or the bundled first-run list.
  Prices come from models.dev, with Pi's same-model prices as fallback; unpriced models are
  available only for OAuth subscriptions, never billed using a different model's price.

- **Claude reset grants:** quota polls now show cedar_ember reset counts. Use
  `/quotas reset claude` to inspect grant scopes and approve one irreversible claim;
  queued grants follow the server-selected order. Reset outcomes add `refused` and
  an optional provider reason for bus consumers.

## [0.5.6] - 2026-11-08

### Fixed

- **Long sessions no longer fail pig's turn boundaries three times over.** Under pig, every
  `turn_end` and `agent_before_settle` handler receives its own IPC frame, and each frame
  carries the whole rebuilt context several times. In a long uncompacted session that frame
  exceeds pig's 128 MiB limit, and pi-auth-plus reported the `IPC frame limit` error once per
  handler, three times per turn. Group failover and Antigravity signature recovery now share
  one handler per boundary event, and token counting no longer listens to `turn_end`: its
  `message_end` refresh already covers every message. pi-auth-plus now sends one frame per
  boundary event instead of three. The limit itself is pig's: compact very long sessions, or
  all extensions that handle `turn_end` keep failing there. The `tokens:context` bus reason
  `turn_end` is no longer emitted.

- **Synthetic's model list refreshes under Pig.** Pig implements no provider refresh seam, so
  `refreshModels` never ran there and the provider kept rendering the bundled snapshot from
  install time: models added upstream after the snapshot (such as
  `hf:moonshotai/Kimi-K3.1-Pro`) never appeared in `/model`, `--list-models` or `--model`, while
  retired ones lingered. Under pig the catalog is now fetched once per 4 h through
  `prepareProviders` — bounded at 2 s, skipped when offline, leased across sessions and backed
  off for 10 min after a failure — and persisted in `cache/auth-plus/synthetic/catalog.json`,
  so a start that cannot reach the network still lists the last catalog it verified. Pi keeps
  using its own `models-store.json` lifecycle. A machine that never refreshed still falls back
  to the bundled snapshot.
- **Reasoning no longer mixes into the answer.** Synthetic streams DeepSeek V4 as alternating
  thinking and text blocks, so one answer arrived as several of each and rendered as reasoning
  interleaved with prose, sometimes split across paragraphs. Every thinking block is now folded
  into one and every text block into one, anchored where that kind first appears, with tool
  calls untouched. Signed or redacted reasoning is opaque replay data and is never merged. This
  applies to `hf:deepseek-ai/DeepSeek-V4.1-Flash` and `-1017`, and to any future Synthetic model
  that multiplexes the two channels.

## [0.5.5] - 2026-11-04

### Fixed

- **Claude cache retention applies under Pig.** Pig reports physical request hooks as installed
  but its requests bypass them, so `claude.cacheRetention` had no effect there. The setting now
  also applies from the session-level request hook. No action needed.

## [0.5.4] - 2026-11-04

### Added

- **Claude cache retention.** `claude.cacheRetention` set to `"long"` gives every Anthropic
  Messages cache breakpoint the 1-hour lifetime for the providers in
  `claude.cacheRetentionProviders` (`claude` and `anthropic` by default), so a pause longer
  than five minutes no longer re-bills the whole conversation. `"short"` forces the 5-minute
  tier; the default leaves Pi's request unchanged. 1-hour cache writes cost more than
  5-minute ones; set it in `/auth settings` or `auth-plus.json`.

## [0.5.3] - 2026-11-02

### Changed

- **Signed-out providers leave the quota surfaces.** A provider without a credential has no
  quota, so the line, the Quotas tab and `/quotas` output omit it instead of printing `login`.
  `/auth providers` still lists it with its `/login` hint, and `/quotas <provider>` still shows
  it. Set `quotas.hideSignedOut` to `false` for the previous behaviour. No action needed.

## [0.5.2] - 2026-11-02

### Added

- **Pig host support.** The extension resolves pig's agent directory and project config
  directory from the host report, so credentials, user settings, the quota cache and project
  settings land where the running host reads them. Pi's behaviour is unchanged. Nothing to do
  beyond running the package under `pig`.
- **Searchable model and member pickers.** Search IDs or names, page large catalogs and
  inspect full identities. Settings collections now have typed editors and dedicated
  Models/Groups navigation.
- **Dashboard controls and help.** Configure density, body-row cap, optional model metadata
  and context warning/error thresholds. Full feedback and bindings remain recoverable on
  short or narrow terminals.

### Fixed

- **Claude subscription turns under pig.** A host that serializes the request body itself
  (pig hands over an encoded `Uint8Array`) no longer skips body shaping; the Claude Code
  identity and billing blocks and `metadata.user_id` reach the wire, so Anthropic answers
  instead of refusing with `429 rate_limit_error`. No action needed.
- **Session ownership on hosts that snapshot events.** Handlers no longer depend on Pi's
  event and context object identity, so settings load, quotas start, the quota line mounts
  and the token service answers when a host passes a fresh object per handler. The
  `pi-quotas is loaded` notice appears only when pi-quotas is actually loaded; a session
  whose quota service did not start says so instead.
- **Token bus payloads.** Redaction copies a value a payload reuses instead of collapsing it
  into `[circular]`, and an absent optional field decodes when a host serializes it as
  `null`. Token context broadcasts and `queryTokens` replies now reach consumers.
- **Alias and group runtime consistency.** Rejected aliases cannot redirect requests;
  accepted aliases retain source eligibility and physical token counting. Group visibility,
  physical-member eligibility, quota health and routed request effects share runtime policy.
- **Scoped settings transactions.** Cross-process locking prevents lost unrelated updates;
  saves report higher-layer shadowing and post-commit warnings truthfully. Catalog and group
  refresh failures remain independent and retryable. Quota placement now asks for scope.
- **Editor draft protection.** Tab switches retain nested drafts. Closing or backing out
  asks before discarding; pending saves block navigation and committed warnings stay visible.
- **Session and offline ownership.** Old asynchronous work is fenced from replacement
  sessions; offline startup suppresses automatic network activity while retaining cached
  tokenizers. Stale token reports and empty-usage labels no longer imply false evidence.
- **Preview performance and live tool settings.** Rule previews cache compiled state rather
  than recompiling per model. Synthetic search enable/disable updates active membership
  immediately and the tool renders progress, success, failure and cancellation explicitly.
  Narrow output retains truncation warnings; expanded results preserve the full file path and
  HTTP endpoint diagnostics.
- **Native context counts.** Supported unanchored Claude contexts count the complete shaped
  request instead of losing framing through segment subtraction. Usage anchors remain
  authoritative; additive contributions are labelled estimates, and native totals show
  `count API` rather than claiming provider-reported usage. Native memoization follows the
  effective request and authentication mode, reasoning changes invalidate old reports, and
  missing authentication exposes login guidance without blocking estimates.
- **Shutdown cleanup.** A completed cache drain clears its losing shutdown deadline without
  weakening the bounded drain or session ownership checks.

### Changed

- **Configuration reference.** Storage, scope effects, threshold relationships, typed
  editor behavior and tokenizer/device-ID locations now match the implementation.

## [0.5.1] - 2026-10-28

### Fixed

- **RPC catalog coordination after Pi-Bolt rebuilds.** Accept regenerated bundle hashes
  for the verified startup call, so coordination remains active after recompilation.

## [0.5.0] - 2026-10-28

### Added

- **Workbench statusline segment.** With pi-workbench loaded, the quota template is
  registered as `pi-auth-plus:quotas` and rendered inside Workbench's configurable
  statusline, with the same template, coloring and coloring thresholds. Every
  `quotas.linePlacement` stays dormant while that segment owns the row, so the line never
  appears twice. Configure it in `/workbench statusline`.
- **`{in-use}` template gate.** `{in-use}`, `{in-use:short}` and `{provider:in-use}` render
  and hide output by what the session uses: the current model's provider, running
  subagents, and providers under quota pressure.

- **Model management.** `/auth models` edits ordered visibility rules, previews hidden
  models and manages provider-local aliases. Per-model metadata overrides are saved to Pi's
  `models.json` with comments and unrelated settings preserved. `/auth groups` configures
  prioritized virtual models with failover and quota-aware balancing.
- **OpenAI response verbosity.** `/auth settings` can set low, medium or high verbosity for
  OpenAI Responses and Codex, with configurable provider scope. The default leaves requests
  unchanged.

### Fixed

- **RPC catalog startup.** On verified Pi builds, startup rules and groups no longer cancel
  the initial background catalog refresh. Unsupported builds warn and keep Pi's normal behavior.
- **Missing Gemini thought signatures.** Eligible missing-signature errors trigger one
  request-local repair and continuation without re-executing tools; genuine signatures
  are preserved.
- **Removed tool names in a Claude transcript.** A session that still carries tool calls to a
  tool Pi no longer registers (for example the old `Agent` subagent tool) failed every request
  with `tools "…" and "…" share a wire name`. Earlier transcript names now only fill free wire
  slots, so the live tool wins and the session continues; a collision between two live tools is
  still refused.

## [0.4.1] - 2026-10-28

### Fixed

- **Compact menus.** Dashboard tabs use only the rows their content needs, while scrolling on short terminals.

## [0.4.0] - 2026-10-28

### Added

- **Context token counts.** Each session's context is counted for the selected model:
  the last reply's provider usage plus everything after it, with the source of every
  number shown. Claude uses its `count_tokens` endpoint; Synthetic `hf:` models and
  Antigravity gpt-oss use the model's tokenizer when available. Other routes and
  unavailable counters use character estimates. Before the first reply, the request's
  contributions are counted separately.
- **Tokens tab and `/tokens`** (alias `/token`): total, context percentage, Pi's own count
  and the difference, anchor and tail, and a full-request breakdown by contribution.
- **Footer context percentage.** With `quotas.linePlacement = "below-editor-last"`, the
  fallback footer shows the counted percentage; a leading `~` marks a character estimate.
- **Token bus.** `pi-auth-plus:v1:tokens:{ready,context,query}` and the `queryTokens`,
  `onTokenContext` and `onTokensReady` helpers in `@furbyhaxx/pi-auth-plus/bus`.

### Fixed

- **Synthetic context size no longer doubles.** Synthetic repeats the uncached input as a
  cache write, so Pi's footer, context percentage and auto-compaction counted every new
  prompt twice (+100 % on the first turn). A `message_end` correction drops the duplicate;
  cost is unchanged.
- **Synthetic context size is real.** Synthetic reports input tokens in a scaled unit (0.42x
  the real count for DeepSeek models, 2.4x for gpt-oss), while its context limit applies to
  the real count, so Pi's footer and auto-compaction were far off. For `hf:` models the stored
  prompt usage is now recounted with the model's own tokenizer; output and cost are unchanged.
  The tokenizer is downloaded from Hugging Face on first use (pinned revision, hash-checked)
  into `~/.cache/pi-auth-plus/tokenizers/` and used offline after that; without it the
  provider's count stays.
- Antigravity usage never reports a negative input when the cached count exceeds the prompt.

## [0.3.2] - 2026-10-27

### Fixed

- **Named windows tolerate older cache writers.** When several windows share a period,
  a window whose id equals the name wins, so sessions still running v0.3.0 can no longer
  turn the claude 7d value into `?` through the shared cache.

## [0.3.1] - 2026-10-27

### Fixed

- **pi-quotas template carry-over uses Pi ids.** Provider names in a carried-over
  `lineTemplate` become Pi ids, so `{grok:id}` shows `xai` instead of `grok`.
- **Claude 7d line value.** The `7d_oi` ("7d overage included") rate-limit header now
  carries the scope `overage included`, so `{claude:window-7d-used-percent}` no longer
  turns into `?` once Anthropic sends that header; the variant is
  `window-7d-overage-included-used-percent`.

## [0.3.0] - 2026-10-27

### Added

- **Quota engine (preview).** Quotas for `claude`, `antigravity`, `synthetic`, `codex`
  (ChatGPT), `xai`, `openrouter` and `deepseek` refresh in the background into a cache shared
  by all Pi sessions on the host, with per-provider backoff on 403/429 and a drainage history.
  Windows a provider reports without numbers show as unknown, never as 0%. The engine stays off
  while pi-quotas is loaded; `/quota` takes over when pi-quotas is removed, in a later release.
- **Quota line.** The pi-quotas status line, with the same template grammar, keyed by Pi ids
  (`{codex:pct}`; `{openai:pct}`, `{cl:pct}` and other aliases still resolve). Placements
  `above-editor`, `below-editor-first`, `below-editor-last` (pi-workbench's footer when it runs,
  else a footer of its own) and `off`; short ids below `quotas.compactWidthCols`. Settings:
  `quotas.linePlacement`, `percentDisplay`, `compactWidthCols`, `alwaysShortIds`,
  `creditHealthyUsd`, `creditCriticalUsd`, `lineTemplate` in `auth-plus.json`.
- **`/auth quotas` and `/quotas [provider]`.** Live quota detail per provider: bars, reset
  countdowns, drainage, sign-in hints; `r`/`R` refresh, `a` solo, `p` moves the line.
- **`/auth settings`.** Edit every pi-auth-plus setting with staged changes, save to user,
  project or this session (`ctrl+s`), a live line-template preview, and JSON editing for
  list and rule settings.
- **Quota updates from responses.** A claude or ChatGPT turn updates that provider's windows
  from its response headers, without an extra request.
- **Quotas bus.** Extensions can query and refresh quotas and watch snapshots and
  auth/rate-limit events on `pi-auth-plus:v1:quotas:*`; provider names accept aliases.
- **Quota resets.** A codex (ChatGPT) reset credit can be spent with `x` in the Quotas tab or
  `/quotas reset [provider]`, always behind a dialog whose first choice keeps the credit. The
  consume request is sent once and never retried. Other extensions can list credits on the bus
  (`resets`) and request one (`reset`); the user still confirms in the session, and without a
  UI nothing is spent.
- **`--quotas-json [provider]` and `--quotas-list [provider]`.** Print the quota report as JSON
  or a table and exit before Pi starts. Credentials resolve through Pi, so OAuth refresh works
  as in a session; only user-scope settings apply. Exit 0 all ok, 1 a provider not ok,
  2 usage error. There is no CLI reset.
- Quota aliases from pi-quotas: `cl` and `cc` for claude, `ag` for antigravity.
- **ChatGPT quota as `codex`, with `/quota codex login [--device|--browser]`.** Pi's `openai`
  login ("Sign in with ChatGPT") is rejected by ChatGPT's usage endpoints, so the `codex`
  quota reads Pi's `openai-codex` login, else pi-quotas' `quotas-codex-auth.json`. The
  command writes that file without adding models to the picker; refreshes run under a file
  lock. `openai`, `openai-codex`, `chatgpt`, `cx`, `cox` and `oai` are aliases. The Providers
  tab and the Quotas tab show the codex login commands instead of `/login codex`.
- **pi-quotas carry-over.** On the first start without pi-quotas, its settings fill unset
  `quotas.*` keys and its drainage history merges into the host cache, once per source;
  nothing already set is overwritten, and a malformed source is retried on the next start.
- **`@furbyhaxx/pi-auth-plus/bus`.** A typed client for the quotas bus: `queryQuotas`,
  `refreshQuotas`, `listQuotaResets`, `requestQuotaReset` and `subscribeQuota*`, with
  validated replies and request timeouts.
- Quota reports and `--quotas-list` show available on-demand reset credits.
- **Antigravity login carry-over.** On the first session start, a pi-antigravity-auth login
  stored under Pi's `google` slot is copied into an empty `antigravity` slot, under the same
  file lock Pi's `/login` takes. The `google` slot is left untouched. On failure a warning
  points to `/login antigravity`.

### Changed

- `just rpc-verify` runs against a throwaway agent dir.
- **pi-quotas cutover.** `/quota [provider]` now shares `/quotas` routing, completions and
  reset commands. pi-quotas is reported as a conflict with a removal hint; remove it to enable
  the quota engine. Keeping both packages loaded lets Pi rename duplicate `/quota` commands
  to `/quota:1` and `/quota:2`.

### Fixed

- Two sessions writing the quota cache in the same millisecond no longer lose one write.
- **Antigravity turns never hang.** A turn fails with `RESPONSE_TIMEOUT` when no response
  headers arrive, and with `STREAM_STALLED` when the stream sends nothing, each after 180 s or
  Pi's `timeoutMs`.
- **Antigravity request hooks.** `before_provider_request` and `after_provider_response`
  extensions now see Antigravity turns, and a payload they return is what gets sent.

## [0.2.0] - 2026-10-27

### Added

- **OpenCode Zen.** Pi's builtin `opencode` and `opencode-go` get the opencode 2.1.2 CLI
  identity, so anonymous free models (`opencode/big-pickle` and others) answer without a key.
  The anonymous key is used only when no `OPENCODE_API_KEY`, stored login or models.json key
  exists, and it is registered at startup, so `--model opencode/...` and session restore work.
- **Synthetic.** The `synthetic` provider logs in through `/login synthetic` or
  `SYNTHETIC_API_KEY`. Its catalog has real prices and limits, refreshes in the background,
  and is never fetched at startup.
- **Synthetic web search.** The opt-in `synthetic_web_search` tool, enabled by
  `"synthetic": { "webSearch": true }` in `auth-plus.json` or `--synthetic-web-search` for one
  run. It returns each result's relevant passages and saves the full page text to a file, and
  it keeps results without a publication date, which pi-synthetic-auth dropped.
- **Claude Pro/Max.** The `claude` provider logs in through `/login claude` (Claude Pro/Max
  OAuth with a pasted code, or an API key typed in, created from the console, or taken from
  `ANTHROPIC_API_KEY`). Subscription turns look like the interactive Claude Code CLI on the
  wire: its identity and billing blocks, beta set, session header, request metadata and bare
  tool names (`Bash`, `WebSearch`, restored in streamed and JSON responses), at zero cost.
  API-key turns use Pi's Anthropic path unchanged. Logins stored by pi-claude-auth carry over.
  Compared with pi-claude-auth, the `mcp_` tool prefix and the `cch` billing field are gone,
  since the real CLI sends neither.
- **Claude version.** The reported Claude Code version is the newest of the pinned 2.1.306 and
  the installed `claude`, overridable by `ANTHROPIC_CLAUDE_CODE_VERSION`. The `claude --version`
  probe now runs on the first request instead of at startup.
- **Claude replace patterns.** `"claude": { "replacePatterns": [{ "match": "...",
  "replacement": "..." }] }` in `auth-plus.json` rewrites system-prompt text; without
  `replacement` the paragraph is dropped.
- **Antigravity.** The `antigravity` provider logs in through
  `/login antigravity` with Google OAuth and the agy 1.4.8 CLI identity. It offers one model per
  family (`gemini-4-argon`, `gemini-3.8-flash`, `claude-opus-5-5`, `claude-sonnet-5-5`,
  `gpt-oss-120b`); Pi's thinking level picks the wire level, so `/model` lists five entries
  instead of one per level. The catalog refreshes from the account's entitlements, with a
  bundled snapshot for the first run. Turns cost zero. Compared with pi-antigravity-auth: provider
  id `antigravity` instead of `google`, one account (no pool), no Claustrum vault, no
  `@cortexkit/*` packages, plain `fetch` instead of the raw TLS client, and the project id is
  looked up per session instead of being packed into the stored refresh token.
- **Settings file.** `<agentDir>/auth-plus.json` and, in trusted projects, `.pi/auth-plus.json`;
  invalid values warn and fall back to the inherited value.
- **Providers tab.** Shows environment, models.json and anonymous credentials beside stored
  logins.

### Known limits

- pi-claude-auth's replace patterns in Pi's `settings.json` are not read yet; move them to
  `claude.replacePatterns` in `auth-plus.json`.
- pi-synthetic-auth's `websearch.synthetic` setting and `SYNTHETIC_WEB_SEARCH` variable are
  not read yet; set `synthetic.webSearch` in `auth-plus.json` instead.
- pi-antigravity-auth logins under Pi's `google` slot are not carried over yet, because Pi
  gives extensions no credential-store write; run `/login antigravity` once.
- Anonymous OpenCode Zen works from Pi-Bolt only. Zen refuses stock Pi's Node HTTP client with
  `429 FreeUsageLimitError` regardless of headers. Keyed Zen requests are untested.

## [0.1.0] - 2026-10-27

### Added

- **Package scaffold.** Bun, TypeScript and Biome tooling with an isolated test setup; the
  extension loads but registers no providers yet.
- **`/auth` dashboard.** Providers, Quotas, Tokens and Settings tabs in one panel; `/quota`,
  `/quotas` and `/tokens` open their tab. Without a TUI the dashboard prints as text. Tabs are
  empty until provider families land.
- **Absorbed-package warning.** Loading pi-claude-auth, pi-opencode-auth, pi-synthetic-auth,
  pi-antigravity-auth or pi-quotas next to pi-auth-plus warns once and names the command that
  removes each.

[Unreleased]: https://github.com/furbyhaxx/pi-auth-plus/compare/v0.3.2...dev
[0.3.2]: https://github.com/furbyhaxx/pi-auth-plus/releases/tag/v0.3.2
[0.3.1]: https://github.com/furbyhaxx/pi-auth-plus/releases/tag/v0.3.1
[0.3.0]: https://github.com/furbyhaxx/pi-auth-plus/releases/tag/v0.3.0
[0.2.0]: https://github.com/furbyhaxx/pi-auth-plus/releases/tag/v0.2.0
[0.1.0]: https://github.com/furbyhaxx/pi-auth-plus/releases/tag/v0.1.0
