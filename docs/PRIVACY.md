# Privacy and data handling

Perfect Suit is local software that uses a cloud AI model. This page lists exactly what leaves your Mac, what stays, and what deletion does.

## What is sent to Claude, per step

All AI requests go through the Claude Code installed on your Mac, signed in with your own Claude account, to Anthropic. Nothing is sent anywhere else — no analytics, telemetry or third-party services. Claude Code’s own non-essential traffic (usage metrics, error reports, update checks) is switched off for these requests.

| Step | Sent | Not sent |
|---|---|---|
| Resume analysis — reading | The extracted text of your resume (not the file) | — |
| Resume analysis — assessment | The extracted profile and resume text with **email, phone and profile links replaced by placeholders**; name withheld | Contact details |
| Job reading | The job description text you fetched or pasted | Your profile |
| Fit measurement | The job’s requirements and your profile: roles, bullets, projects, education, skills, your saved answers | Name, email, phone, links |
| Tailoring | The job, the fit results and the same profile view | Name, email, phone, links (added to documents by the app) |
| Fact-check | The drafted document text and the same profile view | Name and contact details |
| Screening panel | The job's requirements and the resume's extracted text, with name, email, phone and links removed | Your profile, your answers, the cover letter |
| Revision pass | The drafted resume text, what the panel couldn't find, and the same profile view | Name and contact details |
| “Send a test request” (Settings) | A fixed test sentence | Any personal data |

Job pages are fetched by your Mac directly from the employer’s or job board’s site; Anthropic is not involved in that.

## Retention at Anthropic

Requests made through Claude Code on Free, Pro and Max plans follow your Claude account’s settings ([Claude Code data usage](https://code.claude.com/docs/en/data-usage)):

- with “Help improve Claude” **off**: kept 30 days;
- with it **on**: kept up to 5 years and may be used for model training.

Change it at [claude.ai/settings/data-privacy-controls](https://claude.ai/settings/data-privacy-controls). Perfect Suit runs Claude Code with `--no-session-persistence`, so no transcripts of these requests are written under `~/.claude/projects` on your computer.

## What is stored on your computer

In your system’s private app-data folder: `~/Library/Application Support/Perfect Suit/` on a Mac, `%LOCALAPPDATA%\Perfect Suit\` on Windows, `~/.local/share/perfect-suit/` on Linux. On a Mac and Linux the folder and files are readable only by your user account (permissions 700/600). Windows has no such file modes; there the folder sits in your user profile, which Windows already limits to your account and administrators, and in *Local* AppData, which is not copied to other machines with a roaming profile.

- your uploaded resume files and their extracted text;
- profile versions and revisions, including your answers;
- job descriptions you analysed and their analyses;
- tailored documents (all revisions) and their PDF and Word files;
- settings, and diagnostics that record only task names, timings and error codes.

Each profile (Profiles in the sidebar) keeps all of the above separately: the first in the folder itself, any others in their own `workspaces/<id>/` folder inside it, listed in `workspaces.json`. A profile never reads another’s data, and a new one starts with nothing but a few copied preferences (model, documents, gap limit).

Suits you save with "Save to folder" are written outside that folder, where you chose in Settings → *Saved suits* (by default `~/Documents/Perfect Suit/`): the resume and cover letter PDFs and the job posting's text. They are ordinary files of yours, with no special permissions, and deleting a suit or your data in Perfect Suit does not remove them. *Tidy Downloads* reads your Downloads folder only when you ask it to, and only moves files named the way Perfect Suit names them.

Server logs (in the window Perfect Suit runs in) contain request outcomes and error codes, never resume or job text, prompts or AI output.

## Deleting

| Action | Removes |
|---|---|
| Delete a suit (History or the suit page) | Its documents, all revisions, its PDF/Word files, and the job analysis behind it (unless another suit still uses it) |
| Clear history | Every suit, file and associated job analysis; your profile stays |
| Discard a job (fit report) | That job description and analysis |
| Delete a resume version (My Profile) | The uploaded file and the profile built from it (suits keep their own snapshot) |
| Settings → Delete all my data | Everything above for the active profile, plus its settings and diagnostics, then compacts the database; other profiles are untouched |
| Profiles → delete a profile (not the active one) | That profile’s whole database and files, and its entry in the profile list |

Deleted rows are overwritten in the database (SQLite `secure_delete`) and the write-ahead log is checkpointed. Limits: copies in backups (Time Machine, cloud sync of your Library folder) are outside the app, and Anthropic’s copies of earlier requests follow your account’s retention settings above. To remove everything for every profile by hand, quit the app and delete the folder. None of these actions touch suits you saved to a folder: delete those in Finder or File Explorer like any other file.

## Security summary

The server listens only on 127.0.0.1, rejects requests addressed to other host names, from other websites, or without the app’s request header, and serves a strict Content Security Policy. Claude runs with no tools, no plugins, no project files or settings, in an empty folder, with an environment that excludes API keys. Job links are fetched through a client that refuses private and local network addresses (including cloud metadata endpoints) at every redirect and DNS answer. See [ARCHITECTURE.md](ARCHITECTURE.md) §5.
