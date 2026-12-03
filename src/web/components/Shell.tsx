import { Archive, ChevronsUpDown, LayoutGrid, Menu, Monitor, Moon, Scissors, Settings2, Sun, UserRound, UsersRound, X } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { NavLink, useLocation } from 'react-router';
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
  { to: '/settings', label: 'Settings', icon: Settings2 },
];

/** Whose data is on screen, always in view; it opens the Profiles page to switch. */
function ProfileLine() {
  const { data } = useStatus();
  const w = data?.workspace;
  if (!w) return null;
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
  const text = !ai ? 'Checking Claude…' : ai.ready ? `Claude ready · ${ai.subscriptionType ? `${ai.subscriptionType[0]!.toUpperCase()}${ai.subscriptionType.slice(1)} plan` : 'signed in'}` : ai.problems[0]?.message ?? 'Claude not ready';
  return (
    <NavLink to="/settings" className="status-line" title="Claude Code connection">
      <span className={`dot ${tone}`} aria-hidden="true" />
      <span>{text}</span>
    </NavLink>
  );
}

const THEMES: Array<{ value: ThemeChoice; label: string; icon: typeof Sun }> = [
  { value: 'light', label: 'Light', icon: Sun },
  { value: 'dark', label: 'Dark', icon: Moon },
  { value: 'system', label: 'Match this computer', icon: Monitor },
];

/** Day sheet, night sheet, or follow the computer. */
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
          <span className="brand-name">
            Perfect Suit
            <span>Tailored, truthfully.</span>
          </span>
        </NavLink>
        <ProfileLine />
        <nav className="nav">
          {NAV.map(({ to, label, icon: Icon, end }) => (
            <NavLink key={to} to={to} end={end}>
              <Icon className="icon" aria-hidden="true" />
              {label}
            </NavLink>
          ))}
        </nav>
        <ActivityTray feed={feed} />
        <div className="sidebar-foot">
          <AiStatusLine />
          <span>Runs on this computer. Your data stays local.</span>
          <div className="foot-row">
            <span>Appearance</span>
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
