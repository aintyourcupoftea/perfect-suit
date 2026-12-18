# Hosting Perfect Suit for other people

Perfect Suit has two modes.

| | **Local** (default) | **Hosted** (`PERFECT_SUIT_MODE=hosted`) |
|---|---|---|
| Who uses it | One person, on their own computer | Many people, each with an account |
| AI | Their own Claude Code and subscription, the Claude API with their own key, or any OpenAI-compatible service (Settings → *AI connection*) | The service **you** choose, on **your** key: the Claude API, or any OpenAI-compatible service (OpenAI, OpenRouter, Groq, Gemini, your own model server…). Claude Code is never used |
| Paying | Nothing: their own AI account pays | A pass of 14 days, 1 month or 3 months before any AI work, with no free trial (see *Plans and payments*) |
| Data | The local data folder, profiles | One folder and database per account, under `users/<id>/` |
| Network | Loopback only (127.0.0.1) | Any interface, behind your HTTPS proxy |
| Folders, Finder, Downloads, profiles, diagnostics, AI connection | Available | Not registered at all (404) |

Nothing about local mode changes when hosted mode exists: `npm start` and the launchers work exactly as before.

Anthropic's terms allow a Claude subscription only for the person's own use (and the same goes for a ChatGPT subscription), so a hosted server uses an API key, and the key's account pays for everyone's requests.

## What you need

