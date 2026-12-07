import type { ProviderStatus } from '../lib/api.ts';
import { serviceName } from '../lib/ai-names.ts';
import { useStatus } from '../lib/hooks.ts';

const WHAT_IS_SENT =
  'The text of your resume (not the file), your profile, the job descriptions you bring, your answers to clarifying questions, and drafts of your documents while they are checked. Contact details are left out of everything except the first resume reading.';

/**
 * What leaves the machine, where it goes, and what it costs — shown before the
 * first AI step, and again whenever the AI service changes. Worded for the
 * service this copy actually uses.
 */
export function PrivacyNotice() {
  const { data } = useStatus();
  if (data?.mode === 'hosted') return <HostedNotice ai={data.ai} />;
  if (data?.ai.provider === 'openai-compatible') return <OtherServiceNotice ai={data.ai} />;
  if (data?.ai.provider === 'anthropic-api') return <ApiKeyNotice />;
  return <ClaudeCodeNotice />;
}

function HostedNotice({ ai }: { ai: ProviderStatus }) {
  const svc = serviceName(ai);
  const claude = svc === 'Claude';
  return (
    <div className="stack">
      <p className="lead" style={{ color: 'var(--ink)' }}>
        Perfect Suit is an online service. Here is exactly what happens with what you bring.
      </p>
      <dl className="kv" style={{ gridTemplateColumns: 'minmax(140px, max-content) 1fr', rowGap: 14, fontSize: 'var(--t-md)' }}>
        <dt>What is stored</dt>
        <dd>
          Your resume file and its text, your profile, the jobs you measure and the suits made for them, in your account on this service’s server. Each
          account’s data is kept apart from every other’s.
        </dd>
        <dt>What is sent to AI</dt>
        <dd>{WHAT_IS_SENT}</dd>
        <dt>Where it goes</dt>
        {claude ? (
          <dd>
            To Anthropic’s Claude, through the Claude API on this service’s own account, under Anthropic’s commercial terms: by default your text isn’t used to
            train models and is deleted after a limited retention period. Nothing goes to any other AI service, analytics or tracker.
          </dd>
        ) : (
          <dd>
            To {svc}, the AI service this site uses, on this site’s own account. How long {svc} keeps it, and whether it may learn from it, is set by its terms
            with this site. Nothing goes to any other AI service, analytics or tracker.
          </dd>
        )}
        <dt>What it costs you</dt>
        <dd>Nothing per request. Each account has a daily allowance of AI requests: reading a resume takes two, measuring a job two, and tailoring a suit a few more.</dd>
        <dt>Job links</dt>
        <dd>When you paste a link, this service’s server fetches the page from the employer’s or job board’s site.</dd>
        <dt>Deleting</dt>
        <dd>Delete single suits, all your data, or your whole account in Settings at any time. Deleting removes it from the server for good.</dd>
      </dl>
    </div>
  );
}

function ApiKeyNotice() {
  return (
    <div className="stack">
      <p className="lead" style={{ color: 'var(--ink)' }}>
        Perfect Suit runs on your computer, but the AI parts don’t. Here is exactly what happens.
      </p>
      <dl className="kv" style={{ gridTemplateColumns: 'minmax(140px, max-content) 1fr', rowGap: 14, fontSize: 'var(--t-md)' }}>
        <dt>What is sent</dt>
        <dd>{WHAT_IS_SENT}</dd>
        <dt>Where it goes</dt>
        <dd>
          To Anthropic’s Claude, through the Claude API with the API key you added in Settings (or an Anthropic-compatible address you chose there). Nothing
          goes anywhere else: no analytics, no tracking, no other services.
        </dd>
        <dt>How long it’s kept</dt>
        <dd>
          Under the commercial terms of the API account that owns the key: by default not used to train models and deleted after a limited retention period.
          Check your organization’s settings at platform.claude.com.
        </dd>
        <dt>What it costs</dt>
        <dd>
          Every request is billed per token to that API account. Reading a resume takes two requests; each job takes two more and each tailored suit two more.
          Opus costs more than Sonnet, and Haiku least.
        </dd>
        <dt>Job links</dt>
        <dd>When you paste a link, your computer fetches the page directly from the employer’s or job board’s site.</dd>
        <dt>Everything else</dt>
        <dd>Profiles, analyses, documents and history are stored only on this computer, and you can delete them at any time in Settings.</dd>
      </dl>
    </div>
  );
}

