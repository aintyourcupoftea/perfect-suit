import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Loader2, RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import type { ClarificationAnswer } from '../../shared/gap.ts';
import { DEPTH_LABEL, VERDICT_LABEL, type Fix, type ScreenVerdict, type ScreenedRequirement, type ScreeningReport, type Verdict } from '../../shared/screening.ts';
import { api, type ApplicationView, type OperationView } from '../lib/api.ts';
import { IMPORTANCE_LABEL, fmtDateTime } from '../lib/format.ts';
import { isActive, qk, useOperation } from '../lib/hooks.ts';
import { StateGlyph } from './marks.tsx';
import { ErrorNotice, Notice, OperationProgress } from './ui.tsx';

const VERDICT_BAND: Record<Verdict, string> = { elite: 'band-strong', strong: 'band-strong', at_risk: 'band-at_limit', held: 'band-outside' };
const READING_LABEL: Record<ScreenVerdict, string> = { met: 'Proven', partly: 'Partly shown', not_shown: 'Not shown', not_met: 'Not met' };
const FIX_LABEL: Record<Exclude<Fix, 'none'>, string> = { show: 'Not on the page yet', prove: 'Needs your proof', answer: 'Yours to answer', years: 'Years', real_gap: 'A real gap' };
const RECRUITER_LABEL: Record<ScreeningReport['recruiter']['decision'], string> = { advance: 'Would advance', maybe: 'Might advance', hold: 'Would hold' };

function RunPanel({ app, label }: { app: ApplicationView; label: string }) {
  const qc = useQueryClient();
  const [opId, setOpId] = useState<string | null>(app.screeningOperation?.id ?? null);
  const op = useOperation(opId);
  const run = useMutation({
    mutationFn: () => api<{ operation: OperationView }>('POST', `/api/applications/${app.id}/screen`),
    onSuccess: ({ operation }) => {
      // Known at once, so progress shows without waiting for the first check.
      qc.setQueryData(qk.operation(operation.id), operation);
      setOpId(operation.id);
    },
  });
  useEffect(() => {
    if (op.data?.status === 'succeeded') {
      void qc.invalidateQueries({ queryKey: qk.application(app.id) });
      setOpId(null);
    }
  }, [op.data?.status, qc, app.id]);
  if (op.data && isActive(op.data)) return <OperationProgress op={op.data} title="Reading the file" note="A blind reader judges the finished PDF against this job’s requirements. It sees nothing else." />;
  return (
    <div className="stack-sm">
      {run.error && <ErrorNotice error={run.error} />}
      {op.data?.error && <Notice tone="error" title={op.data.error.message}>{op.data.error.action}</Notice>}
      <div>
        <button className="btn" onClick={() => run.mutate()} disabled={run.isPending}>
          {run.isPending ? <Loader2 className="icon spin" /> : <RefreshCw className="icon-sm" />} {label}
        </button>
      </div>
    </div>
  );
}

function HoldingRow({ r, value, onChange, canAnswer }: { r: ScreenedRequirement; value: string; onChange: (v: string) => void; canAnswer: boolean }) {
  const askable = canAnswer && (r.fix === 'prove' || r.fix === 'answer');
  return (
    <div className="grid" style={{ rowGap: 'var(--s-2)', borderTop: '1px solid var(--rule)', paddingTop: 'var(--s-4)' }}>
      <div className={askable ? 'c-6 stack-sm' : 'c-12 stack-sm'}>
        <p style={{ fontWeight: 600, lineHeight: 1.35 }}>
          {r.text} <span className="tag" style={{ marginLeft: 6 }}>{r.fix === 'none' ? '' : FIX_LABEL[r.fix]}</span>
        </p>
        <p className="small muted">{r.fixNote}</p>
        <p className="xs faint">The reader said: {r.reason}</p>
      </div>
      {askable && (
        <div className="c-6">
          <textarea className="textarea" rows={2} aria-label={`Proof for: ${r.text}`} placeholder="Which role, what you did, any real number. Leave it blank if it isn’t true." value={value} onChange={(e) => onChange(e.target.value)} />
        </div>
      )}
    </div>
  );
}

