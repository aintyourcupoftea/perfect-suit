import { Archive, ChevronsUpDown, LayoutGrid, LogOut, Menu, Monitor, Moon, Scissors, Settings2, Sun, Ticket, UserRound, UsersRound, X } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { NavLink, useLocation } from 'react-router';
import { api } from '../lib/api.ts';
import { serviceName } from '../lib/ai-names.ts';
import { fmtDate } from '../lib/format.ts';
import { useStatus } from '../lib/hooks.ts';
import { useTheme, type ThemeChoice } from '../lib/theme.ts';
import { ActivityNotices, ActivityTray, useActivityFeed } from './Activity.tsx';
import { BrandMark } from './marks.tsx';

const NAV = [
  { to: '/', label: 'Dashboard', icon: LayoutGrid, end: true },
  { to: '/profile', label: 'My Profile', icon: UserRound },
  { to: '/tailor', label: 'Tailor a Suit', icon: Scissors },
  { to: '/suits', label: 'History', icon: Archive },
  { to: '/profiles', label: 'Profiles', icon: UsersRound },
  { to: '/plans', label: 'Plans', icon: Ticket },
  { to: '/settings', label: 'Settings', icon: Settings2 },
];

/** Hosted with passes for sale: until when this person's pass runs. It opens the Plans page. */
function PassLine() {
  const { data } = useStatus();
  const pass = data?.account?.pass;
  if (!pass?.required) return null;
  const short = (iso: string | null): string => fmtDate(iso, { day: 'numeric', month: 'short' });
  const soon = pass.active && pass.until !== null && Date.parse(pass.until) - Date.now() < 3 * 24 * 3600_000;
  const text = pass.active ? `Pass until ${short(pass.until)}` : pass.until ? `Pass ended ${short(pass.until)}` : 'No pass';
  return (
    <NavLink to="/plans" className="status-line" title="Your pass">
      <span className={`dot ${pass.active && !soon ? 'ok' : 'warn'}`} aria-hidden="true" />
      <span>{text}</span>
    </NavLink>
  );
}

/** Hosted: who is signed in; it opens Settings, where the account is managed. */
function AccountLine({ email }: { email: string }) {
  return (
    <NavLink to="/settings" className="profile-line" title="Your account">
      <span className="profile-mono" aria-hidden="true">
        {email.charAt(0).toUpperCase()}
      </span>
      <span className="profile-who">
        <span>Signed in</span>
        <strong style={{ overflowWrap: 'anywhere' }}>{email}</strong>
      </span>
    </NavLink>
  );
}

/** Whose data is on screen, always in view; it opens the Profiles page to switch. */
function ProfileLine() {
  const { data } = useStatus();
  const w = data?.workspace;
  if (!w) return null;
  if (data.account) return <AccountLine email={data.account.email} />;
  return (
    <NavLink to="/profiles" className="profile-line" title="Switch or add profiles">
      <span className="profile-mono" aria-hidden="true">
        {w.name.charAt(0).toUpperCase()}
      </span>
      <span className="profile-who">
        <span>Profile</span>
        <strong>{w.name}</strong>
      </span>
      {w.count > 1 && <ChevronsUpDown className="icon-sm" aria-hidden="true" />}
    </NavLink>
  );
}

function AiStatusLine() {
  const { data } = useStatus();
  const ai = data?.ai;
  const tone = !ai ? '' : ai.ready ? 'ok' : ai.installed ? 'warn' : 'bad';
  let text: string;
  const svc = serviceName(ai);
  if (!ai) text = 'Checking the AI connection…';
  else if (!ai.ready) text = ai.problems[0]?.message ?? `${svc} not ready`;
  else if (data.account) text = `${svc} ready · ${data.account.aiCallsToday} of ${data.account.dailyAiCalls} requests today`;
  else if (ai.provider === 'anthropic-api') text = 'Claude ready · API key';
  else if (ai.provider === 'openai-compatible') text = `${svc} ready · ${ai.models?.sonnet ?? ''}`;
  else text = `Claude ready · ${ai.subscriptionType ? `${ai.subscriptionType[0]!.toUpperCase()}${ai.subscriptionType.slice(1)} plan` : 'signed in'}`;
  return (
    <NavLink to="/settings" className="status-line" title="AI connection">
      <span className={`dot ${tone}`} aria-hidden="true" />
      <span>{text}</span>
    </NavLink>
  );
}

function SignOut() {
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

const THEMES: Array<{ value: ThemeChoice; label: string; icon: typeof Sun }> = [
  { value: 'light', label: 'Light', icon: Sun },
  { value: 'dark', label: 'Dark', icon: Moon },
  { value: 'system', label: 'Match this computer', icon: Monitor },
];

/** Light, dark, or follow the computer. */
function ThemeSwitch() {
  const [theme, setTheme] = useTheme();
  return (
    <div className="theme-switch" role="group" aria-label="Appearance">
      {THEMES.map(({ value, label, icon: Icon }) => (
        <button key={value} type="button" aria-pressed={theme === value} aria-label={label} title={label} onClick={() => setTheme(value)}>
          <Icon className="icon-sm" aria-hidden="true" />
        </button>
      ))}
    </div>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const location = useLocation();
  const status = useStatus().data;
  const hosted = status?.mode === 'hosted';
  // Profiles are for one computer; plans only where passes are sold.
  const nav = NAV.filter((n) => (n.to === '/profiles' ? !hosted : n.to === '/plans' ? Boolean(status?.account?.pass.required) : true));
  const feed = useActivityFeed();
  const underWay = feed.active.length + feed.finished.length;
  useEffect(() => setOpen(false), [location.pathname]);
  return (
    <div className="app">
      <header className="topbar">
        <NavLink to="/" className="brand" style={{ padding: 0 }}>
          <BrandMark />
          <span className="brand-name">Perfect Suit</span>
        </NavLink>
        <button className="btn btn-quiet" aria-label={`${open ? 'Close menu' : 'Open menu'}${underWay ? ` (${underWay} in progress or just finished)` : ''}`} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          {underWay > 0 && !open && <span className="count-mark">{underWay}</span>}
          {open ? <X className="icon" /> : <Menu className="icon" />}
        </button>
      </header>
      <aside className={`sidebar ${open ? 'is-open' : ''}`} aria-label="Main navigation">
        <NavLink to="/" className="brand">
          <BrandMark />
          <span className="brand-name">Perfect Suit</span>
        </NavLink>
        <ProfileLine />
        <nav className="nav">
          {nav.map(({ to, label, icon: Icon, end }) => (
            <NavLink key={to} to={to} end={end}>
              <Icon className="icon" aria-hidden="true" />
              {label}
            </NavLink>
          ))}
        </nav>
        <ActivityTray feed={feed} />
        <div className="sidebar-foot">
          <AiStatusLine />
          <PassLine />
          <div className="foot-row">
            {hosted ? <SignOut /> : <span>Appearance</span>}
            <ThemeSwitch />
          </div>
        </div>
      </aside>
      <main className="main" id="main">
        {children}
      </main>
      <ActivityNotices feed={feed} />
    </div>
  );
}
