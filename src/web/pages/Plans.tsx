import { useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Loader2, LogOut } from 'lucide-react';
import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router';
import { formatPerDay, formatPrice } from '../../shared/plans.ts';
import { BrandMark } from '../components/marks.tsx';
import { ErrorNotice, LoadingBlock, Notice, PageHead } from '../components/ui.tsx';
import { api, ApiError, type BillingView, type ConfirmResult, type PassView, type PlanId, type PlanOffer } from '../lib/api.ts';
import { fmtDate } from '../lib/format.ts';
import { qk, useBilling, useStatus } from '../lib/hooks.ts';

const DAY = 24 * 3600_000;
/** The plan a first-time buyer is pointed to: most job searches run for weeks. */
const SUGGESTED: PlanId = '1m';
/** A whole application (measuring the job, then the suit) takes about this many AI requests. */
const REQUESTS_PER_APPLICATION = 7;

const longDate = (iso: string | null): string => fmtDate(iso, { day: 'numeric', month: 'long', year: 'numeric' });
const daysLeft = (iso: string): number => Math.max(0, Math.ceil((Date.parse(iso) - Date.now()) / DAY));

/** What the person has now: running, ended, or nothing yet. `next` is the way on, when there is one. */
function PassSummary({ view, next }: { view: BillingView; next?: ReactNode }) {
  const { pass } = view;
  if (pass.active && pass.until) {
    const left = daysLeft(pass.until);
    const queued = view.passes.filter((p) => p.status === 'queued').length;
    return (
      <Notice tone="ok" title={`Your pass runs until ${longDate(pass.until)}.`} actions={next}>
        {left === 1 ? '1 day left' : `${left} days left`}
        {queued > 0 ? `, including ${queued === 1 ? 'a pass' : `${queued} passes`} queued after this one` : ''}. A pass you buy now starts when this one ends,
        so no days are lost.
      </Notice>
    );
  }
  if (pass.until) {
    return (
      <Notice tone="warn" title={`Your pass ended on ${longDate(pass.until)}.`}>
        Your profile, job analyses and suits are still here to read, edit and download. A new pass lets you measure jobs and tailor suits again.
      </Notice>
    );
  }
  return null;
}

/** On pages where new work starts: a pass that ended, or ends within three days. Nothing otherwise. */
export function PassNotice({ style }: { style?: CSSProperties }) {
  const pass = useStatus().data?.account?.pass;
  if (!pass?.required) return null;
  const ending = pass.active && pass.until !== null && Date.parse(pass.until) - Date.now() < 3 * DAY;
  if (pass.active && !ending) return null;
  const plans = (label: string) => (
    <Link to="/plans" className="btn btn-sm">
      {label}
    </Link>
  );
  return (
    <div style={style}>
      {pass.active ? (
        <Notice title={`Your pass ends on ${longDate(pass.until)}.`} actions={plans('Add days')}>
          A pass you buy now starts when this one ends, so no days are lost.
        </Notice>
      ) : (
        <Notice tone="warn" title={pass.until ? `Your pass ended on ${longDate(pass.until)}.` : 'You don’t have a pass yet.'} actions={plans('See plans')}>
          Your profile, job analyses and suits stay here to read, edit and download. A pass lets you measure new jobs and tailor new suits.
        </Notice>
      )}
    </div>
  );
}

/** Back from checkout: confirm the payment until the payment service has decided. */
function PaymentReturn({ paymentId, contact, provider }: { paymentId: string; contact: string | null; provider: string }) {
  const qc = useQueryClient();
  const status = useStatus();
  const [state, setState] = useState<'checking' | 'granted' | 'failed' | 'slow' | 'missing'>('checking');
  const [result, setResult] = useState<Extract<ConfirmResult, { state: 'granted' }> | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // About two minutes: cards usually confirm in seconds, and the webhook adds the pass even if this page is closed.
    const check = async (attempt: number): Promise<void> => {
      try {
        const res = await api<ConfirmResult>('POST', '/api/billing/confirm', { paymentId });
        if (stopped) return;
        if (res.state === 'granted') {
          setResult(res);
          setState('granted');
          void qc.invalidateQueries({ queryKey: qk.status });
          void qc.invalidateQueries({ queryKey: qk.billing });
          return;
        }
        if (res.state === 'failed') {
          setState('failed');
          return;
        }
      } catch (err) {
        if (stopped) return;
        if (err instanceof ApiError && err.status === 404) {
          setError(err);
          setState('missing');
          return;
        }
        // The payment service may be slow to answer: keep asking.
      }
      if (attempt >= 40) {
        setState('slow');
        void qc.invalidateQueries({ queryKey: qk.billing });
        return;
      }
      timer = setTimeout(() => void check(attempt + 1), 3000);
    };
    void check(1);
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [paymentId, qc]);

  if (state === 'granted' && result) {
    const started = Boolean(status.data?.profile.hasProfile);
    return (
      <Notice
        tone="ok"
        title={`Payment received. You have a pass until ${longDate(result.pass.until)}.`}
        actions={
          <Link to={started ? '/' : '/welcome'} className="btn btn-sm">
            {started ? 'Back to work' : 'Start with your resume'} <ArrowRight className="icon-sm" aria-hidden="true" />
          </Link>
        }
      />
    );
  }
  if (state === 'failed') {
    return (
      <Notice tone="error" title="The payment didn’t go through.">
        No pass was added. You can try again below, with the same card or another one.
      </Notice>
    );
  }
  if (state === 'missing') return <ErrorNotice error={error} />;
  if (state === 'slow') {
    return (
      <Notice tone="warn" title="Your payment hasn’t been confirmed yet.">
        Some payments take a few minutes. Your pass appears here as soon as {provider} confirms it, even if you close this page.
        {contact ? ` If it hasn’t appeared within an hour, write to ${contact} with your receipt.` : ''}
      </Notice>
    );
  }
  return (
    <div className="notice" role="status">
      <Loader2 className="icon spin" aria-hidden="true" />
      <div className="notice-title">Confirming your payment with {provider}…</div>
      <div className="notice-body">This usually takes a few seconds. Your pass is added as soon as the payment is confirmed, even if you leave this page.</div>
    </div>
  );
}

