import { useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, Info, Loader2, XCircle } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { api, ApiError, errorText, type OperationView } from '../lib/api.ts';
import { fmtDuration } from '../lib/format.ts';
import { serviceName } from '../lib/ai-names.ts';
import { qk, useElapsed, useStatus } from '../lib/hooks.ts';
import { StateGlyph } from './marks.tsx';

export function PageHead({ title, lead, actions }: { title: ReactNode; lead?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="page-head">
      <div className="row-between" style={{ alignItems: 'flex-end' }}>
        <div>
          <h1>{title}</h1>
          {lead && <p className="lead">{lead}</p>}
        </div>
        {actions && <div className="row">{actions}</div>}
      </div>
    </header>
  );
}

export function Notice({
  tone = 'info',
  title,
  children,
  actions,
}: {
  tone?: 'info' | 'error' | 'warn' | 'ok';
  title: ReactNode;
  children?: ReactNode;
  actions?: ReactNode;
}) {
  const Icon = tone === 'error' ? XCircle : tone === 'warn' ? AlertTriangle : tone === 'ok' ? CheckCircle2 : Info;
  return (
    <div className={`notice ${tone === 'info' ? '' : tone}`} role={tone === 'error' ? 'alert' : 'status'}>
      <Icon className="icon" aria-hidden="true" />
      <div className="notice-title">{title}</div>
      {children && <div className="notice-body">{children}</div>}
      {actions && <div className="notice-actions row">{actions}</div>}
    </div>
  );
}

export function ErrorNotice({ error, actions }: { error: unknown; actions?: ReactNode }) {
  const { title, action } = errorText(error);
  // Not a failure: the work needs a pass, and the way on is the Plans page.
  if (error instanceof ApiError && error.code === 'PASS_REQUIRED') {
    return (
      <Notice
        tone="warn"
        title={title}
        actions={
          actions ?? (
            <Link to="/plans" className="btn btn-sm">
              See plans
            </Link>
          )
        }
      >
        {action}
      </Notice>
    );
  }
  return (
    <Notice tone="error" title={title} actions={actions}>
      {action}
    </Notice>
  );
}

export function Spinner({ label = 'Loading' }: { label?: string }) {
  return (
    <span className="row muted small" role="status">
      <Loader2 className="icon-sm spin" style={{ animation: 'spin 0.9s linear infinite' }} aria-hidden="true" />
      {label}
    </span>
  );
}

export function LoadingBlock({ lines = 3 }: { lines?: number }) {
  return (
    <div className="stack-sm" aria-busy="true" aria-label="Loading">
      {Array.from({ length: lines }, (_, i) => (
        <div key={i} className="skeleton" style={{ width: `${90 - i * 14}%`, height: i === 0 ? 28 : 16 }} />
      ))}
    </div>
  );
}

/** Confirmation dialog built on the native <dialog> (focus trap and Esc for free). */
export function ConfirmDialog({
  open,
  title,
  children,
  confirmLabel,
  tone = 'danger',
  requireText,
  busy,
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: string;
  children: ReactNode;
  confirmLabel: string;
  tone?: 'danger' | 'primary';
  requireText?: string;
  busy?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [typed, setTyped] = useState('');
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      setTyped('');
      d.showModal();
    }
    if (!open && d.open) d.close();
  }, [open]);
  const blocked = Boolean(requireText) && typed.trim().toLowerCase() !== requireText!.toLowerCase();
  return (
    <dialog ref={ref} className="dialog" onClose={onClose} aria-labelledby="dialog-title">
      <h2 id="dialog-title">{title}</h2>
      <div className="stack muted">{children}</div>
      {requireText && (
        <div className="field" style={{ marginTop: 'var(--s-5)' }}>
          <label htmlFor="confirm-text">
            Type <strong style={{ color: 'var(--ink)' }}>{requireText}</strong> to confirm
          </label>
          <input id="confirm-text" className="input" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
        </div>
      )}
      <div className="dialog-actions">
        <button className="btn" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button className={`btn ${tone === 'danger' ? 'btn-danger' : 'btn-primary'}`} onClick={onConfirm} disabled={blocked || busy}>
          {busy && <Loader2 className="icon-sm spin" aria-hidden="true" />}
          {confirmLabel}
        </button>
      </div>
    </dialog>
  );
}

/** Named stages of a background operation, with elapsed time and cancel. */
export function OperationProgress({ op, title, note, onCancelled }: { op: OperationView; title: ReactNode; note?: ReactNode; onCancelled?: () => void }) {
  const ai = useStatus().data?.ai;
  const working = ai?.provider === 'claude-code' ? 'Claude is working through your own Claude Code' : `${serviceName(ai)} is working on it`;
  const qc = useQueryClient();
  const running = op.status === 'running' || op.status === 'queued';
  // Timed from when the work began, not from when it joined the line.
  const elapsed = useElapsed(op.stages.find((s) => s.startedAt)?.startedAt ?? op.createdAt, running);
  const [cancelling, setCancelling] = useState(false);
  const cancel = async (): Promise<void> => {
    setCancelling(true);
    try {
      await api('POST', `/api/operations/${op.id}/cancel`);
      void qc.invalidateQueries({ queryKey: qk.activity });
      onCancelled?.();
    } finally {
      setCancelling(false);
    }
  };
  return (
    <section aria-live="polite" className="reveal">
      <div className="row-between" style={{ marginBottom: 'var(--s-3)' }}>
        <h2 style={{ fontSize: 'var(--t-xl)' }}>{title}</h2>
        <span className="small faint tnum">{op.status === 'queued' ? 'Waiting its turn…' : fmtDuration(elapsed)}</span>
      </div>
      {note && <p className="muted small" style={{ marginBottom: 'var(--s-4)' }}>{note}</p>}
      <ol className="stages">
        {op.stages.map((s) => (
          <li key={s.key} className="stage" data-status={s.status}>
            <StateGlyph state={s.status} />
            <span className="stage-label">{s.label}</span>
            <span className="stage-time">
              {s.startedAt && s.finishedAt ? fmtDuration(Math.round((Date.parse(s.finishedAt) - Date.parse(s.startedAt)) / 1000)) : s.status === 'active' ? 'working' : ''}
            </span>
          </li>
        ))}
      </ol>
      {running && (
        <div className="row" style={{ marginTop: 'var(--s-4)' }}>
          <button className="btn btn-sm" onClick={cancel} disabled={cancelling}>
            {cancelling ? 'Cancelling…' : 'Cancel'}
          </button>
          <span className="xs faint">
            {op.status === 'queued'
              ? 'Several things are already under way. This starts as soon as one of them finishes.'
              : `${working}; this usually takes a few minutes. It keeps going if you leave this page, and the sidebar shows when it’s done.`}
          </span>
        </div>
      )}
    </section>
  );
}

export function Field({ id, label, hint, children }: { id: string; label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children}
      {hint && <div className="hint">{hint}</div>}
    </div>
  );
}
