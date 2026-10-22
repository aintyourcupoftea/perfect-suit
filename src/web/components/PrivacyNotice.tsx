/** What leaves the machine, where it goes, and what it costs — shown before the first AI step. */
export function PrivacyNotice() {
  return (
    <div className="stack">
      <p className="lead" style={{ color: 'var(--ink)' }}>
        Perfect Suit runs on your computer, but the AI parts don’t. Here is exactly what happens.
      </p>
      <dl className="kv" style={{ gridTemplateColumns: 'minmax(140px, max-content) 1fr', rowGap: 14, fontSize: 'var(--t-md)' }}>
        <dt>What is sent</dt>
        <dd>
          The text of your resume (not the file), your profile, the job descriptions you bring, your answers to clarifying questions, and drafts of
          your documents while they are checked. Contact details are left out of everything except the first resume reading.
        </dd>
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
