import { ArrowRight, Check, Plus } from 'lucide-react';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { bandFor } from '../../shared/band.ts';
import { formatPerDay, formatPrice, type PlanOffer } from '../../shared/plans.ts';
import { BrandMark, EvidenceMark, GapRing, MeasureStrip } from '../components/marks.tsx';
import type { SessionInfo } from '../lib/api.ts';

/** The pass a first-time buyer is pointed to: most job searches run for weeks. */
const SUGGESTED = '1m';
/** A whole application (measuring the job, then the suit) takes about this many AI requests. */
const REQUESTS_PER_APPLICATION = 7;

/* The sample is the fictional Jordan Reyes resume against the fictional Northstar posting (test/fixtures). */
const SAMPLE = {
  role: 'Senior Backend Engineer',
  company: 'Northstar Logistics · Remote',
  score: 18,
  range: { min: 14, max: 26 },
  threshold: 30,
  requirements: [
    { text: 'Go services in production', status: 'demonstrated', state: 'Shown', tone: 'is-ok' },
    { text: 'Kafka event streaming', status: 'demonstrated', state: 'Shown', tone: 'is-ok' },
    { text: 'PostgreSQL', status: 'demonstrated', state: 'Shown', tone: 'is-ok' },
    { text: 'Kubernetes in production', status: 'partial', state: 'Partly shown', tone: 'is-part' },
    { text: 'Terraform', status: 'unknown', state: 'Not in your resume', tone: 'is-open' },
  ],
} as const;

function useStuck(): boolean {
  const [stuck, setStuck] = useState(false);
  useEffect(() => {
    const on = (): void => setStuck(window.scrollY > 8);
    on();
    window.addEventListener('scroll', on, { passive: true });
    return () => window.removeEventListener('scroll', on);
  }, []);
  return stuck;
}

function SignUpForm({ session, id }: { session: SessionInfo; id: string }) {
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  if (session.signup === 'closed') {
    return (
      <div className="lp-signup">
        <Link className="btn btn-primary btn-lg" to="/signin">
          Sign in <ArrowRight className="icon" aria-hidden="true" />
        </Link>
      </div>
    );
  }
  const onSubmit = (e: FormEvent): void => {
    e.preventDefault();
    navigate('/signup', { state: { email: email.trim() } });
  };
  return (
    <form className="lp-signup" onSubmit={onSubmit}>
      <label htmlFor={id} className="sr-only">
        Email
      </label>
      <input id={id} className="input" type="email" autoComplete="email" placeholder="you@example.com" value={email} onChange={(e) => setEmail(e.target.value)} />
      <button className="btn btn-primary" type="submit">
        Get started <ArrowRight className="icon" aria-hidden="true" />
      </button>
    </form>
  );
}

/** The hero's product card: a fit report in miniature, drawn with the app's own pieces. */
function SampleFit() {
  return (
    <div className="lp-stage">
      <div className="lp-card fit-card" aria-label="Sample fit report">
        <div className="fit-card-head">
          <div>
            <div className="fit-card-role">{SAMPLE.role}</div>
            <div className="fit-card-co">{SAMPLE.company}</div>
          </div>
          <span className="lp-sample">Sample</span>
        </div>
        <div className="fit-card-body">
          <GapRing className="fit-ring" score={SAMPLE.score} threshold={SAMPLE.threshold} band={bandFor(SAMPLE.score, SAMPLE.threshold)} size={176} animate />
          <div>
            <div className="fit-verdict">Within your {SAMPLE.threshold}% limit</div>
            <p className="fit-verdict-note">Answer one question, then tailor the resume and cover letter.</p>
            <div className="fit-chips">
              <span className="tag tag-sage">3 shown</span>
              <span className="tag tag-buff">1 partly shown</span>
              <span className="tag">1 to ask about</span>
            </div>
          </div>
        </div>
        <ul className="fit-reqs">
          {SAMPLE.requirements.map((r) => (
            <li key={r.text}>
              <EvidenceMark status={r.status} share={10} title={r.state} />
              <span className="req">{r.text}</span>
              <span className={`state ${r.tone}`}>{r.state}</span>
            </li>
          ))}
        </ul>
      </div>
      <div className="lp-card lp-float" aria-label="Sample question">
        <div className="lp-float-title">Have you used Terraform?</div>
        <p>Your resume doesn’t say, so we ask instead of guessing.</p>
        <div className="seg" aria-hidden="true">
          <button type="button" tabIndex={-1} aria-pressed="true" className="seg-yes">
            Yes
          </button>
          <button type="button" tabIndex={-1}>
            A little
          </button>
          <button type="button" tabIndex={-1}>
            No
          </button>
        </div>
      </div>
    </div>
  );
}

