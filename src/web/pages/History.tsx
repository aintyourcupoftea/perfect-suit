import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Download, FolderOpen, Search, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { MeasureStrip } from '../components/marks.tsx';
import { ConfirmDialog, ErrorNotice, LoadingBlock, PageHead } from '../components/ui.tsx';
import { api, type ApplicationSummary } from '../lib/api.ts';
import { fmtDate, revealLabel, suitNumber } from '../lib/format.ts';
import { retentionNote } from '../lib/ai-names.ts';
import { useApplications, useStatus } from '../lib/hooks.ts';

export function History() {
  const qc = useQueryClient();
  const apps = useApplications();
  const status = useStatus();
  const [query, setQuery] = useState('');
  const [target, setTarget] = useState<ApplicationSummary | null>(null);
  const [clearing, setClearing] = useState(false);
  const remove = useMutation({
    mutationFn: (id: string) => api('DELETE', `/api/applications/${id}`),
    onSuccess: () => {
      void qc.invalidateQueries();
      setTarget(null);
    },
  });
  const reveal = useMutation({
    mutationFn: (id: string) => api('POST', `/api/applications/${id}/folder/reveal`),
  });
  const clear = useMutation({
    mutationFn: () => api<{ deleted: number }>('DELETE', '/api/applications', { confirm: 'CLEAR HISTORY' }),
    onSuccess: () => {
      void qc.invalidateQueries();
      setClearing(false);
    },
  });
  const list = apps.data ?? [];
  const numbered = list.map((a, i) => ({ ...a, no: list.length - i }));
  const q = query.trim().toLowerCase();
  const rows = q ? numbered.filter((a) => `${a.title ?? ''} ${a.company ?? ''}`.toLowerCase().includes(q)) : numbered;

  return (
    <div className="page">
      <PageHead
        title="History"
        lead="Every suit you’ve tailored, with the exact documents and the profile version it was cut from."
        actions={
          list.length > 0 && (
            <button className="btn btn-danger btn-sm" onClick={() => setClearing(true)}>
              <Trash2 className="icon-sm" /> Clear history
            </button>
          )
        }
      />
      {reveal.error && <ErrorNotice error={reveal.error} />}
      {apps.isLoading ? (
        <LoadingBlock lines={5} />
      ) : list.length === 0 ? (
        <div className="empty">
          <h3>No suits yet.</h3>
          <p className="muted measure">
            When you tailor an application it’s saved here — resume, cover letter, the job as it was, and the profile version used — so you can reopen or
            re-download it even after your resume changes.
          </p>
          <div style={{ marginTop: 'var(--s-5)' }}>
            <Link className="btn btn-primary" to="/tailor">
              Tailor My Suit
            </Link>
          </div>
        </div>
      ) : (
        <div className="stack">
          <div className="row" style={{ maxWidth: 420 }}>
            <label className="sr-only" htmlFor="history-search">
              Search history
            </label>
            <div style={{ position: 'relative', width: '100%' }}>
              <Search className="icon-sm" style={{ position: 'absolute', left: 12, top: 14, color: 'var(--ink-3)' }} aria-hidden="true" />
              <input id="history-search" className="input" style={{ paddingLeft: 36 }} placeholder="Search by role or company" value={query} onChange={(e) => setQuery(e.target.value)} />
            </div>
          </div>
          {(remove.error || clear.error) && <ErrorNotice error={remove.error ?? clear.error} />}
          <table className="ledger">
            <thead>
              <tr>
                <th style={{ width: 80 }}>No.</th>
                <th>Role</th>
                <th className="hide-sm">Made</th>
                <th className="hide-sm" style={{ width: '24%' }}>
                  Gap at the time
                </th>
                <th className="hide-sm">Profile</th>
                <th aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {rows.map((a) => (
                <tr key={a.id}>
                  <td className="faint nowrap">{suitNumber(a.no)}</td>
                  <td>
                    <Link className="row-link" to={`/suits/${a.id}`}>
                      <div className="req-text">{a.title ?? 'Untitled role'}</div>
                      <div className="req-meta">
                        {a.company ?? ''}
                        {a.edited ? ' · edited' : ''}
                        {a.kinds.length === 1 ? (a.kinds[0] === 'resume' ? ' · resume only' : ' · cover letter only') : ''}
                      </div>
                    </Link>
                  </td>
                  <td className="hide-sm faint tnum">{fmtDate(a.createdAt)}</td>
                  <td className="hide-sm">
                    <div className="row" style={{ flexWrap: 'nowrap' }}>
                      <span className="tnum" style={{ fontWeight: 700, width: 38 }}>
                        {a.score}%
                      </span>
                      <div style={{ flex: 1 }}>
                        <MeasureStrip score={a.score} threshold={a.threshold} band={a.band} size="mini" />
                      </div>
                    </div>
                  </td>
                  <td className="hide-sm faint">v{a.profileVersionNo ?? '—'}</td>
                  <td className="r nowrap">
                    {a.inFolder && (
                      <button className="btn btn-quiet btn-sm" onClick={() => reveal.mutate(a.id)} title={revealLabel(status.data?.platform)} aria-label={`${revealLabel(status.data?.platform)}: ${a.title ?? 'this suit'}`}>
                        <FolderOpen className="icon-sm" />
                      </button>
                    )}
                    <a
                      className="btn btn-quiet btn-sm"
                      href={`/api/applications/${a.id}/documents/${a.kinds[0] ?? 'resume'}/file?format=pdf&revision=latest`}
                      download
                      aria-label={`Download ${a.kinds[0] === 'cover_letter' ? 'cover letter' : 'resume'} PDF for ${a.title ?? 'this role'}`}
                    >
                      <Download className="icon-sm" />
                    </a>
                    <button className="btn btn-quiet btn-sm" onClick={() => setTarget(a)} aria-label={`Delete ${a.title ?? 'this suit'}`}>
                      <Trash2 className="icon-sm" />
                    </button>
                  </td>
                </tr>
              ))}
              {rows.length === 0 && (
                <tr>
                  <td colSpan={6} className="muted">
                    Nothing matches “{query}”.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
      <ConfirmDialog open={target !== null} title="Delete this suit?" confirmLabel="Delete" busy={remove.isPending} onClose={() => setTarget(null)} onConfirm={() => target && remove.mutate(target.id)}>
        <p>
          “{target?.title}” — its documents, stored files and job analysis are permanently removed from Perfect Suit.{target?.inFolder ? ' The copies you saved to its folder are yours and stay where they are.' : ''}
        </p>
      </ConfirmDialog>
      <ConfirmDialog open={clearing} title="Clear your whole history?" confirmLabel="Clear history" requireText="clear history" busy={clear.isPending} onClose={() => setClearing(false)} onConfirm={() => clear.mutate()}>
        <p>All {list.length} suits, their stored PDF and Word files, and the job analyses behind them are permanently deleted from Perfect Suit. Your profile is kept, and so are the copies you saved to suit folders.</p>
        <p className="small">
          {retentionNote(status.data?.ai, status.data?.mode === 'hosted')}
          {status.data?.mode !== 'hosted' && ' Time Machine backups keep their own copies.'}
        </p>
      </ConfirmDialog>
    </div>
  );
}
