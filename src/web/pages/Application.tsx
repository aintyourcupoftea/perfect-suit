import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Copy, Download, FileText, FolderDown, FolderOpen, Loader2, Pencil, RefreshCw, RotateCcw, Trash2 } from 'lucide-react';
import { lazy, Suspense, useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import type { AnyDocument, DocumentKind, TemplateId } from '../../shared/documents.ts';
import { VERDICT_LABEL, type Verdict } from '../../shared/screening.ts';
import type { SuitContents } from '../../shared/tailoring.ts';
import { TEMPLATE_TOKENS } from '../../shared/templates.ts';
import { DocumentEditor } from '../components/DocumentEditor.tsx';
import { DocumentSheet } from '../components/DocumentSheet.tsx';
import { EvidenceMark, GapRing, MeasureStrip, StateGlyph } from '../components/marks.tsx';
import { ScreeningTab } from '../components/ScreeningTab.tsx';
import { ConfirmDialog, ErrorNotice, LoadingBlock, Notice } from '../components/ui.tsx';
import { api, ApiError, fetchBlob, postForBlob, type ApplicationView, type DocumentRevision, type OperationView, type SavedFolder } from '../lib/api.ts';
import { BAND_LABEL, IMPORTANCE_LABEL, STATUS_LABEL, fmtDateTime, revealLabel, suitNumber } from '../lib/format.ts';
import { retentionNote } from '../lib/ai-names.ts';
import { qk, useApplication, useApplications, useStatus } from '../lib/hooks.ts';

type Tab = 'resume' | 'cover_letter' | 'screening' | 'fit' | 'checks';
/** The panel's verdict in the colour it means: green would pass, amber at risk, red held. */
const PANEL_TAG: Record<Verdict, string> = { elite: 'tag-sage', strong: 'tag-sage', at_risk: 'tag-buff', held: 'tag-red' };

// pdf.js is large; load it only when a document is on screen.
const PdfPages = lazy(() => import('../components/PdfPages.tsx').then((m) => ({ default: m.PdfPages })));

const capitalize = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** The documents this suit holds: both, or the one it was made as. */
function suitKinds(app: ApplicationView): DocumentKind[] {
  return (['resume', 'cover_letter'] as const).filter((k) => app.documents[k]);
}

/** “the resume and cover letter”, “the resume” or “the cover letter”. */
function suitWords(app: ApplicationView): string {
  const kinds = suitKinds(app);
  return kinds.length === 2 ? 'the resume and cover letter' : kinds[0] === 'resume' ? 'the resume' : 'the cover letter';
}

function fileHref(id: string, kind: DocumentKind, format: 'pdf' | 'docx' | 'txt', revision: 'original' | 'latest', template: TemplateId): string {
  return `/api/applications/${id}/documents/${kind}/file?format=${format}&revision=${revision}&template=${template}`;
}

function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return settled;
}

/**
 * Saving puts the suit's latest resume and cover letter, as PDFs, in a folder
 * of its own (company, then role). Saving again replaces them there, so the
 * person keeps one current copy instead of a Downloads folder of duplicates.
 */