function GapVisual() {
  return (
    <div className="lp-stage">
      <div className="lp-card" style={{ padding: 'var(--s-5)' }} aria-label="Sample gap breakdown">
        <div className="lp-card-head">
          <div>
            <div className="fit-card-role">Where the 18% comes from</div>
            <div className="fit-card-co">Weighted by how much each requirement matters</div>
          </div>
          <span className="lp-sample">Sample</span>
        </div>
        <MeasureStrip score={SAMPLE.score} range={SAMPLE.range} threshold={SAMPLE.threshold} band={bandFor(SAMPLE.score, SAMPLE.threshold)} />
        <div className="facts" style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', marginTop: 'var(--s-2)' }}>
          <div className="fact">
            <div className="fact-value">3</div>
            <div className="fact-label">shown in your work</div>
          </div>
          <div className="fact">
            <div className="fact-value">1</div>
            <div className="fact-label">partly shown</div>
          </div>
          <div className="fact">
            <div className="fact-value">1</div>
            <div className="fact-label">open question</div>
          </div>
        </div>
      </div>
    </div>
  );
}

function QuestionsVisual() {
  const rows = [
    { q: 'Have you run services on Kubernetes in production?', note: 'Your skills list names it, but no role shows it in use.', pick: 1 },
    { q: 'Have you used Terraform?', note: 'You list CloudFormation. Terraform isn’t mentioned anywhere.', pick: 0 },
  ];
  return (
    <div className="lp-stage">
      <div className="lp-card q-card" aria-label="Sample questions">
        <span className="lp-sample">Sample</span>
        {rows.map((r) => (
          <div key={r.q} className="q-row">
            <h4 style={{ paddingRight: 72 }}>{r.q}</h4>
            <p>{r.note}</p>
            <div className="seg" aria-hidden="true" style={{ marginTop: 'var(--s-3)' }}>
              {['Yes', 'In a limited way', 'No'].map((label, i) => (
                <button key={label} type="button" tabIndex={-1} aria-pressed={i === r.pick} className={i === r.pick && i === 0 ? 'seg-yes' : undefined}>
                  {label}
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function DocumentVisual() {
  return (
    <div className="lp-stage">
      <div className="lp-card doc-card" aria-label="Sample tailored resume">
        <span className="lp-sample">Sample</span>
        <div className="doc-name">Jordan A. Reyes</div>
        <div className="doc-line">Senior Backend Engineer · Portland, OR</div>
        <div className="doc-h">Experience</div>
        <div className="doc-role">Senior Software Engineer, Cascade Freight Technologies</div>
        <ul>
          <li>Led 4 engineers moving the order monolith to 9 Go microservices over Kafka, cutting p95 latency 38%.</li>
          <li>Designed an exactly-once shipment-event pipeline handling about 2.3M events a day with Kafka transactions and a PostgreSQL outbox.</li>
          <li>Owned the services in production, from design reviews to on-call.</li>
        </ul>
      </div>
      <div className="lp-card screen-card" aria-label="Sample screening read">
        <div className="screen-grade">
          <b>A</b>
          <div>
            <div className="lp-float-title">Screening read</div>
            <div className="xs faint">Read blind, must-haves first</div>
          </div>
        </div>
        <ul>
          <li>
            <Check className="icon-sm" style={{ color: 'var(--ok)' }} aria-hidden="true" /> Every must-have shown in described work
          </li>
          <li>
            <Check className="icon-sm" style={{ color: 'var(--ok)' }} aria-hidden="true" /> Each claim traced to a line on the page
          </li>
          <li>
            <Check className="icon-sm" style={{ color: 'var(--ok)' }} aria-hidden="true" /> Every role dated
          </li>
        </ul>
      </div>
    </div>
  );
}

function OutOfStockVisual() {
  const steps = [
    { n: 1, text: 'Show Kubernetes in a project you ran', at: 35 },
    { n: 2, text: 'Add the Terraform work you have done, or build a small real project with it', at: 28 },
  ];
  return (
    <div className="lp-stage">
      <div className="lp-card oos-card" aria-label="Sample out-of-stock verdict">
        <span className="lp-sample">Sample</span>
        <div className="row" style={{ flexWrap: 'nowrap', gap: 'var(--s-4)', alignItems: 'center' }}>
          <GapRing score={41} threshold={30} band={bandFor(41, 30)} size={92} />
          <div style={{ paddingRight: 56 }}>
            <div className="xs faint">Staff Platform Engineer</div>
            <h4>This suit is currently out of stock.</h4>
          </div>
        </div>
        <p className="small muted" style={{ marginTop: 'var(--s-4)' }}>
          A 41% gap is above your 30% limit. Your growth plan:
        </p>
        <ol className="oos-steps">
          {steps.map((s) => (
            <li key={s.n}>
              <span className="waypoint waypoint-inline">{s.n}</span>
              <span>{s.text}</span>
              <span className="xs faint tnum nowrap">to {s.at}%</span>
            </li>
          ))}
        </ol>
        <p className="xs faint" style={{ marginTop: 'var(--s-4)' }}>
          After step 2 the gap would be 28%, within your limit.
        </p>
      </div>
    </div>
  );
}

function Feature({ title, children, visual, flipped = false, ticks }: { title: string; children: ReactNode; visual: ReactNode; flipped?: boolean; ticks?: string[] }) {
  return (
    <div className={`lp-feature ${flipped ? 'is-flipped' : ''}`}>
      <div className="lp-feature-copy">
        <h3>{title}</h3>
        <p>{children}</p>
        {ticks && (
          <ul className="lp-ticks">
            {ticks.map((t) => (
              <li key={t}>
                <Check className="icon-sm" aria-hidden="true" />
                <span>{t}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      {visual}
    </div>
  );
}

function Prices({ plans, dailyAiCalls, canSignUp }: { plans: PlanOffer[]; dailyAiCalls: number; canSignUp: boolean }) {
  const cheapest = plans.reduce<PlanOffer | null>((best, p) => (!best || p.price / p.days < best.price / best.days ? p : best), null);
  const apps = Math.floor(dailyAiCalls / REQUESTS_PER_APPLICATION);
  return (
    <>
      <div className="lp-prices">
        {plans.map((p) => (
          <article key={p.id} className={`price-card ${p.id === SUGGESTED ? 'is-suggested' : ''}`} aria-labelledby={`price-${p.id}`}>
            <div className="price-head">
              <h3 id={`price-${p.id}`}>{p.name}</h3>
              {cheapest && cheapest.id === p.id && plans.length > 1 && <span className="tag">Lowest price per day</span>}
              {p.id === SUGGESTED && cheapest?.id !== p.id && <span className="tag tag-chalk">A good place to start</span>}
            </div>
            <div className="price-amount">{formatPrice(p.price, p.currency)}</div>
            <div className="price-per">
              {formatPerDay(p)} a day, for {p.days} days
            </div>
            <Link className={`btn btn-lg ${p.id === SUGGESTED ? 'btn-primary' : ''}`} to={canSignUp ? '/signup' : '/signin'}>
              {canSignUp ? 'Get started' : 'Sign in'}
            </Link>
          </article>
        ))}
      </div>
      <ul className="list-plain lp-included" aria-label="Every pass includes">
        {[
          `Up to ${dailyAiCalls} AI requests a day: enough to measure and tailor about ${apps} ${apps === 1 ? 'application' : 'applications'} a day`,
          'A tailored resume and cover letter for each job, as PDF and Word',
          'Fit reports, questions and a growth plan for roles out of reach',
          'A blind screening read of every resume before you send it',
          'Your profile, versioned as you correct and add to it',
          'Everything stays readable and downloadable after the pass ends',
        ].map((t) => (
          <li key={t}>
            <Check className="icon-sm" aria-hidden="true" />
            <span>{t}</span>
          </li>
        ))}
      </ul>
      <p className="lp-price-note">
        One payment per pass, in {plans[0]?.currency ?? 'USD'}. Nothing renews on its own. Buy another while one is running and it starts when the first one ends.
      </p>
    </>
  );
}

const FAQ: Array<{ q: string; a: string }> = [
  { q: 'Is there a free trial?', a: 'No. You can create an account and look around, but measuring jobs and tailoring suits needs a pass.' },
  {
    q: 'Does a pass renew?',
    a: 'Never. A pass is one payment for a set number of days, and a month counts as 30 days. If you buy another while one is running, it starts when the first one ends, so no days are lost.',
  },
  { q: 'What happens when my pass ends?', a: 'Your profile, job reports and suits stay in your account to read, edit and download. Only new AI work stops until you add a pass.' },
  {
    q: 'Will it make up experience I don’t have?',
    a: 'No. Every line traces back to your resume or to an answer you gave. When your resume doesn’t say, Perfect Suit asks you instead of guessing, and when a role is out of reach it tells you so.',
  },
  {
    q: 'What happens to my resume?',
    a: 'It is stored in your account on this service’s server, kept apart from everyone else’s. Its text goes to the AI service this site uses, to read it and to write your documents. You can delete single suits, all your data or your whole account in Settings at any time.',
  },
  {
    q: 'Which files do I get?',
    a: 'A tailored resume and a cover letter for each job, as PDF and Word. They are single-column with real, selectable text, so applicant tracking systems and people can both read them.',
  },
];

/** Hosted, signed out: what Perfect Suit does, shown working, priced plainly. */
export function Landing({ session }: { session: SessionInfo }) {
  const stuck = useStuck();
  const location = useLocation();
  const pricing = session.pricing ?? null;
  const from = pricing?.plans.length ? pricing.plans.reduce((a, b) => (b.price < a.price ? b : a)) : null;
  const canSignUp = session.signup !== 'closed';
  useEffect(() => {
    if (!location.hash) return;
    document.getElementById(location.hash.slice(1))?.scrollIntoView();
  }, [location.hash]);
  return (
    <div className="lp">
      <header className={`lp-nav ${stuck ? 'is-stuck' : ''}`}>
        <div className="lp-wrap">
          <Link to="/" className="brand" aria-label="Perfect Suit, home">
            <BrandMark />
            <span className="brand-name">Perfect Suit</span>
          </Link>
          <nav className="lp-links" aria-label="On this page">
            <a href="#how">How it works</a>
            {pricing && <a href="#passes">Passes</a>}
            <a href="#faq">Questions</a>
          </nav>
          <div className="lp-nav-end">
            <Link className="lp-signin" to="/signin">
              Sign in
            </Link>
            {canSignUp && (
              <Link className="btn btn-primary" to="/signup">
                Get started
              </Link>
            )}
          </div>
        </div>
      </header>

      <main id="main">
        <section className="lp-hero" aria-labelledby="hero-h">
          <div className="lp-wrap">
            <div>
              <h1 id="hero-h">
                Tailor your resume to every job. <span>Honestly.</span>
              </h1>
              <p className="lp-sub">
                Perfect Suit measures your real experience against the job first. When the fit is close enough, it writes a resume and cover letter that prove what
                you’ve done, and nothing you haven’t.
              </p>
              <SignUpForm session={session} id="hero-email" />
              <div className="lp-points">
                {from && (
                  <span>
                    <Check className="icon-sm" aria-hidden="true" /> One payment, from {formatPrice(from.price, from.currency)}
                  </span>
                )}
                <span>
                  <Check className="icon-sm" aria-hidden="true" /> Nothing renews
                </span>
                <span>
                  <Check className="icon-sm" aria-hidden="true" /> PDF and Word files
                </span>
              </div>
            </div>
            <SampleFit />
          </div>
        </section>

        <section className="lp-steps" id="how" aria-labelledby="how-h">
          <div className="lp-wrap">
            <h2 id="how-h" className="sr-only">
              How it works
            </h2>
            <ol>
              <li>
                <span className="lp-step-n">1</span>
                <div>
                  <h3>Upload your resume</h3>
                  <p>PDF or Word. Perfect Suit reads it once and builds a profile you can check and correct.</p>
                </div>
              </li>
              <li>
                <span className="lp-step-n">2</span>
                <div>
                  <h3>Bring a job</h3>
                  <p>Paste a link or the description. Every requirement is measured against your own evidence.</p>
                </div>
              </li>
              <li>
                <span className="lp-step-n">3</span>
                <div>
                  <h3>Tailor your suit</h3>
                  <p>Within your limit, get a resume and cover letter written for that job, ready to send.</p>
                </div>
              </li>
            </ol>
          </div>
        </section>

        <section className="lp-section" aria-labelledby="why-h">
          <div className="lp-wrap">
            <div className="lp-section-head">
              <h2 id="why-h">Measured first, so every application counts</h2>
              <p>Most tools will rewrite your resume for any job. Perfect Suit tells you how close you really are, then writes only what’s true.</p>
            </div>
            <Feature
              title="See your gap before you apply"
              visual={<GapVisual />}
              ticks={['Weighted by what the employer stresses', 'Unknowns count as uncertain, not missing', 'Must-haves checked on their own']}
            >
              Every requirement is weighed by how much it matters and checked against your experience. You get one number, the reasons behind it, and your own limit,
              so you know which jobs are worth your evening.
            </Feature>
            <Feature title="Questions, not guesses" visual={<QuestionsVisual />} flipped>
              When your resume doesn’t say, Perfect Suit asks. Your answers go into your profile, so the next job is quicker, and nothing goes on the page that you
              haven’t confirmed.
            </Feature>
            <Feature
              title="A resume you’d happily sign"
              visual={<DocumentVisual />}
              ticks={['Single column, real selectable text', 'Every number checked against your own records', 'Cover letter written for the same job']}
            >
              Before you see it, a blind panel reads the finished PDF the way big employers’ screeners do, must-haves first, and only credits what is true and on the
              page.
            </Feature>
            <Feature title="When a role is out of reach, we say so" visual={<OutOfStockVisual />} flipped>
              If the gap is above your limit, Perfect Suit won’t dress it up. You see where the gap comes from and a growth plan: the steps that would bring the role
              within reach.
            </Feature>
          </div>
        </section>

        {pricing && pricing.plans.length > 0 && (
          <section className="lp-section lp-pricing" id="passes" aria-labelledby="passes-h">
            <div className="lp-wrap">
              <div className="lp-section-head">
                <h2 id="passes-h">Simple passes. No subscription.</h2>
                <p>Pay once for the time you need. There’s no free trial, and nothing renews on its own.</p>
              </div>
              <Prices plans={pricing.plans} dailyAiCalls={pricing.dailyAiCalls} canSignUp={canSignUp} />
            </div>
          </section>
        )}

        <section className="lp-section" id="faq" aria-labelledby="faq-h">
          <div className="lp-wrap">
            <div className="lp-section-head">
              <h2 id="faq-h">Questions</h2>
            </div>
            <div className="lp-faq">
              {FAQ.map((f) => (
                <details key={f.q}>
                  <summary>
                    {f.q}
                    <Plus className="icon" aria-hidden="true" />
                  </summary>
                  <p>{f.a}</p>
                </details>
              ))}
            </div>
          </div>
        </section>

        <section className="lp-cta" aria-labelledby="cta-h">
          <div className="lp-wrap">
            <div className="lp-cta-band">
              <div>
                <h2 id="cta-h">Bring your next job.</h2>
                <p>Create an account, choose a pass, and measure your first role tonight.</p>
              </div>
              {canSignUp ? (
                <Link className="btn" to="/signup">
                  Get started <ArrowRight className="icon" aria-hidden="true" />
                </Link>
              ) : (
                <Link className="btn" to="/signin">
                  Sign in <ArrowRight className="icon" aria-hidden="true" />
                </Link>
              )}
            </div>
          </div>
        </section>
      </main>

      <footer className="lp-foot">
        <div className="lp-wrap">
          <Link to="/" className="brand">
            <BrandMark />
            <span className="brand-name">Perfect Suit</span>
          </Link>
          <span>© {new Date().getFullYear()} Perfect Suit</span>
          <nav aria-label="Footer">
            {pricing && <a href="#passes">Passes</a>}
            <a href="#faq">Questions</a>
            {pricing?.contact && <a href={`mailto:${pricing.contact}`}>Contact</a>}
            <Link to="/signin">Sign in</Link>
          </nav>
        </div>
      </footer>
    </div>
  );
}
