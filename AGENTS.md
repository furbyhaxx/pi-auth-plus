# AGENTS.md — pi-auth-plus

Pi package (`@furbyhaxx/pi-auth-plus`): subscription and API-key providers that behave like Pi
builtins (`claude`, `antigravity`, `synthetic`, a patched `opencode`), quota and credit
monitoring, and accurate token counting, with one `/auth` dashboard; login stays in Pi's
`/login`. It supersedes
`pi-claude-auth`, `pi-opencode-auth`, `pi-synthetic-auth`, `pi-antigravity-auth` and
`pi-quotas`. These instructions apply to the whole repository.

## Project goals

In priority order:

1. **Builtin parity.** Every provider we add or patch works like one of Pi's own: `--model`,
   `--list-models`, `/model`, `/login`, `/logout`, scoped models, cycling, session restore, RPC
   and print mode. A regression here outranks everything else.
2. **Honest numbers and failures.** Quotas, credits and token counts are reported by their
   owner or shown as unknown, never interpolated. Every failure names the provider, endpoint,
   status and a recovery action.
3. **No credential leaks.** Tokens, refresh tokens, cookies and keys appear in no log, output,
   fixture, doc, bus payload or commit.
4. **Performance.** The factory does no network I/O; per-request shaping, per-chunk stream
   mapping and per-frame rendering are measured hot paths. Code is written for Pi-Bolt's AOT
   compiler ([Pi-Bolt AOT](#pi-bolt-aot-and-performance)).
5. **One Pi-native UI.** One `/auth` family and the pi-workbench UI language: shared frame,
   keys from keybindings, the same widths and truncation rules.
6. **Vertical isolation.** A vendor change stays inside its family directory; engines never
   import a family directly.
7. **Testable core.** Transforms, parsers, catalogs, quota and token math are plain functions
   over plain data; Pi and TUI wiring stays thin.

## Tech stack

- Bun `1.4.3` (`.bun-version`, `packageManager`); `bun test` for tests.
- TypeScript `7.0.2`, the strictness flags in `tsconfig.json`, erasable syntax only, explicit
  `.ts` import specifiers.
- Biome `2.5.15`: tabs, 100 columns, no `any`, no non-null assertions.
- Pi APIs (`@earendil-works/pi-coding-agent`, `-pi-ai`, `-pi-agent-core`, `-pi-tui`) and
  `typebox` as `peerDependencies: "*"`, pinned exactly in `devDependencies`. Development types
  target Pi 1.4; terminal acceptance uses Pi-Bolt.
- Runs on Pi-Bolt (Bun) and stock Pi (Node `>=22.19`): `node:*` APIs by default; a `Bun.*` API
  only behind a runtime check with a `node:*` fallback, and only where a measurement shows the
  gain.
- Runtime dependencies: `proper-lockfile` (Pi-compatible file transactions) and
  `@huggingface/tokenizers` (local tokenization). Each new one needs user approval.
- `Justfile` is the command surface.

## Commands and completion criteria

`just check` (typecheck + lint + test) is the required gate. Single steps: `just typecheck`,
`just lint`, `just test`, `just format`.

- `just rpc-verify`: loads the extension in a real Pi RPC session (`PI_BIN`, default
  `pi-bolt`) with a throwaway agent dir, so session-start work never touches your `auth.json`. Required after changing provider, command, flag or event registration, the
  factory, or settings persistence.
- `just omp-verify`: loads the extension in oh-my-pi's RPC mode with an isolated agent dir and
  lists commands; skipped when `omp` is not installed. Required after changing host capability
  code or provider registration.
- `just parity-verify`: runs `--list-models` and `--model <id>` resolution against an isolated
  agent dir with dummy credentials and asserts every provider of ours is listed. Required after
  touching provider registration or catalogs.
- `just aot-verify`: bundles `src/index.ts` with Pi externalized and checks the AOT rules
  (literal imports only, no value import from `pi-coding-agent`, per-module bytecode budget).
  Required after adding modules, embedded assets or dependencies.
- Run the narrow test while iterating and `just check` once before merging; fix every error
  and warning. Docs-only changes need no gate.
- Never claim a check passed unless it ran in this session and you read its output.
- Live verification is authorized and expected for `claude`, `antigravity`, `opencode` (free
  models), `synthetic`, `openai`/`codex`, `xai` and `openrouter` (classifiers only), on the
  user's configured accounts, plus every quota and token-count endpoint those reach. Capture
  request and response with secrets redacted; a mock never proves a provider path. Pick model
  ids from `.project/references/models.md`. Missing credential: report it, never fake it.
- Irreversible or account-changing calls (consuming a reset credit, creating an API key,
  revoking a token) need explicit user approval each time.
- Panel, line or renderer changes need a live Pi-Bolt terminal pass (tmux capture) at the
  [TUI widths](#tui-widths). Captures go to `.project/analyses/<group>/<slug>/captures/`.
- Implement, validate and QA fully before claiming completion or pushing.

## Repository shape

```text
src/
  index.ts              Pi entrypoint: installs pi-tui's kit, then the shared extension.
  omp.ts                oh-my-pi entrypoint (`package.json` `omp`): installs omp's kit, same
                        extension.
  extension.ts          the shared extension: awaits family registration, registers commands,
                        flags, events.
  core/                 shared seams, no vendor knowledge
    paths/              agent dir, XDG state/cache/data, project .pi
    config/             settings catalog, layers, sanitizing parse, staged save, legacy migration
    cache/              host cache: atomic write, leases, backoff, parser-version fences
    http/               fetch with AbortSignal + timeout, ProviderHttpError, Retry-After
    auth/               auth.json slot access, PKCE, callback server, manual code paste
    host/               host capability checks and provider/registry projections
    streams/            local lazy stream wrapper for hosts whose pi-ai omits it
    bus/                versioned pi.events channels, nonce replies, consumer helpers
    redact/             secret redaction for errors, captures and bus payloads
    registry/           family registry: provider ids, aliases, capabilities
    conflicts/          detection of absorbed packages loaded alongside, one warning
  ui/                   frame, menus, settings panel, render kit, /auth command router
  families/<vendor>/    everything one vendor needs, exposed as one FamilyAdapter
    anthropic/          claude provider, anthropic/claude quota and token counting
    google/             antigravity provider, quota and token counting
    openai/             codex quota and token counting
    synthetic/          synthetic provider, catalog, web search, quota, token counting
    opencode/           builtin opencode patch
    xai/ openrouter/ deepseek/   quota (and token counting where available)
  quotas/               quota engine: snapshots, refresh, header ingestion, line, panel, CLI
  tokens/               token engine: source selection, content-hash store, family dedup
tests/                  bun:test suite mirroring src/; fixtures/ hold captured payloads
assets/                 embedded data (catalog snapshots, tokenizer tables), imported with
                        `with { type: "file" }` or `{ type: "text" }`
scripts/                development only, not shipped: verify helpers, upstream probes
docs/                   end-user documentation (layout below)
skills/                 bundled agent skills, only when a real agent workflow exists
.project/               development artifacts (layout below)
README.md, CHANGELOG.md, LICENSE, NOTICE, AGENTS.md
```

- A family module exports one `FamilyAdapter` (`provider?`, `quota?`, `tokens?`, ids,
  aliases). `src/index.ts` lists the adapters as literal imports; engines reach families only
  through `core/registry`.
- Split a module by responsibility; ~400 lines is the point where a module does two jobs.
- Tests live in `tests/`, mirroring `src/`. Fixtures stay byte-for-byte as captured.
- The package ships raw TypeScript: `pi.extensions` → `./src/index.ts`, `omp.extensions` →
  `./src/omp.ts`, `files` ships `src/`, `assets/`, `docs/`. No build step; Pi-Bolt compiles the
  installed package itself.
- Import `@earendil-works/*` only through specifiers Pi's loader aliases (`pi-ai`,
  `pi-ai/compat`, `pi-ai/oauth`, `pi-coding-agent`); anything else mixes Pi versions.
  `@earendil-works/pi-tui` appears only in `core/host/tui/pi.ts`: oh-my-pi ≥ 19.2 refuses to
  load a graph that names it anywhere, `import type` included. Everything else imports the kit
  `core/host/tui/index.ts`.

## Not yet aligned

This file describes the target state.

- `families/index.ts` registers `opencode`, `synthetic`, `claude`, `antigravity`, `openai`,
  `xai`, `openrouter` and `deepseek`. Quotas (M2) own `/quota` and `/quotas`, and
  `core/conflicts` lists `pi-quotas`.
- Pi 1.4 gives extensions no credential-store write. `core/auth/store.ts` is the one exception
  to "`/login` owns writes": a fill-only slot write to `auth.json` under Pi's own proper-lockfile
  lock (stale 30 s, file 0600), used by `google/migration.ts` once per process on the first
  `session_start`. It copies the fork's `google` OAuth slot into an empty `antigravity` slot and
  never changes `google`; a lock-free precheck skips the lock when nothing is pending. Replace it
  with Pi's seam once one exists.
- No legacy migration exists yet: pi-synthetic-auth's `websearch.synthetic` in Pi's
  `settings.json` and its `SYNTHETIC_WEB_SEARCH` variable, and pi-claude-auth's replace
  patterns in Pi's `settings.json`, are not read.
- `core/auth` has slot reads, PKCE and code paste. Codex quota login owns its loopback
  callback server in `families/openai/codex-auth/`, with device-code fallback.
- Absorption follows `.project/plans/roadmap.md`; delete each line here when its part lands.

## Provider integration

`.project/research/pi-provider-seams/report.md` records the Pi startup order and API facts.
Read it before touching registration, and correct it when Pi changes.

- **Register in the factory.** Pi drains provider registrations after the awaited factories
  and before model resolution. Anything registered in `session_start` or later misses
  `--model`, `--list-models`, scoped models and session restore. If registration depends on
  credential state, resolve it in the factory from Pi's auth storage and environment.
- **No network in the factory.** Dynamic catalogs use Pi's own lifecycle: `refreshModels`
  restores `context.stored` (Pi's `models-store.json`) when `allowNetwork` is false, fetches
  only when allowed and stale (`stored.checkedAt`, or `force`), and persists through
  `publish({ persist })` only when the catalog changed. Pi runs the network refresh in the
  background after interactive start and when `/model` opens. No catalog cache of our own; a
  bundled snapshot in `assets/` covers only a first run that never refreshed (print mode never
  does). pig implements no provider refresh seam at all (`provider.refreshModels` is a
  documented exception for every pig runtime), so a family that owns a dynamic catalog primes
  the host cache from `prepareProviders` under pig — bounded, offline-aware, leased and
  backed off — and registers that cached catalog. Updates and `session_start` stay network-free.
- **Login is Pi's.** Every provider logs in and out through Pi's `/login` and `/logout` via the
  provider's `oauth` or API-key config. No login commands or flows of our own. One user-approved
  exception: the `codex` quota (ChatGPT usage rejects Pi's `openai` login) reads Pi's
  `openai-codex` login, else pi-quotas' `quotas-codex-auth.json` via `/quota codex login`
  (`src/families/openai/codex-auth/`, refresh under a file lock).
- **Reuse Pi's wire implementations.** When the protocol matches a Pi `api`
  (`anthropic-messages`, `openai-completions`, …), set `api`, `baseUrl` and headers and let Pi
  stream. A custom `streamSimple` only where no Pi `api` fits (antigravity), and its `api` must
  equal the models' `api` or Pi ignores it. It must forward the `onPayload`/`onResponse`
  callback options, or Pi's request hooks never see its traffic.
- **Re-registration merges.** `registerProvider` merges defined keys over the previous
  registration. To drop `oauth`, `streamSimple` or headers, register the full intended config
  with those keys explicitly replaced; never rely on omission. Provider ids are global: another
  extension registering the same id merges into ours (the conflict check exists for this). A
  provider without explicit auth still gets Pi's generic API-key prompt in `/login`.
- **One mechanism per concern.** Body and header shaping for our providers happens inside the
  provider (fetch wrapper or stream). Patches to a Pi builtin (`opencode`) use
  `before_provider_headers` / `before_provider_request`. Those events and
  `after_provider_response` carry no provider id. Identify the request from the request itself
  (Pi's own provider headers or the base URL); `ctx.model` is the session model and can differ
  for helper calls, so it is a hint, never the filter on its own. `before_provider_request`
  runs after the headers event and its payload carries no headers, so a payload patch requires
  both: the session model is ours and the payload's `model` equals that model's id.
- **Credentials live in Pi's `auth.json`**, under our provider ids, so `/login` and `/logout`
  work. A separate credential file needs a recorded reason in the provider's research report.
- Every request honors the caller's `AbortSignal` with a bounded timeout. A turn never hangs.

### Provider ids

API-key and subscription access get separate ids: `anthropic` → `claude`, `google` →
`antigravity`, `openai` → `codex`, `xai` → `grok`. `synthetic` is one id, since both behave
alike. Aliases come from `core/registry`; never hardcode an id outside its family. Provider
and model ids stay slash-free: installed Pi 1.4.0 splits `provider/model` at the first slash.

### Hosts

- Targets: Pi, Pi-Bolt (Bun), Pig and oh-my-pi (`omp`). A host may omit newer hooks; `core/host` owns every capability check and projection, and nothing outside it branches on the host.
- oh-my-pi accepts only `registerProvider(name, config)` on its runtime and reserves built-in API ids. Native providers reach it through `hostProviderSink` → `legacyProviderConfig`, registered under `pi-auth-plus-<api>`; model ids, `/login` and wire behavior stay the same. Its facade also omits `getSettings`, `registerVirtualModel`, `registerEntryRenderer` and provider ownership: settings read empty, groups warn once and stay inactive, custom entries render as plain entries, and rules for foreign providers are skipped with a warning. Auth falls back to `getApiKeyForProvider`.
- Every omp registration passes through `hostProviderConfig` (`core/host/legacy-provider.ts`): omp ignores `refreshModels` (it becomes `fetchDynamicModels`, cached 24 h in omp's SQLite), reads no `thinkingLevelMap` (it becomes `thinking.efforts`, and for our own streams `thinking.effortMap` carries the level values back), passes OAuth tokens as `options.apiKey` (turned into Pi's bearer header), and ranks a registered `apiKey` above `/login` keys while sending an unset variable's name literally (`$NAME` references are dropped and static models move to the dynamic path). omp's built-ins overlap ours: `.project/research/omp-overlap/report.md`.
- The split with omp is declared by families and applied by `core/host/omp.ts`: `ompBuiltin: "all"` drops a family on omp (OpenCode), `"provider"` keeps only quota and token parts (Synthetic), `ompLogins` lists the omp login ids a quota reads (`anthropic` OAuth for Claude, `xai-oauth` for xAI), `ompUsage` feeds the quota into omp's status line and `/usage` from our cache. omp keeps logins in `agent.db`, so `/auth` reads them through `useCredentialReader` (installed at `session_start`).
- Its bundled pi-ai omits `createProvider`, `lazyStream`, `isModelType` and `InMemoryCredentialStore`; providers are plain objects, `core/streams/lazy.ts`, `models/model-type.ts` and a local empty credential store replace them.
- omp adds `developer` messages (async results, reminders, auto-continue, file mentions) that Pi's transcript has no role for; `transcriptContext` turns them into user messages before a family stream sees them, as omp's own wire converters do.
- Its theme exposes `getColorHex`/`getBgHex`/`fg` and no `colors`/`style`; `quotas/line/theme.ts` adapts it there. Never read `theme.colors` outside that adapter.
- Its TUI is not pi-tui. `core/host/tui/omp.ts` builds the kit from `@oh-my-pi/pi-tui/text/*` and
  its key decoder (omp ≥ 19.2), with our own `LineInput`; views stay `{ render, handleInput }`
  rows objects, `ctx.ui.custom` hands `ui.size()` and a keymap with `matchesId`/`keysFor`
  (adapted by `uiHost`/`keyMap`), and `setFooter` passes no footer data, so the
  `below-editor-last` quota line mounts as a widget there (`ownFooter: false`).
- Detect oh-my-pi from the running binary (`omp`), never `OMPCODE`: the variable is inherited by child shells, so a Pi-Bolt started from an omp shell would be misdetected.
- `PI_CODING_AGENT_DIR` wins on every host; the oh-my-pi default is `~/.omp/agent` and its project config dir is `.omp`.

### Family invariants

- **claude:** match the interactive Claude Code CLI on the wire (`cc_entrypoint=cli`, no
  `cch`): identity and billing system blocks, the CLI's beta order and user agent, session
  header and `metadata.user_id`, the `/api/hello` preflight, and bare PascalCase tool names
  (`DeferredToolPlaceholder` for Pi's placeholder) rewritten in both directions, including
  streamed responses. A name from an earlier transcript that Pi no longer registers may only
  fill a free wire slot; a live tool always wins, and two live tools with one wire name stay
  refused. Deviations and evidence: `.project/analyses/claude-code-cli/tracking.md`. Version
  precedence: env override > installed `claude --version` (if newer) > pinned. Subscription
  models carry zero cost. The transport shapes whatever body the host hands over, including a
  body the host already serialized to bytes: an unshaped OAuth turn loses the identity blocks
  and Anthropic answers `429 rate_limit_error`.
- **antigravity:** agy 1.5.28 identity (`google/transport.ts`, `cl=1040625269`): user agent and the CLI's header
  set over plain `fetch`, every call to `daily-cloudcode-pa`. One Pi model per family; the
  wire level comes from `thinkingLevelMap` (encoded catalog level, `XHIGH` included),
  clamped upward; the wire `thinkingConfig` maps XHIGH to HIGH. Envelope
  `model` is the level id, `labels.model_enum` the catalog model. Project id from
  `loadCodeAssist` once per session and token, never stored. Schema allowlist sanitizer;
  signatures carried for the same model only; Claude keeps signed thinking only in the latest
  same-model turn of an open tool loop. Zero cost. Deltas and evidence:
  `.project/analyses/antigravity-cli/tracking.md`. The backend answers a misleading
  `429 RESOURCE_EXHAUSTED` for harness fingerprints in `systemInstruction` (Pi's identity and
  `<docs>`, omp's identity and edit-tool rules) and does not scan `contents`, so
  `agySystemPrompt()` sends agy's identity line plus a pointer as the instruction and the host
  prompt verbatim as `<operator_instructions>` at the head of the first user turn. Orchestrator
  (`gemini-pro-orchestrator*`) is agy-only by user decision: client-side plan-and-execute,
  the ids answer 404 (`.project/analyses/antigravity-cli/1.5.15/orchestrator/`).
- **antigravity scope:** reviewed with the user (`.project/analyses/pi-antigravity-auth/inventory.md`):
  one account, no account pool, no Claustrum vault, no `@cortexkit/*` package.
  Fork features not in the inventory's keep list are not ported.
- **opencode:** spoof headers only for a verified physical OpenCode request; when the physical
  wrapper is unavailable, require Pi's OpenCode header stamp and a compatible session provider.
  A stored or environment key always wins over the anonymous fallback. Zen's free tier checks the
  `opencode/` user agent, `x-opencode-client: cli`, a `ses_` session-affinity header and an
  `<env>` block with the working directory in the system message. It also gates on the HTTP
  client: Bun's fetch passes, Node's undici (stock Pi) and curl get `429 FreeUsageLimitError` for
  identical bytes, so anonymous free models work from Pi-Bolt only. No workaround exists at the
  header or body level (`.project/analyses/opencode-cli/2.1.2/report.md`).
- **synthetic:** native `anthropic-messages` with no stream of our own; the catalog comes from
  `refreshModels` with Pi's store and a 4 h TTL, and has real prices and limits. Under pig, where
  the seam does not exist, `prepareProviders` primes `cache/auth-plus/synthetic/catalog.json`
  (2 s bound, 10 min backoff, leased) and the registration lists it in place of the snapshot.
  Rows without a usable price or tool support are skipped. Some models (DeepSeek V4) stream an
  answer as alternating thinking and text blocks; `interleaved.ts` folds each channel into one
  block so reasoning never renders inside prose, and it never touches signed or redacted
  reasoning. `synthetic_web_search` registers inactive in the factory;
  session startup and settings changes synchronize active membership from `synthetic.webSearch`
  or `--synthetic-web-search`. Disabled execution is refused. It returns highlights and saves
  full page text to a 0600 temp file, since pages run to 100 KB.

### Upstream client tracking

We impersonate clients that change without notice. Each has
`.project/analyses/<client>/tracking.md` (`claude-code-cli`, `antigravity-cli`,
`opencode-cli`, `synthetic-api`): pinned version, where it is pinned in `src/`, the surface we
imitate (headers, user-agent, body shape, endpoints), last live verification and its evidence.

- Bumping a pinned version means a `<client>/<version>/report.md` with the observed delta,
  refreshed fixtures, a live verification, and the `tracking.md` row, in the same change.

## Quotas

Endpoints, auth, schemas, units and reset semantics per provider are in
`.project/research/provider-quotas/`. Read the relevant report before changing a fetcher.

- One fetcher + one parser per family, normalized to the quota snapshot. UI never reads a
  provider payload.
- Units are explicit; a missing field is `undefined`, never `0`. Keep "no limit", "0% used"
  and "unknown" distinguishable. Every window a provider exposes stays visible.
- Quota state from response headers is ingested from `after_provider_response`, which Pi fires
  for builtins and our providers alike (ours must call `onResponse`). Each family's
  `QuotaSource.headers` claims its own header shape; the event has no provider id and
  `ctx.model` is only a hint. Never poll for what a response already said.
- One host cache (atomic writes, leases, backoff with Retry-After) so concurrent sessions do
  not fetch twice. A corrupt cache file is ignored, never fatal. No timers outlive the session.

## Token counting

- Source precedence: provider-reported usage > native count endpoint > known tokenizer >
  generic tokenizer. Every count carries its source; anything but the first two is labelled an
  estimate.
- Reusable counts have bounded in-memory caches keyed by tokenizer/content or the complete
  shaped native request. Native memo lookup follows authentication and request shaping; keys
  exclude credentials. Missing auth, unknown reasoning settings and unsupported projections
  fall back honestly. Antigravity's Claude models do not reuse the anthropic family's counts:
  the wrapper tokenizes differently (`.project/analyses/tokens/count-endpoints/`).
- Synthetic `hf:` models: the model's own tokenizer outranks provider usage, because Synthetic
  reports a per-model scaled unit while its context limit applies to real tokens
  (`.project/analyses/tokens/synthetic-counts/`); its stored usage is rescaled at `message_end`.
- Counting never blocks a request or a frame: async, batched, cached, rate-limited.
- Pi has no hook to replace its estimators (pi-ai context clamping at 3.5 chars/token,
  compaction at 4). Both trust the latest assistant `usage` and estimate only what follows, so
  set authoritative `usage` in our streams and correct builtin messages in `message_end` (the
  returned same-role replacement persists). Publish counts on the bus for our own surfaces;
  `session_before_compact` changes compaction, not estimation. Patching Pi internals needs
  user approval.

## Pi-Bolt AOT and performance

Pi-Bolt compiles installed packages into its executable (`pi-bolt compile`). Write for that
compiler (`docs/PLUGINS.md` of Pi-Bolt):

- **Factory stays light:** registration from cached data only; sockets, timers and refreshes
  start in `session_start` or on first use.
- **Type-only imports** from `pi-coding-agent`; value imports cost startup on every launch.
  Value imports from `pi-ai` and `typebox` are free.
- **Literal imports only.** Lazy loading uses a table of literal `import()` thunks.
- **Embed files** (`with { type: "file" | "text" }`); never read beside the source.
- **Bytecode budget:** no module or function above 256 KB of bytecode. Large data (tokenizer
  ranks, catalogs) ships as an embedded file and loads lazily, never as a JS literal.
- **Hot paths** (stream mapping, request shaping, renderers): regex literals, module-level
  helpers, one object shape, no `Proxy`/getters, no intrinsic overrides.
- Measure before and after with `PI_TIMING=1` (factory time) and focused benchmarks; record
  baselines in `.project/analyses/performance/`.

## Settings and data

- Layers: defaults < user (`<agentDir>/auth-plus.json`) < project
  (`<cwd>/<configDir>/auth-plus.json`, trusted projects only) < runtime. One settings catalog in
  `core/config/catalog.ts`; features never read config files directly. The entrypoint loads it
  per session in a `session_start` handler registered before the families' handlers, and
  families read it through `FamilyHost.settings()`; the factory sees defaults only.
- `<agentDir>` is `PI_CODING_AGENT_DIR`, else the host default; `<configDir>` follows the host.
  Pi uses `~/.pi/agent` and `.pi`; Pig reports both (`PIG_EXT_HOST_INFO`, `~/.pig/agent`,
  `.pig`) and the report wins; oh-my-pi uses `~/.omp/agent` and `.omp`. Paths resolve in
  `core/paths` only.
- Handlers must not key session state on Pi's event or context object identity: Pi reuses one
  object, pig snapshots a fresh one per handler. The entrypoint keeps a module-level session
  state and falls back to it when an emission's identity is unknown.
- Shared quota snapshots live under `<agentDir>/cache/auth-plus/`; token-count memoization
  is in memory. Tokenizer artifacts use `$XDG_CACHE_HOME/pi-auth-plus/tokenizers/`; migration
  markers and the Claude device ID use `$XDG_STATE_HOME/pi-auth-plus/` (dirs 0700, files 0600).
  No current consumer writes an XDG data directory.
- Legacy migration from the absorbed packages is one-time, fill-only and non-destructive:
  legacy files are never deleted or rewritten.
- Stored formats (`auth.json` slots, cache files, settings, bus payloads) change only with a
  reader for the old form.
- Resolve paths from `ctx.cwd` and the agent-dir helpers, never `process.cwd()`.

## Event bus

Channels are `pi-auth-plus:v1:<area>:<event>` (`quotas`, `tokens`, `auth`), with nonce
replies; the contract is `docs/events.md` and the client helpers ship as
`@furbyhaxx/pi-auth-plus/bus`. A payload change is a versioned contract change: new channel
version or additive fields only. `pi.events` emits synchronously and never awaits listeners,
so request/reply goes through nonce reply channels, never through emit ordering.

## Slash commands and panels

Adopted from pi-workbench; a new surface looks like the existing ones.

- `/auth` is the only command family: status of every provider (signed in, plan,
  expiry, quota), settings, quotas and token counts. It never logs in; it points to
  `/login <id>`. Standalone commands (`/quota`, `/quotas`, `/tokens`) are entry points into
  the same handlers.
- Commands with arguments provide `getArgumentCompletions`. Subcommands accept forgiving
  aliases and singular/plural forms; providers are selectable by id or alias. Unknown input
  reports the usage line and the closest valid names.
- Headless-safe: panels need `ctx.mode === "tui" && ctx.hasUI`. Without a TUI, read-only
  output renders as text; interactive-only actions say so and name the alternative.
- Feedback via `ctx.ui.notify` with the right tone; multi-line results render as a message.
- Panels use `ctx.ui.custom` and the one shared frame in `ui/`: the nine-line frame of
  `.project/designs/auth-dashboard/design.md` (rules in the thinking-level color, tab bar,
  search line, body, description, hints). Keys come from the user's keybindings and hint rows
  show them. Enter confirms, Esc clears the filter, then goes back (asks before discarding
  staged edits), Ctrl+C dismisses, Tab switches sections, typing filters long lists.
- No single-key actions: a printable key only types into the filter or an inline input; every
  action is a modifier chord (`ctrl+s`, `alt+n`, …), nested editors end in a `✓ Apply` row, and
  scope prompts and confirms are lists.
- Editor-replacing panels have a fixed height while open (tallest tab, capped at terminal height
  minus Pi's footer), padded when short and scrolling inside the body; switching tabs, filtering
  or drilling in never changes it. Only a deliberately declared full-height view (live
  transcript, diff, long log) may use all available height. Side-by-side layouts fall back to a
  separate screen when narrow.
- Settings panels stage edits, show each value's source scope and save to an explicit scope;
  saving preserves unknown keys, and a malformed file blocks the save.
- A panel, refresh or login belongs to the session that started it; late results after
  shutdown change nothing. Display state is monotonic.
- Surfaces are configurable: visible fields, density, placement and appearance come from
  settings with sensible defaults, never one hard-coded layout.
- New surfaces or layout changes are the user's call: show captures at the check widths, or a
  served HTML mock for larger designs, before settling a layout.

### TUI widths

- Theme tokens and the host kit's ANSI-aware helpers (`visibleWidth`, `truncateToWidth`,
  `wrapTextWithAnsi` from `core/host/tui/index.ts`); never `String.length` for layout.
- Every line fits. Check 36, 57, 80 and 140 columns. Identity and primary state survive
  truncation; secondary metrics go first.
- Color is never the only signal. Strip control characters from provider-supplied text.

## Code conventions

- Explicit, readable code; descriptive names; early returns; no dead code; kebab-case files;
  named exports except the Pi entry's default export.
- Types describe reality: no `any`, no non-null assertions, no silencing casts, no
  `@ts-ignore`/`@ts-expect-error`.
- `node:` protocol imports; `import type` for types; top-level imports, plus literal lazy
  `import()` thunks where startup cost justifies them.
- Validate unknown input once at the boundary that owns it (provider payloads, config files,
  bus messages, auth.json), then stay typed.
- Errors carry what failed, where, and a recovery action; no empty catch blocks.
- No compat shims or feature flags in a `0.x` package, except the documented legacy migration.
- Public modules get a lean module doc comment: what it owns. Comments state constraints.

## Testing

- `bun:test` only; `tests/setup.ts` isolates HOME, XDG and agent dirs per file. Assert
  observable behavior: shaped requests, mapped stream events, parsed snapshots, rendered lines
  at a given width, settings precedence, migration outcomes.
- Every new transform, parser, renderer or key branch gets a case that fails when it breaks;
  a regression fix gets a test that reproduces it.
- No network and no real credentials: fake the transport, use captured fixtures, fake theme
  and terminal. Inject clocks, ids and widths.
- Never touch the user's real `auth.json`, caches or vault state in tests. Bun's
  `os.homedir()` ignores a runtime `HOME` change, so path code resolves from env and Pi's
  agent-dir helper, never `os.homedir()` directly.
- Live verification is separate from the suite and never replaces it.

## Git and delivery

- Conventional Commits, granular, English. Stage explicit paths; never `git add -A`/`.`.
- Never `git reset --hard`, `git checkout .`, `git clean -fd`, `git stash`,
  `git commit --no-verify` or force-push. Never touch files you did not change.
- `dev` is the default branch; work happens on `dev` or on feature branches merged into it.
- Installed from `git:https://github.com/furbyhaxx/pi-auth-plus`, so unpushed work never
  reaches a session. After `just check` and the relevant live verification: commit, merge to
  `dev`, push, `pi-bolt update --extensions`, then `pi-bolt compile` and confirm with
  `pi-bolt compile --status`. That sequence is the authorized default; do not ask again.
- Releases are the agent's job too: at the end of a verified slice, bump the `0.x` version,
  move `[Unreleased]` into a dated release section, tag `vX.Y.Z` and push the tag.
- Delete worktrees and branches once merged. Publishing to a registry stays with the user.

## Documentation sync

```text
docs/
  getting-started.md      install, first login, migrating from the absorbed packages, conflicts
  models.md              visibility rules, overrides, aliases and prioritized virtual groups
  quotas.md               status line, templates, panel, --list-quotas, resets
  tokens.md               sources per family, accuracy, dedup
  commands.md             /auth reference with aliases
  configuration.md        settings catalog, layers, files, environment variables
  events.md               pi.events contract for other extensions
```

Adding or removing a provider, model family, command, flag, setting, environment variable,
bus channel or storage location is a docs change in the same commit. `README.md` lists
features, install and the conflict note; it points into `docs/`.

Markdown is lean but complete: no walls of text, no filler, and never an instruction, fact or
invariant dropped to save lines. When a file grows unwieldy, split it by topic (a `docs/`
page, a nested `AGENTS.md`) instead of cutting content. Implementation status and evidence
live in `.project/`, never in `AGENTS.md`.

## Changelog

`CHANGELOG.md`, [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). New entries under
`## [Unreleased]` in the right subsection; read it first and append. One bullet per change: a
bold lead-in, then why and what a user must do. Released sections are immutable.

## Development artifacts

Plans, specs, designs, research, analyses, reviews and ideas live in `.project/`, never in
`docs/`, and are committed.

```text
.project/
  plans/roadmap.md                    milestone tree: done / now / next / later
  plans/<NNNN-slug>/plan.md           current and next slice only; evidence/ beside it
  specs/<NNNN-slug>.md                contracts and decisions, updated when reality differs
  designs/<slug>/                     architecture and UX decisions, HTML mocks
  research/<slug>/report.md           third-party facts: APIs, protocols, prior art
  analyses/<client>/                  upstream client tracking (tracking.md + <version>/)
  analyses/<group>/<slug>/            local QA, measurements, root causes; captures/ beside them
  reviews/<slug>/  ideas/<slug>/      on demand
  references/models.md                model ids pre-authorized for tests, docs and live runs
```

- Every artifact starts with the nested `document:` frontmatter (`type`, `id`, `title`,
  `description`, `status` = `sketch|draft|published|archived`, `revision`, `created_at`,
  `updated_at`, `created_by`, `updated_by`, `changelog`), timestamps from `date -Iseconds`.
  Imported artifacts add `source: "<repo>@<sha>:<path>"` and keep their original author.
- Bump `revision` with a `changelog` entry on every substantive change. Superseded artifacts
  get `status: "archived"` and a link to the successor.
- Evidence (captures, request/response dumps, fixtures) sits beside the report with
  credentials redacted. Reference artifacts by relative path.

## Absorbed packages

`pi-claude-auth`, `pi-opencode-auth`, `pi-synthetic-auth`, `pi-antigravity-auth` and
`pi-quotas` are reference implementations, not code to copy. Read their source for behavior,
then rebuild it in this architecture. Their research and analyses are imported into
`.project/` with provenance. Loading any of them next to pi-auth-plus is a conflict: detect it
at startup, warn once, and name the package to remove.

## Self-maintenance

pi-auth-plus serves the user's models and footer in every session, including yours. If login,
streaming, quotas or counts misbehave live, reproduce with `pi-bolt -e ./src/index.ts`,
confirm loading with `just rpc-verify`, and fix it in the owning family or engine. Until the
fix ships, `-builtin:pi-auth-plus` or `pi-bolt --no-extensions` disables it.

## What to avoid

- Registering providers, catalogs or OAuth after the factory.
- Network calls or heavy disk work in the factory.
- New runtime dependencies, frameworks or model-facing tools without user approval; no
  `@cortexkit/*` packages at all.
- Login flows, credential files or model caches of our own where Pi's `/login`, `auth.json`
  or `models-store.json` already serve.
- Weakening type safety, an invariant or a test to get a check green.
- Hardcoded machine-specific paths, agent dirs, accounts or credentials.
- Printing, logging or committing secrets, `auth.json` contents or unredacted dumps.
- Stubs, placeholders or TODOs presented as finished work.
- Drive-by refactors, reformatting or dependency upgrades inside an unrelated change.

## User override

If the user's instructions conflict with a rule here, name the rule and the conflict, get
confirmation, then follow the user.