function SaveSuit({ app, template }: { app: ApplicationView; template: TemplateId }) {
  const qc = useQueryClient();
  const status = useStatus();
  const [newer, setNewer] = useState<{ tailoredAt: string } | null>(null);
  const refresh = (): void => {
    void qc.invalidateQueries({ queryKey: qk.application(app.id) });
    void qc.invalidateQueries({ queryKey: qk.applications });
  };
  const save = useMutation({
    mutationFn: (replaceNewer: boolean) => api<SavedFolder>('POST', `/api/applications/${app.id}/folder`, { template, replaceNewer }),
    onSuccess: () => {
      setNewer(null);
      refresh();
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === 'NEWER_SUIT_IN_FOLDER') setNewer(err.details as { tailoredAt: string });
    },
  });
  const reveal = useMutation({ mutationFn: () => api('POST', `/api/applications/${app.id}/folder/reveal`), onError: refresh });
  const saved = app.saved ?? null;
  const style = TEMPLATE_TOKENS[template].name;
  const error = save.error instanceof ApiError && save.error.code === 'NEWER_SUIT_IN_FOLDER' ? null : (save.error ?? reveal.error);
  return (
    <section className="save-suit" aria-label="Save this suit">
      <div className="save-suit-text">
        {saved ? (
          <>
            <div className="small save-suit-path" title={saved.path}>
              Saved in <strong>{saved.folder.split('/').join(' › ')}</strong>
            </div>
            <div className="xs faint">
              {!saved.exists
                ? 'That folder was moved or deleted. Save again to write it afresh.'
                : saved.replaced
                  ? 'Another suit for this job was saved here since, so the files there are that suit’s. Save again to put this one’s back.'
                  : saved.editedSince
                    ? `Edited since you saved it on ${fmtDateTime(saved.savedAt)}. Save again to update the files.`
                    : `${fmtDateTime(saved.savedAt)} · ${suitWords(app)} and the job posting.`}
            </div>
          </>
        ) : (
          <>
            <div className="small">Keep this suit in a folder of its own, ready to attach.</div>
            <div className="xs faint">
              {capitalize(suitWords(app))} as {suitKinds(app).length === 2 ? 'PDFs' : 'a PDF'}, with your latest edits in the {style} style, plus the job posting. Saving again replaces them: no duplicate copies.
            </div>
          </>
        )}
      </div>
      <div className="row" style={{ flexWrap: 'nowrap' }}>
        {saved?.exists && (
          <button className="btn btn-sm btn-quiet" onClick={() => reveal.mutate()} disabled={reveal.isPending}>
            <FolderOpen className="icon-sm" /> {revealLabel(status.data?.platform)}
          </button>
        )}
        <button className="btn btn-sm btn-primary" onClick={() => save.mutate(false)} disabled={save.isPending}>
          {save.isPending ? <Loader2 className="icon-sm spin" /> : <FolderDown className="icon-sm" />} {saved ? 'Save again' : 'Save to folder'}
        </button>
      </div>
      {error && (
        <div style={{ flexBasis: '100%' }}>
          <ErrorNotice error={error} />
        </div>
      )}
      <ConfirmDialog
        open={newer !== null}
        tone="primary"
        title="Replace the newer suit’s files?"
        confirmLabel="Replace them"
        busy={save.isPending}
        onClose={() => setNewer(null)}
        onConfirm={() => save.mutate(true)}
      >
        <p>
          You tailored this job again{newer ? ` on ${fmtDateTime(newer.tailoredAt)}` : ''}, and that newer suit is already saved in this folder. Saving this one puts {suitWords(app).replace(/^the /, 'its ')} there instead.
        </p>
        <p className="small">Both suits stay in your history, and you can save the newer one again at any time.</p>
      </ConfirmDialog>
    </section>
  );
}