function Holding({ app, report }: { app: ApplicationView; report: ScreeningReport }) {
  const qc = useQueryClient();
  const nav = useNavigate();
  const [lines, setLines] = useState<Record<string, string>>({});
  const [numbers, setNumbers] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState(false);
  const rank: Record<Exclude<Fix, 'none'>, number> = { prove: 0, answer: 1, show: 2, years: 3, real_gap: 4 };
  const rows = report.requirements
    .filter((r): r is ScreenedRequirement & { fix: Exclude<Fix, 'none'> } => r.fix !== 'none')
    .sort((a, b) => Number(b.importance === 'required') - Number(a.importance === 'required') || rank[a.fix] - rank[b.fix] || b.share - a.share);
  const answers: ClarificationAnswer[] = rows
    .filter((r) => lines[r.requirementId]?.trim())
    .map((r) => ({ requirementId: r.requirementId, answer: r.measured === 'user_limited' ? 'some' : 'yes', details: lines[r.requirementId]!.trim() }));
  const proof = report.numberQuestions.filter((q) => numbers[q.key]?.trim()).map((q) => ({ key: q.key, topic: q.quote, details: numbers[q.key]!.trim() }));
  const save = useMutation({
    mutationFn: async () => {
      if (answers.length && app.fittingId) await api('POST', `/api/fittings/${app.fittingId}/answers`, { answers });
      if (proof.length) await api('POST', '/api/profile/proof', { items: proof });
    },
    onSuccess: () => {
      setLines({});
      setNumbers({});
      setSaved(true);
      void qc.invalidateQueries({ queryKey: qk.profile });
      void qc.invalidateQueries({ queryKey: qk.fittings });
    },
  });
  const again = useMutation({
    mutationFn: (fittingId: string) => api<{ operation: OperationView }>('POST', `/api/fittings/${fittingId}/generate`),
    onSuccess: (_r, fittingId) => {
      void qc.invalidateQueries({ queryKey: qk.fitting(fittingId) });
      nav(`/tailor/${fittingId}`);
    },
  });
  const pending = answers.length + proof.length;
  if (!rows.length && !report.numberQuestions.length) return null;
  return (
    <section className="section" aria-labelledby="holding-h">
      <div className="section-head">
        <h2 id="holding-h">What would make it stronger</h2>
        <p>Your true answers are the only thing that can add evidence here. They go to your profile, for this job and every later one. Write only what you could defend in an interview.</p>
      </div>
      <div className="stack">
        {rows.map((r) => (
          <HoldingRow key={r.requirementId} r={r} value={lines[r.requirementId] ?? ''} onChange={(v) => setLines((l) => ({ ...l, [r.requirementId]: v }))} canAnswer={Boolean(app.fittingId)} />
        ))}
        {report.numberQuestions.length > 0 && <div className="label" style={{ marginTop: 'var(--s-4)' }}>Numbers only you know</div>}
        {report.numberQuestions.map((q) => (
          <div key={q.key} className="grid" style={{ rowGap: 'var(--s-2)', borderTop: '1px solid var(--rule)', paddingTop: 'var(--s-4)' }}>
            <div className="c-6 stack-sm">
              <p style={{ fontWeight: 600, lineHeight: 1.35 }}>{q.question}</p>
              <p className="xs faint">{q.quote}</p>
            </div>
            <div className="c-6">
              <textarea className="textarea" rows={2} aria-label={q.question} placeholder="The real figure, or leave it blank." value={numbers[q.key] ?? ''} onChange={(e) => setNumbers((n) => ({ ...n, [q.key]: e.target.value }))} />
            </div>
          </div>
        ))}
        {save.error && <ErrorNotice error={save.error} />}
        {again.error && <ErrorNotice error={again.error} />}
        {saved && !pending && <Notice tone="ok" title="Saved to your profile.">Tailor again and the writer can use it.</Notice>}
        <div className="row">
          <button className="btn" disabled={pending === 0 || save.isPending} onClick={() => save.mutate()}>
            {save.isPending && <Loader2 className="icon spin" />} Save {pending > 0 ? pending : ''} {pending === 1 ? 'answer' : 'answers'}
          </button>
          {app.fittingId && (
            <button className={saved ? 'btn btn-primary' : 'btn btn-quiet'} disabled={again.isPending} onClick={() => again.mutate(app.fittingId!)}>
              {again.isPending && <Loader2 className="icon spin" />} Tailor again with what you’ve added
            </button>
          )}
        </div>
      </div>
    </section>
  );
}

