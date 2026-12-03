---
name: The Perfect Suit
description: Swiss grid, after hours — measuring a person against a role with objective typography in a dim evening workspace.
colors:
  chalk: "#f2c230"
  chalk-hover: "#f6d15a"
  chalk-press: "#e0b020"
  chalk-ink: "#17140a"
  signal-red: "#e5484d"
  fitted-sage: "#7fb89a"
  night-graphite: "#121417"
  panel-graphite: "#181a1e"
  field-graphite: "#202328"
  muted-graphite: "#292c32"
  hairline: "#2c2f35"
  strong-hairline: "#3d4148"
  chalk-white: "#edebe5"
  pencil-grey: "#a3a6ac"
  faint-graphite: "#878b92"
  document-paper: "#fbfaf7"
  document-ink: "#1b1b1f"
typography:
  display:
    fontFamily: "Schibsted Grotesk Variable, Helvetica Neue, Helvetica, Arial, sans-serif"
    fontSize: "clamp(88px, 11vw, 148px)"
    fontWeight: 800
    lineHeight: 0.82
    letterSpacing: "-0.055em"
  headline:
    fontFamily: "Schibsted Grotesk Variable, Helvetica Neue, Helvetica, Arial, sans-serif"
    fontSize: "44px"
    fontWeight: 700
    lineHeight: 1.1
    letterSpacing: "-0.03em"
  title:
    fontFamily: "Schibsted Grotesk Variable, Helvetica Neue, Helvetica, Arial, sans-serif"
    fontSize: "22px"
    fontWeight: 700
    lineHeight: 1.1
    letterSpacing: "-0.01em"
  body:
    fontFamily: "Schibsted Grotesk Variable, Helvetica Neue, Helvetica, Arial, sans-serif"
    fontSize: "15px"
    fontWeight: 400
    lineHeight: 1.5
  lead:
    fontFamily: "Schibsted Grotesk Variable, Helvetica Neue, Helvetica, Arial, sans-serif"
    fontSize: "18px"
    fontWeight: 400
    lineHeight: 1.5
  label:
    fontFamily: "Schibsted Grotesk Variable, Helvetica Neue, Helvetica, Arial, sans-serif"
    fontSize: "13.5px"
    fontWeight: 600
    lineHeight: 1.4
rounded:
  square: "2px"
spacing:
  s1: "4px"
  s2: "8px"
  s3: "12px"
  s4: "16px"
  s5: "24px"
  s6: "32px"
  s7: "48px"
  s8: "64px"
  s9: "96px"
components:
  button-primary:
    backgroundColor: "{colors.chalk}"
    textColor: "{colors.chalk-ink}"
    rounded: "{rounded.square}"
    padding: "0 18px"
    height: "40px"
  button-primary-hover:
    backgroundColor: "{colors.chalk-hover}"
    textColor: "{colors.chalk-ink}"
  button-primary-disabled:
    backgroundColor: "{colors.muted-graphite}"
    textColor: "{colors.faint-graphite}"
  button-default:
    textColor: "{colors.chalk-white}"
    rounded: "{rounded.square}"
    padding: "0 18px"
    height: "40px"
  button-default-hover:
    backgroundColor: "{colors.field-graphite}"
  button-quiet:
    textColor: "{colors.pencil-grey}"
    rounded: "{rounded.square}"
    padding: "0 10px"
    height: "40px"
  button-quiet-hover:
    backgroundColor: "{colors.field-graphite}"
    textColor: "{colors.chalk-white}"
  input:
    backgroundColor: "{colors.field-graphite}"
    textColor: "{colors.chalk-white}"
    rounded: "{rounded.square}"
    padding: "0 14px"
    height: "44px"
  tag:
    textColor: "{colors.pencil-grey}"
    rounded: "{rounded.square}"
    padding: "0 8px"
    height: "22px"
  tag-chalk:
    textColor: "{colors.chalk}"
  nav-item-active:
    backgroundColor: "{colors.field-graphite}"
    textColor: "{colors.chalk-white}"
    rounded: "{rounded.square}"
    padding: "9px 12px"
  document-sheet:
    backgroundColor: "{colors.document-paper}"
    textColor: "{colors.document-ink}"
    width: "816px"
  measure-limit:
    backgroundColor: "{colors.chalk}"
    width: "4px"
  evidence-mark:
    backgroundColor: "{colors.fitted-sage}"
    size: "13px"