- An API key for the AI service you choose: a Claude API key from [platform.claude.com](https://platform.claude.com), or a key from OpenAI, OpenRouter or another service. Give it a **spend limit**, ideally in a project or workspace of its own.
- A domain and HTTPS. The server speaks plain HTTP and expects a TLS-terminating proxy in front of it (Caddy, nginx, a cloud load balancer, Fly.io, Render and similar).
- Docker, or Node 24+ on the server.
- A persistent volume for `/data` (accounts, every person's database and files).

## Configuration

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `PERFECT_SUIT_MODE` | yes | `local` | `hosted` |
| `PERFECT_SUIT_PUBLIC_ORIGIN` | yes | — | The address people use, e.g. `https://suit.example.com`. Must be `https://` with no path; only this host and origin are accepted. `http://localhost:…` is allowed for trying it out. |
| `PERFECT_SUIT_AI_PROVIDER` | | `anthropic-api` | `anthropic-api` (the Claude API) or `openai-compatible` (any service that speaks OpenAI's Chat Completions format) |
| `PERFECT_SUIT_AI_API_KEY_FILE` or `PERFECT_SUIT_AI_API_KEY` | yes | — | The service's API key. Prefer the `_FILE` form (see *Security model*). For the Claude API, `ANTHROPIC_API_KEY[_FILE]` works too. |
| `PERFECT_SUIT_AI_BASE_URL` | for `openai-compatible` | — | The service's address: `https://api.openai.com/v1`, `https://openrouter.ai/api/v1`, `https://api.groq.com/openai/v1`, `https://generativelanguage.googleapis.com/v1beta/openai`… Must be `https://`. For the Claude API, an optional Anthropic-compatible gateway. |
| `PERFECT_SUIT_AI_MODEL` | for `openai-compatible` | — | The model for everything, as the service names it (e.g. an OpenRouter `vendor/model` id). For the Claude API it replaces `claude-sonnet-5-5`. |
| `PERFECT_SUIT_AI_MODEL_THOROUGH`, `PERFECT_SUIT_AI_MODEL_FAST` | | the main model | The models behind the *Thorough* and *Fast* choices in Settings (for the Claude API: Opus and Haiku) |
| `PERFECT_SUIT_AI_SERVICE_NAME` | | from the address | The name people see in the privacy notice and status, e.g. `OpenAI` |
| `PERFECT_SUIT_AI_REASONING_EFFORT` | | `0` | `1` sends the effort setting as `reasoning_effort`, for reasoning models that accept it |
| `PERFECT_SUIT_AI_ALLOW_HTTP` | | `0` | `1` allows a plain-http address, only for a model server on a private network (e.g. `http://ollama:11434/v1` in the same Docker network) |
| `PERFECT_SUIT_AI_KEYLESS` | | `0` | `1` for a service that needs no key (such as a private model server) |
| `PERFECT_SUIT_SECRET_FILE` or `PERFECT_SUIT_SECRET` | yes | — | At least 32 random characters (`openssl rand -base64 48`). Keys the hashes of session tokens and invite codes. Changing it signs everyone out and voids unused invites. |
| `PERFECT_SUIT_SIGNUP` | | `invite` | `open` (anyone), `invite` (a one-time code from the admin command), `closed` (accounts made by the admin command only) |
| `PERFECT_SUIT_PLANS` | | `on` | `on`: AI work needs a pass, with no free trial (see *Plans and payments*). `off`: every account can use it within the daily allowance |
| `PERFECT_SUIT_PRICE_14D`, `PERFECT_SUIT_PRICE_1M`, `PERFECT_SUIT_PRICE_3M` | | `25`, `39`, `89` | The prices people see, without a currency sign (`11.99`). With online payment, Dodo Payments charges its products' prices, so keep them the same |
| `PERFECT_SUIT_PLAN_CURRENCY` | | `USD` | A three-letter currency code. Another currency needs all three prices set |
| `PERFECT_SUIT_BILLING_CONTACT` | | — | An email address the Plans page gives for buying a pass by hand, and for payment problems |
| `PERFECT_SUIT_DODO_MODE` | for online payment | — | `test` or `live` |
| `PERFECT_SUIT_DODO_PRODUCT_14D`, `PERFECT_SUIT_DODO_PRODUCT_1M`, `PERFECT_SUIT_DODO_PRODUCT_3M` | for online payment | — | The Dodo Payments product id (`pdt_…`) of each plan, in that mode |
| `PERFECT_SUIT_DODO_API_KEY_FILE` or `PERFECT_SUIT_DODO_API_KEY` | for online payment | — | Dodo Payments' API key for that mode |
| `PERFECT_SUIT_DODO_WEBHOOK_SECRET_FILE` or `PERFECT_SUIT_DODO_WEBHOOK_SECRET` | for online payment | — | The webhook's signing secret (`whsec_…`) |
| `PERFECT_SUIT_GOOGLE_CLIENT_ID`, `PERFECT_SUIT_GITHUB_CLIENT_ID`, `PERFECT_SUIT_LINKEDIN_CLIENT_ID` | | — | Offer "Continue with Google", GitHub or LinkedIn: the OAuth client id of the app you registered with that provider (see [Sign in with Google, GitHub or LinkedIn](#sign-in-with-google-github-or-linkedin)) |
| `PERFECT_SUIT_GOOGLE_CLIENT_SECRET_FILE` or `PERFECT_SUIT_GOOGLE_CLIENT_SECRET` (and `_GITHUB_`, `_LINKEDIN_`) | with its client id | — | That app's client secret |
| `PERFECT_SUIT_DAILY_AI_CALLS` | | `60` | AI requests per account per UTC day. Reading a resume takes 2, measuring a job 2, and a tailored suit about 3 to 5 (writing, screening reads, fact-check); a later screening run takes 1. |
| `PERFECT_SUIT_USER_PARALLEL` | | `2` | AI requests one account may run at once |
| `PERFECT_SUIT_MAX_PARALLEL` | | `4` | AI requests the whole server runs at once (1 to 8) |
| `PERFECT_SUIT_MAX_USERS` | | `1000` | Sign-up stops at this many accounts |
| `PERFECT_SUIT_SESSION_DAYS` | | `14` | A sign-in lasts this long without use, and never more than 30 days |
| `PERFECT_SUIT_TRUST_PROXY` | | `false` | Set when behind a proxy so rate limits see real client addresses: `true`, a hop count (`1`), or proxy addresses/CIDRs (`10.0.0.0/8`) |
| `PERFECT_SUIT_DATA_DIR` | | `/data` in the image | Where accounts and data live |
| `PERFECT_SUIT_PORT` / `PORT` | | `7848` | Listening port |

The server refuses to start if any required setting is missing or unsafe, such as a non-HTTPS public origin or a short secret.

## Run it with Docker

```bash
docker build -t perfect-suit .

# Secrets as files, readable only by you
mkdir -p secrets && chmod 700 secrets
printf '%s' 'sk-…your key…' > secrets/ai_api_key
openssl rand -base64 48 | tr -d '\n' > secrets/server_secret
chmod 600 secrets/*

docker run -d --name perfect-suit --restart unless-stopped \
  -p 127.0.0.1:7848:7848 \
  -e PERFECT_SUIT_PUBLIC_ORIGIN=https://suit.example.com \
  -e PERFECT_SUIT_TRUST_PROXY=1 \
  -e PERFECT_SUIT_AI_API_KEY_FILE=/run/secrets/ai_api_key \
  -e PERFECT_SUIT_SECRET_FILE=/run/secrets/server_secret \
  -v "$PWD/secrets:/run/secrets:ro" \
  -v perfect-suit-data:/data \
  --read-only --tmpfs /tmp \
  --cap-drop ALL --security-opt no-new-privileges \
  perfect-suit
```

That uses the Claude API. For another service, add its address and model, for example OpenRouter:

```bash
  -e PERFECT_SUIT_AI_PROVIDER=openai-compatible \
  -e PERFECT_SUIT_AI_BASE_URL=https://openrouter.ai/api/v1 \
  -e PERFECT_SUIT_AI_MODEL=vendor/model-name \
```

Changing the service (or its address) later asks everyone to read and accept the privacy notice again before their next AI request, because their resumes will go somewhere new.

The image runs as the unprivileged `node` user, keeps its code read-only, and has a health check on `/api/health`. Publish the port on `127.0.0.1` only and let your proxy terminate TLS. A minimal Caddyfile:

```
suit.example.com {
  reverse_proxy 127.0.0.1:7848
}
```

Without Docker: `npm ci && npm run build`, set the variables above, then `npm run serve:hosted`.

## Accounts

The admin command (`npm run admin -- …` outside Docker) uses the same `PERFECT_SUIT_DATA_DIR` and server secret as the server, and works while it runs:

```bash
docker exec perfect-suit node --disable-warning=ExperimentalWarning src/server/hosted/admin.ts invite 14 "for Priya"   # one-time code, valid 14 days
docker exec perfect-suit node --disable-warning=ExperimentalWarning src/server/hosted/admin.ts create-user ana@example.com
docker exec perfect-suit node --disable-warning=ExperimentalWarning src/server/hosted/admin.ts reset-password ana@example.com
docker exec perfect-suit node --disable-warning=ExperimentalWarning src/server/hosted/admin.ts disable ana@example.com
docker exec perfect-suit node --disable-warning=ExperimentalWarning src/server/hosted/admin.ts users
```

Before signing in, people see a front page at `/`: what Perfect Suit does, shown with a sample fit report built from the fictional test resume and job and labelled as a sample, then how it works, the passes with their prices, and common questions. Signing in is at `/signin` and creating an account at `/signup` (with `PERFECT_SUIT_SIGNUP=closed` the front page offers sign-in only). The front page makes no claims beyond what the app does: no testimonials, customer logos or results.

An invite link can carry the code: `https://suit.example.com/?invite=CODE` (or `/signup?invite=CODE`) opens the sign-up form with it filled in. There is no email sending: password resets go through you. People delete their own accounts in Settings, which removes their folder and database at once.

### Sign in with Google, GitHub or LinkedIn

Each provider you set up adds a "Continue with …" button above the email form. People can use it to create an account (following `PERFECT_SUIT_SIGNUP`: with `invite`, the sign-up page passes their invite code along; with `closed`, it signs in only accounts that already exist) or to sign in. An account made this way has no password; its owner can add one in Settings, and connect or disconnect providers there, but never remove the last way in.

Register an app with each provider you want, using your public origin, and give it exactly this redirect (callback) address:

| Provider | Where to register | Redirect address | What to turn on |
|---|---|---|---|
| Google | Google Cloud console → APIs & Services → Credentials → *Create OAuth client ID* (Web application). Set up the OAuth consent screen first. | `https://suit.example.com/auth/google/callback` | Scopes `openid` and `email` only. Publish the consent screen (out of "Testing") before opening to the public. |
| GitHub | GitHub → Settings → Developer settings → *OAuth Apps* → New OAuth App | `https://suit.example.com/auth/github/callback` | Nothing else: the app asks for `user:email` to read the primary, verified address. |
| LinkedIn | LinkedIn Developers → *Create app*, then Products → add **Sign In with LinkedIn using OpenID Connect** | `https://suit.example.com/auth/linkedin/callback` (under Auth → Authorized redirect URLs) | Scopes `openid` and `email`. |

Then pass the client id as `PERFECT_SUIT_<PROVIDER>_CLIENT_ID` and the secret as a file (`PERFECT_SUIT_<PROVIDER>_CLIENT_SECRET_FILE`). A client id without its secret, or a secret without its id, stops the server at start. For trying it on your computer, register `http://localhost:7848/auth/<provider>/callback` as well: Google and GitHub accept `localhost` addresses over plain HTTP.

How accounts are matched:
- The provider's own id for the person is what signs them in, so changing their email at Google later doesn't matter.
- Only an email the provider says is verified is used. Without one (some GitHub and LinkedIn accounts), the sign-in stops and asks them to verify it there.
- A new provider is linked to an existing account by email only if that account's email was itself proven by a provider. Accounts made with an email and password never had their email checked, so a provider sign-in with the same address is refused and the person is told to sign in with their password and connect the provider in Settings. This stops anyone from making a password account with someone else's address and waiting for them to arrive through Google.

## Plans and payments

Passes are on by default. Every AI request needs one, and there is no free trial. Without a pass, people can still sign up, read the privacy notice and see the prices, which the front page and the sign-up form show to anyone.

- **Three passes:** 14 days, 1 month (30 days) and 3 months (90 days), one payment each, at US$25, US$39 and US$89 unless you set `PERFECT_SUIT_PRICE_…`. Nothing renews on its own.
- **Everything is included in each.** The passes differ only in length, and the daily allowance is the same for all.
- **Passes queue.** One bought while another runs starts when that one ends, so no days are lost.
- **When a pass ends,** nothing new starts that needs the AI: reading a resume, measuring a job, tailoring, screening. Everything the person made stays, to read, edit and download. Work already under way may finish within an hour of the end.
- **Accounts that existed before passes** keep their data and need a pass for new AI work. If you promised someone free use, give them a pass with `grant`.

### Before online payment: passes by hand

Until online payment is set up, the Plans page shows the prices and asks people to write to `PERFECT_SUIT_BILLING_CONTACT`. Take the payment however suits you (a bank transfer, UPI, a payment link), then add the pass:

```bash
docker exec perfect-suit node --disable-warning=ExperimentalWarning src/server/hosted/admin.ts grant ana@example.com 1m "paid by bank transfer"
docker exec perfect-suit node --disable-warning=ExperimentalWarning src/server/hosted/admin.ts grant ana@example.com 45 "pilot"   # any number of days
docker exec perfect-suit node --disable-warning=ExperimentalWarning src/server/hosted/admin.ts passes ana@example.com
docker exec perfect-suit node --disable-warning=ExperimentalWarning src/server/hosted/admin.ts end-pass ana@example.com "refunded"
```

A pass counts at once, without a restart, and `users` shows each account's pass.

### Online payment with Dodo Payments

[Dodo Payments](https://dodopayments.com) is the merchant of record: people pay on its own checkout page, and it handles tax and receipts and pays you out. Card details never reach your server; Dodo gets the person's email address with the checkout. Set it up in **test mode** first:

1. In Dodo Payments' dashboard, in test mode, create three products, each a **one-time payment** (not a subscription) at the same price as its plan, and copy their ids (`pdt_…`).
2. Create an API key.
3. Add a webhook endpoint at `https://suit.example.com/api/billing/webhook` that sends at least `payment.succeeded` and `refund.succeeded`. Add the dispute events too: they are written to the log. Copy the endpoint's signing secret (`whsec_…`).
4. Put the key and the secret in files, as with the AI key, and add the settings to the `docker run` command above (the `-e` lines go with the others):

```bash
printf '%s' '…api key…' > secrets/dodo_api_key
printf '%s' 'whsec_…' > secrets/dodo_webhook_secret
chmod 600 secrets/*

  -e PERFECT_SUIT_DODO_MODE=test \
  -e PERFECT_SUIT_DODO_PRODUCT_14D=pdt_… \
  -e PERFECT_SUIT_DODO_PRODUCT_1M=pdt_… \
  -e PERFECT_SUIT_DODO_PRODUCT_3M=pdt_… \
  -e PERFECT_SUIT_DODO_API_KEY_FILE=/run/secrets/dodo_api_key \
  -e PERFECT_SUIT_DODO_WEBHOOK_SECRET_FILE=/run/secrets/dodo_webhook_secret \
  -e PERFECT_SUIT_BILLING_CONTACT=help@suit.example.com \
```

5. Restart. The startup log should say `plans: on, paid through Dodo Payments in test mode`, and the Plans page says it is in test mode. Buy each plan with one of Dodo's test cards: the pass should appear and the log should say `Pass added`. Check that the address you come back to looks like `/plans/return?payment_id=…`: the page uses that id to confirm at once. (Without it, the webhook still adds the pass, and it shows after a reload.) Refund one in the dashboard, and that pass is taken back.
6. For real payments, repeat steps 1 to 3 in live mode (live products, keys and webhooks are separate from test ones), set `PERFECT_SUIT_DODO_MODE=live` and the live values, and restart.

How a payment becomes a pass:

- The checkout opens for the plan's own product, with the account's email filled in. Afterwards Dodo sends the person back to `/plans/return`.
- The pass is added once the payment has succeeded, either when the webhook arrives or when the browser confirms on its return, whichever comes first, and never twice for one payment. Before adding one, the server reads the payment back from Dodo's API and checks that it was for the plan's product, so a forged or replayed webhook adds nothing.
- If Dodo's API can't be reached, the webhook is answered with an error, so Dodo sends it again later.
- A full refund takes the pass back on its own. A partial refund keeps it (end it with `end-pass` if you mean to), and a dispute is only written to the log for you to decide.

**Before you take real payments,** check what Dodo Payments needs to approve your business. Merchant-of-record services usually review the website and expect public prices, terms of service, a refund policy, a privacy policy and a way to contact you. Perfect Suit doesn't write those for you. Check in test mode that the checkout's total, including any tax, matches what you mean to charge.

### What a pass can cost you

Price for the worst case: someone who uses the whole allowance every day of their pass. A 1-month pass then allows 30 × `PERFECT_SUIT_DAILY_AI_CALLS` requests (1,800 at the default 60). After a few real applications, work out your cost per request from your AI service's bill, and check that the worst case stays below the price after Dodo's fee. If it doesn't, lower the allowance or raise the prices. The Plans page tells people the allowance in requests and roughly how many applications it covers.

## Security model

- **Accounts:** scrypt password hashes (per-password salt, parameters stored with the hash), at least 12 characters. Unknown emails take as long to reject as wrong passwords, and both get the same answer.
- **Provider sign-in:** the OAuth authorization-code flow, run on the server; the browser never holds a provider token, and the tokens are dropped once the server knows who signed in. Each sign-in carries a random `state`, and a PKCE verifier for Google and GitHub, in a ten-minute `HttpOnly` `SameSite=Lax` cookie signed with a key derived from the server secret; a callback is accepted only with that cookie and matching state. Only the provider's id for the person and the verified email are stored. Connecting a provider, adding a first password, or deleting an account without a password needs a sign-in from the last ten minutes. The `/auth/…` routes sit outside `/api/` because the provider's redirect back is a cross-site navigation, which the API refuses.
- **Sessions:** a random 256-bit token in a `__Host-` cookie that is `HttpOnly`, `Secure` and `SameSite=Strict`. The server stores only an HMAC of the token, so a copy of `auth.db` can't be used to sign in. Changing the password ends every other session.
- **Requests:** the `Host` must be the public origin's. State-changing requests must carry that `Origin`, must not be cross-site, and must carry the app's own header, which forces a CORS preflight the server never approves. Responses carry a strict Content-Security-Policy (no inline or third-party scripts), `frame-ancestors 'none'`, HSTS, `nosniff` and `no-referrer`.
- **Isolation:** each account has its own SQLite database and files, opened only for that account's requests, so no query can reach another person's data. Tests check this, along with "every API route needs a session" and "no local-only route exists".
- **Limits:** sign-in attempts per IP and per email, sign-ups per IP, overall requests per account, plus tighter limits on uploads, job-link fetches and previews. Daily AI allowances are stored in `auth.db`, so they survive restarts. Requests are counted when made, so failing requests can't be repeated for free.
- **Job links:** fetched by the server through the SSRF-safe fetcher: no private, loopback or metadata addresses, through redirects and DNS rebinding.
- **Payments:** the webhook at `/api/billing/webhook` is the only route without a session, and it answers only when online payment is set up. It accepts only requests signed with your webhook secret in the last five minutes, and even then adds a pass only after reading the payment back from Dodo's API. The Dodo key and webhook secret are handled like the AI key. Every pass is checked on every request from `auth.db`, and requests that would start AI work without one are refused before anything is stored.
- **The API key** (whichever service, and Dodo's) is read from a file or the environment at start, then removed from `process.env` so nothing loaded later can read it. It is never logged, put in a status or sent to a browser. Problems with your AI account (an invalid key, no credit, an unknown model) reach people only as "The AI service is unavailable right now"; the server log names the cause for you. **Use `_FILE` secrets:** a variable passed with `-e` stays readable to anyone who can `docker exec` into the container (`/proc/1/environ`), however the app treats it.
- **The browser** gets minified code, no source maps (the server refuses to serve `.map` files), no diagnostics and no paths. Anyone can open developer tools in their own browser: that is fine, because nothing secret is ever sent to it.

## What you are responsible for

- **A privacy policy and terms.** The in-app notice says what the app does. It doesn't name you, your jurisdiction or your retention promises. People's resumes are personal data, so check what your law (e.g. GDPR) requires of you. If you sell passes, add terms of sale and a refund policy too. The front page's footer has no links to them yet: add yours before you take payments.
- **Backups** of the `/data` volume. Stop the container, or use a filesystem snapshot, so the SQLite files are consistent.
- **Cost.** Set a spend limit on the API key's account or project. With passes on, an account without one can't spend your credit, so `PERFECT_SUIT_SIGNUP=open` is reasonable; sign-ups are still limited per address and by `PERFECT_SUIT_MAX_USERS`. With `PERFECT_SUIT_PLANS=off`, keep `PERFECT_SUIT_SIGNUP=invite` unless you want strangers spending your credit: the daily allowance caps each account, not the number of accounts.
- **Updates:** rebuild the image regularly for Node and dependency security fixes.
- **One server process.** Rate limits and open databases live in memory, so run a single replica. Scaling out would need a shared rate limiter and session store.

## Before you open it to people

Run the live check once with your key and model. It costs a few cents and proves the service accepts what the app sends, including the largest structured-output schema.

```bash
# The Claude API
ANTHROPIC_API_KEY=sk-ant-… npm run test:live:api
# Any OpenAI-compatible service
PERFECT_SUIT_AI_BASE_URL=https://openrouter.ai/api/v1 PERFECT_SUIT_AI_MODEL=vendor/model-name \
PERFECT_SUIT_AI_API_KEY=sk-or-… npm run test:live:api
```

Services differ in what they accept. The app asks for a schema-constrained answer first. If the service refuses, it falls back to JSON mode, then to JSON described in the instructions. It also drops optional parameters the service refuses, and remembers those refusals for each model. Some services stop an answer at a small default length when no limit is sent. A cut-off answer is asked for again with room for the whole result, within whatever limit the service names. Each step is logged as `… refused a request shape …`. Whatever comes back is still checked against the same schemas as Claude's answers, with one corrective retry. A refusal the app can't work around reaches people as "try again", and the log has the service's own message (with any key removed).

**Models you run yourself** (Ollama, LM Studio, vLLM): give the model a context window of at least 32,000 tokens. Ollama's default is much smaller (set `OLLAMA_CONTEXT_LENGTH=32768` or more), and when a prompt doesn't fit, Ollama silently drops part of it rather than refusing. A resume is then only partly read, and the answers are wrong rather than failed.

**About other models:** Perfect Suit's instructions, including the truthfulness checks that stop it inventing experience, were written and tested with Claude. Other models may follow them less carefully. Try a few real resumes and read the suits before you open the service to people.

## Trying hosted mode on your computer

```bash
npm run build
openssl rand -base64 48 | tr -d '\n' > /tmp/ps-secret
PERFECT_SUIT_MODE=hosted PERFECT_SUIT_PUBLIC_ORIGIN=http://localhost:7900 PERFECT_SUIT_PORT=7900 \
PERFECT_SUIT_HOST=127.0.0.1 PERFECT_SUIT_SIGNUP=open PERFECT_SUIT_DATA_DIR=/tmp/ps-hosted \
PERFECT_SUIT_SECRET_FILE=/tmp/ps-secret ANTHROPIC_API_KEY=sk-ant-… \
npm run serve:hosted
```

Open http://localhost:7900 and create an account. Passes are on, so it opens on the Plans page. Give yourself one from another terminal, or start the server with `PERFECT_SUIT_PLANS=off` to try it without:

```bash
PERFECT_SUIT_DATA_DIR=/tmp/ps-hosted PERFECT_SUIT_SECRET_FILE=/tmp/ps-secret npm run admin -- grant you@example.com 1m
```

Over plain HTTP the cookie can't be `Secure`, so this is for trying it only.
