import { Archive, LayoutGrid, Menu, Scissors, Settings2, UserRound, X } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { NavLink, useLocation } from 'react-router';
import { useStatus } from '../lib/hooks.ts';
import { BrandMark } from './marks.tsx';

const NAV = [
  { to: '/', label: 'Dashboard', icon: LayoutGrid, end: true },
  { to: '/profile', label: 'My Profile', icon: UserRound },
  { to: '/tailor', label: 'Tailor a Suit', icon: Scissors },
  { to: '/suits', label: 'History', icon: Archive },
  { to: '/settings', label: 'Settings', icon: Settings2 },
];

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

export function Shell({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const location = useLocation();
  useEffect(() => setOpen(false), [location.pathname]);
  return (
    <div className="app">
      <header className="topbar">
        <NavLink to="/" className="brand" style={{ padding: 0 }}>
          <BrandMark />
          <span className="brand-name">Perfect Suit</span>
        </NavLink>
        <button className="btn btn-quiet" aria-label={open ? 'Close menu' : 'Open menu'} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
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
        <nav className="nav">
          {NAV.map(({ to, label, icon: Icon, end }) => (
            <NavLink key={to} to={to} end={end}>
              <Icon className="icon" aria-hidden="true" />
              {label}
            </NavLink>
          ))}
        </nav>
        <div className="sidebar-foot">
          <AiStatusLine />
          <span>Runs on this computer. Your data stays local.</span>
        </div>
      </aside>
      <main className="main" id="main">
        {children}
      </main>
    </div>
  );
}
