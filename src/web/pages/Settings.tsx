import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FolderOpen, KeyRound, Loader2, LogOut, RefreshCw, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import type { EffortChoice } from '../../shared/common.ts';
import type { TemplateId } from '../../shared/documents.ts';
import { TEMPLATE_TOKENS } from '../../shared/templates.ts';
import { PrivacyNotice } from '../components/PrivacyNotice.tsx';
import { ProviderMark, providerMessage } from '../components/ProviderButtons.tsx';
import { ConfirmDialog, ErrorNotice, LoadingBlock, Notice, PageHead } from '../components/ui.tsx';
import { api, ApiError, type AppSettings, type ConnectionView, type DownloadCandidate, type ProviderStatus, type SystemStatus } from '../lib/api.ts';
import { modelChoices, retentionNote, serviceName } from '../lib/ai-names.ts';
import { fmtDate, fmtDateTime, pluralize, revealLabel } from '../lib/format.ts';
import { qk, useFittings, useSettings, useStatus } from '../lib/hooks.ts';


function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid" style={{ rowGap: 'var(--s-3)', padding: 'var(--s-5) 0', borderTop: '1px solid var(--rule)' }}>
      <div className="c-4">
        <h3 style={{ fontSize: 'var(--t-lg)' }}>{label}</h3>
      </div>
      <div className="c-8 stack">{children}</div>
    </div>
  );
}

type ConnectionPatch = {
  provider?: ConnectionView['provider'];
  anthropic?: { apiKey?: string | null; baseUrl?: string | null };
  openai?: { apiKey?: string | null; baseUrl?: string | null; models?: Partial<ConnectionView['openai']['models']>; reasoningEffort?: boolean; name?: string | null };
};

/** Well-known OpenAI-compatible services; any other address works too. */
const PRESETS: Array<{ name: string; url: string; key: boolean }> = [
  { name: 'OpenAI', url: 'https://api.openai.com/v1', key: true },
  { name: 'OpenRouter', url: 'https://openrouter.ai/api/v1', key: true },
  { name: 'Groq', url: 'https://api.groq.com/openai/v1', key: true },
  { name: 'DeepSeek', url: 'https://api.deepseek.com/v1', key: true },
  { name: 'Mistral', url: 'https://api.mistral.ai/v1', key: true },
  { name: 'Gemini', url: 'https://generativelanguage.googleapis.com/v1beta/openai', key: true },
  { name: 'Ollama on this computer', url: 'http://localhost:11434/v1', key: false },
  { name: 'LM Studio on this computer', url: 'http://localhost:1234/v1', key: false },
];

/** Local only: Claude Code, the Claude API, or any OpenAI-compatible service. Keys are sent once and never shown again. */
function AiConnection({ ai }: { ai: ProviderStatus }) {
  const qc = useQueryClient();
  const conn = useQuery({ queryKey: qk.connection, queryFn: () => api<ConnectionView>('GET', '/api/system/ai/connection') });
  const change = useMutation({
    mutationFn: (patch: ConnectionPatch) => api<{ connection: ConnectionView; status: ProviderStatus }>('PUT', '/api/system/ai/connection', patch),
    onSuccess: (res) => {
      qc.setQueryData(qk.connection, res.connection);
      void qc.invalidateQueries({ queryKey: qk.status });
      void qc.invalidateQueries({ queryKey: qk.aiModels });
    },
  });
  const c = conn.data;
  // A setup that fixes the AI connection (tests, demos) says so plainly: it is not a fault.
  if (!c && conn.error instanceof ApiError && conn.error.code === 'NOT_AVAILABLE') return <Notice title={conn.error.message} />;
  if (!c) return conn.error ? <ErrorNotice error={conn.error} /> : <LoadingBlock />;
  const choose = (provider: ConnectionView['provider']) => () => change.mutate({ provider });
  return (
    <>
      <div className="stack-sm" role="radiogroup" aria-label="AI connection">
        <label className="check">
          <input type="radio" name="ai-connection" checked={c.provider === 'claude-code'} disabled={change.isPending} onChange={choose('claude-code')} />
          <span>
            <strong>Claude Code</strong> <span className="muted small">— your own installation and Claude subscription. Included in your plan’s allowance.</span>
          </span>
        </label>
        <label className="check">
          <input type="radio" name="ai-connection" checked={c.provider === 'anthropic-api'} disabled={change.isPending} onChange={choose('anthropic-api')} />
          <span>
            <strong>Claude API</strong> <span className="muted small">— an API key from platform.claude.com. Billed per token to that account.</span>
          </span>
        </label>
        <label className="check">
          <input type="radio" name="ai-connection" checked={c.provider === 'openai-compatible'} disabled={change.isPending} onChange={choose('openai-compatible')} />
          <span>
            <strong>Another AI service</strong>{' '}
            <span className="muted small">— OpenAI, OpenRouter, Groq, Gemini, a model on this computer, or any service that speaks OpenAI’s format. Billed by that service.</span>
          </span>
        </label>
      </div>
      {change.error && <ErrorNotice error={change.error} />}
      {c.provider === 'anthropic-api' && <ClaudeKey c={c} busy={change.isPending} save={(p) => change.mutate({ anthropic: p })} />}
      {c.provider === 'openai-compatible' && <OtherService key={JSON.stringify(c.openai)} c={c} busy={change.isPending} save={(p) => change.mutate({ openai: p })} />}
      <Connection ai={ai} />
    </>
  );
}

