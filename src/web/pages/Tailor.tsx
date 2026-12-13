import { Link } from 'react-router';
import { bandFor } from '../../shared/band.ts';
import { JobIntake } from '../components/JobIntake.tsx';
import { MeasureStrip } from '../components/marks.tsx';
import { LoadingBlock, Notice, PageHead } from '../components/ui.tsx';
import { DECISION_LABEL, fmtDateTime } from '../lib/format.ts';
import { useFittings, useProfile, useSettings, useStatus } from '../lib/hooks.ts';
import { PassNotice } from './Plans.tsx';

export function Tailor() {
  const status = useStatus();
  const profile = useProfile();
  const fittings = useFittings();
  const threshold = useSettings().data?.gapThreshold ?? 30;
  const pass = status.data?.account?.pass;
  const ready = Boolean(profile.data?.profile?.facts) && Boolean(status.data?.ai.ready) && (!pass?.required || pass.active);
  return (
    <div className="page">
      <PageHead
        title="Tailor a suit"
        lead="Start with the job. A link works for most company career pages and job boards; if a site blocks automated reading, paste the description instead."
      />
      <div className="grid">
        <div className="c-8 stack">
          <PassNotice />
          {!profile.data?.profile?.facts && profile.data ? (
            <Notice title="Upload your resume first." actions={<Link className="btn btn-sm" to="/profile">Go to My Profile</Link>}>
              Every measurement compares the job with your profile.
            </Notice>
          ) : (
            <JobIntake disabled={!ready} />
          )}
          {status.data && !status.data.ai.ready && (
            <div style={{ marginTop: 'var(--s-4)' }}>
              <Notice tone="warn" title={status.data.ai.problems[0]?.message ?? 'The AI connection is not ready.'}>
                {status.data.ai.problems[0]?.action}
              </Notice>
            </div>
          )}
        </div>
        <aside className="c-4 stack small muted">
          <div className="label" style={{ color: 'var(--ink)' }}>What happens next</div>
          <ol className="bullets">
            <li>The posting is read and its requirements listed, with what’s mandatory kept apart from nice-to-haves.</li>
            <li>Each requirement is checked against your profile. Perfect Suit calculates the gap itself.</li>
            <li>If anything unclear could change the result, you’ll get a short question.</li>
            <li>Within your limit, one click tailors your resume and cover letter.</li>
          </ol>
        </aside>
      </div>

      <section className="section" aria-labelledby="recent-h">
        <div className="section-head">
          <h2 id="recent-h">Measured jobs</h2>
        </div>
        {fittings.isLoading ? (
          <LoadingBlock />
        ) : !fittings.data?.length ? (
          <p className="muted">No jobs measured yet.</p>
        ) : (
          <table className="ledger">
            <thead>
              <tr>
                <th>Role</th>
                <th style={{ width: '30%' }}>Gap</th>
                <th>Status</th>
                <th className="hide-sm">Updated</th>
              </tr>
            </thead>
            <tbody>
              {fittings.data.map((f) => (
                <tr key={f.id}>
                  <td>
                    <Link className="row-link" to={`/tailor/${f.id}`}>
                      <div className="req-text">{f.title ?? 'Reading the posting…'}</div>
                      <div className="req-meta">{f.company ?? ''}</div>
                    </Link>
                  </td>
                  <td>
                    {f.score !== null ? (
                      <div className="gap-cell">
                        <span className="tnum">{f.score}%</span>
                        <MeasureStrip score={f.score} threshold={threshold} band={bandFor(f.score, threshold)} size="mini" />
                      </div>
                    ) : (
                      <span className="faint">—</span>
                    )}
                  </td>
                  <td className="small">
                    {f.generating ? 'Tailoring…' : f.analyzing ? 'Measuring…' : f.applicationCount > 0 ? `Tailored${f.applicationCount > 1 ? ` ×${f.applicationCount}` : ''}` : f.status === 'failed' ? 'Needs attention' : f.decision ? DECISION_LABEL[f.decision] : '—'}
                  </td>
                  <td className="hide-sm faint">{fmtDateTime(f.updatedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
