import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowRight } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { JobIntake } from '../components/JobIntake.tsx';
import { MeasureStrip, TerrainMap } from '../components/marks.tsx';
import { ErrorNotice, LoadingBlock, Notice, PageHead } from '../components/ui.tsx';
import { api } from '../lib/api.ts';
import { displayName } from '../../shared/names.ts';
import { DECISION_LABEL, firstName, fmtDate, greeting, suitNumber } from '../lib/format.ts';
import { qk, useApplications, useFittings, useProfile, useSettings, useStatus } from '../lib/hooks.ts';

export function Dashboard() {
  const status = useStatus();
  const profileQ = useProfile();
  const fittings = useFittings();
  const apps = useApplications();
  const settings = useSettings();
  const profile = profileQ.data?.profile;
  const name = firstName(profile?.facts?.contact.fullName);
  const saved = settings.data?.gapThreshold ?? 30;
  // Dragging the limit previews it on every job at once; saving makes it yours.
  const [preview, setPreview] = useState<number | null>(null);
  const threshold = preview ?? saved;
  const [active, setActive] = useState<string | null>(null);
  const qc = useQueryClient();
  const saveLimit = useMutation({
    mutationFn: (gapThreshold: number) => api('PATCH', '/api/settings', { gapThreshold }),
    onSuccess: (next) => {
      qc.setQueryData(qk.settings, next);
      void qc.invalidateQueries({ queryKey: qk.status });
      void qc.invalidateQueries({ queryKey: qk.fittings });
      setPreview(null);
    },
  });
  const ready = Boolean(profile?.facts) && Boolean(status.data?.ai.ready);
  const waiting = (fittings.data ?? []).filter((f) => f.applicationCount === 0);
  const open = waiting.slice(0, 5);
  const mapped = waiting.filter((f) => f.score !== null).slice(0, 12);
  const suits = apps.data ?? [];

  return (
    <div className="page">
      <PageHead title={`${greeting()}${name ? `, ${name}` : ''}.`} lead="Bring a role you want. We’ll measure your real experience against it, then tailor everything that’s true." />

      {status.data && !status.data.ai.ready && (
        <div style={{ marginBottom: 'var(--s-6)' }}>
          <Notice tone="warn" title={status.data.ai.problems[0]?.message ?? 'The AI connection is not ready.'} actions={<Link to="/settings" className="btn btn-sm">Open settings</Link>}>
            {status.data.ai.problems[0]?.action}
          </Notice>
        </div>
      )}

      <div className="grid">
        <section className="c-8 panel" aria-labelledby="tailor-h">
          <h2 id="tailor-h" className="sr-only">
            Tailor a suit
          </h2>
          {profile && !profile.facts ? (
            <Notice title="Your profile is still being measured.">You can bring a job as soon as the analysis finishes.</Notice>
          ) : (
            <JobIntake disabled={!ready} />
          )}
        </section>

        <aside className="c-4 profile-card" aria-labelledby="you-h">
          {!profileQ.data ? (
            <LoadingBlock />
          ) : profile?.facts ? (
            <div className="stack">
              <div>
                <h2 id="you-h" style={{ fontSize: 'var(--t-lg)' }}>
                  {displayName(profile.facts.contact.fullName ?? '')}
                </h2>
                <p className="muted small" style={{ marginTop: 4 }}>
                  {profile.facts.contact.headline ?? profile.computed?.currentRole?.title}
                </p>
              </div>
              <div className="facts" style={{ gridTemplateColumns: '1fr 1fr' }}>
                <div className="fact">
                  <div className="fact-value">{profile.computed?.totalYearsExperience ?? '—'}</div>
                  <div className="fact-label">years of experience</div>
                </div>
                <div className="fact">
                  <div className="fact-value">{profile.computed?.skillCounts.demonstrated ?? 0}</div>
                  <div className="fact-label">skills shown in your work</div>
                </div>
              </div>
              {profile.insights?.strengths.length ? (
                <div className="stack-sm">
                  <div className="label">What sets you apart</div>
                  <ul className="bullets small">
                    {profile.insights.strengths.slice(0, 3).map((s) => (
                      <li key={s.title}>{s.title}</li>
                    ))}
                  </ul>
                </div>
              ) : null}
              <p className="xs faint">
                Resume version {profile.version.versionNo}, revision {profile.revision?.revisionNo ?? 1} · <Link to="/profile">Review profile</Link>
              </p>
            </div>
          ) : null}
        </aside>
      </div>

      <section className="section" aria-labelledby="fitting-h">
        <div className="section-head">
          <h2 id="fitting-h">In the fitting room</h2>
          <p>Jobs you’ve measured but not tailored yet.</p>
        </div>
        {fittings.isLoading ? (
          <LoadingBlock />
        ) : open.length === 0 ? (
          <p className="muted">Nothing waiting. Jobs you measure appear here until you tailor them.</p>
        ) : (
          <div className="stack">
          {mapped.length > 0 && (
            <div className="terrain">
              <div className="terrain-head">
                <span>
                  Every job you’re weighing, on one slope. {mapped.filter((f) => (f.score ?? 0) <= threshold).length} of {mapped.length} sit within {preview !== null ? 'this' : 'your'} limit.
                </span>
                <span>Hover a point to find its row</span>
              </div>
              <TerrainMap
                threshold={threshold}
                active={active}
                onActive={setActive}
                points={mapped.map((f) => ({ id: f.id, score: f.score ?? 0, label: f.title ?? 'Untitled role', href: `/tailor/${f.id}` }))}
              />
              <div className="limit-control">
                <label htmlFor="dash-limit" className="label">
                  Your limit
                </label>
                <input
                  id="dash-limit"
                  type="range"
                  min={10}
                  max={50}
                  step={1}
                  value={threshold}
                  aria-valuetext={`${threshold} percent`}
                  onChange={(e) => setPreview(Number(e.target.value) === saved ? null : Number(e.target.value))}
                />
                <span className="limit-value tnum">{threshold}%</span>
              </div>
              {preview !== null && (
                <div className="row reveal" style={{ marginTop: 'var(--s-3)' }}>
                  <button className="btn btn-primary btn-sm" onClick={() => saveLimit.mutate(preview)} disabled={saveLimit.isPending}>
                    Save {preview}% as my limit
                  </button>
                  <button className="btn btn-quiet btn-sm" onClick={() => setPreview(null)}>
                    Back to {saved}%
                  </button>
                  <span className="xs faint">Only a preview until you save. Mandatory requirements can still block a role on their own.</span>
                </div>
              )}
              {saveLimit.error && <ErrorNotice error={saveLimit.error} />}
            </div>
          )}
          <table className="ledger">
            <thead>
              <tr>
                <th>Role</th>
                <th className="hide-sm">Measured</th>
                <th style={{ width: '28%' }} className="hide-sm">
                  Gap
                </th>
                <th>Status</th>
                <th aria-label="Open" />
              </tr>
            </thead>
            <tbody>
              {open.map((f) => (
                <tr key={f.id} className={active === f.id ? 'is-linked' : ''} onMouseEnter={() => setActive(f.id)} onMouseLeave={() => setActive(null)}>
                  <td>
                    <Link className="row-link" to={`/tailor/${f.id}`}>
                      <div className="req-text">{f.title ?? 'Reading the posting…'}</div>
                      <div className="req-meta">{f.company ?? ''}</div>
                    </Link>
                    {f.score !== null && (
                      <div className="show-sm mini-row">
                        <span className="tnum">{f.score}%</span>
                        <MeasureStrip score={f.score} threshold={threshold} band={f.score > threshold ? 'outside' : 'stretch'} size="mini" />
                      </div>
                    )}
                  </td>
                  <td className="hide-sm faint tnum">{fmtDate(f.updatedAt)}</td>
                  <td className="hide-sm">
                    {f.score !== null ? (
                      <div className="row" style={{ flexWrap: 'nowrap' }}>
                        <span className="tnum" style={{ fontWeight: 700, width: 38 }}>
                          {f.score}%
                        </span>
                        <div style={{ flex: 1 }}>
                          <MeasureStrip score={f.score} threshold={threshold} band={f.score > threshold ? 'outside' : 'stretch'} size="mini" />
                        </div>
                      </div>
                    ) : (
                      <span className="faint">—</span>
                    )}
                  </td>
                  <td className="small status-cell">
                    {f.generating ? 'Tailoring…' : f.analyzing ? 'Measuring…' : f.status === 'failed' ? 'Needs attention' : f.decision ? DECISION_LABEL[f.decision] : '—'}
                    {preview !== null && f.score !== null && (f.score <= saved) !== (f.score <= preview) && (
                      <div className="preview-note">{f.score <= preview ? `Within at ${preview}%` : `Out of stock at ${preview}%`}</div>
                    )}
                    {!f.analyzing && !f.generating && f.bestGrade && (f.decision === 'eligible' || f.decision === 'needs_clarification') && (
                      <div className="xs faint" title="The best grade a resume can reach on a must-have-first screener, if every open question is answered yes.">
                        {f.bestGrade === 'A' ? 'Can reach an A' : `${f.bestGrade} at best`}
                      </div>
                    )}
                  </td>
                  <td className="r">
                    <Link to={`/tailor/${f.id}`} className="btn btn-quiet btn-sm" aria-label={`Continue ${f.title ?? 'job'}`}>
                      <ArrowRight className="icon-sm" />
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        )}
      </section>

      <section className="section" aria-labelledby="suits-h">
        <div className="section-head">
          <h2 id="suits-h">Recent suits</h2>
          {suits.length > 0 && <Link to="/suits">All {suits.length}</Link>}
        </div>
        {apps.isLoading ? (
          <LoadingBlock />
        ) : suits.length === 0 ? (
          <p className="muted">Your tailored applications will be listed here, numbered in the order you make them.</p>
        ) : (
          <table className="ledger">
            <tbody>
              {suits.slice(0, 5).map((a, i) => (
                <tr key={a.id}>
                  <td className="faint nowrap" style={{ width: 80 }}>
                    {suitNumber(suits.length - i)}
                  </td>
                  <td>
                    <Link className="row-link" to={`/suits/${a.id}`}>
                      <div className="req-text">{a.title ?? 'Untitled role'}</div>
                      <div className="req-meta">{a.company ?? ''}</div>
                    </Link>
                    <div className="show-sm mini-row">
                      <span className="tnum">{a.score}%</span>
                      <MeasureStrip score={a.score} threshold={a.threshold} band={a.band} size="mini" />
                    </div>
                  </td>
                  <td className="hide-sm faint tnum">{fmtDate(a.createdAt)}</td>
                  <td className="hide-sm" style={{ width: '24%' }}>
                    <div className="row" style={{ flexWrap: 'nowrap' }}>
                      <span className="tnum" style={{ fontWeight: 700, width: 38 }}>
                        {a.score}%
                      </span>
                      <div style={{ flex: 1 }}>
                        <MeasureStrip score={a.score} threshold={a.threshold} band={a.band} size="mini" />
                      </div>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
