import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Loader2, Plus, RefreshCw, Trash2, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import type { ClarificationAnswer, ClarificationPrompt, GapResult, RequirementScore } from '../../shared/gap.ts';
import type { Importance, RequirementCategory } from '../../shared/job.ts';
import type { SuitContents } from '../../shared/tailoring.ts';
import { EvidenceMark, GapRing, MeasureStrip } from '../components/marks.tsx';
import { MustHaves } from '../components/MustHaves.tsx';
import { ConfirmDialog, ErrorNotice, LoadingBlock, Notice, OperationProgress } from '../components/ui.tsx';
import { api, type FittingView, type OperationView } from '../lib/api.ts';
import { BAND_LABEL, CATEGORY_LABEL, IMPORTANCE_LABEL, STATUS_LABEL, fmtDateTime } from '../lib/format.ts';
import { isActive, qk, useFitting, useOperation } from '../lib/hooks.ts';

const REASON_LABEL: Record<ClarificationPrompt['reason'], string> = {
  hard_prerequisite: 'Mandatory for this role',
  could_change_decision: 'Could change the decision',
  high_impact: 'Moves the score noticeably',
};

/** How strongly each evidence state reads, as a tinted pill. */
function evidenceTone(status: RequirementScore['status']): string {
  if (status === 'demonstrated' || status === 'user_confirmed') return 'tag-sage';
  if (status === 'contradicted' || status === 'user_denied') return 'tag-red';
  if (status === 'unknown') return 'tag-water';
  return 'tag-buff';
}

/** The first sentence of the evidence, the line that proves it; the rest follows quietly. */
function splitProof(text: string): [string, string] {
  const m = /^(.+?[.!?])\s+(.*)$/s.exec(text.trim());
  return m ? [m[1]!, m[2]!] : [text, ''];
}

/** The growth plan in order, open gaps first, each with the points it would win back. */
function planSteps(f: FittingView, gap: GapResult) {
  const byId = new Map(gap.requirements.map((r) => [r.requirementId, r]));
  const settled = (id: string): boolean => ['demonstrated', 'user_confirmed'].includes(byId.get(id)?.status ?? '');
  return [...(f.match?.recommendations ?? [])]
    .sort((a, b) => Number(settled(a.requirementId)) - Number(settled(b.requirementId)))
    .map((rec, i) => {
      const req = byId.get(rec.requirementId);
      return { rec, req, n: i + 1, settled: settled(rec.requirementId), recover: settled(rec.requirementId) ? 0 : (req?.contribution ?? 0) };
    });
}

function GapFigure({ gap }: { gap: GapResult }) {
  return (
    <div className="reveal row" style={{ gap: 'var(--s-5)', flexWrap: 'nowrap', alignItems: 'center' }}>
      <GapRing score={gap.score} threshold={gap.threshold} band={gap.band} size={136} animate />
      <div>
      {gap.decision === 'needs_clarification' && gap.band === 'outside' ? (
        <div className="band-word band-at_limit">Above your limit — for now</div>
      ) : gap.decision === 'blocked_prerequisite' ? (
        <div className="band-word band-outside">Blocked by a requirement</div>
      ) : (
        <div className={`band-word band-${gap.band}`}>{BAND_LABEL[gap.band]}</div>
      )}
      <p className="small muted" style={{ marginTop: 'var(--s-2)' }}>
        Estimated requirements gap · plausible range {gap.range.min}–{gap.range.max}% · your limit {gap.threshold}%
      </p>
      </div>
    </div>
  );
}

/** What Tailor My Suit makes: the label on its choice, and what the run does. */
const CONTENTS: Array<{ id: SuitContents; label: string; does: string }> = [
  {
    id: 'both',
    label: 'Resume + cover letter',
    does: 'Writes a tailored resume and cover letter, has a blind reader check what the file proves, closes what it can’t see, then fact-checks every claim against your profile. About four minutes.',
  },
  {
    id: 'resume',
    label: 'Resume only',
    does: 'Writes a tailored resume, has a blind reader check what the file proves, closes what it can’t see, then fact-checks every claim against your profile. About four minutes.',
  },
  {
    id: 'cover_letter',
    label: 'Cover letter only',
    does: 'Writes a cover letter from a tailored reading of your record, then fact-checks every claim against your profile. Quicker than a full suit: the blind reader’s checks are of a resume, so they’re skipped.',
  },
];

