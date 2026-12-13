# The Perfect Suit

**Find the right opportunity. Understand what it demands. Craft the perfect suit. Open the door.**

Perfect Suit is a local, single-user app that turns your master resume into a precise professional profile, measures it against a specific job, and — only when the gap is within your limit — tailors a truthful resume and cover letter for that job. When a role is out of reach it says so plainly (*“This suit is currently out of stock.”*) and gives you a growth plan instead.

It runs entirely on your own computer: a Mac, Windows or Linux. The only thing that leaves the machine is the text it sends to Claude, through **your own Claude Code installation and Claude subscription**.

---

## Requirements

| | |
|---|---|
| Computer | **macOS** 13+, **Windows** 10 (1809+) or 11, or **Linux** (Ubuntu 20.04+, Debian 10+ and similar), on Intel/AMD or ARM. Built and tested on macOS (Apple silicon) and on Linux with Node 24; Windows support is covered by automated tests that simulate it. |
| Node.js | **24 or newer** (`node --version`). Install the LTS version from [nodejs.org](https://nodejs.org) (all systems), `brew install node` (Mac) or `winget install OpenJS.NodeJS.LTS` (Windows). |
| Claude Code | Installed and signed in with a Claude **Pro or Max** account. Check with `claude auth status`. On Windows the native installer is simplest (`irm https://claude.ai/install.ps1 \| iex` in PowerShell); Git for Windows is not needed. |

No API key, database server, Docker or browser extension is needed. (If you'd rather use an API key — Claude's, OpenAI's, OpenRouter's — or a model on your own computer, choose it in Settings → *AI connection*; see below.)

## Install and start

Double-click the launcher for your system in the project folder. It installs dependencies on the first run (about a minute), then starts the app and opens your browser:

| System | Launcher |
|---|---|
| Mac | **`Perfect Suit.command`** (Finder) |
| Windows | **`Perfect Suit.cmd`** (File Explorer) |
| Linux | **`Perfect Suit.sh`** (run `./"Perfect Suit.sh"` in a terminal, or `bash "Perfect Suit.sh"` if it came out of a zip without its run permission) |

Or, in a terminal in the project folder, on any system:

```bash
npm install          # once
npm start            # builds the interface if needed, starts the server, opens your browser
```

- The app opens at **http://127.0.0.1:7848** and only listens on your computer’s loopback address.
- Keep the window it runs in open while you use it. **Ctrl+C** (or closing the window) stops everything, including any Claude request in progress.
- Starting it twice is safe: the second launch just opens the running app.

**Moving to another computer.** Copy the project folder (leaving out `node_modules` keeps the copy small). The installed packages are specific to each kind of computer: if they came along, the launchers notice and reinstall them, and `npm start` tells you to. Your data does not travel with the project folder; it lives in the data folder below, so a new computer starts with a fresh profile. To bring your profile and history along, stop Perfect Suit on both computers and copy that whole folder into the new computer’s data location (the database is a standard SQLite file; a folder made on a Mac was checked to open on Linux).

## Using it

1. **Privacy notice** — read what is sent to Claude, where, and for how long. Nothing AI-related runs until you accept.
2. **Upload your master resume** (PDF or .docx, or paste the text). It is analysed **once** — about 1–2 minutes — into a profile with every role, bullet, project and skill, each skill classed as *shown in your work*, *listed only*, or *implied*. Every detail is checked against your file. Review and correct it in **My Profile**; corrections become new profile revisions.
3. **Tailor My Suit** — paste a job link or the full description. Links to Greenhouse, Lever, Ashby, SmartRecruiters, Workable, Recruitee and Workday postings are read through those boards’ public posting data where it’s available; other career pages (and boards whose data is too large or unavailable) are read from the page’s structured job data or its text. Sites that block automated access (e.g. Indeed, LinkedIn) are reported honestly — paste the text instead.
4. **The fit report** — a deterministic gap score with its plausible range, evidence coverage, every requirement with its weight and evidence, mandatory prerequisites, and a growth plan. Unknowns are never treated as missing: if an answer could change the decision, you’re asked a short question. Answers are saved to your profile for future jobs.
5. **Tailor** — available when the gap is within your limit (30% by default, inclusive). Claude writes from your evidence only; an independent fact-check pass reviews every line; deterministic checks remove any number, skill or claim that isn’t in your records; employers, titles and dates are copied from your profile by code. The writer gets a layout brief computed from your page budget (three pages at most, or one if you choose *Always one page* in Settings → *Resume length*): bullets per role, characters per line, summary and headline limits. The fact-check pass also edits weak bullets and names job keywords your profile supports. Your evidence then sets the length, from one to three pages: screeners read every line and ignore how a page looks, so nothing is cut to make a page neater, and a few stray lines are pulled back by tightening the spacing. Under *Always one page*, the least relevant bullets go first and measured results last (listed on the Checks tab so you can add them back). The resume fits its budget in every template. Pagination never splits a bullet and keeps headings with what follows. In the PDF it also bottom-aligns every page but the last, so no gap is left at its foot, and labels a role that runs onto the next page as *(continued)*. Word paginates on its own. Then real PDF and Word files are rendered and re-read to verify them.
   The writing follows what gets applications shortlisted. The headline and summary carry the posting's title words (never a seniority you haven't held), your years and your strongest number, because that is where a recruiter's few-second skim lands. Bullets lead with results, open with varied verbs and use the posting's own terms, pairing acronyms with their full form once. The letter names the role and company in its first sentence, answers the posting's heaviest needs with real numbers, speaks to the reader rather than starting every sentence with "I", and closes by asking for a conversation. Machine-sounding filler is flagged for rewriting, and neither document ever contains an em dash: the writer is told not to use them, the fact-check pass rewrites any it finds, and the app replaces whatever is left (ranges keep an en dash, as in "2019–2021"). Your own em dashes are replaced too when you save an edit, and older suits are cleaned as they download.
