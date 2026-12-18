/** Sign in with Google, GitHub or LinkedIn: brand marks as each provider asks them to be shown. */

export function ProviderMark({ id }: { id: string }) {
  if (id === 'google') {
    return (
      <svg className="provider-mark" viewBox="0 0 48 48" aria-hidden="true">
        <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
        <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
        <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
        <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
      </svg>
    );
  }
  if (id === 'github') {
    return (
      <svg className="provider-mark provider-mark-github" viewBox="0 0 16 16" aria-hidden="true">
        <path
          fill="currentColor"
          d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"
        />
      </svg>
    );
  }
  if (id === 'linkedin') {
    return (
      <svg className="provider-mark" viewBox="0 0 24 24" aria-hidden="true">
        <rect width="24" height="24" rx="4" fill="#0A66C2" />
        <circle cx="6.6" cy="6.7" r="1.75" fill="#fff" />
        <rect x="5.1" y="9.4" width="3" height="9.4" fill="#fff" />
        <path fill="#fff" d="M10.2 9.4h2.88v1.3c.42-.78 1.44-1.52 2.96-1.52 3.04 0 3.6 2 3.6 4.6v5.02h-3v-4.45c0-1.06-.02-2.43-1.48-2.43-1.48 0-1.71 1.16-1.71 2.35v4.53h-3.25z" />
      </svg>
    );
  }
  return null;
}

/** One full-width button per provider set up on the server. Each is a plain link: the sign-in leaves the app and comes back. */
export function ProviderButtons({
  providers,
  verb,
  invite,
  disabled,
}: {
  providers: Array<{ id: string; name: string }>;
  verb: 'Continue' | 'Sign up';
  invite?: string;
  disabled?: boolean;
}) {
  return (
    <div className="provider-buttons">
      {providers.map((p) => {
        const href = `/auth/${p.id}/start${invite ? `?invite=${encodeURIComponent(invite)}` : ''}`;
        const label = `${verb} with ${p.name}`;
        return disabled ? (
          <button key={p.id} type="button" className="btn btn-lg provider-btn" disabled>
            <ProviderMark id={p.id} /> {label}
          </button>
        ) : (
          <a key={p.id} className="btn btn-lg provider-btn" href={href}>
            <ProviderMark id={p.id} /> {label}
          </a>
        );
      })}
    </div>
  );
}

/** What the sign-in page or Settings says when a provider sign-in comes back without finishing. */
export function providerMessage(code: string, name: string, where: 'signin' | 'settings'): { tone: 'ok' | 'error' | 'warn'; title: string; body?: string } | null {
  switch (code) {
    case 'linked':
      return { tone: 'ok', title: `${name} is connected.`, body: `You can now sign in with ${name}.` };
    case 'cancelled':
      return { tone: 'warn', title: `You didn’t finish signing in with ${name}.`, body: 'Nothing changed. Try again whenever you’re ready.' };
    case 'expired':
      return { tone: 'warn', title: 'That sign-in timed out.', body: 'It took longer than ten minutes, or began in another browser. Please try again.' };
    case 'provider':
      return { tone: 'error', title: `${name} couldn’t sign you in just now.`, body: where === 'signin' ? 'Try again in a moment, or use your email and password.' : 'Try again in a moment.' };
    case 'no-email':
      return { tone: 'error', title: `${name} didn’t share a verified email address.`, body: `Confirm your email with ${name} first, or choose another way to sign in.` };
    case 'use-password':
      return {
        tone: 'warn',
        title: 'You already have an account with this email.',
        body: `Sign in with your password, then connect ${name} in Settings. After that you can use either.`,
      };
    case 'invite':
      return { tone: 'warn', title: 'New accounts need an invite code.', body: `Create your account with the invite code you were sent, then continue with ${name}.` };
    case 'closed':
      return { tone: 'warn', title: 'New accounts aren’t being created right now.', body: 'If you already have an account, sign in with the way you used before.' };
    case 'disabled':
      return { tone: 'error', title: 'That account is turned off.', body: 'Ask the people who run this service.' };
    case 'taken':
      return { tone: 'error', title: `That ${name} account is connected to a different Perfect Suit account.`, body: 'Sign in to that account instead, or use another way.' };
    case 'reauth':
      return { tone: 'warn', title: 'For your safety, sign in again first.', body: `Sign out, sign back in, and connect ${name} within ten minutes.` };
    default:
      return null;
  }
}