---

# Design System: The Perfect Suit

## Overview

**Creative North Star: "Swiss Grid, After Hours"**

The interface is a Swiss International Typographic Style poster read under a desk lamp: objective grotesk type on a visible twelve-column grid, set on a graphite night ground so a tired evening session on a 13-inch laptop stays low-glare. Measurement is the subject, so the system is built around one instrument — a fixed 0–100 scale with a chalk-yellow limit line — and every number on screen has a fixed place and a single meaning.

Structure comes from hairline rules and the grid, not from boxes. Density is moderate and editorial: generous space above headings, tight groups inside ledgers, wide margins. Colour is restrained to one committed signal (tailor's chalk yellow) used as flat fields for the one action and the limit, with sage and red reserved for evidence states. Documents are the exception to the night: résumés and letters sit on true paper-white sheets in their own print faces, because they are the product.

The world refuses the category default of white SaaS cards, match-score rings, keyword chips and gradients.

**Key Characteristics:**
- One instrument, reused everywhere: the measure strip on a fixed 0–100 scale.
- Flat chalk-yellow fields for the primary action and the limit; never glow.
- Hairline-ruled ledgers instead of cards; square 2px corners.
- A huge 800-weight figure against 400-weight text — scale contrast does the hierarchy.
- Paper-white document sheets in Source Serif 4 / Source Sans 3; the chrome never borrows them.

## Colors

A graphite night with one chalk signal; state colours appear only where evidence is being judged.

### Primary
- **Tailor's Chalk Yellow** (#f2c230): the primary action (“Tailor My Suit”, “Measure my fit”, PDF download), the limit line on the measure strip, the focus ring, the active-nav tick, and the ring around answers you gave yourself. Text on it is Chalk Ink (#17140a). Hover lightens to #f6d15a, press deepens to #e0b020.

### Secondary
- **Fitted Sage** (#7fb89a): demonstrated or confirmed evidence, the strong-match band, success notices.

### Tertiary
- **Signal Red** (#e5484d): out-of-stock and blocked bands, confirmed gaps, errors and destructive actions — and nothing else.

### Neutral
- **Night Graphite** (#121417): the page ground.
- **Panel Graphite** (#181a1e): sidebar, notices, dialogs, hovered ledger rows.
- **Field Graphite** (#202328): inputs, hovered buttons, the active nav item.
- **Muted Graphite** (#292c32): disabled primary buttons.
- **Hairline** (#2c2f35) and **Strong Hairline** (#3d4148): rules, ledger dividers, control borders.
- **Chalk White** (#edebe5): body text and figures (15:1 on the ground).
- **Pencil Grey** (#a3a6ac): secondary text and leads (7.6:1).
- **Faint Graphite** (#878b92): tertiary labels, column heads, hints, placeholders and tick numbers (5.4:1 on the ground, 4.6:1 inside fields).
- **Document Paper** (#fbfaf7) with **Document Ink** (#1b1b1f): document sheets only.

### Named Rules
**The Chalk Line Rule.** Chalk yellow marks the one action that moves the user forward and the limit they set. It is a flat field or a 1–4px line; it never glows, tints large areas, or decorates.

**The Evidence Colours Rule.** Sage means evidenced, red means not met or not allowed. Neither is used for emphasis or brand.

## Typography

**Display Font:** Schibsted Grotesk Variable (with Helvetica Neue, Helvetica, Arial)
**Body Font:** Schibsted Grotesk Variable
**Document Fonts:** Source Serif 4 (Savile template) and Source Sans 3 (Bespoke template), on paper only

**Character:** One newspaper grotesk carries the whole interface; hierarchy comes from weight and scale jumps, never from a second display face. Set flush left, ragged right.

### Hierarchy
- **Display** (800, clamp(88px, 11vw, 148px), line-height 0.82, −0.055em): the gap figure only, with its “%” at 42% size raised to the cap line.
- **Headline** (700, 44px, 1.1, −0.03em): page titles; 30px for section-level titles on results.
- **Title** (700, 22px, 1.1, −0.01em): section heads; the fit-report job title runs at 24px.
- **Lead** (400, 18px, 1.5, Pencil Grey): the sentence under a page title and decision statements; max ~60ch.
- **Body** (400, 15px, 1.5): everything else; measure 65–75ch.
- **Label** (600, 13.5px; 12px for column heads and hints): field labels and ledger column heads, sentence case.

### Named Rules
**The True Number Rule.** A figure always shows its true value. Motion may draw a marker along the scale, never count a number up.

**The Honest Numerals Rule.** Lining proportional figures by default; tabular figures only in integer columns (this face's tabular period is wide).

## Layout

A twelve-column grid (24px gutter) inside a 1200px page with 48px side padding, beside a fixed 236px sidebar. Every page title sits on a hairline with **twelve column marks** beneath it — the grid made visible. Signature splits: fit report 5 / 7 (figure and title left, decision and action right) with the measure strip spanning all twelve; dashboard 8 / 4 (job input, profile column).

Spacing rhythm on a 4px base: 4, 8, 12, 16, 24, 32, 48, 64, 96. Sections are separated by a hairline and 48px; more space above a heading than below it.

Responsive: below 1100px the page padding drops to 32px; below 900px the sidebar becomes a 56px top bar with a menu sheet, the grid collapses to one column, decorative column marks hide, the measure strip shows every other tick label, and ledgers drop secondary columns. Verified at 390px with no horizontal scroll.

### Named Rules
**The Same Scale Rule.** Every gap is drawn on the same 0–100 scale with the limit in the same place — full strip on reports, mini strip in lists — so any two fittings compare at a glance.

**The Visible Grid Rule.** Page titles carry the twelve column marks; layouts snap to the same twelve columns.

## Elevation & Depth

The interface is flat and tonal: depth comes from three graphite steps (#121417 → #181a1e → #202328) and hairlines, not shadows. Two things lift: document sheets, which are paper objects, and modal dialogs.

### Shadow Vocabulary
- **Paper** (`box-shadow: 0 2px 4px rgba(0,0,0,0.35), 0 18px 48px rgba(0,0,0,0.45)`): document sheets on their dark frame.
- **Dialog** (`box-shadow: 0 24px 64px rgba(0,0,0,0.55)`): confirmation dialogs over a 66% dark backdrop.

### Named Rules
**The Paper Rule.** Only documents are paper. The app chrome never uses the paper colour, the document faces, or the paper shadow.

## Shapes

Square-cut throughout: a 2px radius on buttons, inputs, tags, notices, dialogs and focus rings. Circles appear only in the evidence marks and status dots. Lines are 1px; the only heavier strokes are the chalk limit bar (4px), the score marker (6px), and the active tab underline (2px).

## Components

### Buttons
- **Shape:** square-cut (2px), 40px high (52px large, 32px small), 600 weight.
- **Primary:** flat Tailor's Chalk Yellow with Chalk Ink text; one per view.
- **Default:** transparent with a Strong Hairline border; hover fills Field Graphite.
- **Quiet:** borderless Pencil Grey text for tertiary actions; hover fills Field Graphite.
- **Danger:** red-tinted border and text for destructive actions; always behind a confirmation dialog.
- **Disabled:** Muted Graphite field with Faint Graphite text (never a faded chalk).
- **Hover / Focus:** 180ms ease-out colour shifts and a 1px press; focus is a 2px chalk outline offset 2px.

### Chips / Tags
- **Style:** 22px-high outlined tags in Pencil Grey; chalk, sage or red outline variants for “Mandatory”, “Fact-checked”, “Out of stock”.

### Cards / Containers
- No cards as page structure. Notices are the only framed containers: Panel Graphite, 1px border (chalk, sage or red at reduced opacity by tone), 16 × 24px padding, an icon in the first column.

### Inputs / Fields
- **Style:** Field Graphite fill, Strong Hairline border, 2px corners, 44px high; labels above in 13.5px/600 Pencil Grey.
- **Focus:** border turns chalk plus a 1px chalk ring; the caret is chalk.
- **Error:** red border; message in a notice, naming the problem and the recovery.

### Navigation
- Sidebar on Panel Graphite with the brand lockup (limit-bar mark and wordmark), then the profile line (a square monogram on Muted Graphite, a "Profile" label and the active name, hairline-bordered; it opens Profiles), then six items with 1.6-stroke Lucide icons, Pencil Grey at rest, Chalk White on Field Graphite when active, marked by a 1px chalk tick at the left edge. The footer shows a live Claude status dot. Between the two, only while there is something to say, sits the activity list: a hairline, a 12px Faint Graphite count ("Working on 2 things"), then one row per piece of work with a stage glyph (chalk arc while running, hollow while waiting, sage tick when done, red cross when stopped), the job's name at 13.5px/600 and one 12px line of state ("Tailoring your suit · step 3 of 5", "Suit ready"). Rows link to where the work lives; finished rows carry a 28px clear button and leave once opened. A result that lands while you are on another page is also said once in a Panel Graphite notice at the bottom right (hairline border, no shadow, gone after nine seconds). Below 900px the sidebar becomes a top bar and sheet, and the menu button carries the count.

### Measure Strip (signature)
A 0–100 scale with ticks every 10, a faint fit zone from 0 to the limit, a 4px chalk limit bar labelled “Your limit N%”, a bracket for the plausible range, and a 6px score marker (Chalk White, or Signal Red when outside the limit) that draws in once along the scale. Labels are HTML so they never distort. Below it, the composition bar splits the gap into requirement segments linked to ledger rows on hover and focus.

### Evidence Marks (signature)
Authored SVG circles on a fixed size ramp (7, 9, 11, 13px by weight share): solid = demonstrated, half = partly evidenced, dotted = implied, hollow = not in your profile, slashed red = not met. A chalk ring around a mark means you answered it yourself.

### Ledger
Hairline-ruled tables: 12px column heads in Faint Graphite, 12px row padding, the first and last columns flush to the grid, Panel Graphite on hover. Used for requirements, suits, versions and diagnostics.

## Do's and Don'ts

### Do:
- **Do** keep exactly one primary action per view as a flat chalk field (#f2c230 with #17140a text).
- **Do** draw every gap on the shared 0–100 measure strip with the limit in the same place.
- **Do** separate content with 1px hairlines (#2c2f35) and the twelve-column grid.
- **Do** keep documents on paper-white sheets in their print faces. The Results preview shows the PDF itself, page by page (rendered with pdf.js), so page breaks match the download exactly; the token-based HTML sheet remains only as a fallback.
- **Do** theme browser surfaces from the palette: chalk selection and caret, graphite scrollbars, chalk focus rings.

### Don't:
- **Don't** put eyebrow or kicker labels above headings; metadata goes in the line below the title.
- **Don't** use cards, soft-shadowed tiles, rings or gradients to structure a page.
- **Don't** round corners beyond 2px or add shadows to chrome.
- **Don't** use red or sage for emphasis; they are evidence states.
- **Don't** animate numbers; animate markers.
