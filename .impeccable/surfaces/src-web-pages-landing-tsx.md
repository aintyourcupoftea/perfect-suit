---
version: 1
slug: "src-web-pages-landing-tsx"
primary_target: "src/web/pages/Landing.tsx"
related_targets: ["src/web/pages/SignIn.tsx","src/web/pages/Plans.tsx"]
---

# Surface brief — The Perfect Suit public landing page (hosted mode)

Scope: the signed-out front page of the hosted service at "/", with the sign-in and sign-up screens it links to and the passes it sells. Visitor mode: Persuade.
Audience & job: job seekers arriving from a link or search, deciding within a minute whether to trust Perfect Suit with their resume and pay $25–$89 for a pass. Action: create an account (then choose a pass).
Proof/content: what the product really does (measured gap, limit, out-of-stock honesty, questions instead of guesses, a blind screening read, real PDF and Word files); a sample fitting from the fictional Jordan Reyes fixture, labelled as a sample; the real prices from the server. No testimonials, logos, user counts or outcome claims exist and none may be invented.
Constraints: no free trial and nothing renews; "Tailor My Suit" and "This suit is currently out of stock." are fixed copy; WCAG 2.2 AA in both themes; fonts self-hosted; local mode never shows this page.

## Direction contract

THESIS: The category's best landing page, played straight: say in one line what Perfect Suit does, show it doing it on a real-looking job, price it plainly. Refuses invented social proof and the dark-glow "premium" look.

OWN-WORLD: White ground, indigo (#4f46e5) primary and score, indigo-wash (#eef0ff) panels that frame product visuals, slate ink (#111827); Archivo 700 headlines at 56–64px with -0.03em tracking; 12px cards, pill tags, soft shadows; product UI drawn in HTML from the app's own components.

STORY: The visitor learns that Perfect Suit measures before it tailors, sees a sample job scored against a sample resume with the verdict and the open question, sees what they get, sees three passes, and creates an account.

FIRST VIEWPORT: White nav (brand, How it works, Passes, Questions, Sign in, indigo Get started; "Questions" rather than "FAQ", per PRODUCT.md's plain-language coach voice). Left column: headline, subcopy, an email field with an indigo "Get started" button, the price note as check-marked points under the field (the sketch's pill above the headline is dropped: eyebrow labels are banned). Right: a product card with the gap ring as its focal measure against the limit, evidence chips and requirement status rows (the fit report's own row form), labelled Sample. Below: three steps.

FORM: the category standard (the standing exit), chosen by the user over the roll's airport wayfinding and the bespoke-tailoring pick; quality bar Teal. seed:d3ccb0e905cf70db

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
