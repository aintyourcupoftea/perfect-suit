---
version: 1
slug: "src-web-app-tsx"
primary_target: "src/web/App.tsx"
related_targets: ["src/web/index.html","src/web/components/Shell.tsx"]
---

# Surface brief — The Perfect Suit app (all signed-in routes)

Scope: every screen after sign-in: dashboard, profile, tailor and fit report, suits and history, plans, settings, onboarding, profiles; the hosted sign-in screen shares the shell's look. Visitor mode: Operate.
Audience & job: paying job seekers (hosted) and the owner (local), in the evening on a laptop; they measure a role, answer a few questions, and tailor only within their limit.
Proof/content: real profile data, real gap math, real documents; demo content is the fictional Jordan Reyes fixture, labelled as such.
Constraints: encouraging-coach voice; "Tailor My Suit" and "This suit is currently out of stock." are fixed copy; WCAG 2.2 AA in both themes; matched light and dark pair with the existing toggle; reduced motion honoured; fonts self-hosted. The user rejected the survey-sheet look as not premium, wrong for a resume tool (the map theme), dull and cluttered, and chose the category standard with Teal as the quality bar.

## Direction contract

THESIS: Perfect Suit looks like the best product in its category: a bright, calm resume tool where the measured gap and the honest verdict are always in plain view and each screen has one obvious next step. Refuses themed costumes (maps, sheets, terrain) and clutter.

OWN-WORLD: Cool grey canvas (#f6f7fb) with white panels, 12px corners, hairline borders and soft offset shadows; indigo (#4f46e5) for the one primary action, selection, focus and the score; indigo wash (#eef0ff) for highlighted panels; green, amber and red only for evidence and verdicts. Archivo at normal width throughout, 700 headings with tight tracking; pill tags; lucide icons. Night: deep navy (#0b1020) with tonal panels and indigo #818cf8.

STORY: Signed in, the visitor sees where they are, what is waiting, and the next step; a fit report reads verdict first, then the reasons, then the questions.

FIRST VIEWPORT: White sidebar (brand, account, nav with an indigo-wash active item, activity, AI and pass status, theme switch); dashboard: greeting, the job box as the primary task, then jobs waiting with gap bars and recent suits. Signature move: the gap ring and gap bar on one 0–100 scale with the limit as a tick, wherever a job appears.

FORM: the category standard (the standing exit), chosen by the user over the roll's airport wayfinding and the bespoke-tailoring pick; quality bar Teal. seed:d3ccb0e905cf70db

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