function KeyField({ id, view, placeholder, value, onChange }: { id: string; view: ConnectionView['anthropic']; placeholder: string; value: string; onChange: (v: string) => void }) {
  return (
    <div className="field" style={{ maxWidth: 480 }}>
      <label htmlFor={id}>API key</label>
      <input
        id={id}
        className="input"
        type="password"
        autoComplete="off"
        spellCheck={false}
        placeholder={view.hasKey ? `Saved key ending in ${view.keyHint}${view.keySource === 'environment' ? ' (from the environment)' : ''}` : placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      <p className="xs faint">Kept only on this computer, in Perfect Suit’s private data folder. It is never shown again, only its last four characters.</p>
    </div>
  );
}

function ClaudeKey({ c, busy, save }: { c: ConnectionView; busy: boolean; save: (p: NonNullable<ConnectionPatch['anthropic']>) => void }) {
  const [key, setKey] = useState('');
  const [baseUrl, setBaseUrl] = useState<string | null>(null);
  const v = c.anthropic;
  return (
    <form
      className="stack-sm"
      onSubmit={(e) => {
        e.preventDefault();
        if (key.trim()) {
          save({ apiKey: key.trim() });
          setKey('');
        }
      }}
    >
      <KeyField id="api-key" view={v} placeholder="sk-ant-…" value={key} onChange={setKey} />
      <div className="row">
        <button className="btn btn-sm btn-primary" type="submit" disabled={!key.trim() || busy}>
          {busy ? <Loader2 className="icon-sm spin" /> : <KeyRound className="icon-sm" />} {v.hasKey ? 'Replace key' : 'Save key'}
        </button>
        {v.keySource === 'settings' && (
          <button className="btn btn-sm btn-quiet" type="button" disabled={busy} onClick={() => save({ apiKey: null })}>
            Remove saved key
          </button>
        )}
      </div>
      <details>
        <summary className="small muted" style={{ cursor: 'pointer' }}>
          Use another address (a gateway or proxy)
        </summary>
        <div className="field" style={{ maxWidth: 480, marginTop: 'var(--s-3)' }}>
          <label htmlFor="base-url">Anthropic-compatible address</label>
          <input id="base-url" className="input" spellCheck={false} placeholder="https://api.anthropic.com" value={baseUrl ?? v.baseUrl ?? ''} onChange={(e) => setBaseUrl(e.target.value)} />
        </div>
        <div className="row" style={{ marginTop: 'var(--s-2)' }}>
          <button
            className="btn btn-sm"
            type="button"
            disabled={baseUrl === null || busy}
            onClick={() => {
              save({ baseUrl: baseUrl?.trim() ? baseUrl.trim() : null });
              setBaseUrl(null);
            }}
          >
            Use this address
          </button>
          {v.baseUrl && (
            <button className="btn btn-sm btn-quiet" type="button" onClick={() => save({ baseUrl: null })}>
              Back to api.anthropic.com
            </button>
          )}
        </div>
      </details>
    </form>
  );
}

const SLOTS: Array<{ key: keyof ConnectionView['openai']['models']; label: string; hint: string }> = [
  { key: 'balanced', label: 'Model', hint: 'Used for everything unless you choose others below.' },
  { key: 'thorough', label: 'Thorough model (optional)', hint: 'For “Thorough” in AI model below, and the deeper resume reading.' },
  { key: 'fast', label: 'Fast model (optional)', hint: 'For “Fast” in AI model below.' },
];

/** An OpenAI-compatible service: its address, key and models, saved together. */
function OtherService({ c, busy, save }: { c: ConnectionView; busy: boolean; save: (p: NonNullable<ConnectionPatch['openai']>) => void }) {
  const v = c.openai;
  const [baseUrl, setBaseUrl] = useState(v.baseUrl ?? '');
  const [key, setKey] = useState('');
  const [models, setModels] = useState(v.models);
  const [effort, setEffort] = useState(v.reasoningEffort);
  const [name, setName] = useState(v.name ?? '');
  const preset = PRESETS.find((p) => p.url === baseUrl.trim().replace(/\/+$/, ''));
  const listed = useQuery({
    queryKey: [...qk.aiModels, v.baseUrl, v.keyHint],
    queryFn: () => api<{ models: string[] }>('GET', '/api/system/ai/models'),
    enabled: !!v.baseUrl,
    retry: false,
    staleTime: 5 * 60_000,
  });
  const changed =
    key.trim() !== '' ||
    baseUrl.trim() !== (v.baseUrl ?? '') ||
    effort !== v.reasoningEffort ||
    name.trim() !== (v.name ?? '') ||
    SLOTS.some((s) => (models[s.key] ?? '') !== (v.models[s.key] ?? ''));
  const keyless = preset ? !preset.key : false;
  return (
    <form
      className="stack-sm"
      onSubmit={(e) => {
        e.preventDefault();
        save({
          baseUrl: baseUrl.trim() || null,
          ...(key.trim() ? { apiKey: key.trim() } : {}),
          models: { balanced: models.balanced?.trim() || null, thorough: models.thorough?.trim() || null, fast: models.fast?.trim() || null },
          reasoningEffort: effort,
          name: name.trim() || null,
        });
      }}
    >
      <div className="field" style={{ maxWidth: 480 }}>
        <label htmlFor="service">Service</label>
        <select id="service" className="select" value={preset?.url ?? ''} onChange={(e) => setBaseUrl(e.target.value)}>
          {PRESETS.map((p) => (
            <option key={p.url} value={p.url}>
              {p.name}
            </option>
          ))}
          <option value="">Another address…</option>
        </select>
      </div>
      <div className="field" style={{ maxWidth: 480 }}>
        <label htmlFor="service-url">Address</label>
        <input id="service-url" className="input" spellCheck={false} placeholder="https://…/v1" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} />
        <p className="xs faint">The part before /chat/completions. It usually ends in /v1. Plain http only for this computer or your own network.</p>
      </div>
      <KeyField id="service-key" view={v} placeholder={keyless ? 'Not needed for a model on this computer' : 'The service’s API key'} value={key} onChange={setKey} />
      {v.keySource === 'settings' && (
        <div className="row">
          <button className="btn btn-sm btn-quiet" type="button" disabled={busy} onClick={() => save({ apiKey: null })}>
            Remove saved key
          </button>
        </div>
      )}
      <datalist id="service-models">
        {(listed.data?.models ?? []).map((m) => (
          <option key={m} value={m} />
        ))}
      </datalist>
      {SLOTS.map((slot) => (
        <div key={slot.key} className="field" style={{ maxWidth: 480 }}>
          <label htmlFor={`model-${slot.key}`}>{slot.label}</label>
          <input
            id={`model-${slot.key}`}
            className="input"
            list="service-models"
            spellCheck={false}
            autoComplete="off"
            placeholder={slot.key === 'balanced' ? (listed.data?.models.length ? 'Choose or type a model name' : 'The model’s name, as the service writes it') : models.balanced || 'Same as the model above'}
            value={models[slot.key] ?? ''}
            onChange={(e) => setModels({ ...models, [slot.key]: e.target.value })}
          />
          <p className="xs faint">{slot.hint}</p>
        </div>
      ))}
      {listed.data && listed.data.models.length > 0 && <p className="xs faint">{pluralize(listed.data.models.length, 'model')} offered by {v.service}: start typing to pick one.</p>}
      <label className="check">
        <input type="checkbox" checked={effort} onChange={(e) => setEffort(e.target.checked)} />
        <span>
          Send the effort setting <span className="muted small">— as “reasoning effort”, for reasoning models that accept it. If the service refuses it, it is left out.</span>
        </span>
      </label>
      <details>
        <summary className="small muted" style={{ cursor: 'pointer' }}>
          Name shown in Perfect Suit
        </summary>
        <div className="field" style={{ maxWidth: 480, marginTop: 'var(--s-3)' }}>
          <label htmlFor="service-name">Name</label>
          <input id="service-name" className="input" placeholder={v.service} maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
        </div>
      </details>
      <div className="row">
        <button className="btn btn-sm btn-primary" type="submit" disabled={!changed || busy || !baseUrl.trim()}>
          {busy && <Loader2 className="icon-sm spin" />} Save and check
        </button>
      </div>
      <p className="xs faint">Perfect Suit’s instructions were written and tested with Claude. Other models can follow them less carefully, so read their suits closely.</p>
    </form>
  );
}

