---
version: 1
slug: "src-web-app-tsx"
primary_target: "src/web/App.tsx"
related_targets: ["src/web/index.html"]
---

# Surface brief — The Perfect Suit app (all routes)

Scope: the whole local web app (dashboard, profile, tailoring workspace/fit report, results, history, settings, onboarding, profiles). Visitor mode: Operate.
Audience & job: the owner, job-hunting in the evening on a 13-inch MacBook Air; measures a role, answers a few questions, tailors only within their limit.
Proof/content: real profile data, real gap math, real documents; demo content is the fictional Jordan Reyes fixture, labelled as such.
Constraints: encouraging-coach voice; "Tailor My Suit" and "This suit is currently out of stock." are fixed copy; WCAG 2.2 AA in both themes; reduced motion honoured; fonts self-hosted (local, privacy-first). The user asked for a matched light and dark pair with a toggle, and found the previous Swiss graphite world austere, cold and flat.

## Direction contract

THESIS: Every role is terrain. The gap is drawn as elevation on a topographic sheet, the user's limit as a bold index contour, and the growth plan as a route down to it. Refuses white SaaS cards with score rings and the graphite-plus-one-accent console it replaces.

OWN-WORLD: Survey of India sheet colours. Woodland-green rail (#24412f) in both themes; map-white ground (#f5f7f1) by day, green-black (#121915) by night. Layer tints for gap: greens to the limit, buff to brown above. Contour sienna (#a2521f) for the limit contour and the primary action; water blue (#2b6a99) for links and selection; settlement red only for out of stock and errors. Archivo with its width axis: condensed display figures, normal-width UI. Soft 6px corners, white panels on the ground by day, tonal panels by night.

STORY: In one look the user sees how far a role sits from their evidence and why; answers what is open; tailors within the limit; out-of-range roles get a route, not a disguise.

FIRST VIEWPORT: Fit report. Green rail with nav. Columns 1–5: title, company, the gap figure at ~176px condensed 820 weight, band word beneath. Columns 6–12: the decision sentence (24px) and the sienna "Tailor My Suit" or the questions. Full width below: the terrain panel, a cross-section profile layer-tinted by gap, thin contours every 10, the 4px sienna index contour at the limit, a trig-point triangle at the score. Then the requirement ledger with evidence pills and the proving line from the profile.

FORM: Survey of India topographic sheet, candidate 4 of my 7 grounded list, seed:dfda4c637606206d. Raises: the verdict owns the first viewport alone (vertical feed); evidence hangs beside the requirement it proves (centre-rail edition); destructive actions isolated and focus-gated (developer console); dragging the limit moves the index contour on every strip live (type specimen).
Signature interaction: the terrain strip everywhere on one 0–100 scale, full on reports and mini in lists; the limit slider redraws every contour and re-sorts fittings live. Motion: the trig point settles onto the profile once (figures never count up); stage lines draw left to right; 160–220ms ease-out; nothing bounces.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
