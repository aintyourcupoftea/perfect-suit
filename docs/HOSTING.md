# Hosting Perfect Suit for other people

Perfect Suit has two modes.

| | **Local** (default) | **Hosted** (`PERFECT_SUIT_MODE=hosted`) |
|---|---|---|
| Who uses it | One person, on their own computer | Many people, each with an account |
| AI | Their own Claude Code and subscription, or the Claude API with their own key (Settings → *AI connection*) | The Claude API on **your** key only; Claude Code is never used |
| Data | The local data folder, profiles | One folder and database per account, under `users/<id>/` |
| Network | Loopback only (127.0.0.1) | Any interface, behind your HTTPS proxy |
| Folders, Finder, Downloads, profiles, diagnostics, AI connection | Available | Not registered at all (404) |

Nothing about local mode changes when hosted mode exists: `npm start` and the launchers work exactly as before.

Anthropic's terms allow a Claude subscription only for the person's own use, so a hosted server must use an API key, and the key's account pays for everyone's requests.

## What you need

- A Claude API key from [platform.claude.com](https://platform.claude.com), ideally in a workspace of its own with a **spend limit** set.
- A domain and HTTPS. The server speaks plain HTTP and expects a TLS-terminating proxy in front of it (Caddy, nginx, a cloud load balancer, Fly.io, Render and similar).
- Docker, or Node 24+ on the server.
- A persistent volume for `/data` (accounts, every person's database and files).

## Configuration

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `PERFECT_SUIT_MODE` | yes | `local` | `hosted` |
| `PERFECT_SUIT_PUBLIC_ORIGIN` | yes | — | The address people use, e.g. `https://suit.example.com`. Must be `https://` with no path; only this host and origin are accepted. `http://localhost:…` is allowed for trying it out. |
| `ANTHROPIC_API_KEY_FILE` or `ANTHROPIC_API_KEY` | yes | — | Your Claude API key. Prefer the `_FILE` form (see *Secrets*). `PERFECT_SUIT_ANTHROPIC_API_KEY[_FILE]` takes precedence if set. |
| `PERFECT_SUIT_SECRET_FILE` or `PERFECT_SUIT_SECRET` | yes | — | At least 32 random characters (`openssl rand -base64 48`). Keys the hashes of session tokens and invite codes. Changing it signs everyone out and voids unused invites. |
| `PERFECT_SUIT_SIGNUP` | | `invite` | `open` (anyone), `invite` (a one-time code from the admin command), `closed` (accounts made by the admin command only) |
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
printf '%s' 'sk-ant-…your key…' > secrets/anthropic_api_key
openssl rand -base64 48 | tr -d '\n' > secrets/server_secret
chmod 600 secrets/*

docker run -d --name perfect-suit --restart unless-stopped \
  -p 127.0.0.1:7848:7848 \
  -e PERFECT_SUIT_PUBLIC_ORIGIN=https://suit.example.com \
  -e PERFECT_SUIT_TRUST_PROXY=1 \
  -e ANTHROPIC_API_KEY_FILE=/run/secrets/anthropic_api_key \
  -e PERFECT_SUIT_SECRET_FILE=/run/secrets/server_secret \
  -v "$PWD/secrets:/run/secrets:ro" \
  -v perfect-suit-data:/data \
  --read-only --tmpfs /tmp \
  --cap-drop ALL --security-opt no-new-privileges \
  perfect-suit
```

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

An invite link can carry the code: `https://suit.example.com/?invite=CODE` fills it in on the sign-up form. There is no email sending: password resets go through you. People delete their own accounts in Settings, which removes their folder and database at once.

## Security model

- **Accounts:** scrypt password hashes (per-password salt, parameters stored with the hash), at least 12 characters. Unknown emails take as long to reject as wrong passwords, and both get the same answer.
- **Sessions:** a random 256-bit token in a `__Host-` cookie that is `HttpOnly`, `Secure` and `SameSite=Strict`. The server stores only an HMAC of the token, so a copy of `auth.db` can't be used to sign in. Changing the password ends every other session.
- **Requests:** the `Host` must be the public origin's. State-changing requests must carry that `Origin`, must not be cross-site, and must carry the app's own header, which forces a CORS preflight the server never approves. Responses carry a strict Content-Security-Policy (no inline or third-party scripts), `frame-ancestors 'none'`, HSTS, `nosniff` and `no-referrer`.
- **Isolation:** each account has its own SQLite database and files, opened only for that account's requests, so no query can reach another person's data. Tests check this, along with "every API route needs a session" and "no local-only route exists".
- **Limits:** sign-in attempts per IP and per email, sign-ups per IP, overall requests per account, plus tighter limits on uploads, job-link fetches and previews. Daily AI allowances are stored in `auth.db`, so they survive restarts. Requests are counted when made, so failing requests can't be repeated for free.
- **Job links:** fetched by the server through the SSRF-safe fetcher: no private, loopback or metadata addresses, through redirects and DNS rebinding.
- **The API key** is read from a file or the environment at start, then removed from `process.env` so nothing loaded later can read it. It is never logged, put in a status or sent to a browser. Problems with your API account (an invalid key, no credit) reach people only as "The AI service is unavailable right now"; the server log names the cause for you. **Use `_FILE` secrets:** a variable passed with `-e` stays readable to anyone who can `docker exec` into the container (`/proc/1/environ`), however the app treats it.
- **The browser** gets minified code, no source maps (the server refuses to serve `.map` files), no diagnostics and no paths. Anyone can open developer tools in their own browser: that is fine, because nothing secret is ever sent to it.

## What you are responsible for

- **A privacy policy and terms.** The in-app notice says what the app does. It doesn't name you, your jurisdiction or your retention promises. People's resumes are personal data, so check what your law (e.g. GDPR) requires of you.
- **Backups** of the `/data` volume. Stop the container, or use a filesystem snapshot, so the SQLite files are consistent.
- **Cost.** Set a spend limit on the API key's workspace. Keep `PERFECT_SUIT_SIGNUP=invite` unless you want strangers spending your credit; the daily allowance caps each account, not the number of accounts.
- **Updates:** rebuild the image regularly for Node and dependency security fixes.
- **One server process.** Rate limits and open databases live in memory, so run a single replica. Scaling out would need a shared rate limiter and session store.

## Before you open it to people

Run the live API check once with your key. It costs a few cents and proves the API accepts what the app sends: the largest structured-output schema, adaptive thinking, prompt caching and the refusal fallbacks together.

```bash
ANTHROPIC_API_KEY=sk-ant-… npm run test:live:api
```

If the API ever refuses a request for a reason the app has no code for, people see "try again" and the server log has a `Claude API refused …` line with the API's own message.

## Trying hosted mode on your computer

```bash
npm run build
PERFECT_SUIT_MODE=hosted PERFECT_SUIT_PUBLIC_ORIGIN=http://localhost:7900 PERFECT_SUIT_PORT=7900 \
PERFECT_SUIT_HOST=127.0.0.1 PERFECT_SUIT_SIGNUP=open PERFECT_SUIT_DATA_DIR=/tmp/ps-hosted \
ANTHROPIC_API_KEY=sk-ant-… PERFECT_SUIT_SECRET="$(openssl rand -base64 48)" \
npm run serve:hosted
```

Open http://localhost:7900. Over plain HTTP the cookie can't be `Secure`, so this is for trying it only.