function DocumentPane({ app, kind, paper, template, onTemplate }: { app: ApplicationView; kind: DocumentKind; paper: 'letter' | 'a4'; template: TemplateId; onTemplate: (t: TemplateId) => void }) {
  const qc = useQueryClient();
  // Only shown for a document the suit holds.
  const docs = app.documents[kind]!;
  const setTemplate = onTemplate;
  const [which, setWhich] = useState<'latest' | 'original'>('latest');
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<AnyDocument>(docs.current.content);
  const [copied, setCopied] = useState(false);
  const [opening, setOpening] = useState(false);
  useEffect(() => {
    if (!editing) setDraft(which === 'latest' ? docs.current.content : docs.original.content);
  }, [docs, which, editing]);
  const save = useMutation({
    mutationFn: (content: AnyDocument) => api<DocumentRevision>('PUT', `/api/applications/${app.id}/documents/${kind}`, { content }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.application(app.id) });
      void qc.invalidateQueries({ queryKey: qk.applications });
      setEditing(false);
      setWhich('latest');
    },
  });
  const revision = editing ? 'latest' : which;
  const shown = editing ? draft : which === 'latest' ? docs.current.content : docs.original.content;
  // The preview is the PDF itself: the stored file when reading, a fresh render of the draft while editing.
  const settled = useDebounced(draft, 450);
  const revisionNo = which === 'latest' ? docs.current.revisionNo : docs.original.revisionNo;
  const pdf = useQuery({
    queryKey: editing ? ['preview', app.id, kind, template, settled] : ['pdf', app.id, kind, which, revisionNo, template],
    queryFn: async () =>
      (editing
        ? await postForBlob(`/api/applications/${app.id}/documents/${kind}/preview`, { content: settled, template })
        : await fetchBlob(fileHref(app.id, kind, 'pdf', which, template))
      ).arrayBuffer(),
    placeholderData: keepPreviousData,
    staleTime: Infinity,
    retry: 1,
  });
  const [pages, setPages] = useState<number | null>(null);
  const [pdfFailed, setPdfFailed] = useState(false);
  const budget = kind === 'resume' ? ((app.generation.pageBudget as number | undefined) ?? null) : 1;
  const pageWord = (n: number): string => (n === 1 ? 'one page' : `${n} pages`);
  const copy = async (): Promise<void> => {
    const blob = await fetchBlob(fileHref(app.id, kind, 'txt', which, template));
    await navigator.clipboard.writeText(await blob.text());
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };
  const openPdf = async (): Promise<void> => {
    setOpening(true);
    try {
      const blob = await fetchBlob(fileHref(app.id, kind, 'pdf', which, template));
      window.open(URL.createObjectURL(blob), '_blank', 'noopener');
    } finally {
      setOpening(false);
    }
  };
  const label = kind === 'resume' ? 'resume' : 'cover letter';
  return (
    <div className="stack">
      <div className="row-between">
        <div className="row">
          <div className="seg" role="group" aria-label="Template">
            {(Object.keys(TEMPLATE_TOKENS) as TemplateId[]).map((t) => (
              <button key={t} aria-pressed={template === t} onClick={() => setTemplate(t)} title={TEMPLATE_TOKENS[t].description}>
                {TEMPLATE_TOKENS[t].name}
              </button>
            ))}
          </div>
          {docs.revisionCount > 1 && !editing && (
            <div className="seg" role="group" aria-label="Version">
              <button aria-pressed={which === 'latest'} onClick={() => setWhich('latest')}>
                Your edits
              </button>
              <button aria-pressed={which === 'original'} onClick={() => setWhich('original')}>
                Original
              </button>
            </div>
          )}
        </div>
        <div className="row">
          {!editing ? (
            <>
              <button className="btn btn-sm" onClick={() => setEditing(true)} disabled={which === 'original'} title={which === 'original' ? 'Switch to your edits to keep editing' : undefined}>
                <Pencil className="icon-sm" /> Edit
              </button>
              <button className="btn btn-sm" onClick={copy}>
                {copied ? <Check className="icon-sm" /> : <Copy className="icon-sm" />} {copied ? 'Copied' : 'Copy text'}
              </button>
              <button className="btn btn-sm" onClick={openPdf} disabled={opening}>
                {opening ? <Loader2 className="icon-sm spin" /> : <FileText className="icon-sm" />} View PDF
              </button>
              <a className="btn btn-sm" href={fileHref(app.id, kind, 'pdf', revision, template)} download>
                <Download className="icon-sm" /> PDF
              </a>
              <a className="btn btn-sm" href={fileHref(app.id, kind, 'docx', revision, template)} download>
                <Download className="icon-sm" /> Word
              </a>
            </>
          ) : (
            <>
              <button className="btn btn-sm btn-quiet" onClick={() => setDraft(docs.original.content)} title="Load the generated original into the editor">
                <RotateCcw className="icon-sm" /> Start from original
              </button>
              <button className="btn btn-sm" onClick={() => setEditing(false)} disabled={save.isPending}>
                Cancel
              </button>
              <button className="btn btn-sm btn-primary" onClick={() => save.mutate(draft)} disabled={save.isPending}>
                {save.isPending && <Loader2 className="icon-sm spin" />} Save as new revision
              </button>
            </>
          )}
        </div>
      </div>
      {save.error && <ErrorNotice error={save.error} />}
      <div className="grid" style={{ alignItems: 'start' }}>
        {editing && (
          <div className="c-5" style={{ maxHeight: 'calc(100vh - 120px)', overflowY: 'auto', position: 'sticky', top: 16, paddingRight: 8 }}>
            <p className="small muted" style={{ marginBottom: 'var(--s-4)' }}>
              Edits are yours: they aren’t re-checked by AI, so keep every claim true. The generated original is always kept.
            </p>
            <DocumentEditor doc={draft} onChange={setDraft} />
          </div>
        )}
        <div className={editing ? 'c-7' : 'c-12'}>
          {editing && budget !== null && pages !== null && pages > budget && (
            <div style={{ marginBottom: 'var(--s-4)' }}>
              <Notice tone="warn" title={`This version runs to ${pageWord(pages)}.`}>
                {budget === 1 ? 'You chose one-page resumes in Settings.' : `That’s past the limit of ${budget}.`} Tighten a bullet or two, or leave out the least relevant ones.
              </Notice>
            </div>
          )}
          <div className="paper-frame">
            {pdfFailed || pdf.isError ? (
              <DocumentSheet doc={shown} template={template} paper={paper} />
            ) : (
              <Suspense fallback={<div className="sheet pdf-sheet pdf-sheet-loading" style={{ width: '100%', maxWidth: 816, margin: '0 auto', aspectRatio: '612 / 792' }} aria-busy="true" />}>
                <PdfPages data={pdf.data ?? null} label={kind === 'resume' ? 'Resume' : 'Cover letter'} onPages={setPages} onError={() => setPdfFailed(true)} />
              </Suspense>
            )}
          </div>
          <p className="xs faint" style={{ marginTop: 'var(--s-2)' }}>
            {pdfFailed || pdf.isError
              ? `Approximate preview of the ${label}; “View PDF” shows the exact file.`
              : `The exact PDF you’ll save or download${pages ? `, ${pageWord(pages)}` : ''}${editing ? ', updated as you type' : ''}.`}
            {which === 'original' ? ' Showing the version generated originally.' : docs.revisionCount > 1 ? ` Revision ${docs.current.revisionNo}, edited ${fmtDateTime(docs.current.createdAt)}.` : ''}
          </p>
        </div>
      </div>
    </div>
  );
}