function Connection({ ai }: { ai: ProviderStatus }) {
  const qc = useQueryClient();
  const check = useMutation({
    mutationFn: () => api<ProviderStatus>('POST', '/api/system/ai/check'),
    onSuccess: () => void qc.invalidateQueries({ queryKey: qk.status }),
  });
  const test = useMutation({ mutationFn: () => api<{ ok: boolean; model: string | null; durationMs: number; note: string }>('POST', '/api/system/ai/self-test') });
  return (
    <>
      {ai.provider === 'openai-compatible' ? (
        <dl className="kv">
          <dt>Service</dt>
          <dd>{ai.service}</dd>
          <dt>Models</dt>
          <dd>{ai.models ? [...new Set(Object.values(ai.models))].join(', ') : 'None chosen'}</dd>
          <dt>Billing</dt>
          <dd>{ai.paidUsage ? `By ${ai.service}, to the account that owns the key` : 'Nothing per request: the model runs on this computer'}</dd>
          <dt>Last checked</dt>
          <dd>{fmtDateTime(ai.checkedAt)}</dd>
        </dl>
      ) : ai.provider === 'anthropic-api' ? (
        <dl className="kv">
          <dt>Provider</dt>
          <dd>Claude API with your key</dd>
          <dt>Key</dt>
          <dd>{ai.loggedIn ? (ai.ready ? 'Set' : 'Set, not accepted') : 'Not set'}</dd>
          <dt>Billing</dt>
          <dd>Per token, to the API account that owns the key</dd>
          <dt>Last checked</dt>
          <dd>{fmtDateTime(ai.checkedAt)}</dd>
        </dl>
      ) : (
        <dl className="kv">
          <dt>Provider</dt>
          <dd>Claude Code on this computer (your own installation and sign-in)</dd>
          <dt>Installed</dt>
          <dd>{ai.installed ? `Yes — version ${ai.version}` : 'Not found'}</dd>
          <dt>Signed in</dt>
          <dd>{ai.loggedIn ? `Yes — ${ai.authMethod === 'claude.ai' ? 'Claude account' : ai.authMethod}${ai.subscriptionType ? `, ${ai.subscriptionType} plan` : ''}` : 'No'}</dd>
          <dt>Billing</dt>
          <dd>{ai.paidUsage ? 'Per token (API / Console / cloud provider)' : 'Included in your Claude subscription'}</dd>
          <dt>Last checked</dt>
          <dd>{fmtDateTime(ai.checkedAt)}</dd>
        </dl>
      )}
      {ai.problems.map((p) => (
        <Notice key={p.code} tone="warn" title={p.message}>
          {p.action}
        </Notice>
      ))}
      {test.data && (
        <Notice tone="ok" title={`${serviceName(ai)} answered in ${(test.data.durationMs / 1000).toFixed(1)}s using ${test.data.model ?? 'the selected model'}.`}>
          “{test.data.note}”
        </Notice>
      )}
      {(test.error || check.error) && <ErrorNotice error={test.error ?? check.error} />}
      <div className="row">
        <button className="btn btn-sm" onClick={() => check.mutate()} disabled={check.isPending}>
          {check.isPending ? <Loader2 className="icon-sm spin" /> : <RefreshCw className="icon-sm" />} Check again
        </button>
        <button className="btn btn-sm" onClick={() => test.mutate()} disabled={test.isPending || !ai.ready}>
          {test.isPending && <Loader2 className="icon-sm spin" />} Send a test request
        </button>
      </div>
      {ai.provider === 'claude-code' && (
      <details>
        <summary className="small muted" style={{ cursor: 'pointer' }}>
          Troubleshooting
        </summary>
        <ol className="bullets small muted" style={{ marginTop: 'var(--s-3)' }}>
          <li>
            Not installed: install Claude Code from code.claude.com, then run <span className="code">claude</span> once in a terminal (Terminal on a Mac, PowerShell on Windows).
          </li>
          <li>
            Not signed in: run <span className="code">claude</span> in a terminal, type <span className="code">/login</span> and finish in the browser. Perfect Suit never signs in for you.
          </li>
          <li>Usage limit reached: limits reset every five hours and weekly; the reset time is shown on claude.ai under Settings → Usage.</li>
          <li>
            Billing shows “per token”: Claude Code is signed in with an API key or Console account. Run <span className="code">claude auth login</span> to use your subscription instead.
          </li>
        </ol>
      </details>
      )}
    </>
  );
}

