import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Link2, Loader2 } from 'lucide-react';
import { useId, useState } from 'react';
import { useNavigate } from 'react-router';
import { api, type FittingView, type OperationView, type RetrievalResult } from '../lib/api.ts';
import { qk } from '../lib/hooks.ts';
import { ErrorNotice, Notice } from './ui.tsx';

const URLISH = /^(https?:\/\/)?[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?(\/\S*)?$/i;

function isUrl(value: string): boolean {
  const v = value.trim();
  return v.length > 0 && !/\s/.test(v) && URLISH.test(v);
}

type Phase =
  | { kind: 'input' }
  | { kind: 'preview'; result: Extract<RetrievalResult, { ok: true }> }
  | { kind: 'paste'; url: string; reason: Extract<RetrievalResult, { ok: false }> | null }
  | { kind: 'manual' };

export function JobIntake({ disabled, compact = false }: { disabled?: boolean; compact?: boolean }) {
  const id = useId();
  const nav = useNavigate();
  const qc = useQueryClient();
  const [value, setValue] = useState('');
  const [phase, setPhase] = useState<Phase>({ kind: 'input' });
  const [previewText, setPreviewText] = useState('');
  const [pasteUrl, setPasteUrl] = useState('');
  const [manual, setManual] = useState({ company: '', title: '', requirements: '', url: '' });

  const retrieve = useMutation({
    mutationFn: (url: string) => api<RetrievalResult>('POST', '/api/jobs/retrieve', { url }),
    onSuccess: (r) => {
      if (r.ok) {
        setPreviewText(r.text);
        setPhase({ kind: 'preview', result: r });
      } else {
        setPasteUrl(r.url);
        setValue('');
        setPhase({ kind: 'paste', url: r.url, reason: r });
      }
    },
  });

  const create = useMutation({
    mutationFn: (body: Record<string, unknown>) => api<{ fitting: FittingView; operation: OperationView }>('POST', '/api/fittings', body),
    onSuccess: ({ fitting }) => {
      void qc.invalidateQueries({ queryKey: qk.fittings });
      nav(`/tailor/${fitting.id}`);
    },
  });

  const busy = retrieve.isPending || create.isPending;
  const trimmed = value.trim();

  const submit = (): void => {
    if (disabled || busy) return;
    create.reset();
    if (phase.kind === 'paste') {
      create.mutate({ source: 'text', text: trimmed, url: pasteUrl.trim() || null });
      return;
    }
    if (isUrl(trimmed)) retrieve.mutate(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
    else create.mutate({ source: 'text', text: trimmed });
  };

  if (phase.kind === 'preview') {
    const r = phase.result;
    return (
      <div className="stack reveal">
        <div className="row-between" style={{ alignItems: 'flex-start' }}>
          <div>
            <h3>{r.title ?? 'Untitled role'}</h3>
            <p className="muted">
              {[r.company, r.location].filter(Boolean).join(' · ') || new URL(r.finalUrl).hostname} · {r.words.toLocaleString()} words ·{' '}
              {r.method.endsWith('-api') ? `read from the ${r.method.replace('-api', '')} job board` : r.method === 'json-ld' ? 'read from the posting’s structured data' : 'read from the page text'}
            </p>
          </div>
          <a className="small" href={r.finalUrl} target="_blank" rel="noreferrer">
            Open posting
          </a>
        </div>
        {r.warnings.map((w) => (
          <Notice key={w} tone={r.expired ? 'warn' : 'info'} title={w} />
        ))}
        <div className="field">
          <label htmlFor={`${id}-preview`}>Check the description. Edit out anything that isn’t part of the job.</label>
          <textarea id={`${id}-preview`} className="textarea" rows={compact ? 10 : 14} value={previewText} onChange={(e) => setPreviewText(e.target.value)} />
        </div>
        {create.error && <ErrorNotice error={create.error} />}
        <div className="row">
          <button className="btn btn-primary btn-lg" disabled={busy || previewText.trim().length < 200} onClick={() => create.mutate({ source: 'url', url: r.finalUrl, text: previewText, retrieval: { method: r.method, finalUrl: r.finalUrl, fetchedAt: r.fetchedAt, warnings: r.warnings } })}>
            {create.isPending ? <Loader2 className="icon spin" /> : null}
            Measure my fit
          </button>
          <button className="btn btn-quiet" onClick={() => setPhase({ kind: 'input' })} disabled={busy}>
            Use a different job
          </button>
        </div>
      </div>
    );
  }

  if (phase.kind === 'manual') {
    const ok = manual.company.trim() && manual.title.trim();
    return (
      <div className="stack reveal">
        <div className="grid" style={{ rowGap: 'var(--s-4)' }}>
          <div className="c-6 field">
            <label htmlFor={`${id}-company`}>Company</label>
            <input id={`${id}-company`} className="input" value={manual.company} onChange={(e) => setManual({ ...manual, company: e.target.value })} />
          </div>
          <div className="c-6 field">
            <label htmlFor={`${id}-title`}>Job title</label>
            <input id={`${id}-title`} className="input" value={manual.title} onChange={(e) => setManual({ ...manual, title: e.target.value })} />
          </div>
          <div className="c-12 field">
            <label htmlFor={`${id}-reqs`}>Requirements (one per line)</label>
            <textarea id={`${id}-reqs`} className="textarea" rows={6} placeholder={'5+ years of backend development\nProduction experience with Kafka\nNice to have: Terraform'} value={manual.requirements} onChange={(e) => setManual({ ...manual, requirements: e.target.value })} />
            <span className="hint">Without requirements there is nothing to measure against, so the fit can’t be scored.</span>
          </div>
          <div className="c-12 field">
            <label htmlFor={`${id}-murl`}>Job link (optional)</label>
            <input id={`${id}-murl`} className="input" value={manual.url} onChange={(e) => setManual({ ...manual, url: e.target.value })} placeholder="https://…" />
          </div>
        </div>
        {create.error && <ErrorNotice error={create.error} />}
        <div className="row">
          <button
            className="btn btn-primary btn-lg"
            disabled={!ok || busy || disabled}
            onClick={() => create.mutate({ source: 'manual', company: manual.company, title: manual.title, requirements: manual.requirements || null, url: isUrl(manual.url) ? (/^https?:/i.test(manual.url) ? manual.url : `https://${manual.url}`) : null })}
          >
            {create.isPending ? <Loader2 className="icon spin" /> : null}
            Measure my fit
          </button>
          <button className="btn btn-quiet" onClick={() => setPhase({ kind: 'input' })}>
            Back
          </button>
        </div>
      </div>
    );
  }

  const pasteMode = phase.kind === 'paste';
  const label = pasteMode ? 'Paste the full job description' : 'Paste a job link or the full job description';
  const action = pasteMode || !isUrl(trimmed) ? 'Tailor My Suit' : 'Fetch the posting';
  return (
    <div className="stack">
      {pasteMode && phase.reason && (
        <Notice tone="warn" title={phase.reason.message}>
          {phase.reason.action}
        </Notice>
      )}
      <div className="field">
        <label htmlFor={`${id}-job`}>{label}</label>
        <textarea
          id={`${id}-job`}
          className="textarea"
          rows={compact ? 4 : 6}
          value={value}
          disabled={disabled}
          placeholder={pasteMode ? 'Copy everything from the posting: role, responsibilities, requirements…' : 'https://jobs.example.com/senior-engineer   — or paste the whole description'}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) submit();
          }}
        />
        {!pasteMode && trimmed && !isUrl(trimmed) && trimmed.length < 200 && <span className="hint">Paste the whole posting (at least a few paragraphs) for an accurate measure.</span>}
      </div>
      {pasteMode && (
        <div className="field">
          <label htmlFor={`${id}-purl`}>Job link (kept with the application)</label>
          <input id={`${id}-purl`} className="input" value={pasteUrl} onChange={(e) => setPasteUrl(e.target.value)} />
        </div>
      )}
      {(retrieve.error || create.error) && <ErrorNotice error={retrieve.error ?? create.error} />}
      <div className="row">
        <button className="btn btn-primary btn-lg" onClick={submit} disabled={disabled || busy || !trimmed || (!isUrl(trimmed) && trimmed.length < 200)}>
          {busy ? <Loader2 className="icon spin" /> : isUrl(trimmed) && !pasteMode ? <Link2 className="icon" /> : null}
          {retrieve.isPending ? 'Fetching the posting…' : create.isPending ? 'Starting…' : action}
          {!busy && <ArrowRight className="icon" />}
        </button>
        <button className="btn btn-quiet" onClick={() => setPhase({ kind: 'manual' })} disabled={disabled}>
          Enter company and title instead
        </button>
        {pasteMode && (
          <button className="btn btn-quiet" onClick={() => setPhase({ kind: 'input' })}>
            Try another link
          </button>
        )}
      </div>
    </div>
  );
}