function FitTab({ app }: { app: ApplicationView }) {
  const gap = app.gap;
  const byId = new Map(gap.requirements.map((r) => [r.requirementId, r]));
  return (
    <div className="stack-lg">
      <div className="grid" style={{ alignItems: 'center' }}>
        <div className="c-4 row" style={{ gap: 'var(--s-4)', flexWrap: 'nowrap' }}>
          <GapRing score={gap.score} threshold={gap.threshold} band={gap.band} size={112} />
          <div className={`band-word band-${gap.band}`}>{BAND_LABEL[gap.band]}</div>
        </div>
        <div className="c-8">
          <p className="lead">{app.recommendations.fitNarrative}</p>
        </div>
        <div className="c-12">
          <MeasureStrip score={gap.score} range={gap.range} threshold={gap.threshold} band={gap.band} />
          <p className="xs faint">Measured at generation time with a {gap.threshold}% limit and {gap.coverage}% evidence coverage. This record doesn’t change if your profile or settings do.</p>
        </div>
      </div>
      <section className="section">
        <div className="section-head">
          <h2>Requirements at the time</h2>
        </div>
        <table className="ledger">
          <tbody>
            {[...gap.requirements]
              .sort((a, b) => b.share - a.share)
              .map((r) => (
                <tr key={r.requirementId}>
                  <td style={{ width: 30 }}>
                    <EvidenceMark status={r.status} share={r.share} mine={r.statusSource === 'user'} title={STATUS_LABEL[r.status]} />
                  </td>
                  <td>
                    <div className="req-text">{r.text}</div>
                    <div className="req-meta">{IMPORTANCE_LABEL[r.importance]}</div>
                  </td>
                  <td className="small">{STATUS_LABEL[r.status]}</td>
                  <td className="r small faint">{r.contribution > 0 ? `+${r.contribution.toFixed(1)}` : '0'}</td>
                </tr>
              ))}
          </tbody>
        </table>
      </section>
      <section className="section">
        <div className="section-head">
          <h2>Your growth plan</h2>
          <p>Next steps that would make you stronger for roles like this. Not claims about what you already have.</p>
        </div>
        {app.recommendations.items.length === 0 ? (
          <p className="muted">Every requirement was evidenced.</p>
        ) : (
          <ol className="list-plain stack">
            {app.recommendations.items.map((rec, i) => (
              <li key={rec.requirementId} style={{ borderTop: '1px solid var(--rule)', paddingTop: 'var(--s-4)' }}>
                <div className="row" style={{ alignItems: 'baseline', flexWrap: 'nowrap' }}>
                  <span className="tnum faint" style={{ fontWeight: 700 }}>{String(i + 1).padStart(2, '0')}</span>
                  <div className="stack-sm">
                    <strong>{byId.get(rec.requirementId)?.text ?? rec.requirementId}</strong>
                    <p className="small">{rec.action}</p>
                    {rec.practiceProject && <p className="small muted">Practice: {rec.practiceProject}</p>}
                    <p className="small muted">Evidence to show: {rec.evidenceToProduce}</p>
                    {rec.resource && <p className="xs faint">Resource: {rec.resource} · effort: {rec.effort}</p>}
                  </div>
                </div>
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}

function ChecksTab({ app }: { app: ApplicationView }) {
  const v = app.validation;
  return (
    <div className="stack-lg">
      <Notice
        tone={v.passed ? 'ok' : 'error'}
        title={
          !v.passed
            ? 'Some checks failed.'
            : v.fixesApplied.length
              ? `Passed every check after ${v.fixesApplied.length} correction${v.fixesApplied.length > 1 ? 's' : ''}.`
              : 'Passed every truthfulness and export check.'
        }
      >
        {v.auditSummary && <>The fact-checker’s review of the first draft: {v.auditSummary}</>}
      </Notice>
      <ul className="list-plain">
        {v.checks.map((c) => (
          <li key={c.id} style={{ display: 'grid', gridTemplateColumns: '24px 1fr', gap: 12, padding: '14px 0', borderBottom: '1px solid var(--rule)' }}>
            <span style={{ paddingTop: 3 }}>
              <StateGlyph state={c.status} />
            </span>
            <div>
              <div style={{ fontWeight: 600 }}>
                {c.label} {c.status === 'fixed' && <span className="tag tag-chalk" style={{ marginLeft: 6 }}>corrected</span>}
                {c.status === 'warning' && <span className="tag" style={{ marginLeft: 6 }}>worth a look</span>}
              </div>
              <div className="small muted">{c.detail}</div>
            </div>
          </li>
        ))}
      </ul>
      {v.fixesApplied.length > 0 && (
        <section className="section">
          <div className="section-head">
            <h2>What the fact-check changed</h2>
            <p>Problems found and corrected before you saw the documents.</p>
          </div>
          <table className="ledger">
            <tbody>
              {v.fixesApplied.map((fx, i) => (
                <tr key={i}>
                  <td className="small" style={{ width: 120 }}>
                    {fx.action === 'removed' ? 'Removed' : 'Rewritten'}
                  </td>
                  <td className="small muted">{fx.problem}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
      <p className="xs faint">
        Generated with {String(app.generation.model ?? 'the AI')} in {Math.round(Number(app.generation.durationMs ?? 0) / 1000)}s · profile version {app.profile.versionNo}, revision {app.profile.revisionNo} · scoring method{' '}
        {app.gap.methodologyVersion}
      </p>
    </div>
  );
}

/** One suit's page. Going straight from one suit to another starts it afresh, so an edit in progress can never land in the wrong suit. */
export function ApplicationPage() {
  const { id = '' } = useParams();
  return <Application key={id} id={id} />;
}

function Application({ id }: { id: string }) {
  const statusQuery = useStatus();
  const hosted = statusQuery.data?.mode === 'hosted';
  const [params] = useSearchParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const q = useApplication(id);
  const all = useApplications();
  const [chosenTab, setTab] = useState<Tab | null>(null);
  // One style for the whole suit: the resume and cover letter match, and Save uses it.
  const [chosenTemplate, setTemplate] = useState<TemplateId | null>(null);
  const [confirm, setConfirm] = useState<'delete' | 'regenerate' | null>(null);
  const remove = useMutation({
    mutationFn: () => api('DELETE', `/api/applications/${id}`),
    onSuccess: () => {
      void qc.invalidateQueries();
      nav('/suits');
    },
  });
  const regenerate = useMutation({
    // Tailoring again makes the same kind of suit: both documents, or the one this was made as.
    mutationFn: (fittingId: string) =>
      api<{ operation: OperationView }>('POST', `/api/fittings/${fittingId}/generate`, { contents: (q.data?.generation.documents as SuitContents | undefined) ?? 'both' }),
    onSuccess: (_r, fittingId) => {
      // The job's page must show the run that just started, not what it showed a moment ago.
      void qc.invalidateQueries({ queryKey: qk.fitting(fittingId) });
      nav(`/tailor/${fittingId}`);
    },
  });
  if (q.isError) return <div className="page"><ErrorNotice error={q.error} actions={<Link className="btn btn-sm" to="/suits">Back to history</Link>} /></div>;
  const app = q.data;
  if (!app) return <div className="page"><LoadingBlock lines={6} /></div>;
  const index = all.data ? all.data.length - all.data.findIndex((a) => a.id === app.id) : null;
  const paper = (app.generation.paper as 'letter' | 'a4' | undefined) ?? 'letter';
  const template = chosenTemplate ?? app.template;
  const kinds = suitKinds(app);
  const hasResume = kinds.includes('resume');
  const tabs = (
    [
      ['resume', 'Resume'],
      ['cover_letter', 'Cover letter'],
      ['screening', 'Screening'],
      ['fit', 'Fit & growth plan'],
      ['checks', `Checks${app.validation.fixesApplied.length ? ` · ${app.validation.fixesApplied.length} fixed` : ''}`],
    ] as const
  ).filter(([key]) => (key === 'resume' || key === 'cover_letter' ? kinds.includes(key) : key !== 'screening' || hasResume));
  const tab: Tab = chosenTab && tabs.some(([key]) => key === chosenTab) ? chosenTab : (kinds[0] ?? 'fit');
  return (
    <div className="page">
      <header className="page-head">
        <div className="row-between" style={{ alignItems: 'flex-end' }}>
          <div>
            <h1 style={{ fontSize: 'var(--t-2xl)' }}>{app.title ?? 'Untitled role'}</h1>
            <p className="lead">{[app.company, app.job.details.location].filter(Boolean).join(' · ')}</p>
            <p className="small faint" style={{ marginTop: 6 }}>
              {[index ? `Suit ${suitNumber(index)}` : null, `tailored ${fmtDateTime(app.createdAt)}`].filter(Boolean).join(' · ')}
            </p>
          </div>
          <div className="row">
            <span className={`tag ${app.validation.passed ? 'tag-sage' : 'tag-red'}`}>{app.validation.passed ? 'Fact-checked' : 'Check warnings'}</span>
            {app.validation.screening && <span className={`tag ${PANEL_TAG[app.validation.screening.verdict]}`}>Panel: {VERDICT_LABEL[app.validation.screening.verdict]}</span>}
            {kinds.length === 1 && <span className="tag">{hasResume ? 'Resume only' : 'Cover letter only'}</span>}
            <span className="tag tnum">Gap {app.score}%</span>
            <span className="tag">Profile v{app.profile.versionNo}, rev {app.profile.revisionNo}</span>
          </div>
        </div>
      </header>
      {params.get('new') && (
        <div style={{ marginBottom: 'var(--s-5)' }}>
          <Notice tone="ok" title="Your suit is ready and saved to history.">
            Read it through once, make it sound like you, then {hosted ? 'download it' : 'save it to its folder'}. Every claim was checked against your profile.
            {hasResume ? ' The Screening tab shows what a blind reader made of the finished file.' : ''}
          </Notice>
        </div>
      )}
      {!hosted && <SaveSuit app={app} template={template} />}
      <div className="tabs" role="tablist">
        {tabs.map(([key, label]) => (
          <button key={key} role="tab" aria-selected={tab === key} onClick={() => setTab(key)}>
            {label}
          </button>
        ))}
      </div>
      {tab === 'resume' && <DocumentPane key="resume" app={app} kind="resume" paper={paper} template={template} onTemplate={setTemplate} />}
      {tab === 'cover_letter' && <DocumentPane key="cover" app={app} kind="cover_letter" paper={paper} template={template} onTemplate={setTemplate} />}
      {tab === 'screening' && <ScreeningTab app={app} />}
      {tab === 'fit' && <FitTab app={app} />}
      {tab === 'checks' && <ChecksTab app={app} />}
      <section className="section">
        <div className="row-between">
          <div className="row">
            <Link className="btn" to="/">
              Back to dashboard
            </Link>
            {app.jobUrl && (
              <a className="btn btn-quiet" href={app.jobUrl} target="_blank" rel="noreferrer">
                Open the posting
              </a>
            )}
          </div>
          <div className="row">
            {app.fittingId && (
              <button className="btn btn-quiet" onClick={() => setConfirm('regenerate')}>
                <RefreshCw className="icon-sm" /> Tailor again
              </button>
            )}
            <button className="btn btn-quiet" onClick={() => setConfirm('delete')}>
              <Trash2 className="icon-sm" /> Delete
            </button>
          </div>
        </div>
      </section>
      <ConfirmDialog open={confirm === 'delete'} title="Delete this suit?" confirmLabel="Delete" busy={remove.isPending} onClose={() => setConfirm(null)} onConfirm={() => remove.mutate()}>
        <p>{capitalize(suitWords(app))}, {kinds.length === 2 ? 'their' : 'its'} stored files, and the job analysis behind them are permanently removed from Perfect Suit.{app.saved ? ' The copies you saved to its folder are yours and stay where they are.' : ''}</p>
        <p className="small">{retentionNote(statusQuery.data?.ai, hosted)}</p>
      </ConfirmDialog>
      <ConfirmDialog
        open={confirm === 'regenerate'}
        tone="primary"
        title="Tailor this job again?"
        confirmLabel="Tailor again"
        busy={regenerate.isPending}
        onClose={() => setConfirm(null)}
        onConfirm={() => app.fittingId && regenerate.mutate(app.fittingId)}
      >
        <p>A new suit is created from your current profile. This one stays in your history unchanged.</p>
        {regenerate.error && <ErrorNotice error={regenerate.error} />}
      </ConfirmDialog>
    </div>
  );
}