function OtherServiceNotice({ ai }: { ai: ProviderStatus }) {
  const svc = serviceName(ai);
  const nearby = !ai.paidUsage;
  return (
    <div className="stack">
      <p className="lead" style={{ color: 'var(--ink)' }}>
        {nearby ? `Perfect Suit runs on your computer, and so does its AI: a model server (${svc}) on this computer or your own network.` : `Perfect Suit runs on your computer. The AI parts go to ${svc}.`} Here is exactly what happens.
      </p>
      <dl className="kv" style={{ gridTemplateColumns: 'minmax(140px, max-content) 1fr', rowGap: 14, fontSize: 'var(--t-md)' }}>
        <dt>What is sent</dt>
        <dd>{WHAT_IS_SENT}</dd>
        <dt>Where it goes</dt>
        <dd>
          {nearby
            ? `To the model server at the address you chose in Settings (${svc}). Nothing goes to an outside AI service, analytics or tracker.`
            : `To ${svc}, at the address you chose in Settings, with your key. Nothing goes anywhere else: no analytics, no tracking, no other services. A router such as OpenRouter passes it on to the company that makes the model you chose.`}
        </dd>
        <dt>How long it’s kept</dt>
        <dd>
          {nearby
            ? 'As long as that model server keeps it; most keep nothing once they have answered.'
            : `Under ${svc}’s terms for the account that owns the key, including whether it may be used to train models. Check them before you send your resume.`}
        </dd>
        <dt>What it costs</dt>
        <dd>
          {nearby
            ? 'Nothing per request.'
            : `Whatever ${svc} charges that account. Reading a resume takes two requests; each job takes two more and each tailored suit two more.`}
        </dd>
        <dt>Job links</dt>
        <dd>When you paste a link, your computer fetches the page directly from the employer’s or job board’s site.</dd>
        <dt>Everything else</dt>
        <dd>Profiles, analyses, documents and history are stored only on this computer, and you can delete them at any time in Settings.</dd>
      </dl>
    </div>
  );
}

function ClaudeCodeNotice() {
  return (
    <div className="stack">
      <p className="lead" style={{ color: 'var(--ink)' }}>
        Perfect Suit runs on your computer, but the AI parts don’t. Here is exactly what happens.
      </p>
      <dl className="kv" style={{ gridTemplateColumns: 'minmax(140px, max-content) 1fr', rowGap: 14, fontSize: 'var(--t-md)' }}>
        <dt>What is sent</dt>
        <dd>{WHAT_IS_SENT}</dd>
        <dt>Where it goes</dt>
        <dd>
          To Anthropic’s Claude, through the Claude Code installed on this computer and signed in with your own Claude account. Nothing goes anywhere else —
          no analytics, no tracking, no other services.
        </dd>
        <dt>How long it’s kept</dt>
        <dd>
          Under your Claude account’s privacy settings: 30 days if “Help improve Claude” is off, up to 5 years if it is on. You can check at{' '}
          <a href="https://claude.ai/settings/data-privacy-controls" target="_blank" rel="noreferrer">
            claude.ai/settings/data-privacy-controls
          </a>
          . Perfect Suit runs Claude Code with session saving turned off.
        </dd>
        <dt>What it costs</dt>
        <dd>
          It uses your plan’s allowance, shared with claude.ai: a 5-hour session limit and a weekly limit. Reading a resume takes two requests; each
          job takes two more and each tailored suit two more. If you have turned on paid usage credits in your Claude account, use beyond your limits may
          be billed by Anthropic. Perfect Suit never switches to a paid API key on its own.
        </dd>
        <dt>Job links</dt>
        <dd>When you paste a link, your computer fetches the page directly from the employer’s or job board’s site.</dd>
        <dt>Everything else</dt>
        <dd>Profiles, analyses, documents and history are stored only on this computer, and you can delete them at any time in Settings.</dd>
      </dl>
    </div>
  );
}
