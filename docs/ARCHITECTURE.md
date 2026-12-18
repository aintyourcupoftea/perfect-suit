# Architecture

Perfect Suit is a single-user local web application:

```
React UI ──HTTP (loopback)──▶ Fastify server ──▶ application services ──▶ AI provider adapter ──spawn──▶ claude -p
                                   │                     │
                                   │                     ├─ SQLite (node:sqlite) + files in the data folder
                                   │                     └─ SSRF-safe HTTP client for job pages
                                   └─ static UI (dist/web)
```

One language (TypeScript) end to end, run directly by Node 26 (native type stripping, no build step for the server). The UI is React + Vite. No native modules, no external services, no Docker.

## 1. Claude integration — investigation and decision

### What was checked on this machine

| Question | Evidence |
|---|---|
| Installed version | `claude --version` → 2.1.306 (Homebrew cask, native arm64 binary) |
| Auth state (no secrets printed) | `claude auth status --json` → `loggedIn: true`, `authMethod: "claude.ai"`, `subscriptionType: "pro"` |
| Does `-p` work with subscription auth from a sanitized child environment? | Yes. `env -i PATH=… HOME=… claude -p --output-format json --json-schema … --tools ""` returned a validated `structured_output` in ~4 s. |
| `--bare` | Refuses OAuth/keychain (“Anthropic auth is strictly ANTHROPIC_API_KEY or apiKeyHelper”), so it can’t use the subscription. Not used. |
| Does project memory leak into calls? | **Yes, by default**: a `CLAUDE.md` in a parent directory told the model to answer “BANANA” and it did, even with `--system-prompt`. `--safe-mode`, `--restricted` and `--setting-sources ""` each prevent it; all three are used. |
| Structured output | `--json-schema` + `--output-format json` puts the validated object in top-level `structured_output`; a profile-sized schema (11 kB) worked first time in ~22 s on Sonnet. |
| Failure shapes | “Not logged in” → exit 1 with `is_error: true` but `subtype: "success"` (so the adapter keys on `is_error`); unknown model → `api_error_status: 404`; Fable on Pro → “requires usage credits”. |
| Cancellation | SIGINT ends the turn cleanly (exit 0, `is_error: true`); SIGTERM exits 143; no orphaned processes. |
| Session files | `--no-session-persistence` leaves nothing under `~/.claude/projects`. |

### Agent SDK vs `claude -p`

The Claude Agent SDK (`@anthropic-ai/claude-agent-sdk`) runs a bundled Claude Code binary as a subprocess and documents API-key authentication; its docs state that third-party developers may not offer claude.ai login or rate limits in their products. The SDK docs also name `claude -p --output-format json` as the supported way to drive the same loop from elsewhere.

**Decision:** invoke the user’s own installed, unmodified `claude` binary in print mode. Reasons:

