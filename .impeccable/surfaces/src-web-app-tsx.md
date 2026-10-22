---
version: 1
slug: "src-web-app-tsx"
primary_target: "src/web/App.tsx"
related_targets: ["src/web/index.html"]
---

# Surface brief — The Perfect Suit app (all routes)

Scope: the whole local web app (dashboard, profile, tailoring workspace/fit report, results, history, settings, onboarding). Visitor mode: Operate.
Audience & job: the owner, job-hunting in the evening on a 13-inch MacBook Air in lower light; measures a role, answers a few questions, tailors only within their limit.
Proof/content: real profile data, real gap math, real documents; demo content is the fictional Jordan Reyes fixture, labelled as such.
Constraints: encouraging-coach voice; "Tailor My Suit" and "This suit is currently out of stock." are fixed copy; WCAG 2.2 AA; reduced motion honoured.

## Direction contract

THESIS: Objective typography on a visible grid — measuring a person against a role with Swiss precision, in a dim evening workspace. Refuses the category default of white SaaS cards, match-score rings and keyword chips.

OWN-WORLD: Graphite night ground in three tonal steps (#121417 / #181A1E / #202328), warm off-white ink #EDEBE5, secondary ink #A3A6AC. One committed signal: chalk yellow #F2C230, used as flat fields (primary action, the limit line, focus), never as glow. Muted red #E5484D only for out-of-stock and errors; quiet sage #7FB89A only for "met". Paper-white #FBFAF7 sheets carry the documents in their true print faces (Source Serif 4 / Source Sans 3). Schibsted Grotesk throughout, flush left, ragged right, weight contrast 800 vs 400, tabular figures. Hairline 1px rules instead of boxes, square corners, no shadows except under paper sheets. Authored SVG evidence marks on a fixed size ramp by weight.

STORY: At a glance the user sees how well their evidenced experience fits a role and why, in numbers they can inspect; answers the few questions that matter; tailors only within the limit; out-of-range roles get a growth plan, not a disguise.

FIRST VIEWPORT: Fit report. Columns 1–5: job title and company (24px), the gap figure at ~9rem weight 800 with "%" at half size, the band word beneath. Columns 6–12: the decision sentence (20px) and either the yellow flat "Tailor My Suit" field or the open questions. Full width below: the measure strip — 0–100 with ticks every 10, yellow limit mark, range bracket, solid score marker. Then the requirement ledger in ruled columns (mark · requirement · importance · weight share · evidence). Dashboard: one 8-column job input with the yellow action, profile column, numbered suit index with mini strips on the same scale.

FORM: Swiss International Typographic Style (Müller-Brockmann grid systems, Zurich concert posters), candidate 7 of my 7 grounded list, seed key a7c6e04d. Raises: fixed weight ramp of mark sizes (star atlas); one shared measure scale everywhere (botanical folio); hairline-ruled dense ledgers (high-density web); your own answers as a distinct mark layer (convention catalog); numbered suits, index as map (record-label catalog); one control re-sorts everything live — the limit slider (type specimen).
Signature interaction: hovering or focusing a ledger row lights its segment in the gap-composition bar and vice versa; dragging the limit in Settings re-sorts saved fittings live. Motion grammar: short ease-out slides along the grid (160–220ms), the score marker draws in along the measuring scale once on reveal (adapted from a count-up of the figure: a counting number showed a wrong value whenever animation frames stalled — PRODUCT principle “Truth over polish”; the figure is always the true value), stage lines draw left to right as work completes; nothing bounces or glows.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
