# Hyperframes Composition Brief: The Perfect Suit

## Objective
Create a 30-second launch-style brag video for The Perfect Suit.

## Output
- Composition directory: `brag-output/composition/`
- Rendered video: `brag-output/brag.mp4`
- Format: landscape, 1920x1080, 30fps
- Duration: 30s (user-requested)

## Source Material
- Project root: /Users/amu/dev/JobSuitAIProMAX
- Primary files read: README.md, PRODUCT.md, DESIGN.md, src/web/components/marks.tsx, src/web/pages/Fitting.tsx, src/shared/templates.ts, .impeccable/review screenshots (fitting, suit)
- Product name: The Perfect Suit
- Strongest claim: "This suit is currently out of stock."
- Key UI to recreate: MeasureStrip (0-100 scale, chalk limit bar, bracket, score marker), the 13% gap figure, "Tailor My Suit" button, Savile resume sheet, sidebar status chip
- Copy that must appear verbatim:
  - This suit is currently out of stock.
  - Tailored, truthfully.
  - Tailor My Suit
  - Strong match / This one fits you well.
  - Senior Backend Engineer, Shipment Platform / Northstar Logistics · Remote (US)
- All demo data is the repo's fictional fixture (Jordan Reyes, Northstar). No invented users, metrics or testimonials. No em dashes in any copy.

## Creative Direction
- Tone preset: polished; direction: Swiss grid after hours, a tailor's measure
- Angle: open on the honest refusal, then show the app earning a yes.
- Avoid: generic SaaS language, abstract filler, redesigning the product.

## Visual Identity
- Background #121417, panels #181a1e, hairline #2c2f35
- Text #edebe5, secondary #a3a6ac
- Accent chalk #f2c230 (ink #17140a), red #e5484d, sage #7fb89a
- Fonts: Schibsted Grotesk Variable (local woff2); Source Serif 4 (local ttf) for the resume

## Storyboard
See `brag-plan.md`. Scenes: Out of stock 0-3.6 · Reveal 3.6-7.4 · Resume measured 7.4-11.2 · Fitting 11.2-16.9 · Tailor 16.9-22.6 · Local 22.6-26.9 · Outro 26.9-30.

## Audio
- Music: assets/music/happy-beats-business-moves-vol-12-by-ende-dot-app.mp3 at 0.32, fade over last 1.5s
- Cue source: bundled preset (vol-12 music-cues.json). Locks at 13.11, 17.47, 22.93, 27.30.
- Audio-reactive: assets/audio-data.js (extracted with hyperframes-creative extract-audio-data.py via uv), RMS drives a subtle chalk glow.
- SFX (low HF risk): impactSoft_medium_001/004, drop_001/002, click_003, card-slide-1, bong_001, impactBell_heavy_000.
