import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { BrandMark } from '../components/marks.tsx';
import { ErrorNotice } from '../components/ui.tsx';
import { api, type SessionInfo } from '../lib/api.ts';
import { qk } from '../lib/hooks.ts';

const MIN_PASSWORD = 12;

/** Hosted only: sign in, or create an account when sign-up is open or by invite. */
export function SignIn({ session }: { session: SessionInfo }) {
  const qc = useQueryClient();
  const canSignUp = session.signup === 'open' || session.signup === 'invite';
  // An invite link (?invite=CODE) opens on the sign-up form with the code filled in.
  const [mode, setMode] = useState<'in' | 'up'>(() => (canSignUp && new URLSearchParams(window.location.search).has('invite') ? 'up' : 'in'));
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [invite, setInvite] = useState(() => new URLSearchParams(window.location.search).get('invite') ?? '');
  const submit = useMutation({
    mutationFn: () =>
      mode === 'in'
        ? api('POST', '/api/auth/login', { email, password })
        : api('POST', '/api/auth/signup', { email, password, ...(session.signup === 'invite' ? { invite } : {}) }),
    onSuccess: () => {
      setPassword('');
      // Everything cached so far was asked without a session.
      void qc.resetQueries();
      void qc.invalidateQueries({ queryKey: qk.session });
      window.history.replaceState(null, '', '/');
    },
  });
  const onSubmit = (e: FormEvent): void => {
    e.preventDefault();
    if (!submit.isPending) submit.mutate();
  };
  const signingUp = mode === 'up';
  const tooShort = signingUp && password.length > 0 && password.length < MIN_PASSWORD;
  return (
    <div className="full-center">
      <form className="stack" style={{ width: '100%', maxWidth: 420 }} onSubmit={onSubmit} noValidate>
        <div className="row" style={{ alignItems: 'center' }}>
          <BrandMark />
          <strong style={{ fontSize: 17, letterSpacing: '-0.02em' }}>The Perfect Suit</strong>
        </div>
        <header>
          <h1 style={{ fontSize: 'clamp(30px, 4vw, 40px)' }}>{signingUp ? 'Create your account' : 'Sign in'}</h1>
          <p className="lead" style={{ marginTop: 'var(--s-3)' }}>
            {signingUp ? 'Your resume, job analyses and suits are kept in your account only.' : 'Welcome back. Your suits are where you left them.'}
          </p>
        </header>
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
            <p id="password-hint" className="xs faint">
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
        <div className="row">
          <button className="btn btn-primary btn-lg" type="submit" disabled={submit.isPending || !email || !password || tooShort}>
            {submit.isPending && <Loader2 className="icon spin" />} {signingUp ? 'Create account' : 'Sign in'}
          </button>
        </div>
        {canSignUp && (
          <p className="small muted">
            {signingUp ? 'Already have an account?' : 'New here?'}{' '}
            <button
              type="button"
              className="btn btn-quiet btn-sm"
              onClick={() => {
                setMode(signingUp ? 'in' : 'up');
                submit.reset();
              }}
            >
              {signingUp ? 'Sign in' : 'Create an account'}
            </button>
          </p>
        )}
        {!signingUp && <p className="xs faint">Forgotten your password? Ask the person who runs this service to reset it.</p>}
      </form>
    </div>
  );
}