/** Accepting the notice for the service in use now, after a change of AI service. */
function AcceptPrivacy({ service }: { service: string }) {
  const qc = useQueryClient();
  const ack = useMutation({ mutationFn: () => api('POST', '/api/privacy/acknowledge'), onSuccess: () => void qc.invalidateQueries({ queryKey: qk.status }) });
  return (
    <Notice tone="warn" title={`Not yet accepted for ${service}.`}>
      AI features stay off until you have read the notice above for the service in use now.
      <div className="row" style={{ marginTop: 'var(--s-3)' }}>
        <button className="btn btn-sm btn-primary" onClick={() => ack.mutate()} disabled={ack.isPending}>
          I understand
        </button>
      </div>
      {ack.error && <ErrorNotice error={ack.error} />}
    </Notice>
  );
}

/** Hosted only: the signed-in account, its AI allowance, the password, and leaving. */
/** How this person signs in: a password, and Google, GitHub or LinkedIn where the server offers them. */
function SignInMethods({ account }: { account: NonNullable<SystemStatus['account']> }) {
  const qc = useQueryClient();
  const location = useLocation();
  const navigate = useNavigate();
  const { password, connected, available } = account.signIn;
  const params = new URLSearchParams(location.search);
  const returned = params.get('auth');
  const returnedName = available.find((p) => p.id === params.get('provider'))?.name ?? 'That provider';
  const message = returned ? providerMessage(returned, returnedName, 'settings') : null;
  const disconnect = useMutation({
    mutationFn: (provider: string) => api('DELETE', `/api/auth/identities/${provider}`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: qk.status }),
  });
  const ways = (password ? 1 : 0) + connected.length;
  if (available.length === 0 && connected.length === 0) return null;
  return (
    <div className="stack-sm">
      <h4>Ways to sign in</h4>
      {message && (
        <Notice tone={message.tone} title={message.title} actions={<button className="btn btn-sm btn-quiet" onClick={() => navigate('/settings', { replace: true })}>Dismiss</button>}>
          {message.body}
        </Notice>
      )}
      <ul className="list-plain sign-in-methods">
        <li>
          <span className="sign-in-method">Email and password</span>
          <span className="muted small">{password ? 'Set' : 'Not set: add one below'}</span>
        </li>
        {available.map((p) => {
          const link = connected.find((c) => c.provider === p.id);
          return (
            <li key={p.id}>
              <span className="sign-in-method">
                <ProviderMark id={p.id} /> {p.name}
              </span>
              {link ? (
                <span className="row" style={{ gap: 'var(--s-3)' }}>
                  <span className="muted small">{link.email ? `Connected as ${link.email}` : 'Connected'}</span>
                  <button
                    className="btn btn-sm btn-quiet"
                    onClick={() => disconnect.mutate(p.id)}
                    disabled={disconnect.isPending || ways < 2}
                    title={ways < 2 ? 'This is your only way to sign in. Add a password or connect another first.' : undefined}
                  >
                    Disconnect
                  </button>
                </span>
              ) : (
                <a className="btn btn-sm" href={`/auth/${p.id}/start?intent=link`}>
                  Connect
                </a>
              )}
            </li>
          );
        })}
      </ul>
      <p className="xs faint">Connecting asks for a sign-in in the last ten minutes. If it says so, sign out and back in first.</p>
      {disconnect.error && <ErrorNotice error={disconnect.error} />}
    </div>
  );
}