6. **Results** — preview the exact PDF, page by page (live while you edit), edit (saved as new revisions; the generated original is always kept), switch between the *Savile* and *Bespoke* templates, copy text, download PDF or Word.
7. **History** — every suit with its exact documents, job snapshot, gap at the time and the profile version used. Delete one, or clear all.
8. **Several things at once** — nothing waits for unrelated work. Measure a handful of jobs, tailor a couple of suits and re-read a resume all together: up to four run side by side and any more wait their turn (two pieces of work about the *same* job or suit run one after the other, so neither sees the other half-done). The sidebar lists what is under way and what has finished since you last looked, each a click away, and a result that arrives while you are on another page is announced once. Everything keeps going if you leave its page. Each piece of work is one Claude Code process, and running them together uses your plan's allowance faster, not more of it.
9. **Profiles** — keep more than one person (or career direction) on the same computer. Each profile has its own resume, job analyses, suits and settings, and the app works for whichever one is active; the sidebar always shows which. A new profile starts with the privacy notice and a resume upload, and borrows the active profile's model, document and gap-limit settings (never its privacy acceptance or per-token billing choice). Switching waits until work in progress finishes, and a second browser window that still shows the old profile reloads instead of acting on the new one.

## What a screener sees

Big-company screening software reads a file's text, judges must-haves first, and can't see your profile or your answers. Two things in the app work from that. See [docs/SCREENING.md](docs/SCREENING.md) for the sources and every assumption.

