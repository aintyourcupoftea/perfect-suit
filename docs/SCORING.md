# The gap score — methodology (`gap-v3`)

The gap score estimates **how much of a role’s weighted requirements your profile does not yet evidence**. It is a product policy tool, not a probability of being interviewed, and not a statement that you lack anything.

Claude’s only job here is to classify the evidence for each requirement. **Every number is computed in code** (`src/server/gap/engine.ts`), deterministically: the same inputs always produce the same result.

## 1. Requirements

Claude extracts requirements from the posting with a category, an importance and a verbatim source quote. In code:

1. **Quote check** — a requirement whose quote can’t be found in the posting text is dropped (guards against invented requirements).
2. **De-duplication** — requirements naming the same concept (`normalizeConceptKey`: “K8s”, “Kubernetes (k8s)” → `kubernetes`) merge into one. The merged item keeps the strongest importance and gets a +1 emphasis bump (max 3) instead of being counted several times.
3. **Overlap groups** — related items (e.g. AWS Lambda, AWS S3, AWS IAM, all in group `aws`) may jointly weigh at most **1.5×** the heaviest member; members are scaled down proportionally.
4. **Safety nets for what extraction misses** — a year count stated in the quote (“5+ years”, “3–5 years”, “at least five years”) is recovered when the model left `yearsRequired` empty (not for alternatives such as “a degree or 4 years of equivalent experience”). Required items about legal or official status — work authorisation, sponsorship, citizenship, clearances, professional licences, background checks — become mandatory prerequisites even if the model missed it. Only *required* items can be prerequisites: “a clearance is a plus” is never a gate.

## 2. Weights

| Category | Required | Preferred | Bonus |
|---|---|---|---|
| Mandatory qualification | 3 | 1.25 | 0.5 |
| Technical skill | 3 | 1.25 | 0.5 |
| Experience | 3 | 1.25 | 0.5 |
| Certification / education | 2.5 | 1 | 0.5 |
| Domain knowledge | 2 | 1 | 0.5 |
| Working style (soft skill) | 1.5 | 0.75 | 0.5 |
| Other | 1.5 | 0.75 | 0.5 |

Emphasis multiplier (how strongly the posting stresses it): 1 → ×1.0, 2 → ×1.15, 3 → ×1.3.
A requirement’s **share** is its weight as a percentage of the total.

**Share caps** keep a long list of easy items from diluting what the role is about. They are applied after the group cap:

- working style and “other” together carry at most **20%** of the total weight;
- preferred and bonus items together carry at most **40%**, so the must-haves always carry at least 60%.

Without them, two unmet required skills beside ten met soft skills scored 29% (eligible); with them the same role scores 80%.

## 3. Evidence and shortfall

Each requirement gets a status and a shortfall *g* between 0 (fully met) and 1 (not met), with a range and a certainty:

| Status | Meaning | g (min / central / max) | Certainty |
|---|---|---|---|
| demonstrated | Clear evidence cited from your profile | 0 / 0 / 0 | 1 |
| user_confirmed | You said yes | 0 / 0 / 0 | 1 |
| partial | Weaker, narrower or only listed | 0.5 / 0.5 / 0.5 | 0.75 |
| user_limited | You said “some” | 0.5 / 0.5 / 0.5 | 1 |
| inferred | Implied by related work, unconfirmed | 0 / 0.25 / 0.5 | 0.5 |
| **unknown** | **Your profile doesn’t say** | **0 / 0.5 / 1** | **0** |
| contradicted | Your profile shows it isn’t met | 1 / 1 / 1 | 0.9 |
| user_denied | You said no | 1 / 1 / 1 | 1 |

Rules applied in code. Each can only lower the model’s reading, never raise it:

- **Unknown is not missing.** It sits at the midpoint with the widest range and zero certainty, so it moves the range and lowers confidence instead of counting as a gap.
- “Demonstrated” without a citation that exists in your profile is downgraded to *inferred*.
- A **named technology** (Kubernetes, gRPC, Rust…) marked demonstrated when your profile never mentions it — by name or alias (“K8s”) — is downgraded to *inferred*. One that appears only in your skills list, never in a described role or project, is downgraded to *partial*. Broad capabilities (“CI/CD pipelines”) are left to the model, since matching words would second-guess real evidence.
- **Contradicted** needs a basis: a cited item of your profile, or a years requirement. Without one it becomes *unknown* (an open question), never an automatic gap.
- **Work authorisation, clearances and licences** can’t be read from a resume. For those prerequisites the model’s reading counts only if it cites your own confirmation (a U id); otherwise the item is *unknown* and you are asked.
- If the model assessed one requirement twice, the more cautious reading is kept.
- **Years** can only reduce credit. Evidenced years are the model’s count, but never more than the dated roles it cites actually span (overlaps counted once, +0.25 for rounding) and never more than your whole career + 0.5. When the model gives no count, the span of the cited roles is used. Below 85% of *N* years, a demonstrated, partial or inferred item becomes *partial* with g = 1 − years/N (between 0.15 and 0.85). A demonstrated item with no way to measure years becomes *inferred* and you are asked how long.
- **No requirement outlasts your career.** If your whole career (+0.5) is below 85% of the years asked, every unanswered reading of that item — including *unknown* and *inferred* — has a shortfall of at least 1 − career/N.
- **Your answers win.** An answer given for this job overrides a statement saved earlier, which overrides the AI’s assessment. Your own words become the evidence shown.
- A saved **“yes” without years** can’t settle a years requirement in another job: the item stays open (at least *inferred*) and you are asked for the years. Saved answers about broad concepts (“experience”, “degree”, “technical skills”) are never carried to another job, because the same word means different things in different postings.
- A saved **“no” about years** stays about those years (`gap-v3`). “No” to “2–4 years of DevOps” says nothing about “1+ year of DevOps”, or about DevOps itself, so it isn’t carried to them: the dates settle those. A “no” given for this very job still counts, and so does a plain saved “no” about a skill.
- **Answers belong to the wording they answered.** Editing a requirement’s text, or removing it, discards its answer for this job; new requirements never reuse an old id.