function Account({ account }: { account: NonNullable<SystemStatus['account']> }) {
  const qc = useQueryClient();
  const hasPassword = account.signIn.password;
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [leaving, setLeaving] = useState(false);
  const [password, setPassword] = useState('');
  const change = useMutation({
    mutationFn: () => api('POST', '/api/auth/password', hasPassword ? { current, next } : { next }),
    onSuccess: () => {
      setCurrent('');
      setNext('');
      void qc.invalidateQueries({ queryKey: qk.status });
    },
  });
  const remove = useMutation({
    mutationFn: () => api('DELETE', '/api/auth/account', hasPassword ? { password, confirm: 'DELETE MY ACCOUNT' } : { confirm: 'DELETE MY ACCOUNT' }),
    onSuccess: () => window.location.assign('/'),
  });
  const signOut = useMutation({ mutationFn: () => api('POST', '/api/auth/logout'), onSettled: () => window.location.assign('/') });
  return (
    <>
      <dl className="kv">
        <dt>Email</dt>
        <dd>{account.email}</dd>
        {account.pass.required && (
          <>
            <dt>Pass</dt>
            <dd>
              {account.pass.active ? `Until ${fmtDate(account.pass.until)}` : account.pass.until ? `Ended ${fmtDate(account.pass.until)}` : 'None'}{' '}
              <span className="muted small">
                — <Link to="/plans">{account.pass.active ? 'add days' : 'see plans'}</Link>
              </span>
            </dd>
          </>
        )}
        <dt>AI requests today</dt>
        <dd className="tnum">
          {account.aiCallsToday} of {account.dailyAiCalls} <span className="muted small">— resets at midnight UTC</span>
        </dd>
      </dl>
      <SignInMethods account={account} />
      <form
        className="stack-sm"
        onSubmit={(e) => {
          e.preventDefault();
          if ((current || !hasPassword) && next.length >= 12) change.mutate();
        }}
      >
        <h4>{hasPassword ? 'Change password' : 'Add a password'}</h4>
        <div className="row" style={{ alignItems: 'flex-end' }}>
          {hasPassword && (
            <div className="field" style={{ minWidth: 220 }}>
              <label htmlFor="pw-current">Current password</label>
              <input id="pw-current" className="input" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
            </div>
          )}
          <div className="field" style={{ minWidth: 220 }}>
            <label htmlFor="pw-next">New password</label>
            <input id="pw-next" className="input" type="password" autoComplete="new-password" minLength={12} value={next} onChange={(e) => setNext(e.target.value)} />
          </div>
          <button className="btn btn-sm" type="submit" disabled={(hasPassword && !current) || next.length < 12 || change.isPending}>
            {change.isPending && <Loader2 className="icon-sm spin" />} {hasPassword ? 'Change password' : 'Add password'}
          </button>
        </div>
        <p className="xs faint">
          {hasPassword
            ? 'At least 12 characters. Changing it signs you out everywhere else.'
            : 'At least 12 characters. Then you can sign in with your email too. Adding one needs a sign-in in the last ten minutes.'}
        </p>
        {change.isSuccess && <Notice tone="ok" title={hasPassword ? 'Password changed. Other devices are signed out.' : 'Password added. Other devices are signed out.'} />}
        {change.error && <ErrorNotice error={change.error} />}
      </form>
      <div className="row">
        <button className="btn btn-sm btn-quiet" onClick={() => signOut.mutate()} disabled={signOut.isPending}>
          <LogOut className="icon-sm" /> Sign out
        </button>
        <button className="btn btn-sm btn-danger" onClick={() => setLeaving(true)}>
          <Trash2 className="icon-sm" /> Delete my account
        </button>
      </div>
      <ConfirmDialog
        open={leaving}
        title="Delete your account?"
        confirmLabel="Delete my account"
        requireText="delete my account"
        busy={remove.isPending}
        onClose={() => {
          setLeaving(false);
          remove.reset();
        }}
        onConfirm={() => {
          if (password || !hasPassword) remove.mutate();
        }}
      >
        <p>
          Your account, resumes, profile, job analyses and every suit are permanently erased from this service. Download anything you want to keep first.
          {account.pass.active ? ' Your pass ends with your account.' : ''}
        </p>
        {hasPassword ? (
          <div className="field">
            <label htmlFor="pw-delete">Your password</label>
            <input id="pw-delete" className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </div>
        ) : (
          <p className="small muted">You sign in without a password, so this needs a sign-in in the last ten minutes.</p>
        )}
        {remove.error && <ErrorNotice error={remove.error} />}
      </ConfirmDialog>
    </>
  );
}

interface SuitFolderView {
  path: string;
  isDefault: boolean;
  exists: boolean;
  defaultPath: string;
}