- **What a screener checks first**, on the fit report: the same job read must-haves first. A low gap can still mean a resume that can't reach a good grade, because one unmet must-have stops it. This shows the best grade reachable, what wording can't close (like years your dates don't show), and where one true line from you could help. The dashboard shows it for each job too, so you can spend your evenings on the roles that can reach an A.
- **The Screening tab**, on every suit: a blind reader judges the finished PDF against the requirements. It gives a grade (A to D, by Workday's published rule), a verdict, what the file proves against what you really have, the weakest and strongest proof, a recruiter's read, and the lines a skeptic would question. It also asks for the numbers only you know. Your answers go to your profile, so *Tailor again* can use them in this suit and every later one. Older suits can run it with one click.

It is a strict second opinion built from published rules, not any employer's real system, and it can't promise an outcome. It only ever credits what is true and on the page, and nothing is ever hidden in the file.

## How it works

```
Browser (React UI)  ──HTTP──▶  Local server (Fastify, 127.0.0.1:7848)
                                 ├─ resume parsing (pdf.js / mammoth, in a worker thread)
                                 ├─ profiles, job analyses, history (SQLite in your data folder)
                                 ├─ SSRF-safe job retrieval (public ATS APIs, JSON-LD, page text)
                                 ├─ deterministic gap engine (scoring is code, not the model)
                                 ├─ tailoring + validation (assembly, fact-check, enforcement)
                                 ├─ PDF (pdfkit) and Word (docx) renderers from shared templates
                                 └─ AI provider adapter ──spawn──▶ `claude -p` (your Claude Code)
```

The browser never talks to Claude and never runs commands. The server calls your installed `claude` binary in **print mode** with a fixed, locked-down argument set: no tools, no MCP servers, no slash commands, no CLAUDE.md/hooks/settings (`--safe-mode --restricted --setting-sources ""`), no saved transcripts (`--no-session-persistence`), structured output validated against a JSON Schema, user content passed only on stdin, an empty sandbox working directory, and an allowlisted environment (a stray `ANTHROPIC_API_KEY` can’t silently switch you to per-token billing). Details and the reasoning are in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md); the scoring method is in [docs/SCORING.md](docs/SCORING.md).

### Usage and terms

- Requests count toward your Claude plan’s **5-hour and weekly limits**, shared with claude.ai. Rough budget: 2 requests to analyse a resume, 2 per job measured, 2 per suit tailored. Pro works well with **Sonnet** (the default); **Opus** is available on Pro but uses more allowance; models that need paid usage credits (e.g. Fable) are not offered.
- If you have enabled *usage credits* on your Claude account, use beyond your limits may be billed by Anthropic. Perfect Suit never switches to an API key on its own and refuses to run when Claude Code is signed in with a per-token account unless you explicitly allow it in Settings.
- This design fits Anthropic’s documented allowance for a person using **their own, unmodified Claude Code with their own subscription** ([Claude Code legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)). To offer Perfect Suit to other people, use **hosted mode**, which runs on the Claude API with your API key (see “Hosted version” below).

### Using an API key or another AI service instead

Settings → *AI connection* offers three connections. Each keeps its own settings, so you can switch back and forth.

- **Claude Code** (the default): your own installation and subscription, as described above.
- **Claude API**: paste a key from [platform.claude.com](https://platform.claude.com). Requests are billed per token to that key's account. Sonnet, Opus and Haiku map to `claude-sonnet-5-5`, `claude-opus-5-5` and `claude-haiku-5-5`, with adaptive thinking and structured outputs. On Sonnet and Opus, a request Claude declines is retried server-side on a fallback model (Anthropic's `fallbacks: "default"`). You can also point it at an Anthropic-compatible gateway.
- **Another AI service**: anything that speaks OpenAI's Chat Completions format. That includes OpenAI (ChatGPT's models, with an API key), OpenRouter and other routers, Groq, DeepSeek, Mistral, Gemini's OpenAI-compatible endpoint, and models on your own computer through Ollama, LM Studio or vLLM. Pick the service (or type its address), add its key, and choose a model. You can optionally choose different models for *Thorough* and *Fast*, picked from the service's own list. The app adapts to what the service accepts, as described in [docs/HOSTING.md](docs/HOSTING.md#before-you-open-it-to-people). For Ollama, raise its context window to at least 32,000 tokens (`OLLAMA_CONTEXT_LENGTH=32768`): its default is much smaller, and it silently cuts long prompts. Perfect Suit's instructions were tested with Claude, so read suits from other models closely.

Keys are kept in the data folder (`ai-connection.json`, readable only by you) and never shown again, only their last four characters. A key in your environment (`ANTHROPIC_API_KEY`, `PERFECT_SUIT_AI_API_KEY`) is offered as the key. It is never used until you choose that connection yourself, so nothing switches you to per-token billing silently. Choosing a service that sends your resume somewhere new shows the privacy notice again, for that service.

## Your data

Everything is stored in one folder, in your system’s usual place for private app data:

| System | Folder |
|---|---|
| Mac | `~/Library/Application Support/Perfect Suit/` |
| Windows | `%LOCALAPPDATA%\Perfect Suit\` (for example `C:\Users\you\AppData\Local\Perfect Suit`) |
| Linux | `~/.local/share/perfect-suit/` (or `$XDG_DATA_HOME/perfect-suit`) |

```
Perfect Suit/
  workspaces.json      the list of profiles and which one is active
  perfect-suit.db      the first profile: resume versions, job analyses, history, settings (SQLite)
  uploads/             its uploaded resume files
  documents/           its generated PDF and Word files
  workspaces/<id>/     each further profile: its own perfect-suit.db, uploads/ and documents/
  runtime/             empty Claude working directory and scratch space (cleared on start)
```

The first profile stays in the folder itself, so an install from before profiles existed keeps its data exactly where it was.

**Saved suits** are the one thing kept elsewhere, because they are yours to attach and send. "Save to folder" on a suit writes its resume and cover letter as PDFs, plus the job posting, into `~/Documents/Perfect Suit/<Company>/<Role>/`: the role is named with the job ID when the posting has one (`DevOps Engineer - Pune (Job 4458213)`), otherwise with the date. Saving again replaces those files in place. Change the folder in Settings → *Saved suits*, where *Tidy Downloads* can also move resumes and cover letters you downloaded earlier into `Older downloads` (it moves them, never deletes them). Further profiles save to their own folder beside it, `~/Documents/Perfect Suit (Name)`. Deleting a suit or your data in the app leaves these files alone.

- **See it:** Settings → *Your data* shows the active profile's folder and record counts.
- **Back it up:** quit the app and copy the folder. Time Machine includes it on a Mac; on Windows it is in Local AppData, which is not synced to other machines.
- **Delete it:** History → *Clear history*, delete individual suits or resume versions, Settings → *Delete all my data* (the active profile's data), or Profiles → delete a profile that isn't active. Deletion removes database rows (SQLite `secure_delete` overwrites them) and the files themselves. Copies in backups are outside the app’s control, and copies Anthropic holds from earlier AI requests follow your Claude account’s retention settings (30 days with model training off, up to 5 years with it on — [privacy controls](https://claude.ai/settings/data-privacy-controls)).

More in [docs/PRIVACY.md](docs/PRIVACY.md).

## Configuration

Most settings live in the app (Settings): gap limit, model, effort, template, paper size, per-token billing. Environment variables:

| Variable | Default | Purpose |
|---|---|---|
| `PERFECT_SUIT_PORT` | `7848` | Local port |
| `PERFECT_SUIT_DATA_DIR` | your system’s app-data folder (see *Your data*) | Data folder |
| `PERFECT_SUIT_CLAUDE_PATH` | found on `PATH`, then the usual install places (`~/.local/bin`, Homebrew, `/usr/bin`; on Windows `%USERPROFILE%\.local\bin\claude.exe`, WinGet, npm, Scoop) | Absolute path to `claude` (`claude.exe` on Windows) |
| `PERFECT_SUIT_LOG_LEVEL` | `info` | `debug`, `warn`, `error`, `silent` |
| `PERFECT_SUIT_NO_OPEN` | — | `1` to not open a browser on start |
| `PERFECT_SUIT_MAX_PARALLEL` | `4` | How many analyses, tailoring runs and panel reads run at once (1 to 8). `1` works through them one at a time, which is gentler on a small machine |
| `PERFECT_SUIT_AI_PROVIDER` | `claude-code` | `anthropic-api` or `openai-compatible` to start on that connection before anything is chosen in Settings |
| `PERFECT_SUIT_AI_BASE_URL`, `PERFECT_SUIT_AI_API_KEY`, `PERFECT_SUIT_AI_MODEL` (`_THOROUGH`, `_FAST`) | — | Defaults for the *Another AI service* connection, used until Settings sets them |
| `PERFECT_SUIT_MODE` | `local` | `hosted` serves many people; see [docs/HOSTING.md](docs/HOSTING.md) for its settings |

## Troubleshooting

| Symptom | What to do |
|---|---|
| *“Claude Code was not found”* | Install Claude Code, run `claude` once, then Settings → *Check again*. If it lives somewhere unusual, set `PERFECT_SUIT_CLAUDE_PATH`. On Windows, an npm install of Claude Code is followed through its `claude.cmd` wrapper; if that fails, use the native installer or point `PERFECT_SUIT_CLAUDE_PATH` at `claude.exe`. |
| *“Claude Code is not signed in”* | In a terminal (Terminal on a Mac, PowerShell on Windows) run `claude`, type `/login`, finish in the browser, then *Check again*. Perfect Suit never signs in for you or reads your credentials. |
| *“signed in with an account that is billed per token”* | Run `claude auth login` with your Pro/Max account, or deliberately allow per-token billing in Settings. Also check for an `ANTHROPIC_API_KEY` in your shell profile. |
| *“usage limit has been reached”* | Wait for the reset shown on claude.ai (Settings → Usage). Nothing is lost; retry the step. |
| *“Port 7848 is used by another program”* | Start on another port: `PERFECT_SUIT_PORT=7900 npm start` (Mac, Linux) or `$env:PERFECT_SUIT_PORT=7900; npm start` (Windows PowerShell). |
| The page says the local server isn’t answering | The window running Perfect Suit was closed or stopped; start it again with the launcher or `npm start`. |
| *“The installed packages were set up on a different kind of computer”* | The folder was copied from another system. Use the launcher (it reinstalls), or delete `node_modules` and run `npm install`. |
| A job link fails | Many sites block automated readers or require sign-in. Paste the description; the link is still kept with the application. |
| *“We could not find selectable text in this PDF”* | The PDF is a scanned image. Upload the .docx, export a text PDF, or paste the text. |
| An operation shows *interrupted* | The app stopped mid-way (e.g. Ctrl+C). Start the step again; nothing partial was saved as a suit. |

Diagnostics (Settings → *Diagnostics*) list recent AI calls with timings and error codes only — never content.

## Development

```bash
npm run dev          # API server (watch) + Vite dev server at http://127.0.0.1:5173
npm run typecheck    # server and web
npm test             # automated tests (no AI usage; Claude is replaced by fixtures and a fake binary)
npm run test:live    # 3 real calls to your Claude Code (uses plan allowance)
npm run poc          # minimal HTTP → Claude proof of concept on port 7849
```

`scripts/dev/capture.mjs` captures full-page screenshots at real viewports and `scripts/dev/ui-e2e.mjs` drives the whole UI end to end through Chrome with real Claude (see the comments at the top of each).

```
src/shared/     schemas and types shared by server and UI (Zod), templates, scoring types
src/server/     ai/ (provider adapter), resume/, profile/, jobs/ (+retrieval/), gap/, tailoring/,
                documents/, applications/, services/ (operations, settings), storage/, http/
src/web/        React UI (pages/, components/, lib/, styles/)
test/           unit/, integration/, live/, fixtures/ (incl. real Claude outputs), helpers/
assets/fonts/   Source Serif 4 and Source Sans 3 (SIL OFL) embedded in PDFs
```

## What has been verified

- Real HTTP → local server → authenticated `claude -p` call on Claude Code 2.1.306 with a Pro subscription.
- Full flows with real Claude: API-level (upload → analysis → pasted job → clarification → tailoring → export → history) and UI-level in headless Chrome (privacy → DOCX upload → analysis → **live project44 Greenhouse URL** → fit report → answers → tailoring → PDF/Word download → history).
- Exported PDFs and Word files inspected visually (and rendered through LibreOffice) and re-read programmatically; text extracts cleanly in pdf.js, Apple PDFKit and stricter extractors.
- Retrieval against live Greenhouse, Lever and Ashby postings; Indeed correctly reported as blocked; SSRF defences tested against loopback, private ranges, metadata endpoints, encoded IPs, IPv6-mapped addresses, redirects, DNS rebinding, oversized and decompression-bomb responses.
- The screening pipeline against real Claude, in the real UI, on a copy of real data: two real jobs compared with their earlier suits (must-haves proven up or level, the gap the file shows down, more evidence and numbers on the page), and a separate judge with a different prompt preferred the new resume in 4 of 4 blind comparisons, both orders. See [docs/SCREENING.md](docs/SCREENING.md). It has not been tested against any employer's real screening system.
- 250 automated tests (gap engine edge cases and `gap-v3` safeguards, the screening panel, pagination and page fitting, parsing, persistence/versioning, history, deletion, export, SSRF, AI failures/timeouts/cancellation, server security and the end-to-end workflow) plus 3 opt-in live tests.

## Known limitations

- **Job pages:** sites that require sign-in, show CAPTCHAs or block bots can’t be read (by design). Pages that build their content entirely in JavaScript and have no public posting data need the paste fallback. There is no headless-browser rendering.
- **Scanned resumes:** no OCR; paste the text instead.
- **Two-column PDFs** are read column by column; check the extracted profile.
- **Plan limits:** heavy use in one sitting can hit the 5-hour limit; operations fail cleanly and can be retried after the reset.
- **Word files reflow:** the PDF's page breaks are exact; Word lays out its own pages with Georgia/Calibri (slightly narrower than the PDF faces), with the same keep-together rules.
- **Fitting cuts only at generation:** a resume you edit is never trimmed; re-rendering may tighten spacing and type slightly to keep its page budget, and the editor warns if your edits run longer.
- **Edits are yours:** manual edits to generated documents aren’t re-fact-checked.
- **Gap score** is an explainable estimate of evidenced requirement coverage, not a probability of getting an interview.

## Hosted version

`PERFECT_SUIT_MODE=hosted` turns the same code into a service other people sign in to. It has accounts (scrypt passwords, `HttpOnly`/`SameSite=Strict` session cookies), a separate database and folder per person, and the AI service you choose on your key: the Claude API or any OpenAI-compatible service, never Claude Code. Each account gets a daily AI allowance, and AI work needs a paid pass of 14 days, 1 month or 3 months, with no free trial. You add passes with the admin command, or sell them through Dodo Payments once you set it up. Sign-in and costly requests are rate-limited, and only your public HTTPS origin is answered. Nothing that reaches into a computer's own folders exists in this mode. It refuses to start without its secrets. A Dockerfile is included. Setup, every setting, the security model and what stays your responsibility (privacy policy, backups, spend limits) are in **[docs/HOSTING.md](docs/HOSTING.md)**.
