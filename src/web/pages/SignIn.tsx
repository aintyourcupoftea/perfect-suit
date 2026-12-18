import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Loader2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { formatPrice } from '../../shared/plans.ts';
import { BrandMark } from '../components/marks.tsx';
import { ProviderButtons, providerMessage } from '../components/ProviderButtons.tsx';
import { ErrorNotice, Notice } from '../components/ui.tsx';
import { api, type SessionInfo } from '../lib/api.ts';
import { qk } from '../lib/hooks.ts';

const MIN_PASSWORD = 12;

/** Hosted only: sign in, or create an account when sign-up is open or by invite. */
export function SignIn({ session, mode: asked }: { session: SessionInfo; mode: 'in' | 'up' }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const canSignUp = session.signup === 'open' || session.signup === 'invite';
  const params = new URLSearchParams(location.search);
  // An invite link (?invite=CODE) opens on the sign-up form with the code filled in.
  const mode: 'in' | 'up' = canSignUp && (asked === 'up' || params.has('invite')) ? 'up' : 'in';
  const fromLanding = (location.state as { email?: unknown } | null)?.email;
  const [email, setEmail] = useState(typeof fromLanding === 'string' ? fromLanding : '');
  const [password, setPassword] = useState('');
  const [invite, setInvite] = useState(() => params.get('invite') ?? '');
  const providers = session.providers ?? [];
  // A provider sign-in that came back without finishing says why (?auth=code&provider=id).
  const returned = params.get('auth');
  const returnedName = providers.find((p) => p.id === params.get('provider'))?.name ?? 'that provider';
  const message = returned ? providerMessage(returned, returnedName, 'signin') : null;
  const needsInvite = mode === 'up' && session.signup === 'invite';
  const submit = useMutation({
    mutationFn: () =>
      mode === 'in'
        ? api('POST', '/api/auth/login', { email, password })
        : api('POST', '/api/auth/signup', { email, password, ...(session.signup === 'invite' ? { invite } : {}) }),
    onSuccess: async () => {
      setPassword('');
      // Everything cached so far was asked without a session; once the session knows the account, the app opens at its start.
      await qc.resetQueries();
      await qc.invalidateQueries({ queryKey: qk.session });
      navigate('/', { replace: true });
    },
  });
  const onSubmit = (e: FormEvent): void => {
    e.preventDefault();
    if (!submit.isPending) submit.mutate();
  };
  const signingUp = mode === 'up';
  const tooShort = signingUp && password.length > 0 && password.length < MIN_PASSWORD;
  const cheapest = session.pricing?.plans.length ? session.pricing.plans.reduce((a, b) => (b.price < a.price ? b : a)) : null;
  const switchTo = (next: 'in' | 'up'): void => {
    submit.reset();
    navigate(next === 'up' ? '/signup' : '/signin', { replace: true, state: email ? { email } : null });
  };
  return (
    <div className="auth">
      <header className="auth-top">
        <Link to="/" className="brand" aria-label="Perfect Suit, home">
          <BrandMark />
          <span className="brand-name">Perfect Suit</span>
        </Link>
        <Link to="/" className="btn btn-quiet btn-sm">
          <ArrowLeft className="icon-sm" aria-hidden="true" /> Home
        </Link>
      </header>
      <main className="auth-main" id="main">
        <form className="auth-card stack" onSubmit={onSubmit} noValidate>
          <header>
            <h1>{signingUp ? 'Create your account' : 'Welcome back'}</h1>
            <p className="muted" style={{ marginTop: 'var(--s-2)' }}>
              {signingUp ? 'Your resume, job reports and suits are kept in your account only.' : 'Sign in to pick up where you left off.'}
            </p>
          </header>
          {message && (
            <Notice tone={message.tone} title={message.title}>
              {message.body}
            </Notice>
          )}
          {providers.length > 0 && (
            <>
              <ProviderButtons providers={providers} verb="Continue" invite={needsInvite ? invite.trim() : undefined} disabled={needsInvite && !invite.trim()} />
              {needsInvite && !invite.trim() && <p className="xs faint" style={{ textAlign: 'center', marginTop: 'calc(var(--s-2) * -1)' }}>Enter your invite code below first.</p>}
              <div className="auth-divider" role="separator">
                <span>or {signingUp ? 'sign up' : 'sign in'} with email</span>
              </div>
            </>
          )}
          <div className="field">
            <label htmlFor="email">Email</label>
            <input id="email" className="input" type="email" autoComplete={signingUp ? 'email' : 'username'} required value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="password">Password</label>
            <input
              id="password"
              className="input"
              type="password"
              autoComplete={signingUp ? 'new-password' : 'current-password'}
              required
              minLength={signingUp ? MIN_PASSWORD : undefined}
              aria-invalid={tooShort}
              aria-describedby={signingUp ? 'password-hint' : undefined}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
            {signingUp && (
              <p id="password-hint" className="hint">
                At least {MIN_PASSWORD} characters. A short sentence you’ll remember works well.
              </p>
            )}
          </div>
          {signingUp && session.signup === 'invite' && (
            <div className="field">
              <label htmlFor="invite">Invite code</label>
              <input id="invite" className="input" autoComplete="off" spellCheck={false} required value={invite} onChange={(e) => setInvite(e.target.value)} />
            </div>
          )}
          {submit.error && <ErrorNotice error={submit.error} />}
          <button className="btn btn-primary btn-lg" type="submit" disabled={submit.isPending || !email || !password || tooShort}>
            {submit.isPending && <Loader2 className="icon spin" />} {signingUp ? 'Create account' : 'Sign in'}
          </button>
          {canSignUp && (
            <p className="auth-switch">
              {signingUp ? 'Already have an account?' : 'New to Perfect Suit?'}{' '}
              <button type="button" onClick={() => switchTo(signingUp ? 'in' : 'up')}>
                {signingUp ? 'Sign in' : 'Create an account'}
              </button>
            </p>
          )}
          {!signingUp && <p className="xs faint" style={{ textAlign: 'center' }}>Forgotten your password? Ask the people who run this service to reset it.</p>}
          {signingUp && cheapest && (
            <p className="xs faint" style={{ textAlign: 'center' }}>
              After this you choose a pass, from {formatPrice(cheapest.price, cheapest.currency)} for {cheapest.name}. One payment, nothing renews.{' '}
              <Link to="/#passes">See passes</Link>
            </p>
          )}
        </form>
      </main>
      <footer className="auth-foot">© {new Date().getFullYear()} Perfect Suit</footer>
    </div>
  );
}