export function ScreeningTab({ app }: { app: ApplicationView }) {
  const report = app.validation.screening ?? null;
  if (!report) {
    return (
      <div className="stack" style={{ maxWidth: 680 }}>
        <h2 style={{ fontSize: 'var(--t-xl)' }}>This suit hasn’t been through the panel.</h2>
        <p className="muted">A blind reader judges the finished PDF the way big-company software does: its text alone, must-haves first. It counts as one AI call on your plan, and it changes nothing in the suit.</p>
        <RunPanel app={app} label="Run the panel" />
      </div>
    );
  }
  const stale = report.documentRevision !== app.documents.resume?.current.revisionNo;
  const denser = report.numbers.bullets > 0 ? `${report.numbers.withNumbers} of ${report.numbers.bullets}` : '0';
  return (
    <div className="stack-lg">
      {stale && (
        <Notice tone="warn" title="You’ve edited the resume since this read." actions={<RunPanel app={app} label="Read it again" />}>
          This report is about the earlier version.
        </Notice>
      )}
      <div className="grid" style={{ alignItems: 'center' }}>
        <div className="c-4 row" style={{ gap: 'var(--s-4)', flexWrap: 'nowrap' }}>
          <div className={`grade-tile ${VERDICT_BAND[report.verdict]}`} role="img" aria-label={`Grade ${report.grade}`}>
            {report.grade}
          </div>
          <div className={`band-word ${VERDICT_BAND[report.verdict]}`} style={{ marginTop: 0 }}>
            {VERDICT_LABEL[report.verdict]}
          </div>
        </div>
        <div className="c-8 stack-sm">
          <p className="lead">{report.verdictReason}</p>
          {report.firstRead && (
            <p className="small muted">
              The first draft proved {report.firstRead.met} of {report.firstRead.total}.{report.strengthened ? ' A revision pass then brought out what the reader couldn’t see, and the fact-checker went through every change.' : ''}
            </p>
          )}
          <p className="xs faint">Read from the exported PDF, {fmtDateTime(report.checkedAt)}. The grade follows Workday’s published rule; the reader sees only this file and the job’s requirements.</p>
        </div>
      </div>

      <div className="facts">
        <div className="fact">
          <div className="fact-value">{report.mustHaves.met} of {report.mustHaves.total}</div>
          <div className="fact-label">must-haves the file proves</div>
        </div>
        <div className="fact">
          <div className="fact-value">{report.niceToHaves.met} of {report.niceToHaves.total}</div>
          <div className="fact-label">nice-to-haves</div>
        </div>
        <div className="fact">
          <div className="fact-value">{report.visibleGap}%</div>
          <div className="fact-label">gap the file shows ({report.measuredGap}% from your whole profile)</div>
        </div>
        <div className="fact">
          <div className="fact-value">{denser}</div>
          <div className="fact-label">bullets with a real number</div>
        </div>
      </div>

      <div className="grid" style={{ alignItems: 'start' }}>
        <div className="c-4 stack-sm">
          <div className="label">The recruiter’s read</div>
          <p style={{ fontWeight: 650, fontSize: 'var(--t-lg)' }}>{RECRUITER_LABEL[report.recruiter.decision]}</p>
          <p className="small muted">{report.recruiter.reason}</p>
        </div>
        <div className="c-4 stack-sm">
          <div className="label">Floor and ceiling</div>
          <p style={{ fontWeight: 650, fontSize: 'var(--t-lg)' }}>{DEPTH_LABEL[report.floor.depth]} to {DEPTH_LABEL[report.ceiling.depth].toLowerCase()}</p>
          <p className="small muted">{report.floor.requirement ? `Your weakest must-have: ${report.floor.requirement}.` : 'No must-haves were found.'}{report.ceiling.requirement && report.ceiling.depth > report.floor.depth ? ` Your strongest: ${report.ceiling.requirement}.` : ''}</p>
        </div>
        <div className="c-4 stack-sm">
          <div className="label">The skeptic</div>
          <p style={{ fontWeight: 650, fontSize: 'var(--t-lg)' }}>{report.doubts.length === 0 ? 'Nothing stood out' : `${report.doubts.length} line${report.doubts.length > 1 ? 's' : ''} to be ready to defend`}</p>
          {report.doubts.length > 0 && (
            <ul className="list-plain stack-sm">
              {report.doubts.map((d) => (
                <li key={d.quote} className="small">
                  <span className="muted">“{d.quote}”</span> {d.concern}
                  {d.serious && <span className="tag tag-chalk" style={{ marginLeft: 6 }}>looks inflated</span>}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      <Holding app={app} report={report} />

      <section className="section" aria-labelledby="reads-h">
        <div className="section-head">
          <h2 id="reads-h">Requirement by requirement</h2>
          <p>What the reader found in the file, and where.</p>
        </div>
        <table className="ledger">
          <thead>
            <tr>
              <th>Requirement</th>
              <th>Reading</th>
              <th className="hide-sm">Proof</th>
            </tr>
          </thead>
          <tbody>
            {[...report.requirements]
              .sort((a, b) => Number(b.importance === 'required') - Number(a.importance === 'required') || a.depth - b.depth || b.share - a.share)
              .map((r) => (
                <tr key={r.requirementId}>
                  <td style={{ minWidth: 220 }}>
                    <div className="req-text">{r.text}</div>
                    <div className="req-meta">{IMPORTANCE_LABEL[r.importance]}{r.screenable ? '' : ' · a page can’t really prove this'}</div>
                  </td>
                  <td className="small" style={{ whiteSpace: 'nowrap' }}>
                    <div style={{ fontWeight: 600, color: r.verdict === 'met' ? 'var(--ok)' : r.verdict === 'not_met' ? 'var(--bad)' : 'var(--ink)' }}>{READING_LABEL[r.verdict]}</div>
                    <div className="xs faint">{DEPTH_LABEL[r.depth]}{r.where ? ` · ${r.where}` : ''}</div>
                  </td>
                  <td className="hide-sm small muted" style={{ maxWidth: 460 }}>{r.quote ? `“${r.quote}”` : r.reason}</td>
                </tr>
              ))}
          </tbody>
        </table>
      </section>

      <section className="section" aria-labelledby="file-h">
        <div className="section-head">
          <h2 id="file-h">The file itself</h2>
        </div>
        <ul className="list-plain">
          {report.checks.map((c) => (
            <li key={c.id} style={{ display: 'grid', gridTemplateColumns: '24px 1fr', gap: 12, padding: '14px 0', borderBottom: '1px solid var(--rule)' }}>
              <span style={{ paddingTop: 3 }}>
                <StateGlyph state={c.status} />
              </span>
              <div>
                <div style={{ fontWeight: 600 }}>{c.label}</div>
                <div className="small muted">{c.detail}</div>
              </div>
            </li>
          ))}
        </ul>
        {report.formOnly.length > 0 && <p className="xs faint" style={{ marginTop: 'var(--s-3)' }}>Not judged here, because the application form asks them: {report.formOnly.join('; ')}.</p>}
      </section>

      <section className="section">
        <div className="row-between" style={{ alignItems: 'flex-start' }}>
          <p className="xs faint" style={{ maxWidth: '70ch' }}>
            This panel is our simulation, built from what Workday, Ashby, Eightfold and Greenhouse publish about how they screen. It isn’t any employer’s real system, and AI readers can disagree with each other, so treat it as a strict second opinion rather than a promise. It can only ever credit what is true and on the page.
          </p>
          {!stale && <RunPanel app={app} label="Read it again" />}
        </div>
      </section>
    </div>
  );
}