/** Where saved suits go, and moving the Perfect Suit files already sitting in Downloads into it. */
function SuitFolder({ platform }: { platform: string }) {
  const qc = useQueryClient();
  const folder = useQuery({ queryKey: qk.suitFolder, queryFn: () => api<SuitFolderView>('GET', '/api/suit-folder') });
  const [editing, setEditing] = useState<string | null>(null);
  const change = useMutation({
    mutationFn: (path: string | null) => api<SuitFolderView>('PUT', '/api/suit-folder', { path }),
    onSuccess: (next) => {
      qc.setQueryData(qk.suitFolder, next);
      setEditing(null);
    },
  });
  const open = useMutation({ mutationFn: () => api('POST', '/api/suit-folder/reveal') });
  // Downloads is only looked at when asked: on a Mac, reading it can bring up a permission prompt.
  const scan = useMutation({ mutationFn: () => api<{ folder: string; files: DownloadCandidate[] }>('GET', '/api/downloads/tidy') });
  const tidy = useMutation({
    mutationFn: (names: string[]) => api<{ moved: number; folder: string }>('POST', '/api/downloads/tidy', { names }),
    onSuccess: () => scan.reset(),
  });
  const f = folder.data;
  if (!f) return <LoadingBlock />;
  const found = scan.data?.files ?? [];
  return (
    <>
      <p className="muted small">
        “Save to folder” on a suit puts its resume and cover letter, as PDFs, in a folder of their own: the company, then the role, named with the job ID when the
        posting has one. Saving again replaces them, so there is one current copy of each suit, ready to attach.
      </p>
      {editing === null ? (
        <dl className="kv">
          <dt>Folder</dt>
          <dd className="code" style={{ background: 'none', padding: 0, overflowWrap: 'anywhere' }}>
            {f.path}
          </dd>
        </dl>
      ) : (
        <form
          className="field"
          onSubmit={(e) => {
            e.preventDefault();
            change.mutate(editing);
          }}
        >
          <label htmlFor="suit-folder">Folder for saved suits</label>
          <input id="suit-folder" className="input" value={editing} onChange={(e) => setEditing(e.target.value)} spellCheck={false} autoComplete="off" />
          <p className="xs faint">The full path; “~/” is your home folder. Suits saved before stay where they are, and each moves to the new folder the next time you save it.</p>
        </form>
      )}
      {(change.error || open.error) && <ErrorNotice error={change.error ?? open.error} />}
      <div className="row">
        {editing === null ? (
          <>
            <button className="btn btn-sm" onClick={() => open.mutate()} disabled={open.isPending}>
              <FolderOpen className="icon-sm" /> {revealLabel(platform)}
            </button>
            <button className="btn btn-sm btn-quiet" onClick={() => setEditing(f.path)}>
              Change folder
            </button>
            {!f.isDefault && (
              <button className="btn btn-sm btn-quiet" onClick={() => change.mutate(null)} disabled={change.isPending}>
                Use the default ({f.defaultPath})
              </button>
            )}
          </>
        ) : (
          <>
            <button className="btn btn-sm btn-primary" onClick={() => change.mutate(editing)} disabled={change.isPending || !editing.trim()}>
              {change.isPending && <Loader2 className="icon-sm spin" />} Use this folder
            </button>
            <button className="btn btn-sm btn-quiet" onClick={() => setEditing(null)}>
              Cancel
            </button>
          </>
        )}
      </div>

      <h4 style={{ marginTop: 'var(--s-4)' }}>Tidy Downloads</h4>
      <p className="muted small">
        Resumes and cover letters you downloaded earlier are still in Downloads. Move them into <span className="code">Older downloads</span> in the folder above.
        Only files Perfect Suit named are moved, nothing is deleted, and you see the list first.
      </p>
      {tidy.data && (
        <Notice tone="ok" title={`Moved ${pluralize(tidy.data.moved, 'file')}.`}>
          They’re in <span className="code">{tidy.data.folder}</span>.
        </Notice>
      )}
      {(scan.error || tidy.error) && <ErrorNotice error={scan.error ?? tidy.error} />}
      {scan.data && found.length === 0 && <p className="small">No Perfect Suit files in {scan.data.folder}. It’s tidy.</p>}
      {found.length > 0 && (
        <>
          <details>
            <summary className="small" style={{ cursor: 'pointer' }}>
              {pluralize(found.length, 'Perfect Suit file')} in {scan.data!.folder}
            </summary>
            <ul className="list-plain small" style={{ marginTop: 'var(--s-2)', maxHeight: 260, overflowY: 'auto' }}>
              {found.map((d) => (
                <li key={d.name} className="row-between" style={{ padding: '4px 0', borderBottom: '1px solid var(--rule)', flexWrap: 'nowrap' }}>
                  <span style={{ overflowWrap: 'anywhere' }}>{d.name}</span>
                  <span className="faint tnum nowrap">{fmtDate(d.modifiedAt)}</span>
                </li>
              ))}
            </ul>
          </details>
          <div className="row">
            <button className="btn btn-sm btn-primary" onClick={() => tidy.mutate(found.map((d) => d.name))} disabled={tidy.isPending}>
              {tidy.isPending && <Loader2 className="icon-sm spin" />} Move {pluralize(found.length, 'file')}
            </button>
            <button className="btn btn-sm btn-quiet" onClick={() => scan.reset()}>
              Not now
            </button>
          </div>
        </>
      )}
      {found.length === 0 && (
        <div>
          <button className="btn btn-sm" onClick={() => scan.mutate()} disabled={scan.isPending}>
            {scan.isPending && <Loader2 className="icon-sm spin" />} Look in Downloads
          </button>
        </div>
      )}
    </>
  );
}