1. It is exactly the case Anthropic’s [legal and compliance page](https://code.claude.com/docs/en/legal-and-compliance) carves out: *“Nor does it prevent an end user from signing in to the unmodified Claude Code binary with their own Claude subscription.”* Perfect Suit never reads, stores or relays credentials; sign-in happens only through Anthropic’s own flow.
2. A documented, stable programmatic interface with first-class structured output.
3. Fine-grained lockdown flags (below) and no second copy of Claude Code.
4. Simple, observable process lifecycle: one process per request, killable.

The same page says *“Advertised usage limits for Pro and Max plans assume ordinary, individual usage of Claude Code and the Agent SDK”* and that developers building products for others *“should use API key authentication.”* Hence: Claude Code for personal local use only; hosted mode uses the Claude API with an API key (see §8).

### Impeccable’s local-service pattern

The installed Impeccable skill’s “live” mode (verified from its shipped reference files) runs a localhost helper on port 8400; an injected `live.js` posts browser events to it; the **interactive Claude Code session long-polls** the helper (`impeccable live-poll`) and replies, with a session journal for recovery. The helper never invokes Claude — the agent pulls work. That suits an attended design session but not an always-on app, which must call Claude on demand; it confirmed the choice of a server that spawns `claude -p` per operation. Two ideas were adopted: a loopback-only helper and a persistent journal of operations for restart recovery.

### The adapter (`src/server/ai/claude-cli.ts`)

```
claude --safe-mode --restricted --setting-sources "" --print
       --output-format json --json-schema <generated from Zod, draft-07>
       --tools "" --strict-mcp-config --disable-slash-commands
       --no-session-persistence --permission-mode dontAsk --max-turns 8
       --model <sonnet|opus|haiku> --effort <low|medium|high>
       --system-prompt <application-authored text>
```

- **Spawned by absolute path**, never through a shell; arguments are a fixed template. User and web content travels **only on stdin** (not argv, not visible in `ps`). On Windows, npm installs Claude Code as a `claude.cmd` wrapper, which Node refuses to start without cmd.exe (CVE-2024-27980) and cmd.exe would mangle the system prompt; `locate.ts` reads the wrapper for its target and starts that directly (a native `claude.exe`, or the package’s `cli.js` on Node, as the wrapper would). The longest command line (largest schema + system prompt) is tested to stay well under Windows’ 32,767-character limit.
- **Working directory**: an empty, app-owned sandbox folder.
- **Environment allowlist**: `PATH` (binary dir + system dirs), `HOME`, `USER`, `LOGNAME`, `TMPDIR`, `LANG`, `CLAUDE_CONFIG_DIR` if set (on Windows instead: `SystemRoot`, `windir`, `ComSpec`, `PATHEXT`, `USERPROFILE` — where Claude Code keeps its sign-in — `HOMEDRIVE`/`HOMEPATH`, `USERNAME`, `APPDATA`, `LOCALAPPDATA`, `PROGRAMDATA`, `ProgramFiles`, `TEMP`/`TMP`, processor info and `CLAUDE_CODE_GIT_BASH_PATH` if set), plus `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` and `DISABLE_AUTOUPDATER=1`. Never `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, cloud-provider variables or the parent session’s variables.
- **Billing guard**: `claude auth status` is checked (cached 60 s). Any auth method other than a subscription (`api_key`, `api_key_helper`, `third_party`, non-first-party provider) makes the provider *not ready* unless the user enables per-token billing in Settings.
- **Validation**: the CLI validates against the JSON Schema; the result is validated again with Zod. One retry with the validation errors appended; then a clear error.
- **Errors** are classified from observed outputs: not installed, not signed in, paid auth blocked, usage limit (with reset text), rate limited, overloaded, model unavailable, input too large, timeout, cancelled, bad output.
- **Lifecycle**: per-call timeout; cancellation and timeout send SIGINT, then SIGTERM, then SIGKILL (Windows has no signals: every kill there ends the process at once); stdout capped at 8 MB; a bounded number of Claude processes at once (a semaphore, one more than the operation limit below so the connection test in Settings never queues); calls that start together share one sign-in check; all children are stopped on shutdown, including on fatal errors.
- **Provider interface** (`AiProvider`): `status()`, `generate(request)`, `shutdown()`. Nothing else in the app knows about the CLI.

## 2. Modules

| Module | Responsibility |
|---|---|
| `resume/` | File-type detection by content; PDF text with line and column reconstruction (pdf.js, `isEval`-free v6); DOCX via mammoth plus raw WordprocessingML for text boxes and headers; ZIP-bomb limits; parsing in a worker thread with memory and time limits. |
| `profile/` | Versions (one per distinct resume text, by SHA-256) and immutable revisions (analysis, edits, clarification answers). Two AI passes (facts, insights). Deterministic verification of every extracted item against the source text, date sanity, career length from dates, citation-id repair. |
| `jobs/retrieval/` | URL policy, address policy, SSRF-safe fetcher, ATS adapters, HTML/JSON-LD extraction, block/expiry/login-wall detection. |
| `jobs/fittings.ts` | Job analyses: extraction (AI) → quote verification → requirement normalisation → evidence matching (AI) → scoring. Clarification answers, edits, re-measure, staleness. |
| `gap/` | The deterministic engine (see [SCORING.md](SCORING.md)). |
| `tailoring/` | Generation (AI) → assembly (identity facts from the profile) → blind read and revision (AI) → independent audit (AI) → deterministic enforcement → rendering → export verification → blind read of the PDF (AI) → persistence. |
| `screening/` | The blind panel: one AI read of a resume's text against a job's requirements, with every number, grade and verdict computed in code. See [SCREENING.md](SCREENING.md). |
| `documents/` | Renderer-neutral document model; PDF (pdfkit, embedded TTF, ligatures disabled for ATS extraction, keep-with-next, auto-fit) and DOCX (docx, real heading styles, native bullet numbering, right tab stops); shared template tokens. |
| `applications/` | History: immutable originals, edit revisions, downloads in any template, deletion including files. |
| `services/` | Background operations (persistent, named stages, cancellable, interrupted-on-restart, several at once), the activity list built from them, and settings. |
| `storage/` | SQLite with migrations, WAL and `secure_delete`; app-named files (UUIDs) written atomically with owner-only permissions. |
| `workspaces.ts` | Profiles in the UI (a *workspace* in code, since "profile" is the resume profile): one folder, database and file set each, listed in `workspaces.json`. The first lives in the data folder itself, so pre-profile installs need no migration; others in `workspaces/<uuid>/`. Routes read a forwarding object that always resolves to the active workspace’s context. All workspaces share one Claude Code provider and fetcher. Switching is refused while operations run. |
| `http/` | Fastify app, request guards, routes, validation. |

## 3. Data model (SQLite)

`resume_files` · `profile_versions` (text hash, parse report, status) · `profile_revisions` (facts, insights, confirmations, verification, computed — immutable) · `fittings` (job text snapshot, job details, normalised requirements, AI match, answers, last gap) · `applications` (job snapshot, profile snapshot and version/revision ids, gap at the time, plan, validation report, generation metadata) · `documents` (revisioned content + provenance) · `document_files` (rendered originals) · `operations` · `ai_calls` (metadata only) · `settings`.

An application never depends on the live profile or fitting: it carries its own snapshots, so later edits or deletions can’t change history.

## 4. HTTP API

All JSON; validated with Zod; errors are `{ error: { code, message, action } }` with no stack traces or paths.

| Method & path | Purpose |
|---|---|
| `GET /api/health` | Liveness (no versions or paths) |
| `GET /api/system/status` · `POST /api/system/ai/check` · `POST /api/system/ai/self-test` | AI readiness, privacy state, storage location |
| `GET /api/settings` · `PATCH /api/settings` · `POST /api/privacy/acknowledge` | Settings |
| `GET /api/system/diagnostics` · `DELETE /api/data` | Diagnostics; delete everything in the active profile (confirmation phrase) |
| `GET/POST /api/workspaces` · `PATCH/DELETE /api/workspaces/:id` · `POST …/:id/activate` | Profiles: list, add (optionally switching), rename, delete an inactive one, switch |
| `GET /api/profile` · `PATCH /api/profile` | Active profile; edits/answers as new revisions |
| `POST /api/profile/resume` (multipart) · `POST /api/profile/resume-text` | New version (reused if unchanged) + analysis operation |
| `GET /api/profile/versions[/:id]` · `POST …/:id/analyze` · `POST …/:id/activate` · `DELETE …/:id` · `GET …/:id/file` | Version management |
| `POST /api/jobs/retrieve` | Fetch and extract a posting for review (bounded, synchronous) |
| `GET/POST /api/fittings` · `GET/PATCH/DELETE /api/fittings/:id` | Job analyses |
| `POST /api/fittings/:id/answers` · `…/rematch` · `…/retry` · `…/generate` | Clarify, re-measure, tailor |
| `GET /api/applications[/:id]` · `DELETE /api/applications[/:id]` · `PUT …/documents/:kind` · `GET …/documents/:kind/file` | History, edits, downloads |
| `GET /api/operations[/:id]` · `POST /api/operations/:id/cancel` | Background work |
| `GET /api/activity` | Work in progress and what finished in the last day, each named after its job, suit or resume |

Long work (resume analysis, job analysis, tailoring) returns an operation id; the UI polls `GET /api/operations/:id` and shows the named stages.

### Running several operations at once

Every operation is a chain of dependent Claude calls (read the posting, then match it; write, read blind, strengthen, fact-check, read the PDF), so there is nothing to parallelise *inside* one. What runs side by side is whole operations (`services/operations.ts`):

- Up to `PERFECT_SUIT_MAX_PARALLEL` (default 4) run at once; the rest are `queued` and start oldest first as slots free up. Each running operation holds one `claude -p` process at a time.
- **Two operations about the same subject never overlap** (a subject is one job analysis, one suit or one resume version): re-measuring a job waits for that job's tailoring run, and the other way round. Resume analyses share one lane whichever version they read, because each ends by putting its version in use and the newest upload should be the one that stays. Otherwise, operations about different subjects never wait for each other.
- Operations capture what they need when they start (the profile snapshot, the measured gap), so a profile edit or a new resume analysis alongside them cannot change a document halfway. A job measured against a profile that has since changed is marked stale, as before.
- SQLite access is synchronous on one connection, so interleaved operations cannot tear a write; multi-statement writes are transactions.
- Cancelling a queued operation ends it at once. Discarding a job cancels whatever is running for it, a tailoring run included, and a suit whose job analysis was deleted meanwhile is still saved with its own copy of the job.
- Switching profiles and *Delete all my data* are refused while anything is queued or running.

The interface follows from that: `GET /api/activity` feeds a list in the sidebar (work under way, then unopened results), pages refresh when work they show finishes elsewhere, and a job page reports a tailoring run that stopped even if nobody was watching (`generationFailure`).

The UI sends `X-Perfect-Suit-Profile` with the profile it is showing. A request for a profile that is no longer active (switched in another window) gets `409 PROFILE_CHANGED`, and that window reloads.

## 5. Security model (local, single user)

- Binds to `127.0.0.1` only; any other host requires an explicit override variable.
- **Host allowlist** (defeats DNS rebinding). **State-changing requests** must come from the app’s own Origin, must not be cross-site (`Sec-Fetch-Site`), and must carry `X-Perfect-Suit: 1`, which forces a CORS preflight that is never granted. Cross-site GETs to the API are refused. No CORS headers.
- Strict CSP (`script-src 'self'`, `frame-ancestors 'none'`, …), `nosniff`, `no-referrer`, COOP/CORP, `no-store` on API responses.
- Uploads: 10 MB cap, type by content, worker-thread parsing with limits, ZIP entry/size limits.
- Files are named by the app (UUID + extension, regex-checked); user file names never touch disk paths.
- Logs never include request bodies, resume or job text, prompts or outputs.
- **SSRF**: http/https only; ports 80/443; no credentials in URLs; internal host names refused; every resolved address must be public unicast (loopback, private, link-local incl. 169.254.169.254, CGNAT, multicast, reserved, IPv4-mapped/NAT64/6to4 forms refused) and *any* private answer fails the lookup; the address validated is the address connected to; redirects followed manually and re-validated; 20 s total, 4 MB decompressed cap; no cookies or proxies.
- **Prompt injection**: untrusted text is fenced in named blocks whose closing tags are defused; system prompts state that block content is data; Claude has no tools; outputs are schema-validated; generated claims are checked against the profile in code.

## 6. Documents and templates

Templates are data (`src/shared/templates.ts`): sizes, colours, spacing, section style, margins, bullet geometry and font family. The PDF renderer, the DOCX renderer and the in-app preview all read the same tokens (the preview even uses the PDF fonts’ measured line metrics), so a layout change is one edit. Exports are re-opened after rendering and their text compared to the document model before a suit is saved.

## 7. Startup and lifecycle

`npm start` checks Node, rebuilds the UI when sources changed, reuses a running instance, starts the server in-process and opens the browser. Shutdown (Ctrl+C, closing the window, SIGTERM, or a fatal error) cancels operations, stops Claude subprocesses, checkpoints SQLite and exits. Operations that were running when the process died are marked *interrupted* on the next start.

## 8. Hosted mode

`PERFECT_SUIT_MODE=hosted` (setup in [HOSTING.md](HOSTING.md)) keeps the domain services, schemas, gap engine, renderers, retrieval and operation model unchanged, and swaps what sits around them:

- **AI:** `AnthropicApiProvider` (`src/server/ai/anthropic-api.ts`), the Claude API through the official SDK with the operator's key. It streams, uses structured outputs from the same Zod schemas (Zod still enforces the limits JSON Schema can't express), caches the fixed system prompts, uses adaptive thinking, and maps typed SDK errors to the app's codes. Each person gets a `TenantAi` wrapper that enforces their daily allowance and per-person concurrency, records diagnostics in their own database, and reports operator-side problems only as "unavailable". Locally, `SwitchableProvider` picks between Claude Code, the same API provider and an OpenAI-compatible one per call, as chosen in Settings.
- **Other services:** `OpenAiCompatibleProvider` (`src/server/ai/openai-compatible.ts`) speaks Chat Completions over streamed `fetch` to any address, local or hosted. The three model choices map to models the operator or person names. Requests step down from `json_schema` (non-strict, since the Zod schemas have optional fields) to `json_object` to schema-in-instructions, and drop `stream_options` or `reasoning_effort` when a service rejects them. The working shape is remembered per address and model. Answers are cleared of `<think>` blocks and code fences, then validated by the same Zod schemas with the same corrective retry. Provider text is logged only after `redactSecrets`. A person's privacy acceptance is stored with the service it was given for (`serviceKey()`), so a change of service asks again.
- **Tenancy:** every route reads its context from the request (`req.ctx`), never from a shared variable. Locally that is the active profile. Hosted, it is the signed-in person's own `AppContext`, opened from `users/<id>/` by `HostedRuntime` and closed when idle, so isolation is per database, not per query.
- **Accounts:** `auth.db` (`src/server/hosted/accounts.ts`) holds users, HMAC-hashed session tokens and invite codes, the sign-in providers connected to each account (provider, the provider's id for the person, the verified email), daily AI counts, passes and recent checkouts. Nothing else is in it.
- **Provider sign-in:** `OAuthClient` (`src/server/hosted/oauth.ts`) runs the authorization-code flow for Google, GitHub and LinkedIn on the server, at `/auth/<provider>/start` and `/callback` (outside `/api/`, whose guards refuse the provider's cross-site return). The `state` and PKCE verifier travel in an HMAC-signed ten-minute cookie; the callback trades the code, reads who signed in, then drops the tokens. Matching is by the provider's subject id, and by verified email only onto an account whose email a provider already proved (`emailProven`), so a password account can't be taken over by email; its owner connects providers from Settings.
- **Passes:** `Billing` (`src/server/hosted/billing.ts`) sells passes of 14, 30 or 90 days (`src/shared/plans.ts`), with no trial. Access is computed on every check by chaining the account's passes (each starts when the one before ends) and is never cached, so a pass from the admin command counts at once. The request hook refuses AI-starting routes with 402 `PASS_REQUIRED` before anything is stored, and `TenantAi` checks again before every call, with an hour's grace for work under way. Online payment uses Dodo Payments (`dodo.ts`): a hosted checkout for the plan's product, then the pass is granted from the signed webhook (Standard Webhooks, the one route without a session) or from the browser's confirm on return. Either way the payment is read back from Dodo's API first, and a unique payment id grants at most once.
- **Requests:** Host and Origin are pinned to the public origin instead of loopback; HSTS is added; local-only routes (folders, Downloads, profiles, the AI connection, diagnostics, self-test) aren't registered.

Not yet done: a shared rate limiter and session store for running more than one replica, Postgres and object storage for very large deployments, and email (verification and password reset go through the admin command).