## 4. The score

```
G = 100 × Σ wᵢ·gᵢ / Σ wᵢ
```

- **Score** = G with central shortfalls, **rounded once to a whole number from the unrounded value** — the number shown is the number gated on. (`gap-v1` rounded to one decimal first, so 30.4985% became 30.5% and then 31%, out of stock.)
- **Range** = G with minimum and maximum shortfalls: how far open questions could still move it.
- **Evidence coverage** = 100 × Σ wᵢ·certaintyᵢ / Σ wᵢ. Confidence: high ≥ 80%, medium ≥ 55%, low otherwise.

## 5. Decision

Let *T* be your limit (default 30, configurable 10–50 in the app; the API accepts 5–60). In order:

1. **No requirements** → *insufficient data*.
2. A **mandatory prerequisite** (licence, clearance, work authorisation, explicitly mandatory degree/certification) that you denied or that your profile contradicts → **blocked**, whatever the score.
3. A mandatory prerequisite still unanswered → **ask first**.
4. Score ≤ *T* → **eligible**, unless confidence is low (coverage < 55%), the range reaches above *T*, and there are questions to ask → **ask first**. A mandatory prerequisite you said you only partly meet is called out in the decision text.
5. Score > *T* → **ask first** if answers could bring it to *T* or below; otherwise **out of stock** (*“This suit is currently out of stock.”*).

Bands (relative to *T*, shown with the score): ≤ T/2 **strong match**; above that **credible stretch**; within max(1, round(0.1·T)) of *T* **at your limit**; above *T* **out of stock**. With *T* = 30: 12% strong, 24% stretch, 30% at the limit (still eligible), 38% out of stock.

Tailoring is enabled only for *eligible*, and the server re-checks the decision when you press the button (and again when the job starts).

## 6. Which questions are asked

Only questions that matter, at most six, from requirements that are *unknown*, *inferred* or *partial* and not already answered — plus any mandatory prerequisite the analysis reads as *contradicted*, so you can correct it (the role stays blocked until you do):

1. every unanswered **mandatory prerequisite**;
2. items whose answers could **change the decision** — if the score is above *T*, the smallest set of the largest possible reductions that would bring it to *T*; if at or below, the largest possible increases that would push it over;
3. items that could move the score by **≥ 2.5 points** (bonus items excluded).

“Not sure” is a valid answer: the item stays unknown and the decision is made on the score.

## 7. Worked example (from a real run)

*(Re-scored under `gap-v2`, this example gives exactly the same numbers: the v2 rules leave well-evidenced readings alone and act only where the model’s reading can’t be backed up.)*

A senior backend role with 12 requirements, where the resume evidenced Go, Kafka, PostgreSQL, observability, logistics and mentoring; Kubernetes was only listed; Terraform was implied by CloudFormation work; gRPC and Rust weren’t mentioned; US work authorisation (mandatory) wasn’t stated.

- Before answers: **16%**, range 5–27%, coverage 75% → *ask first* (mandatory prerequisite unanswered).
- After answering work authorisation *yes*, Terraform *some*, Kubernetes *some*: **13%**, range 9–17%, coverage 92% → **strong match, eligible**.

## 8. Read must-haves first

This score is compensatory: strengths can offset a gap. Big-company screeners aren’t, so a low score can still mean a resume that can’t reach a good grade. A “3–5 years” you can’t meet costs a few points here, and it still stops a B. The fit report therefore also reads each job must-haves first (`mustHaveOutlook`, shown as “What a screener checks first”), using the published rule described in [SCREENING.md](SCREENING.md): the best grade a resume can reach, what wording can’t close, and what a true line from you could. It changes nothing above: tailoring is still gated on the score and on mandatory prerequisites.

## 9. Tests

`test/unit/gap-engine.test.ts` covers, for `gap-v3`: saved denials about years not carried to other years or to the skill itself. For `gap-v2`: single rounding at the boundary (30.4985% → 30), years with no evidence, years capped by the cited roles’ span, years measured from cited roles with overlaps once, the whole-career limit on unknown items, uncited contradictions, work authorisation never read from a resume, correcting a contradicted prerequisite, unmentioned and listed-only technologies, both share caps, duplicate assessments, saved answers without years, broad concepts not carried between jobs, year recovery from quotes and prerequisite detection. `test/integration/workflow.test.ts` covers answers dropped when a requirement is reworded or removed, and ids never reused. From `gap-v1` it keeps the formula and weights, licence-vs-bonus weighting, unknown handling and ranges, confidence vs coverage, evidence downgrades, low-coverage clarification, the inclusive threshold, configured thresholds, band examples, rounding at the boundary (30.15% → 30 eligible; 30.77% → 31 out of stock), insufficient data, prerequisites (denied, contradicted, unanswered, skipped), de-duplication, overlap caps, years (shortfall, career cap, tolerance), saved confirmations and denials, decision-flipping clarifications, low-impact bonus items and determinism.