export function Settings() {
  const qc = useQueryClient();
  const status = useStatus();
  const settingsQ = useSettings();
  const fittings = useFittings();
  const hosted = status.data?.mode === 'hosted';
  const diag = useQuery({ enabled: status.data?.mode === 'local', queryKey: qk.diagnostics, queryFn: () => api<{ recentAiCalls: Array<{ task: string; status: string; error_code: string | null; duration_ms: number; model: string | null; created_at: string }>; aiCallCount: number; aiErrorCount: number; records: Record<string, number>; node: string }>('GET', '/api/system/diagnostics') });
  const [limit, setLimit] = useState<number | null>(null);
  const [deleting, setDeleting] = useState(false);
  const s = settingsQ.data;
  useEffect(() => {
    if (s && limit === null) setLimit(s.gapThreshold);
  }, [s, limit]);
  const patch = useMutation({
    mutationFn: (p: Partial<AppSettings>) => api<AppSettings>('PATCH', '/api/settings', p),
    onSuccess: (next) => {
      qc.setQueryData(qk.settings, next);
      void qc.invalidateQueries({ queryKey: qk.status });
      void qc.invalidateQueries({ queryKey: qk.fittings });
    },
  });
  const wipe = useMutation({
    mutationFn: () => api('DELETE', '/api/data', { confirm: 'DELETE ALL MY DATA' }),
    onSuccess: () => {
      void qc.invalidateQueries();
      window.location.assign('/welcome');
    },
  });
  if (!s || !status.data) return <div className="page"><LoadingBlock lines={6} /></div>;
  const lim = limit ?? s.gapThreshold;
  const profile = status.data.workspace;
  const several = profile.count > 1;
  const scored = (fittings.data ?? []).filter((f) => f.score !== null).sort((a, b) => (a.score ?? 0) - (b.score ?? 0));
  const within = scored.filter((f) => (f.score ?? 0) <= lim);
  const outside = scored.filter((f) => (f.score ?? 0) > lim);

  return (
    <div className="page">
      <PageHead
        title="Settings"
        lead={hosted ? 'Your account, and how Perfect Suit measures and writes for you.' : several ? `How Perfect Suit measures and writes for ${profile.name}’s profile, and where it keeps the data. Each profile has its own settings.` : 'How Perfect Suit measures, writes, and where it keeps your data.'}
      />
      {patch.error && <ErrorNotice error={patch.error} />}

      {hosted && status.data.account ? (
        <Row label="Your account">
          <Account account={status.data.account} />
        </Row>
      ) : (
        <Row label="AI connection">
          <AiConnection ai={status.data.ai} />
        </Row>
      )}

      <Row label="Your gap limit">
        <p className="muted small">
          Roles with an estimated gap above this limit are “out of stock”: you’ll get a growth plan instead of tailored documents. 30% is the default — a
          product policy, not a statistical law. Exactly at the limit still counts as within it.
        </p>
        <div className="row" style={{ alignItems: 'center', flexWrap: 'nowrap', gap: 'var(--s-5)' }}>
          <input
            type="range"
            min={10}
            max={50}
            step={1}
            value={lim}
            aria-label="Gap limit"
            aria-valuetext={`${lim} percent`}
            style={{ flex: 1, accentColor: 'var(--accent)' }}
            onChange={(e) => setLimit(Number(e.target.value))}
          />
          <span className="tnum" style={{ fontSize: 'var(--t-2xl)', fontWeight: 800, width: 90, textAlign: 'right' }}>
            {lim}%
          </span>
        </div>
        {scored.length > 0 && (
          <div className="grid" style={{ rowGap: 'var(--s-3)' }}>
            <div className="c-6">
              <div className="label" style={{ color: 'var(--ok)' }}>Within your limit · {within.length}</div>
              <ul className="list-plain small" style={{ marginTop: 6 }}>
                {within.map((f) => (
                  <li key={f.id} className="row-between reveal" style={{ padding: '6px 0', borderBottom: '1px solid var(--rule)' }}>
                    <span>{f.title ?? 'Untitled'}</span>
                    <span className="tnum faint">{f.score}%</span>
                  </li>
                ))}
              </ul>
            </div>
            <div className="c-6">
              <div className="label" style={{ color: 'var(--bad)' }}>Out of stock · {outside.length}</div>
              <ul className="list-plain small" style={{ marginTop: 6 }}>
                {outside.map((f) => (
                  <li key={f.id} className="row-between reveal" style={{ padding: '6px 0', borderBottom: '1px solid var(--rule)' }}>
                    <span>{f.title ?? 'Untitled'}</span>
                    <span className="tnum faint">{f.score}%</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        )}
        <div className="row">
          <button className="btn btn-primary btn-sm" disabled={lim === s.gapThreshold || patch.isPending} onClick={() => patch.mutate({ gapThreshold: lim })}>
            Save {lim}% as my limit
          </button>
          {lim !== s.gapThreshold && (
            <button className="btn btn-quiet btn-sm" onClick={() => setLimit(s.gapThreshold)}>
              Reset to {s.gapThreshold}%
            </button>
          )}
          {lim !== 30 && (
            <button className="btn btn-quiet btn-sm" onClick={() => setLimit(30)}>
              Use the default (30%)
            </button>
          )}
        </div>
      </Row>

      <Row label="AI model">
        <div className="stack-sm" role="radiogroup" aria-label="Model">
          {modelChoices(status.data.ai).map((m) => (
            <label key={m.id} className="check">
              <input type="radio" name="model" checked={s.model === m.id} onChange={() => patch.mutate({ model: m.id })} />
              <span>
                <strong>{m.name}</strong> <span className="muted small">— {m.note}</span>
              </span>
            </label>
          ))}
        </div>
        <div className="field" style={{ maxWidth: 320 }}>
          <label htmlFor="effort">Effort</label>
          <select id="effort" className="select" value={s.effort} onChange={(e) => patch.mutate({ effort: e.target.value as EffortChoice })}>
            <option value="low">Low — quickest</option>
            <option value="medium">Medium — recommended</option>
            <option value="high">High — most careful, slower</option>
          </select>
        </div>
        <label className="check">
          <input type="checkbox" checked={s.deepProfileAnalysis} onChange={(e) => patch.mutate({ deepProfileAnalysis: e.target.checked })} />
          <span>
            Use {modelChoices(status.data.ai)[1]!.name} for the one-time resume analysis <span className="muted small">— a more thorough first reading of a new resume version.</span>
          </span>
        </label>
        {status.data.ai.provider === 'claude-code' && <p className="xs faint">Models that need paid usage credits on your plan (such as Fable) are not offered.</p>}
      </Row>

      <Row label="Documents">
        <div className="stack-sm" role="radiogroup" aria-label="Default template">
          {(Object.keys(TEMPLATE_TOKENS) as TemplateId[]).map((t) => (
            <label key={t} className="check">
              <input type="radio" name="template" checked={s.defaultTemplate === t} onChange={() => patch.mutate({ defaultTemplate: t })} />
              <span>
                <strong>{TEMPLATE_TOKENS[t].name}</strong> <span className="muted small">— {TEMPLATE_TOKENS[t].description}</span>
              </span>
            </label>
          ))}
        </div>
        <div className="field" style={{ maxWidth: 320 }}>
          <label htmlFor="paper">Paper size</label>
          <select id="paper" className="select" value={s.paperSize} onChange={(e) => patch.mutate({ paperSize: e.target.value as 'letter' | 'a4' })}>
            <option value="letter">US Letter</option>
            <option value="a4">A4</option>
          </select>
        </div>
        <div className="field" style={{ maxWidth: 320 }}>
          <label htmlFor="length">Resume length</label>
          <select id="length" className="select" value={s.resumeLength} onChange={(e) => patch.mutate({ resumeLength: e.target.value as AppSettings['resumeLength'] })}>
            <option value="auto">One to three pages, as your evidence needs (recommended)</option>
            <option value="one">Always one page</option>
          </select>
          <p className="xs faint">Your evidence for each job decides the length. Screeners read every line and ignore how a page looks, so nothing is cut to make a page neater. “Always one page” is the only setting that leaves evidence out. Nothing is ever cut from a resume you edit yourself.</p>
        </div>
      </Row>

      {!hosted && (
        <Row label="Saved suits">
          <SuitFolder platform={status.data.platform} />
        </Row>
      )}

      <Row label="Privacy">
        <PrivacyNotice />
        {status.data.privacy.acknowledged ? (
          <p className="xs faint">You accepted this notice on {fmtDateTime(status.data.privacy.acknowledgedAt)}.</p>
        ) : (
          <AcceptPrivacy service={serviceName(status.data.ai)} />
        )}
      </Row>

      {!hosted && status.data.ai.provider === 'claude-code' && (
      <Row label="Per-token billing">
        <label className="check">
          <input type="checkbox" checked={s.allowPaidUsage} onChange={(e) => patch.mutate({ allowPaidUsage: e.target.checked })} />
          <span>
            Allow AI requests when Claude Code is signed in with an API key, Console account or cloud provider
            <span className="muted small"> — these are billed per token by Anthropic or your provider. Off by default; Perfect Suit never switches to paid usage silently.</span>
          </span>
        </label>
      </Row>
      )}

      <Row label="Your data">
        {status.data.storage ? (
          <>
            <dl className="kv">
              <dt>Stored at</dt>
              <dd className="code" style={{ background: 'none', padding: 0, overflowWrap: 'anywhere' }}>
                {status.data.storage.profileDir}
              </dd>
              <dt>Records</dt>
              <dd>
                {diag.data ? `${diag.data.records.profiles} resume versions · ${diag.data.records.fittings} job analyses · ${diag.data.records.applications} suits` : '—'}
              </dd>
            </dl>
            <p className="small muted">
              {several ? `Everything for ${profile.name} lives in that folder` : 'Everything lives in that folder'}: a SQLite database plus uploaded resumes and generated
              files. Suits you save to a folder are the exception: they go where “Saved suits” above says.{' '}
              {several ? (
                <>
                  All profiles are kept inside <span className="code">{status.data.storage.dataDir}</span>; back that folder up by copying it while the app is stopped.
                </>
              ) : (
                'Back it up by copying the folder while the app is stopped.'
              )}{' '}
              Time Machine includes it automatically.
            </p>
          </>
        ) : (
          <p className="small muted">
            Your resumes, profile, job analyses and suits are kept in your account, apart from everyone else’s. Download the suits you want to keep; delete
            everything here, or your whole account above.
          </p>
        )}
        {wipe.error && <ErrorNotice error={wipe.error} />}
        <div>
          <button className="btn btn-danger btn-sm" onClick={() => setDeleting(true)}>
            <Trash2 className="icon-sm" /> {several ? `Delete all of ${profile.name}’s data` : 'Delete all my data'}
          </button>
        </div>
      </Row>

      {!hosted && (
      <Row label="Diagnostics">
        {diag.data ? (
          <>
            <dl className="kv">
              <dt>App version</dt>
              <dd>{status.data.version}</dd>
              <dt>Node.js</dt>
              <dd>{diag.data.node}</dd>
              <dt>AI requests</dt>
              <dd>
                {diag.data.aiCallCount} total · {diag.data.aiErrorCount} failed
              </dd>
            </dl>
            {diag.data.recentAiCalls.length > 0 && (
              <table className="ledger">
                <thead>
                  <tr>
                    <th>When</th>
                    <th>Task</th>
                    <th className="hide-sm">Model</th>
                    <th>Result</th>
                    <th className="r">Time</th>
                  </tr>
                </thead>
                <tbody>
                  {diag.data.recentAiCalls.slice(0, 10).map((c, i) => (
                    <tr key={i}>
                      <td className="faint">{fmtDateTime(c.created_at)}</td>
                      <td>{c.task}</td>
                      <td className="hide-sm faint">{c.model ?? '—'}</td>
                      <td style={{ color: c.status === 'ok' ? 'var(--ok)' : 'var(--bad)' }}>{c.status === 'ok' ? 'ok' : c.error_code}</td>
                      <td className="r faint">{(c.duration_ms / 1000).toFixed(1)}s</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <p className="xs faint">Diagnostics record timings and error codes only — never resume text, job descriptions, prompts or outputs.</p>
          </>
        ) : (
          <LoadingBlock />
        )}
      </Row>
      )}

      <ConfirmDialog
        open={deleting}
        title={several ? `Delete all of ${profile.name}’s data?` : 'Delete all your data?'}
        confirmLabel="Delete everything"
        requireText="delete everything"
        busy={wipe.isPending}
        onClose={() => setDeleting(false)}
        onConfirm={() => wipe.mutate()}
      >
        <p>
          {several ? 'This profile’s' : 'Your'} resumes, profile versions, job analyses, every suit and its stored files, settings and diagnostics are permanently erased from
          Perfect Suit.{several && ' The profile itself stays, empty, and other profiles are not touched.'}{hosted ? ' Your account stays, empty.' : ' Suits you saved to your suit folder are your own files and stay where they are.'}
        </p>
        <p className="small">
          {retentionNote(status.data?.ai, hosted)}
          {!hosted && ' Backups such as Time Machine keep their own copies.'}
        </p>
      </ConfirmDialog>
    </div>
  );
}
