import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { useState } from 'react';
import type { ClarificationAnswer } from '../../shared/gap.ts';
import type { MustHaveOutlook, OutlookItem } from '../../shared/screening.ts';
import { api, type FittingView } from '../lib/api.ts';
import { qk } from '../lib/hooks.ts';
import { ErrorNotice, Notice } from './ui.tsx';

function ProofRow({ item, value, onChange }: { item: OutlookItem; value: string; onChange: (v: string) => void }) {
  return (
    <div className="grid" style={{ rowGap: 'var(--s-2)', borderTop: '1px solid var(--rule)', paddingTop: 'var(--s-4)' }}>
      <div className="c-6 stack-sm">
        <p style={{ fontWeight: 600, lineHeight: 1.35 }}>{item.text}</p>
        <p className="small muted">{item.note}</p>
      </div>
      <div className="c-6">
        <textarea
          className="textarea"
          rows={2}
          aria-label={`Proof for: ${item.text}`}
          placeholder="Which role, what you did, any real number. Leave it blank if it isn’t true."
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      </div>
    </div>
  );
}

/**
 * The same job, read the way a must-have-first screener reads it. A weighted gap
 * can look small while one required item still stops the resume reaching a B,
 * so this says so before anything is written.
 */
export function MustHaves({ f, outlook }: { f: FittingView; outlook: MustHaveOutlook }) {
  const qc = useQueryClient();
  const [lines, setLines] = useState<Record<string, string>>({});
  // The questions below already ask about these.
  const asked = new Set(f.gap?.clarifications.map((c) => c.requirementId) ?? []);
  const rows = [...outlook.needsProof, ...outlook.open.filter((o) => !asked.has(o.requirementId))];
  const filled = rows.filter((r) => lines[r.requirementId]?.trim());
  const save = useMutation({
    mutationFn: () => {
      const answers: ClarificationAnswer[] = filled.map((r) => ({ requirementId: r.requirementId, answer: r.limited ? 'some' : 'yes', details: lines[r.requirementId]!.trim() }));
      return api<FittingView>('POST', `/api/fittings/${f.id}/answers`, { answers });
    },
    onSuccess: (view) => {
      qc.setQueryData(qk.fitting(f.id), view);
      void qc.invalidateQueries({ queryKey: qk.profile });
      void qc.invalidateQueries({ queryKey: qk.fittings });
      setLines({});
    },
  });
  const capped = outlook.bestGrade === 'C' || outlook.bestGrade === 'D';
  return (
    <section className="section" id="must-haves" aria-labelledby="must-h">
      <div className="section-head">
        <h2 id="must-h">What a screener checks first</h2>
        <p>Big-company software grades must-haves before anything else, one at a time, on the resume’s text alone. Workday’s published rule: an A or B needs every one of them.</p>
      </div>
      <div className="stack-lg">
        <div className="facts">
          <div className="fact">
            <div className="fact-value">
              {outlook.met} of {outlook.total}
            </div>
            <div className="fact-label">must-haves in your record</div>
          </div>
          <div className="fact">
            <div className="fact-value">{outlook.bestGrade}</div>
            <div className="fact-label">the best grade this resume can reach</div>
          </div>
          <div className="fact">
            <div className="fact-value">{outlook.blockers.length}</div>
            <div className="fact-label">wording can’t close</div>
          </div>
          <div className="fact">
            <div className="fact-value">{rows.length}</div>
            <div className="fact-label">a true line from you could close</div>
          </div>
        </div>
        {capped && (
          <Notice tone="warn" title={`On must-have-first screeners, this resume tops out at a ${outlook.bestGrade}, however well it’s written.`}>
            <ul className="bullets small" style={{ marginBottom: 'var(--s-2)' }}>
              {outlook.blockers.map((b) => (
                <li key={b.requirementId}>
                  <strong>{b.text}.</strong> {b.note}
                </li>
              ))}
            </ul>
            It can still be worth sending: postings often ask for more than they hire, and not every employer screens this way (Greenhouse says its matching never rejects anyone by itself). For this one, a referral will do more than any wording can.
          </Notice>
        )}
        {rows.length > 0 && (
          <div className="stack">
            <p className="small muted">A screener can’t see your profile or your answers, only the page. Each true line here gives the writer something real to put on it, and it’s saved for every future job. Only write what you could defend in an interview.</p>
            {rows.map((r) => (
              <ProofRow key={r.requirementId} item={r} value={lines[r.requirementId] ?? ''} onChange={(v) => setLines((l) => ({ ...l, [r.requirementId]: v }))} />
            ))}
            {save.error && <ErrorNotice error={save.error} />}
            <div className="row">
              <button className="btn btn-primary" disabled={filled.length === 0 || save.isPending} onClick={() => save.mutate()}>
                {save.isPending && <Loader2 className="icon spin" />} Save {filled.length > 0 ? filled.length : ''} {filled.length === 1 ? 'line' : 'lines'} and re-measure
              </button>
              <span className="xs faint">Instant, no AI call.</span>
            </div>
          </div>
        )}
        {outlook.formOnly.length > 0 && <p className="xs faint">Left out because the application form asks them, not the resume: {outlook.formOnly.join('; ')}.</p>}
      </div>
    </section>
  );
}
