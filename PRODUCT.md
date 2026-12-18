# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

delegated: TypeScript end to end — a React + Vite interface served by a local Fastify server on 127.0.0.1, SQLite (`node:sqlite`) storage, and the user's own Claude Code CLI as the AI provider. Chosen for one language, no native builds on any system, and a clean path to a hosted version later.

## Users

The owner, running their own job search on a MacBook Air. An ambitious professional who is willing to do extra work to close skill gaps and wants applications that are truthful and tailored rather than mass-produced. Sessions usually happen in the evening at home: focused but tired, in lower light, reading long documents on a 13-inch screen.

In hosted mode, also paying job seekers who find the front page, buy a pass and expect a product that looks worth the money: the same evening scene, often on a laptop, sometimes on a phone.

## Product Purpose

Turns one master resume into a precise, versioned professional profile, measures that profile against a specific job, and — only when the measured gap is within the user's limit (30% by default) — tailors a resume and cover letter that present genuine experience as strongly as possible, so that the file alone proves everything the person really has. Success: the user applies to fewer, better-fitting jobs with documents they would happily sign, and knows exactly what to build next for the roles still out of reach.

## Positioning

Measurement before tailoring. A deterministic, explainable gap score (importance weights, evidence coverage, mandatory prerequisites) decides eligibility — not the model — and every generated claim must trace back to the user's own record or their own answers. When a role is out of range the product says so plainly ("This suit is currently out of stock") and offers a growth plan instead of disguising the gap.

## Operating Context

- Single user, local only. The app runs at http://127.0.0.1:7848 and calls the user's own Claude Code installation (Pro subscription), so AI steps take tens of seconds to a few minutes and count toward the plan's usage limits.
- Inputs: PDF or DOCX resumes; job URLs (public ATS APIs, career pages) or pasted job descriptions.
- Outputs: real PDF and Word files that will be read by recruiters and applicant tracking systems. The document preview is a first-class surface, not an afterthought.
- Long-running work reports named stages, never invented percentages.
- Several pieces of AI work run side by side (four by default); the sidebar says what is under way and what has finished, and nothing stops when you leave its page.

## Capabilities and Constraints

- Resume analysis runs once per resume version; edits and answers create profile revisions; every application keeps the exact profile version it used.
- Requirement evidence states: demonstrated, partial, inferred, unknown, contradicted, and user-confirmed / limited / denied. Unknown is never treated as missing.
- The gap threshold is configurable (default 30%, inclusive). Mandatory prerequisites can block a role on their own.
- Terminology: a "suit" is a tailored application package (resume + cover letter, or either one alone when the person chooses); a "fitting" is the analysis of one job; "out of stock" means outside the threshold.
- Generated documents stay ATS-friendly: single column, real selectable text, real bullets, nothing hidden. Resumes run one to three pages, as the evidence needs.
- A blind panel reads each finished PDF the way big-company screeners do, must-haves first (docs/SCREENING.md). It only ever credits what is true and on the page, and it never promises an outcome.
- Hosted multi-user version (`PERFECT_SUIT_MODE=hosted`, docs/HOSTING.md): accounts, the operator's API key, and paid passes of 14 days, 1 month or 3 months. One payment each, no free trial, nothing renews on its own. When a pass ends, the person's work stays readable and downloadable; only new AI work stops.

## Brand Commitments

- Name: The Perfect Suit (short form: Perfect Suit). Primary action label: "Tailor My Suit".
- Required message when a role exceeds the threshold: "This suit is currently out of stock."
- Voice: an encouraging coach — warm, motivating and growth-oriented, while candid about gaps and never inflating qualifications.
- The tailoring metaphor informs language and structure but never becomes a gimmick.
- Look: the category standard for resume tools, done with care: clean white surfaces, an indigo accent, the real product UI shown with clearly labelled fictional samples, at the level of polish of Teal (tealhq.com) but never its brand. Chosen by the owner on 2026-12-11 after rejecting a map-themed look as not premium, dull and cluttered.

## Evidence on Hand

No testimonials, customers, usage metrics or press exist, and none may be invented. Development and demo content uses a clearly fictional sample resume (`test/fixtures/resume-jordan-reyes.txt`) and a fictional job posting (`test/fixtures/job-northstar-backend.txt`).

## Product Principles

1. Truth over polish: never fabricate or exaggerate; show uncertainty instead of hiding it.
2. Measure, then cut: every decision is explainable in numbers the user can inspect.
3. Growth is the path: gaps arrive with concrete next steps, framed as a plan rather than a verdict.
4. The document is the product: previews and exports get first-class craft.
5. Local and private by default: say plainly what leaves the machine, where it goes and why.

## Accessibility & Inclusion

WCAG 2.2 AA contrast and full keyboard operation (brief requirement); comfortable long-form reading in low light; honours reduced-motion preferences.