function BuyButton({ offer, view, email, primary }: { offer: PlanOffer; view: BillingView; email: string | null; primary: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const verb = view.pass.active ? 'Add' : 'Buy';
  const cls = `btn ${primary ? 'btn-primary' : ''}`;
  if (!view.payments) {
    if (!view.contact) return null;
    const subject = `Perfect Suit: a ${offer.name} pass`;
    const body = `Hello,\n\nI’d like a ${offer.name} pass (${formatPrice(offer.price, offer.currency)}) for my account${email ? `, ${email}` : ''}. How can I pay?\n`;
    return (
      <a className={cls} href={`mailto:${view.contact}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`}>
        Ask for {offer.name}
      </a>
    );
  }
  return (
    <>
      <button
        className={cls}
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            const { url } = await api<{ url: string }>('POST', '/api/billing/checkout', { plan: offer.id });
            window.location.assign(url);
          } catch (err) {
            setError(err);
            setBusy(false);
          }
        }}
      >
        {busy && <Loader2 className="icon-sm spin" aria-hidden="true" />} {verb} {offer.name}
      </button>
      {error ? <ErrorNotice error={error} /> : null}
    </>
  );
}

function PlanSheets({ view, email }: { view: BillingView; email: string | null }) {
  const perDay = (o: PlanOffer): number => o.price / o.days;
  const cheapest = view.plans.reduce((best, o) => (perDay(o) < perDay(best) ? o : best), view.plans[0]!);
  return (
    <section aria-labelledby="plans-h">
      <h2 id="plans-h" className="sr-only">
        Passes
      </h2>
      <div className="grid">
        {view.plans.map((offer) => (
          <article key={offer.id} className={`c-4 panel plan ${offer.id === SUGGESTED ? 'is-suggested' : ''}`} aria-labelledby={`plan-${offer.id}`}>
            <div className="plan-head">
              <h3 id={`plan-${offer.id}`}>{offer.name}</h3>
              {offer.id === cheapest.id && <span className="tag">Lowest price per day</span>}
              {offer.id === SUGGESTED && offer.id !== cheapest.id && <span className="tag tag-chalk">A good place to start</span>}
            </div>
            <p className="fact-value tnum">{formatPrice(offer.price, offer.currency)}</p>
            <p className="small muted">
              {formatPerDay(offer)} a day, for {offer.days} days
            </p>
            <div className="plan-buy">
              <BuyButton offer={offer} view={view} email={email} primary={offer.id === SUGGESTED} />
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}

function Included({ view }: { view: BillingView }) {
  const applications = Math.max(1, Math.floor(view.dailyAiCalls / REQUESTS_PER_APPLICATION));
  return (
    <section className="section" aria-labelledby="included-h">
      <div className="section-head">
        <h2 id="included-h">Every pass includes</h2>
        <p>The same in all three: only the number of days differs.</p>
      </div>
      <ul className="bullets">
        <li>Your resume read into a profile you can check and correct, and each new version of it.</li>
        <li>Your fit measured against any job you paste or link, with the gap shown requirement by requirement.</li>
        <li>Tailored resumes and cover letters, in PDF and Word, that say only what’s true.</li>
        <li>The blind screening panel’s read of every suit.</li>
        <li>
          Up to {view.dailyAiCalls} AI requests a day, enough for about {applications} applications from measuring to finished suit. The count starts again at
          midnight UTC.
        </li>
      </ul>
      <p className="small muted" style={{ marginTop: 'var(--s-4)' }}>
        One payment for a set number of days; nothing renews on its own. A month is counted as 30 days.
        {view.payments
          ? ` ${view.payments.provider} takes the payment on its own page, with your email address for the receipt; Perfect Suit never sees your card.`
          : ''}
      </p>
    </section>
  );
}

const STATUS_TAG: Record<PassView['status'], { label: string; cls: string }> = {
  running: { label: 'Running', cls: 'tag tag-sage' },
  queued: { label: 'Queued', cls: 'tag tag-water' },
  ended: { label: 'Ended', cls: 'tag' },
  refunded: { label: 'Refunded', cls: 'tag' },
  withdrawn: { label: 'Ended early', cls: 'tag' },
};

function History({ passes }: { passes: PassView[] }) {
  if (passes.length === 0) return null;
  return (
    <section className="section" aria-labelledby="history-h">
      <div className="section-head">
        <h2 id="history-h">Your passes</h2>
        <p>Newest first.</p>
      </div>
      <table className="ledger">
        <thead>
          <tr>
            <th scope="col">Pass</th>
            <th scope="col">Runs</th>
            <th scope="col" className="hide-sm">
              How
            </th>
            <th scope="col">Status</th>
          </tr>
        </thead>
        <tbody>
          {passes.map((p) => (
            <tr key={p.id}>
              <td className="req-text">{p.name}</td>
              <td className="tnum">{p.startsAt && p.endsAt ? `${fmtDate(p.startsAt)} to ${fmtDate(p.endsAt)}` : `Added ${fmtDate(p.addedAt)}`}</td>
              <td className="hide-sm">
                {p.source === 'payment' ? (p.paid ? `Paid ${formatPrice(p.paid.amount, p.paid.currency)}` : 'Paid') : 'Added for you'}
              </td>
              <td>
                <span className={STATUS_TAG[p.status].cls}>{STATUS_TAG[p.status].label}</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function SignOutButton() {
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className="btn btn-quiet btn-sm"
      disabled={busy}
      onClick={() => {
        setBusy(true);
        void api('POST', '/api/auth/logout').finally(() => window.location.assign('/'));
      }}
    >
      <LogOut className="icon-sm" aria-hidden="true" /> Sign out
    </button>
  );
}

/**
 * Hosted: the passes on sale, the person's own, and buying one. `standalone`
 * is the whole screen, shown before a first pass and before onboarding,
 * when there is nothing else to go to yet.
 */
export function Plans({ standalone = false }: { standalone?: boolean }) {
  const billing = useBilling();
  const status = useStatus();
  const location = useLocation();
  const paymentId = location.pathname === '/plans/return' ? new URLSearchParams(location.search).get('payment_id') : null;
  const email = status.data?.account?.email ?? null;
  const view = billing.data;
  const first = view ? !view.pass.active && view.pass.until === null && view.passes.length === 0 : false;

  const body = !view ? (
    billing.error ? (
      <ErrorNotice error={billing.error} />
    ) : (
      <LoadingBlock />
    )
  ) : (
    <div className="stack-lg">
      {paymentId && view.payments && <PaymentReturn paymentId={paymentId} contact={view.contact} provider={view.payments.provider} />}
      <PassSummary
        view={view}
        next={
          // Shown alone before onboarding: with a pass, the way on is the resume (or, after a change of AI service, its notice).
          standalone && !paymentId ? (
            <Link to="/welcome" className="btn btn-sm">
              {status.data?.profile.hasProfile ? 'Continue' : 'Start with your resume'} <ArrowRight className="icon-sm" aria-hidden="true" />
            </Link>
          ) : undefined
        }
      />
      {view.payments?.test && (
        <Notice tone="warn" title="Payments are in test mode.">
          Use {view.payments.provider}’ test cards: no real money moves.
        </Notice>
      )}
      {!view.payments && (
        <Notice title="Online payment isn’t open yet.">
          {view.contact ? (
            <>
              To buy a pass, write to <a href={`mailto:${view.contact}`}>{view.contact}</a> and say which one you’d like. It’s added to your account as soon as
              you’ve paid.
            </>
          ) : (
            'Ask the people who run this service how to buy a pass.'
          )}
        </Notice>
      )}
      <PlanSheets view={view} email={email} />
      <Included view={view} />
      <History passes={view.passes} />
    </div>
  );

  const title = first ? 'Choose how long you need.' : 'Plans';
  const lead = 'Pay once for 14 days, a month or three months. Every pass does everything Perfect Suit does, and none of them renews on its own.';

  if (!standalone) {
    return (
      <div className="page">
        <PageHead title={title} lead={lead} />
        {body}
      </div>
    );
  }
  return (
    <div className="auth">
      <header className="auth-top">
        <span className="brand">
          <BrandMark />
          <span className="brand-name">Perfect Suit</span>
        </span>
        <div className="row" style={{ gap: 'var(--s-2)' }}>
          {email && <span className="small muted hide-sm">{email}</span>}
          <Link to="/settings" className="btn btn-quiet btn-sm">
            Account
          </Link>
          <SignOutButton />
        </div>
      </header>
      <main className="page standalone" id="main" style={{ maxWidth: 1080, width: '100%' }}>
        <header className="standalone-head">
          <h1>{title}</h1>
          <p className="lead">{lead}</p>
        </header>
        {body}
      </main>
    </div>
  );
}
