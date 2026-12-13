import { useMutation, useQueryClient } from '@tanstack/react-query';
import { FileUp, Loader2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router';
import { BrandMark } from '../components/marks.tsx';
import { PrivacyNotice } from '../components/PrivacyNotice.tsx';
import { ErrorNotice, Notice, OperationProgress } from '../components/ui.tsx';
import { api, upload, type OperationView, type ProfileVersionView, type SystemStatus } from '../lib/api.ts';
import { serviceName } from '../lib/ai-names.ts';
import { qk, useOperation } from '../lib/hooks.ts';

type UploadResult = { version: ProfileVersionView; reused: boolean; operation: OperationView | null };

export function ResumeUpload({ onStarted, compact = false }: { onStarted: (r: UploadResult) => void; compact?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [pasting, setPasting] = useState(false);
  const [text, setText] = useState('');
  const send = useMutation({ mutationFn: (file: File) => upload<UploadResult>('/api/profile/resume', file), onSuccess: onStarted });
  const sendText = useMutation({ mutationFn: (t: string) => api<UploadResult>('POST', '/api/profile/resume-text', { text: t }), onSuccess: onStarted });
  const pick = (files: FileList | null): void => {
    const f = files?.[0];
    if (f) send.mutate(f);
  };
  const error = send.error ?? sendText.error;
  return (
    <div className="stack">
      {!pasting ? (
        <div
          className={`dropzone ${over ? 'is-over' : ''}`}
          role="button"
          tabIndex={0}
          aria-label="Upload your resume: PDF or Word file"
          onClick={() => input.current?.click()}
          onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && input.current?.click()}
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setOver(false);
            pick(e.dataTransfer.files);
          }}
          style={compact ? { padding: 'var(--s-6) var(--s-5)' } : undefined}
        >
          {send.isPending ? <Loader2 className="icon spin" /> : <FileUp className="icon" aria-hidden="true" />}
          <div>
            <strong>{send.isPending ? 'Reading your resume…' : 'Drop your master resume here, or click to choose'}</strong>
            <div className="small muted">PDF or Word (.docx), up to 10 MB</div>
          </div>
          <input ref={input} type="file" hidden accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document" onChange={(e) => pick(e.target.files)} />
        </div>
      ) : (
        <div className="field">
          <label htmlFor="paste-resume">Paste the full text of your resume</label>
          <textarea id="paste-resume" className="textarea" rows={12} value={text} onChange={(e) => setText(e.target.value)} />
          <div className="row">
            <button className="btn btn-primary" disabled={text.trim().length < 300 || sendText.isPending} onClick={() => sendText.mutate(text)}>
              {sendText.isPending && <Loader2 className="icon spin" />} Use this text
            </button>
          </div>
        </div>
      )}
      {error && (
        <ErrorNotice
          error={error}
          actions={
            !pasting && (
              <button className="btn btn-sm" onClick={() => setPasting(true)}>
                Paste the text instead
              </button>
            )
          }
        />
      )}
      <button className="btn btn-quiet btn-sm" style={{ justifySelf: 'start' }} onClick={() => setPasting((p) => !p)}>
        {pasting ? 'Upload a file instead' : 'No file handy? Paste the text instead'}
      </button>
    </div>
  );
}

