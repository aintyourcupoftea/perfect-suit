# The screening panel (`screen-v1`)

A tailored resume is read twice before anyone at a big employer decides anything: by software, then by a recruiter in a hurry. The panel is a strict second opinion on that first read. It reads the finished file the way those systems do and says what the file alone proves.

It is **our simulation of published rules, not any employer's real system**. No tool can promise what a given employer's screen will do, and AI readers can disagree with each other: one study of LLM screening reports three models reaching different final judgments on 39% of resumes ([AutoScreen-FW](https://arxiv.org/abs/2603.18390)).

## What the published systems say

| System | What it documents | What Perfect Suit does about it |
|---|---|---|
| [Workday HiredScore grades](https://doc.workday.com/hiredscore/en-us/workday-hiredscore/recruiter-productivity-/reference--candidate-grades.html) | A: all basic qualifications, most preferred, and an average match above a threshold. B: all basic. C: most but not all. D: not most. | The grade is computed by this rule, in code. |
| [Workday "Fit & Gap", Aug 2026](https://doc.workday.com/hiredscore/en-us/workday-hiredscore/hiredscore-release-notes/2026/august/wednesday--5th-august.html.html) | An LLM judges each qualification individually against the parsed resume, and points recruiters at where it found the evidence. Opt-in and rolling out. | The blind reader judges one requirement at a time, and must quote the line. |
| [Ashby AI-Assisted Application Review](https://docs.ashbyhq.com/ai-assisted-application-review) | Meets, does not meet, or undecided, per criterion, with reasoning, sortable by percentage of criteria met. Criteria must be provable from a resume. | Working-style items aren't counted as must-haves. |
| [Eightfold matching](https://eightfold.ai/engineering-blog/ai-powered-talent-matching-the-tech-behind-smarter-and-fairer-hiring/) | A separate skill signal from the candidate's most recent experiences, plus title progression and seniority fit. | The writer names must-haves in the latest work; a check warns when they aren't there. |
| [Greenhouse Talent Matching](https://support.greenhouse.io/hc/en-us/articles/41131886674075-Talent-Matching-FAQ) | Related terms map to calibrated skills, so "a longer list of matched terms doesn't always mean a higher match score". It never rejects anyone by itself. [Real Talent](https://www.greenhouse.com/product-features/greenhouse-real-talent) adds fraud signals. | Keyword lists aren't treated as proof. |
| [hireEZ study of 196,682 resumes](https://arxiv.org/html/2605.28999v1) | About 1% hide text for the software. Its detectors compare what a person sees with what is extracted, and run in production. | Nothing is ever hidden, and every file is checked for it. |
| [HackerRank hiring-agent](https://github.com/interviewstreet/hiring-agent) (open source) | An LLM screener whose rubric scores demonstrated work, not keyword counts, and penalises what has no link or detail behind it. | The same idea drives the depth ladder below. |

Two things follow, and they drive everything here:

1. **Must-haves are conjunctive.** The gap score lets strengths offset a gap. These screeners don't: one unmet basic qualification keeps a resume from an A or B, however strong the rest is.
2. **Only the file counts.** A screener can't see the profile or the person's answers. A "yes" that never reached the page, or a skill only in a list, is close to nothing.

## How a read works

The reader is an AI call that gets the job's requirements and the text extracted from the PDF, with name and contact details removed. It has no profile and no answers. It classifies; everything else is computed in `src/server/screening/panel.ts`.

- **Each requirement**: met, partly, not shown or not met, with the exact words that prove it.
- **Checked in code**: the quote must be found in the file. A "met" that can't be traced to a line, or that rests on the skills list, counts as partly. The same gap engine used to measure the person (`computeGap`) then runs on these readings, so the **visible gap** is directly comparable with the measured one. The difference is evidence the person has and the file doesn't show.
- **Depth**: 0 not shown, 1 only named, 2 used in described work, 3 used with a number or settled by a credential. **Floor** and **ceiling** are the weakest and strongest must-haves on this ladder.
- **The recruiter's read**: advance, maybe or hold, with why.
- **The skeptic**: lines a reader wouldn't take at face value, marked serious only if they suggest inflation rather than a wish for detail. A doubt about words the file doesn't contain is dropped.
- **File checks**: every bullet and section heading reads back from the PDF; nothing extracted is invisible to a person; must-haves are shown in use; how many bullets carry a real number (not a version like "RHEL 9", or a year); must-have skills appear in the latest work; the posting's title is near the top; every role is dated.

Legal status (work authorisation, clearances, licences) belongs on the application form, so it is listed separately and not judged.

### Assumptions we had to make

Workday doesn't publish these, so they are ours:

- "Most" means more than half, and an item only partly shown counts as half.
- A "good average match" is a visible gap of at most half the person's limit (15% by default).
- Working-style and "other" items aren't counted as must-haves or nice-to-haves, because a page can't really prove them. They still count toward the visible gap, within their usual cap.

### The verdict

| Verdict | Means |
|---|---|
| **Elite** | Grade A, and: the recruiter read says advance, every must-have is shown in described work, at least a third of bullets carry a real number, at most one line looks inflated, and no file check failed. |
| **Strong** | Grade B, or a grade A short of one of those. |
| **At risk** | Grade C. |
| **Held** | Grade D. |

A recruiter read of "hold" lowers Elite and Strong one step. It leaves At risk alone, because a hold there usually comes from the same thing that set the grade. Elite can't be bought with wording: it needs the evidence to exist.

## How it changes a suit

Tailoring runs: write → blind read of the draft → revision → fact-check → checks and fitting → render → blind read of the PDF.

The revision pass (`tailoring/strengthen.ts`) gets only what the person genuinely has and the file failed to show, plus any measured results that never reached the page. It can rewrite a line or add one, citing evidence, and it can't delete. It also gets the lines the skeptic suspected were inflated, and backs each with the means, scope and result its evidence states, or narrows it to what the evidence supports. It never answers a doubt with a new number. It runs before the fact-check, so everything it wrote is checked like the rest. A hole the evidence can't close stays open.

### False flags: true, but in other words

The commonest way a qualified person is screened out is vocabulary mismatch: the resume says "Amazon EKS" and a filter looks for "Kubernetes". In a 2026 simulation, keyword screening produced far more false negatives than semantic matching for identical qualifications ([arXiv 2602.04087](https://arxiv.org/html/2602.04087v1)). AI readers are also sensitive to wording that doesn't change competence ([arXiv 2609.16517](https://arxiv.org/pdf/2609.16517)). Perfect Suit closes this in code, with no extra AI call:

- **Is-a rules** (`text/implies.ts`): a specific kind proves the general skill, in that direction only and one step. Amazon EKS is Kubernetes, CloudFormation is infrastructure as code, Jenkins is CI/CD. Never sideways (ECS is not Kubernetes, CloudFormation is not Terraform, Jenkins is not Harness) and never backwards. The skills check accepts a general term on that basis. The specific tool must be in the person's skills, or written as its name is written, as a whole word, in their own record: "safe rollouts" is not SAFe and "in flux" is not Flux. Tool names that are also everyday words (Harness, Chef, Flux, Lambda…) count only from the skills list.
- **A keyword screen** (`screening/keywords.ts`) runs beside the AI reader. It takes the posting's own words for each tool or credential from its quote and looks for them, whole-word, in the resume text ("Go" is not in "good", "C" is not in "C++"). Soft skills, years and legal status aren't screened this way.
- **Before the fact-check,** each requirement the person has but the page words differently becomes an editor note naming the line that already shows it ("resume.exp.E2.b1 shows Amazon EKS, which is Kubernetes").
- **Before enforcement,** a posting term still missing goes into the skills list, beside its specific kind, if the skills check accepts it and the person's own record (not a saved answer alone) shows it or a kind of it. Nothing the person lacks is ever added, whatever the posting wants.
- **The final report** says how many of the posting's tools and credentials a word-matching filter would find, and which it wouldn't.

### The seven-second skim

A recruiter's first pass takes about seven seconds and goes mostly to names, titles, employers, dates and education, then a quick scan for the role's keywords ([Ladders eye-tracking study, 2018](https://www.bu.edu/com/files/2018/10/TheLadders-EyeTracking-StudyC2.pdf)). Titles, employers and dates are copied from the profile. What's left is putting the must-haves where that scan lands, and that's done in code:

- **Bullets:** within each role, the writer's relevance rating decides first. Among lines it rated alike, the one carrying more of the posting's weight comes first (a nice-to-have counts half), then one with a number. Since the page-fitter cuts later bullets first, heavy lines are also the last to go.
- **Skills:** each group leads with what the posting weighs most, and the group holding the most of it comes first. Nothing is added or removed.
- **Top of the page:** if the headline and summary never name the three heaviest must-haves the person has, the fact-checker gets a note to name them there, where they're true.

Only requirements a page can prove steer this ordering. Legal status belongs on the application form, and working style (soft skills) can't be shown by a list, so neither moves a line or a skills group up. They're still protected like any other proof.

### The page itself

The same skim drives the look. The file is built for people, for AI tools that read the PDF, and for parsing code.

- **The employer is set upright in the body colour**, with only the place in grey, in the PDF, Word and the preview. A recruiter looks at the company before almost anything else, so it no longer sits in faint italics.
- **The PDF is tagged** (`render-pdf.ts`). The name is a level-1 heading, section titles level 2, and each role level 3, with its dates. The employer line and summary are paragraphs, and each bullet is a list item, all in reading order. Screen readers and the PDF tools and AI tools that read tags get the structure instead of guessing it from positions. Many parsers still read by position and ignore tags; for them, the plain text layer reads the same as before, in the same order. The Word file already used real heading styles and lists.
- **Decoration is marked as such.** Rules, bullet dots, the running head on later pages and "… (continued)" labels are artifacts, so the role and the name are read once.
- **No run-together words.** A wrapped line keeps the space it broke at, the dates are kept apart from the role title, and each contact row and address line stays separate. A reader that joins lines gets "microservices over Kafka", never "microservicesover".

### Role families: testing and DevOps

Testing and DevOps screens lean on long lists of named tools, test types and acronyms, so these postings get extra handling (`tailoring/roles.ts`). A posting is placed in a family from its title, or from its requirements when the title is vague and they clearly lean one way; security and penetration testing are left out. Only a placed posting carries the extra text: about 1.4k characters in the writer's and revision prompts for testing roles, 1.0k for DevOps, and one line in each screener read.

- **The writer is told what these screeners look for.** For testing roles: test types, artefacts, tools, process and domain, with numbers like test cases, defects, suite size and releases signed off. A manual or functional role leads with test design and defect finding, never automation the record doesn't show. For DevOps: each layer by name (cloud services, CI/CD, IaC, orchestration, monitoring, scripting, networking), with numbers like deployment frequency, release time, uptime, MTTR, cost and fleet size. Every number still comes only from the record.
- **The screener asks the right number questions** for the family.
- **Is-a rules cover the tools of both trades.** TestRail and Zephyr are test management, Postman and REST Assured are API testing, JMeter and k6 are performance testing, Shared VPC and Cloud NAT are cloud networking, Vault is secrets management. Jira is issue tracking, not proof of a defect process or test management.
- **Acronym pairs** (UAT, SIT, STLC, RTM, ISTQB, SRE, IaC, IAM, VPC, MTTR, CKA, GKE…). A skill on the page in one form is written in both ("User Acceptance Testing (UAT)"), so a filter searching for either finds it. The skills check treats the two forms as one skill.

### Proof the pipeline has earned stays on the page

Each later step could quietly undo an earlier one, so these guards are enforced in code (`tailoring/checks.ts`):

- **A wording edit never removes a requirement's only proof.** If the fact-checker's or revision pass's rewrite or deletion is about style (weak bullet, generic language, stuffing), it is refused when it would remove the last line of described work showing a requirement the person has. Edits are judged together, so two edits can't each count on the other's line. A finding about truth (unsupported, embellished, about the employer, inconsistent, a placeholder) always applies. If it deletes the only proof of something the person really has, the line becomes the highlight it cites, in the person's own words. The suit's notes say when an edit was refused. A concept of three letters or fewer must appear as a whole word, so "good" is never taken as proof of Go.
- **The page-fitter never cuts a sole proof** under a hard page limit, even a line the writer didn't tag with the requirement.
- **A failing line goes back to the person's own words.** When a bullet fails a must-fix check (a number not in the record, say) and it was the only proof of a requirement, it is replaced with the highlight or contribution it cites, checked again, rather than deleted. A line citing ids that don't exist is still deleted.
- **The last line of defence repeats until it's clean.** Enforcement runs again until nothing must-fix remains or a pass changes nothing. If something is still stuck, the error names it instead of saying only that validation failed.
- **The export check reads back every section heading, every role and project, and the first line of each,** not only the first one. If a blind read can't run (a usage limit, say), the suit is still made and fact-checked, and the Screening tab offers to run it later.

Length follows the evidence, from one to three pages. Nothing is cut to make a page look neater. Under a hard limit ("Always one page"), measured results go last.

## What it will not do

- **No invented anything.** No skill, number, scope or seniority the person's record doesn't state. Every number is checked in code against their own records, so a new one can only come from them. A saved answer's details limit it: "only in a trial" is written as a trial, and a request inside an answer to lie or make something up is ignored.
- **No hidden text, white text or instructions to the reader.** It is dishonest, and detectors for it are already in production. A resume also has to survive a recruiter, an interview and a background check.
- **No promise.** A real gap (years the dates don't show, a tool never used) can't be worded away, and the panel says so. The honest ways through are a true answer the person forgot to give, a small real project, or a referral. The fit report shows this before anything is written: see "What a screener checks first", and section 8 of [SCORING.md](SCORING.md).

## Tests

`test/unit/screening.test.ts` covers the grade rule, the must-have outlook, locating quotes, what the reader is given, measured results versus versions, depth, floor and ceiling, how each hole is classified, the elite bar, and the file checks. `test/integration/workflow.test.ts` covers the whole pipeline over HTTP: a blind reader seeing no profile, no answers and no name; the order of the steps; re-reading an edited resume without touching it; saving proof; and a suit surviving a panel that can't run. `test/unit/documents.test.ts` covers section headings reading back as whole words, and evidence never being cut for a page's shape. The guards are covered in `test/unit/tailoring.test.ts` ("evidence the pipeline has earned stays on the page") and end to end in `workflow.test.ts`.