function DecisionPanel({ f, gap, onGenerate, generating }: { f: FittingView; gap: GapResult; onGenerate: (contents: SuitContents) => void; generating: boolean }) {
  const [contents, setContents] = useState<SuitContents>('both');
  const blocked = gap.decision === 'out_of_stock' || gap.decision === 'blocked_prerequisite';
  if (blocked) {
    return (
      <div className="stack">
        <h2 style={{ fontSize: 'var(--t-2xl)', color: 'var(--ink)' }}>This suit is currently out of stock.</h2>
        <p className="lead" style={{ color: 'var(--ink-2)' }}>
          {gap.decisionReason} That’s not a judgement of you — it’s a measurement of this role today. Your growth plan below shows what would bring it within reach.
        </p>
        <div className="row">
          <a className="btn btn-primary" href="#plan">
            See your growth plan
          </a>
          <Link className="btn" to="/profile">
            Add missing experience to my profile
          </Link>
        </div>
        <p className="xs faint">Tailoring stays closed while the gap is above your {gap.threshold}% limit. You can change the limit in Settings.</p>
      </div>
    );
  }
  if (gap.decision === 'needs_clarification') {
    return (
      <div className="stack">
        <h2 style={{ fontSize: 'var(--t-2xl)' }}>A few questions first.</h2>
        <p className="lead">{gap.decisionReason}</p>
        <div className="row">
          <a className="btn btn-primary" href="#questions">
            Answer {gap.clarifications.length === 1 ? 'the question' : `${gap.clarifications.length} questions`}
          </a>
        </div>
      </div>
    );
  }
  if (gap.decision === 'insufficient_data') {
    return (
      <div className="stack">
        <h2 style={{ fontSize: 'var(--t-2xl)' }}>Not enough to measure yet.</h2>
        <p className="lead">{gap.decisionReason}</p>
        <a className="btn" href="#job">
          Add requirements
        </a>
      </div>
    );
  }
  const disabled = f.stale || f.unassessed.length > 0 || generating;
  return (
    <div className="stack">
      <h2 style={{ fontSize: 'var(--t-2xl)' }}>{gap.band === 'strong' ? 'This one fits you well.' : gap.band === 'stretch' ? 'Within reach — worth tailoring.' : 'Right at your limit.'}</h2>
      <p className="lead">{gap.decisionReason}</p>
      {gap.clarifications.length > 0 && (
        <p className="small muted">
          Optional: {gap.clarifications.length === 1 ? 'one question' : `${gap.clarifications.length} questions`} below could sharpen the measurement and your documents.
        </p>
      )}
      <div className="seg" role="group" aria-label="What to make" style={{ alignSelf: 'flex-start', flexWrap: 'wrap' }}>
        {CONTENTS.map((c) => (
          <button key={c.id} aria-pressed={contents === c.id} onClick={() => setContents(c.id)} disabled={generating}>
            {c.label}
          </button>
        ))}
      </div>
      <div className="row">
        <button className="btn btn-primary btn-lg" onClick={() => onGenerate(contents)} disabled={disabled}>
          {generating ? <Loader2 className="icon spin" /> : null}
          Tailor My Suit
          {!generating && <ArrowRight className="icon" />}
        </button>
      </div>
      <p className="xs faint">{CONTENTS.find((c) => c.id === contents)!.does}</p>
    </div>
  );
}

/** The colour a requirement's part of the gap takes: amber partly shown, indigo not known yet, red ruled out. */
function partTone(status: RequirementScore['status']): string {
  if (status === 'contradicted' || status === 'user_denied') return 'is-denied';
  if (status === 'unknown') return 'is-open';
  return 'is-part';
}

/** Where the gap comes from: each requirement's share of it, largest first, linked to its row in the table below. */
function CompositionBar({ reqs, score, linked, setLinked }: { reqs: RequirementScore[]; score: number; linked: string | null; setLinked: (id: string | null) => void }) {
  const parts = reqs.filter((r) => r.contribution > 0.05).sort((a, b) => b.contribution - a.contribution);
  if (parts.length === 0) return null;
  const shown = parts.slice(0, 4);
  const hover = (id: string | null) => () => setLinked(id);
  return (
    <div className="comp">
      <div className="comp-head">
        <span>Where the {score}% comes from</span>
      </div>
      <div className="comp-bar" role="list" aria-label={`Where the ${score}% gap comes from`}>
        {parts.map((r) => (
          <span
            key={r.requirementId}
            role="listitem"
            aria-label={`${r.text}: ${r.contribution} points`}
            title={`${r.text}: ${r.contribution} points`}
            className={[partTone(r.status), linked === r.requirementId ? 'is-linked' : ''].join(' ').trim()}
            style={{ flexGrow: r.contribution }}
            onMouseEnter={hover(r.requirementId)}
            onMouseLeave={hover(null)}
          />
        ))}
      </div>
      <ul className="comp-legend" aria-hidden="true">
        {shown.map((r) => (
          <li key={r.requirementId} className={linked === r.requirementId ? 'is-linked' : undefined} onMouseEnter={hover(r.requirementId)} onMouseLeave={hover(null)}>
            <i className={`comp-dot ${partTone(r.status)}`} />
            <span>{r.text}</span>
            <b className="tnum">+{r.contribution}</b>
          </li>
        ))}
        {parts.length > shown.length && <li className="faint">and {parts.length - shown.length} more</li>}
      </ul>
    </div>
  );
}