export function Onboarding({ status }: { status: SystemStatus }) {
  const nav = useNavigate();
  const qc = useQueryClient();
  const [opId, setOpId] = useState<string | null>(null);
  // Accepted before, for another AI service: this is a change to agree to, not a first visit.
  const changed = !status.privacy.acknowledged && status.privacy.acknowledgedAt !== null;
  // Once the notice is accepted, the redirect below takes a person who already has a profile on
  // to it; navigating from here would race the status refetch and bounce back to this page.
  const ack = useMutation({
    mutationFn: () => api('POST', '/api/privacy/acknowledge'),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.status }),
  });
  const op = useOperation(opId);
  const finished = op.data && !['queued', 'running'].includes(op.data.status);
  const step = !status.privacy.acknowledged ? 1 : 2;

  // A resume is already on file: use it, instead of asking for one again. An analysis that didn't
  // finish is retried from the profile page. (opId is set while a first upload is being read here.)
  if (step === 2 && !opId && status.profile.hasProfile) return <Navigate to={status.profile.ready ? '/' : '/profile'} replace />;

  return (
    <div className="auth">
      <header className="auth-top">
        <span className="brand">
          <BrandMark />
          <span className="brand-name">Perfect Suit</span>
        </span>
        {status.workspace.count > 1 && (
          <div className="row" style={{ gap: 'var(--s-2)' }}>
            <span className="small muted">
              Setting up <strong style={{ color: 'var(--ink)' }}>{status.workspace.name}</strong>
            </span>
            <Link to="/profiles" className="btn btn-quiet btn-sm">
              Switch profile
            </Link>
          </div>
        )}
      </header>
      <main className="page standalone" id="main" style={{ maxWidth: 880, width: '100%' }}>
        {step === 1 && (
          <div className="stack-lg reveal">
            {changed ? (
              <header>
                <h1 style={{ fontSize: 'clamp(32px, 4vw, 44px)', letterSpacing: '-0.034em' }}>Your AI service has changed.</h1>
                <p className="lead" style={{ marginTop: 'var(--s-4)' }}>
                  Perfect Suit now sends its AI requests to {serviceName(status.ai)}. Read what that means for your resume before you go on.
                </p>
              </header>
            ) : (
              <header>
                <h1 style={{ fontSize: 'clamp(34px, 4.4vw, 52px)', letterSpacing: '-0.036em' }}>A suit made for one job at a time.</h1>
                <p className="lead" style={{ marginTop: 'var(--s-4)' }}>
                  You bring a role you want. Perfect Suit measures how well your real experience fits it, asks about anything unclear, and — when the fit is within
                  reach — tailors a resume and cover letter that tell your true story at its strongest. When it isn’t, you get a plan to close the gap.
                </p>
              </header>
            )}
            <section className="section">
              <h2 style={{ marginBottom: 'var(--s-5)' }}>{changed ? 'Where your data goes now' : 'Before we start: your data'}</h2>
              <PrivacyNotice />
            </section>
            {!status.ai.ready && (
              <Notice tone="warn" title={status.ai.problems[0]?.message ?? 'The AI connection is not ready yet.'}>
                {status.ai.problems[0]?.action} You can continue now and fix this before your first analysis.
              </Notice>
            )}
            {ack.error && <ErrorNotice error={ack.error} />}
            <div className="row">
              <button className="btn btn-primary btn-lg" onClick={() => ack.mutate()} disabled={ack.isPending}>
                {changed ? 'I understand — continue' : 'I understand — let’s begin'}
              </button>
            </div>
          </div>
        )}
        {step === 2 && !opId && (
          <div className="stack-lg reveal">
            <header>
              <h1>First, your measurements.</h1>
              <p className="lead" style={{ marginTop: 'var(--s-4)' }}>
                Upload your master resume — the fullest version you have. It’s read once, carefully, and turned into a profile you can review and correct. Every
                application after that reuses it.
              </p>
            </header>
            <ResumeUpload
              onStarted={(r) => {
                void qc.invalidateQueries({ queryKey: qk.status });
                if (r.operation) setOpId(r.operation.id);
                else nav('/profile');
              }}
            />
          </div>
        )}
        {opId && op.data && (
          <div className="stack-lg">
            <OperationProgress op={op.data} title="Taking your measurements" note="Reading every role, project and skill, then checking each detail against your file. This is the slowest step, and it only happens once." />
            {finished && op.data.status === 'succeeded' && (
              <div className="stack reveal">
                <Notice tone="ok" title="Your profile is ready.">Take a minute to check it — corrections you make now improve every application.</Notice>
                <div className="row">
                  <button
                    className="btn btn-primary btn-lg"
                    onClick={() => {
                      void qc.invalidateQueries();
                      nav('/profile');
                    }}
                  >
                    Review my profile
                  </button>
                </div>
              </div>
            )}
            {finished && op.data.status !== 'succeeded' && (
              <Notice
                tone="error"
                title={op.data.error?.message ?? 'The analysis did not finish.'}
                actions={
                  <button className="btn btn-sm" onClick={() => setOpId(null)}>
                    Try again
                  </button>
                }
              >
                {op.data.error?.action}
              </Notice>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