function Questions({ f, gap }: { f: FittingView; gap: GapResult }) {
  const qc = useQueryClient();
  const [answers, setAnswers] = useState<Record<string, ClarificationAnswer>>({});
  const save = useMutation({
    mutationFn: (list: ClarificationAnswer[]) => api<FittingView>('POST', `/api/fittings/${f.id}/answers`, { answers: list }),
    onSuccess: (view) => {
      qc.setQueryData(qk.fitting(f.id), view);
      void qc.invalidateQueries({ queryKey: qk.profile });
      void qc.invalidateQueries({ queryKey: qk.fittings });
      setAnswers({});
    },
  });
  const set = (id: string, patch: Partial<ClarificationAnswer>): void =>
    setAnswers((a) => ({ ...a, [id]: { requirementId: id, answer: a[id]?.answer ?? 'skip', ...a[id], ...patch } as ClarificationAnswer }));
  const ready = Object.values(answers).filter((a) => a.answer);
  return (
    <section className="section" id="questions" aria-labelledby="q-h">
      <div className="section-head">
        <h2 id="q-h">{gap.clarifications.length === 1 ? 'One question' : `${gap.clarifications.length} questions`} that matter</h2>
        <p>Your answers are saved to your profile and reused for future jobs.</p>
      </div>
      <div className="stack-lg">
        {gap.clarifications.map((c) => {
          const a = answers[c.requirementId];
          const positive = a?.answer === 'yes' || a?.answer === 'some';
          return (
            <div key={c.requirementId} className="grid" style={{ rowGap: 'var(--s-3)' }}>
              <div className="c-7 stack-sm">
                <p style={{ fontSize: 'var(--t-lg)', fontWeight: 600, lineHeight: 1.35 }}>{c.question}</p>
                <p className="xs faint">
                  {REASON_LABEL[c.reason]} · {c.label}
                </p>
              </div>
              <div className="c-5 stack-sm">
                <div className="seg" role="group" aria-label={`Answer: ${c.question}`}>
                  {(
                    [
                      ['yes', 'Yes', 'seg-yes'],
                      ['some', 'Some', ''],
                      ['no', 'No', 'seg-no'],
                      ['skip', 'Not sure', ''],
                    ] as const
                  ).map(([value, label, cls]) => (
                    <button key={value} className={cls} aria-pressed={a?.answer === value} onClick={() => set(c.requirementId, { answer: value })}>
                      {label}
                    </button>
                  ))}
                </div>
                {positive && (
                  <div className="stack-sm reveal">
                    <textarea
                      className="textarea"
                      rows={3}
                      aria-label="Details"
                      placeholder="Which role, what you did, and any real number. Screeners only see what the page proves, and this line is what lets it."
                      value={a?.details ?? ''}
                      onChange={(e) => set(c.requirementId, { details: e.target.value })}
                    />
                    {c.asksYears && (
                      <label className="row small muted">
                        Years of experience
                        <input
                          className="input"
                          type="number"
                          min={0}
                          max={60}
                          step={0.5}
                          style={{ width: 96, height: 36 }}
                          value={a?.years ?? ''}
                          onChange={(e) => set(c.requirementId, { years: e.target.value === '' ? null : Number(e.target.value) })}
                        />
                      </label>
                    )}
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
      {save.error && <div style={{ marginTop: 'var(--s-4)' }}><ErrorNotice error={save.error} /></div>}
      <div className="row" style={{ marginTop: 'var(--s-6)' }}>
        <button className="btn btn-primary" disabled={ready.length === 0 || save.isPending} onClick={() => save.mutate(ready)}>
          {save.isPending && <Loader2 className="icon spin" />} Save {ready.length > 0 ? ready.length : ''} {ready.length === 1 ? 'answer' : 'answers'} and re-measure
        </button>
        <span className="xs faint">Re-measuring is instant — no AI call.</span>
      </div>
    </section>
  );
}

const FILTERS = [
  ['all', 'All'],
  ['strengths', 'Strengths'],
  ['partial', 'Partly evidenced'],
  ['unverified', 'Unverified'],
  ['confirmedGaps', 'Confirmed gaps'],
  ['prerequisites', 'Mandatory'],
] as const;

function Ledger({ gap, linked, setLinked }: { gap: GapResult; linked: string | null; setLinked: (id: string | null) => void }) {
  const [filter, setFilter] = useState<(typeof FILTERS)[number][0]>('all');
  const ids = filter === 'all' ? null : new Set(gap.buckets[filter]);
  const rows = [...gap.requirements].filter((r) => !ids || ids.has(r.requirementId)).sort((a, b) => b.contribution - a.contribution || b.share - a.share);
  return (
    <section className="section" aria-labelledby="ledger-h">
      <div className="section-head">
        <h2 id="ledger-h">Requirement by requirement</h2>
        <div className="tabs" role="tablist" style={{ margin: 0, border: 0, gap: 'var(--s-4)' }}>
          {FILTERS.map(([key, label]) => (
            <button key={key} role="tab" aria-selected={filter === key} onClick={() => setFilter(key)}>
              {label} <span className="faint tnum">{key === 'all' ? gap.requirements.length : gap.buckets[key].length}</span>
            </button>
          ))}
        </div>
      </div>
      <table className="ledger">
        <thead>
          <tr>
            <th style={{ width: 30 }} aria-label="Evidence" />
            <th className="col-req">Requirement</th>
            <th className="r hide-sm">Weight</th>
            <th className="hide-sm col-evidence">Your evidence</th>
            <th className="r">Gap</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr
              key={r.requirementId}
              className={linked === r.requirementId ? 'is-linked' : ''}
              tabIndex={0}
              onMouseEnter={() => setLinked(r.requirementId)}
              onMouseLeave={() => setLinked(null)}
              onFocus={() => setLinked(r.requirementId)}
              onBlur={() => setLinked(null)}
            >
              <td>
                <EvidenceMark status={r.status} share={r.share} mine={r.statusSource === 'user'} title={STATUS_LABEL[r.status]} />
              </td>
              <td>
                <div className="req-text">{r.text}</div>
                <div className="req-meta">
                  {IMPORTANCE_LABEL[r.importance]} · {CATEGORY_LABEL[r.category]}
                  {r.yearsRequired ? ` · ${r.yearsRequired}+ years` : ''}
                  {r.hardPrerequisite && <span className="tag tag-chalk" style={{ marginLeft: 8, height: 18 }}>Mandatory</span>}
                </div>
                <div className="show-sm stack-sm" style={{ marginTop: 'var(--s-2)' }}>
                  <span className={`tag ${evidenceTone(r.status)}`}>{STATUS_LABEL[r.status]}</span>
                  <div className="small muted">{r.evidenceSummary}</div>
                </div>
              </td>
              <td className="r hide-sm faint">{r.share.toFixed(1)}%</td>
              <td className="hide-sm">
                <div className="row" style={{ gap: 'var(--s-2)' }}>
                  <span className={`tag ${evidenceTone(r.status)}`}>{STATUS_LABEL[r.status]}</span>
                  {r.candidateYears !== null && r.yearsRequired ? <span className="xs faint">about {r.candidateYears} yrs evidenced</span> : null}
                </div>
                {(() => {
                  const [lead, rest] = splitProof(r.evidenceSummary);
                  return (
                    <p className="proof">
                      <strong>{lead}</strong>
                      {rest && <span className="muted"> {rest}</span>}
                    </p>
                  );
                })()}
                {r.notes.length > 0 && <div className="xs faint" style={{ marginTop: 4 }}>{r.notes.join(' ')}</div>}
              </td>
              <td className="r" style={{ fontWeight: 650 }}>
                {r.contribution > 0 ? `+${r.contribution.toFixed(1)}` : '0'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="xs faint" style={{ marginTop: 'var(--s-3)' }}>
        Mark size shows each requirement’s weight. A blue ring means you answered it yourself. Gap is in percentage points of the total.
      </p>
    </section>
  );
}

function GrowthPlan({ f, gap }: { f: FittingView; gap: GapResult }) {
  // Still-open gaps first; items you have since confirmed move to the end. Each open step is a numbered waypoint on the gap meter above.
  const steps = planSteps(f, gap);
  return (
    <section className="section" id="plan" aria-labelledby="plan-h">
      <div className="section-head">
        <h2 id="plan-h">Your growth plan</h2>
        <p>What would strengthen your case, most important first. These are next steps, not current qualifications.</p>
      </div>
      {steps.length === 0 ? (
        <p className="muted">Nothing to close — every requirement is evidenced.</p>
      ) : (
        <ol className="list-plain stack-lg">
          {steps.map(({ rec, req, n, settled, recover }) => {
            return (
              <li key={rec.requirementId} className="grid" style={{ rowGap: 'var(--s-3)', borderTop: '1px solid var(--rule)', paddingTop: 'var(--s-4)' }}>
                <div className="c-4">
                  <div className="row" style={{ alignItems: 'baseline', flexWrap: 'nowrap' }}>
                    <span className={`waypoint waypoint-inline ${recover > 0.05 ? '' : 'is-quiet'}`} aria-label={`Step ${n}`}>
                      {n}
                    </span>
                    <div>
                      <div style={{ fontWeight: 650 }}>{req?.text ?? rec.requirementId}</div>
                      {settled && <div className="xs" style={{ color: 'var(--ok)' }}>Confirmed by you — make sure your documents show it</div>}
                      {recover > 0.05 && <div className="xs" style={{ color: 'var(--accent-text)', fontWeight: 650 }}>Wins back about {recover.toFixed(1)} points</div>}
                      <div className="xs faint">
                        {req ? `${IMPORTANCE_LABEL[req.importance]} · ${STATUS_LABEL[req.status]}` : ''} · effort: {rec.effort}
                      </div>
                    </div>
                  </div>
                </div>
                <div className="c-8">
                  <dl className="kv">
                    <dt>Why it matters</dt>
                    <dd>{rec.whyItMatters}</dd>
                    <dt>Next step</dt>
                    <dd>{rec.action}</dd>
                    {rec.practiceProject && (
                      <>
                        <dt>Practice project</dt>
                        <dd>{rec.practiceProject}</dd>
                      </>
                    )}
                    <dt>Evidence to show</dt>
                    <dd>{rec.evidenceToProduce}</dd>
                    {rec.resource && (
                      <>
                        <dt>Resource</dt>
                        <dd>{rec.resource}</dd>
                      </>
                    )}
                  </dl>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

type EditReq = { id: string | null; text: string; category: RequirementCategory; importance: Importance; hardPrerequisite: boolean; yearsRequired: number | null };

function JobSection({ f }: { f: FittingView }) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [reqs, setReqs] = useState<EditReq[]>([]);
  const [details, setDetails] = useState(f.job);
  useEffect(() => {
    setDetails(f.job);
    setReqs((f.requirements ?? []).map((r) => ({ id: r.id, text: r.text, category: r.category, importance: r.importance, hardPrerequisite: r.hardPrerequisite, yearsRequired: r.yearsRequired })));
  }, [f.job, f.requirements, editing]);
  const save = useMutation({
    mutationFn: () => api<FittingView>('PATCH', `/api/fittings/${f.id}`, { job: details ?? undefined, requirements: reqs.filter((r) => r.text.trim().length >= 2) }),
    onSuccess: (view) => {
      qc.setQueryData(qk.fitting(f.id), view);
      setEditing(false);
    },
  });
  if (!f.job) return null;
  return (
    <section className="section" id="job" aria-labelledby="job-h">
      <div className="section-head">
        <h2 id="job-h">The job</h2>
        <div className="row">
          {f.jobUrl && (
            <a className="small" href={f.jobUrl} target="_blank" rel="noreferrer">
              Open posting
            </a>
          )}
          {!editing ? (
            <button className="btn btn-sm" onClick={() => setEditing(true)}>
              Edit job details
            </button>
          ) : (
            <>
              <button className="btn btn-sm btn-quiet" onClick={() => setEditing(false)}>
                Cancel
              </button>
              <button className="btn btn-sm btn-primary" onClick={() => save.mutate()} disabled={save.isPending}>
                Save and re-score
              </button>
            </>
          )}
        </div>
      </div>
      {save.error && <ErrorNotice error={save.error} />}
      {!editing ? (
        <div className="grid">
          <div className="c-7 stack">
            {f.job.summary && <p className="measure">{f.job.summary}</p>}
            {f.job.responsibilities.length > 0 && (
              <div className="stack-sm">
                <div className="label">Responsibilities</div>
                <ul className="bullets small muted">
                  {f.job.responsibilities.map((r) => (
                    <li key={r}>{r}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
          <div className="c-5">
            <dl className="kv">
              <dt>Company</dt>
              <dd>{f.job.company ?? '—'}</dd>
              <dt>Location</dt>
              <dd>{f.job.location ?? '—'}</dd>
              <dt>Arrangement</dt>
              <dd style={{ textTransform: 'capitalize' }}>{f.job.workArrangement}</dd>
              <dt>Type</dt>
              <dd>{f.job.employmentType ?? '—'}</dd>
              <dt>Compensation</dt>
              <dd>{f.job.compensation ?? '—'}</dd>
              <dt>Measured</dt>
              <dd>{fmtDateTime(f.match?.matchedAt)}</dd>
            </dl>
            {f.job.applicationInstructions.length > 0 && (
              <div className="stack-sm" style={{ marginTop: 'var(--s-4)' }}>
                <div className="label">Application instructions</div>
                <ul className="bullets small">
                  {f.job.applicationInstructions.map((r) => (
                    <li key={r}>{r}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
          {f.job.extractionWarnings.length > 0 && (
            <div className="c-12">
              <Notice tone="warn" title="Notes from reading the posting">
                {f.job.extractionWarnings.join(' ')}
              </Notice>
            </div>
          )}
          <details className="c-12">
            <summary className="small muted" style={{ cursor: 'pointer' }}>
              Show the full job description we used
            </summary>
            <pre className="small muted" style={{ whiteSpace: 'pre-wrap', fontFamily: 'inherit', marginTop: 'var(--s-3)' }}>
              {f.jobText}
            </pre>
          </details>
        </div>
      ) : (
        <div className="stack">
          {details && (
            <div className="grid" style={{ rowGap: 'var(--s-3)' }}>
              <div className="c-6 field">
                <label htmlFor="jd-title">Job title</label>
                <input id="jd-title" className="input" value={details.title ?? ''} onChange={(e) => setDetails({ ...details, title: e.target.value || null })} />
              </div>
              <div className="c-6 field">
                <label htmlFor="jd-company">Company</label>
                <input id="jd-company" className="input" value={details.company ?? ''} onChange={(e) => setDetails({ ...details, company: e.target.value || null })} />
              </div>
            </div>
          )}
          <div className="label">Requirements — changing wording means it will be re-measured</div>
          <table className="ledger">
            <thead>
              <tr>
                <th>Requirement</th>
                <th>Importance</th>
                <th className="hide-sm">Type</th>
                <th>Mandatory</th>
                <th className="hide-sm">Years</th>
                <th aria-label="Remove" />
              </tr>
            </thead>
            <tbody>
              {reqs.map((r, i) => (
                <tr key={r.id ?? `new-${i}`}>
                  <td style={{ minWidth: 240 }}>
                    <input className="input" aria-label="Requirement" value={r.text} onChange={(e) => setReqs(reqs.map((x, k) => (k === i ? { ...x, text: e.target.value } : x)))} />
                  </td>
                  <td>
                    <select className="select" aria-label="Importance" value={r.importance} onChange={(e) => setReqs(reqs.map((x, k) => (k === i ? { ...x, importance: e.target.value as Importance } : x)))}>
                      {Object.entries(IMPORTANCE_LABEL).map(([k, v]) => (
                        <option key={k} value={k}>
                          {v}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="hide-sm">
                    <select className="select" aria-label="Type" value={r.category} onChange={(e) => setReqs(reqs.map((x, k) => (k === i ? { ...x, category: e.target.value as RequirementCategory } : x)))}>
                      {Object.entries(CATEGORY_LABEL).map(([k, v]) => (
                        <option key={k} value={k}>
                          {v}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <label className="check">
                      <input type="checkbox" checked={r.hardPrerequisite} onChange={(e) => setReqs(reqs.map((x, k) => (k === i ? { ...x, hardPrerequisite: e.target.checked } : x)))} />
                      <span className="sr-only">Mandatory</span>
                    </label>
                  </td>
                  <td className="hide-sm">
                    <input
                      className="input"
                      aria-label="Years required"
                      type="number"
                      min={0}
                      max={40}
                      style={{ width: 80 }}
                      value={r.yearsRequired ?? ''}
                      onChange={(e) => setReqs(reqs.map((x, k) => (k === i ? { ...x, yearsRequired: e.target.value === '' ? null : Number(e.target.value) } : x)))}
                    />
                  </td>
                  <td className="r">
                    <button className="btn btn-quiet btn-sm" aria-label={`Remove ${r.text}`} onClick={() => setReqs(reqs.filter((_, k) => k !== i))}>
                      <X className="icon-sm" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <button className="btn btn-quiet btn-sm" style={{ justifySelf: 'start' }} onClick={() => setReqs([...reqs, { id: null, text: '', category: 'technical_skill', importance: 'required', hardPrerequisite: false, yearsRequired: null }])}>
            <Plus className="icon-sm" /> Add requirement
          </button>
        </div>
      )}
    </section>
  );
}

/** One job's page. Going straight from one job to another starts it afresh, so nothing of the first (a run being watched, an open dialog) carries over. */
export function FittingPage() {
  const { id = '' } = useParams();
  return <Fitting key={id} id={id} />;
}

function Fitting({ id }: { id: string }) {
  const nav = useNavigate();
  const qc = useQueryClient();
  const q = useFitting(id);
  const [linked, setLinked] = useState<string | null>(null);
  const [genOpId, setGenOpId] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const genOp = useOperation(genOpId);
  // The run this page has seen in progress. Only that one takes you to its suit when it finishes.
  const watched = useRef<string | null>(null);

  const generate = useMutation({
    mutationFn: (contents: SuitContents) => api<{ operation: OperationView }>('POST', `/api/fittings/${id}/generate`, { contents }),
    onSuccess: ({ operation }) => {
      // Known at once, so progress shows without waiting for the first check, and is still there if you leave and come straight back.
      qc.setQueryData(qk.operation(operation.id), operation);
      qc.setQueryData<FittingView>(qk.fitting(id), (view) => view && { ...view, generation: operation, generationFailure: null });
      watched.current = operation.id;
      setGenOpId(operation.id);
    },
  });
  const rematch = useMutation({
    mutationFn: () => api<{ operation: OperationView }>('POST', `/api/fittings/${id}/rematch`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: qk.fitting(id) }),
  });
  const retry = useMutation({
    mutationFn: () => api<{ operation: OperationView }>('POST', `/api/fittings/${id}/retry`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: qk.fitting(id) }),
  });
  const remove = useMutation({
    mutationFn: () => api('DELETE', `/api/fittings/${id}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.fittings });
      nav('/');
    },
  });

  // Pick up a tailoring run started elsewhere (e.g. "Tailor again" from a suit, or one begun before you left this page).
  const liveRun = q.data?.generation?.id ?? null;
  useEffect(() => {
    if (liveRun && liveRun !== genOpId) setGenOpId(liveRun);
  }, [genOpId, liveRun]);

  useEffect(() => {
    const op = genOp.data;
    if (!op) return;
    if (isActive(op)) {
      watched.current = op.id;
      return;
    }
    // A run that ended before this page was looking is already part of what the page shows.
    if (watched.current !== op.id) return;
    watched.current = null;
    void qc.invalidateQueries({ queryKey: qk.fitting(id) });
    if (op.status !== 'succeeded') return;
    const appId = (op.result as { applicationId?: string } | null)?.applicationId;
    void qc.invalidateQueries({ queryKey: qk.applications });
    void qc.invalidateQueries({ queryKey: qk.fittings });
    if (appId) nav(`/suits/${appId}?new=1`);
  }, [genOp.data, id, nav, qc]);

  const f = q.data;
  const gap = f?.gap ?? null;
  const reqs = useMemo(() => gap?.requirements ?? [], [gap]);

  if (q.isError) return <div className="page"><ErrorNotice error={q.error} actions={<Link className="btn btn-sm" to="/tailor">Start again</Link>} /></div>;
  if (!f) return <div className="page"><LoadingBlock lines={5} /></div>;

  const title = f.job?.title ?? 'New job';
  const generating = isActive(genOp.data);
  // Why the last run stopped, from the record, so it is still said if it happened while you were elsewhere.
  const genError = f.generationFailure;
  const lastSuit = f.applications[0];

  return (
    <div className="page">
      {f.operation ? (
        <div className="stack-lg" style={{ maxWidth: 760 }}>
          <header>
            <h1 style={{ fontSize: 'var(--t-2xl)' }}>{f.job?.title ?? 'Reading the posting'}</h1>
            {f.job?.company && <p className="lead">{f.job.company}</p>}
          </header>
          <OperationProgress op={f.operation} title="Measuring the fit" note="Reading what the employer asks for, then checking each requirement against your profile. The score itself is calculated by Perfect Suit, not guessed by the AI." onCancelled={() => void q.refetch()} />
          <div className="row">
            <Link className="btn btn-sm" to="/tailor">
              Measure another job meanwhile
            </Link>
            <span className="xs faint">Jobs are measured side by side, so there’s no need to wait for this one.</span>
          </div>
        </div>
      ) : f.status === 'failed' && !gap ? (
        <div className="stack-lg" style={{ maxWidth: 760 }}>
          <h1 style={{ fontSize: 'var(--t-2xl)' }}>{title}</h1>
          <Notice
            tone="error"
            title={f.lastError?.message ?? 'The analysis did not finish.'}
            actions={
              <>
                <button className="btn btn-sm btn-primary" onClick={() => retry.mutate()} disabled={retry.isPending}>
                  <RefreshCw className="icon-sm" /> Try again
                </button>
                <Link className="btn btn-sm" to="/tailor">
                  Paste the description instead
                </Link>
              </>
            }
          >
            {f.lastError?.action}
          </Notice>
        </div>
      ) : gap ? (
        <>
          <div className="grid" style={{ alignItems: 'start' }}>
            <div className="c-5 stack">
              <div>
                <h1 style={{ fontSize: 28, letterSpacing: '-0.02em' }}>{title}</h1>
                <p className="muted">{[f.job?.company, f.job?.location].filter(Boolean).join(' · ')}</p>
                {lastSuit && (
                  <p className="small muted" style={{ marginTop: 6 }}>
                    Tailored {fmtDateTime(lastSuit.createdAt)}
                    {f.applications.length > 1 ? `, the latest of ${f.applications.length}` : ''} · <Link to={`/suits/${lastSuit.id}`}>Open the suit</Link>
                  </p>
                )}
              </div>
              <GapFigure gap={gap} />
            </div>
            <div className="c-7" style={{ paddingTop: 'var(--s-2)' }}>
              {generating && genOp.data ? (
                <OperationProgress op={genOp.data} title="Tailoring your suit" note="Writing from your evidence only, reading it the way a screener does, then an independent fact-check of every line." />
              ) : (
                <div className="stack">
                  {(f.stale || f.unassessed.length > 0) && (
                    <Notice
                      tone="warn"
                      title={f.stale ? 'Your profile changed since this job was measured.' : `${f.unassessed.length} edited requirement${f.unassessed.length > 1 ? 's haven’t' : ' hasn’t'} been measured yet.`}
                      actions={
                        <button className="btn btn-sm btn-primary" onClick={() => rematch.mutate()} disabled={rematch.isPending}>
                          Re-measure
                        </button>
                      }
                    >
                      Re-measuring uses your current profile so your documents stay accurate.
                    </Notice>
                  )}
                  {genError && (
                    <Notice tone="error" title={`Tailoring didn’t finish. ${genError.message}`}>
                      {genError.action}
                    </Notice>
                  )}
                  {generate.error && <ErrorNotice error={generate.error} />}
                  {rematch.error && <ErrorNotice error={rematch.error} />}
                  <DecisionPanel f={f} gap={gap} generating={generate.isPending} onGenerate={(contents) => generate.mutate(contents)} />
                </div>
              )}
            </div>
            <div className="c-12 panel gap-panel">
              <div className="gap-panel-head">
                <span>0 is a perfect fit; the further right, the more of this role your evidence doesn’t reach yet.</span>
                <span>Plausible range {gap.range.min}–{gap.range.max}%</span>
              </div>
              <MeasureStrip score={gap.score} range={gap.range} threshold={gap.threshold} band={gap.band} animate />
              <CompositionBar reqs={reqs} score={gap.score} linked={linked} setLinked={setLinked} />
              <div className="strip-caption">
                <span className="hover-hint">Hover a part of the breakdown to find its requirement below.</span>
                <span>The bracket over the bar shows how far open questions could still move the gap.</span>
              </div>
              <p className="sheet-data">
                {[
                  `${gap.coverage}% evidence coverage · ${gap.confidence} confidence`,
                  `${gap.buckets.strengths.length} demonstrated`,
                  gap.buckets.partial.length ? `${gap.buckets.partial.length} partly evidenced` : null,
                  gap.buckets.unverified.length ? `${gap.buckets.unverified.length} not yet verified` : null,
                  gap.buckets.confirmedGaps.length ? `${gap.buckets.confirmedGaps.length} confirmed ${gap.buckets.confirmedGaps.length === 1 ? 'gap' : 'gaps'}` : null,
                  gap.buckets.prerequisites.length ? `${gap.buckets.prerequisites.length} mandatory` : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            </div>
            {f.match?.fitNarrative && (
              <div className="c-8">
                <p className="measure" style={{ fontSize: 'var(--t-lg)', lineHeight: 1.55 }}>
                  {f.match.fitNarrative}
                </p>
              </div>
            )}
          </div>

          {f.outlook && gap.decision === 'eligible' && <MustHaves f={f} outlook={f.outlook} />}
          {gap.clarifications.length > 0 && <Questions f={f} gap={gap} />}
          <Ledger gap={gap} linked={linked} setLinked={setLinked} />
          <GrowthPlan f={f} gap={gap} />
          <JobSection f={f} />

          <section className="section">
            <div className="row-between">
              <p className="xs faint" style={{ maxWidth: '70ch' }}>
                The gap is an estimate of how much of this role’s weighted requirements your profile doesn’t yet evidence. It is not a probability of getting an
                interview. Method: importance weights × shortfall, unknowns counted as uncertain (not missing), mandatory requirements checked separately.
              </p>
              <button className="btn btn-quiet btn-sm" onClick={() => setConfirmDelete(true)}>
                <Trash2 className="icon-sm" /> Discard this job
              </button>
            </div>
          </section>
        </>
      ) : (
        <LoadingBlock lines={5} />
      )}
      <ConfirmDialog
        open={confirmDelete}
        title="Discard this job?"
        confirmLabel="Discard"
        busy={remove.isPending}
        onClose={() => setConfirmDelete(false)}
        onConfirm={() => remove.mutate()}
      >
        <p>The job description and its analysis are deleted from this computer. Tailored suits you already made stay in your history.</p>
      </ConfirmDialog>
    </div>
  );
}
