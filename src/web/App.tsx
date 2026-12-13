import { RefreshCw } from 'lucide-react';
import { Navigate, Route, Routes, useLocation } from 'react-router';
import { BrandMark } from './components/marks.tsx';
import { Shell } from './components/Shell.tsx';
import { LoadingBlock } from './components/ui.tsx';
import type { SessionInfo } from './lib/api.ts';
import { useSession, useStatus } from './lib/hooks.ts';
import { ApplicationPage } from './pages/Application.tsx';
import { Dashboard } from './pages/Dashboard.tsx';
import { FittingPage } from './pages/Fitting.tsx';
import { History } from './pages/History.tsx';
import { Landing } from './pages/Landing.tsx';
import { Onboarding } from './pages/Onboarding.tsx';
import { Plans } from './pages/Plans.tsx';
import { Profile } from './pages/Profile.tsx';
import { Profiles } from './pages/Profiles.tsx';
import { Settings } from './pages/Settings.tsx';
import { SignIn } from './pages/SignIn.tsx';
import { Tailor } from './pages/Tailor.tsx';

function Unavailable({ onRetry, hosted }: { onRetry: () => void; hosted: boolean }) {
  if (hosted) {
    return (
      <div className="full-center">
        <div className="stack" style={{ maxWidth: 560 }}>
          <BrandMark className="brand-mark" />
          <h1>Perfect Suit isn’t answering right now.</h1>
          <p className="lead">The service may be restarting, or your connection dropped. Your work is saved.</p>
          <div>
            <button className="btn btn-primary" onClick={onRetry}>
              <RefreshCw className="icon" /> Try again
            </button>
          </div>
        </div>
      </div>
    );
  }
  return (
    <div className="full-center">
      <div className="stack" style={{ maxWidth: 560 }}>
        <BrandMark className="brand-mark" />
        <h1>The local server isn’t answering.</h1>
        <p className="lead">Perfect Suit’s interface is open, but the part that runs on your computer has stopped.</p>
        <ol className="bullets muted">
          <li>
            Start it again: double-click <span className="code">Perfect Suit.command</span> (Mac), <span className="code">Perfect Suit.cmd</span> (Windows) or{' '}
            <span className="code">Perfect Suit.sh</span> (Linux) in the project folder, or run <span className="code">npm start</span> there in a terminal.
          </li>
          <li>Leave the window it opens running while you use the app.</li>
          <li>If it says the port is in use, another copy is already running — just reload this page.</li>
        </ol>
        <div>
          <button className="btn btn-primary" onClick={onRetry}>
            <RefreshCw className="icon" /> Try again
          </button>
        </div>
      </div>
    </div>
  );
}

function Loading() {
  return (
    <div className="full-center">
      <div style={{ width: 320 }}>
        <LoadingBlock />
      </div>
    </div>
  );
}

export function App() {
  const session = useSession();
  const hosted = session.data?.mode === 'hosted';
  if (session.isError) return <Unavailable onRetry={() => void session.refetch()} hosted={false} />;
  if (!session.data) return <Loading />;
  if (hosted && !session.data.account) return <SignedOut session={session.data} />;
  return <Signed hosted={hosted} />;
}

/** Hosted, before signing in: the front page, or the sign-in and sign-up forms (an invite link opens sign-up). */
function SignedOut({ session }: { session: SessionInfo }) {
  const location = useLocation();
  const invited = new URLSearchParams(location.search).has('invite');
  if (location.pathname === '/' && !invited) return <Landing session={session} />;
  return <SignIn session={session} mode={location.pathname === '/signup' || invited ? 'up' : 'in'} />;
}

function Signed({ hosted }: { hosted: boolean }) {
  const status = useStatus();
  const location = useLocation();
  if (status.isError) return <Unavailable onRetry={() => void status.refetch()} hosted={hosted} />;
  if (!status.data) return <Loading />;
  const path = location.pathname;
  const pass = status.data.account?.pass;
  const plansOn = Boolean(pass?.required);
  const onPlans = path === '/plans' || path === '/plans/return';
  // Hosted with passes for sale, and no free trial: a new account chooses a pass before anything else.
  // Someone whose pass ended keeps the app, to read and download what they made.
  const needsPass = plansOn && !pass!.active && !status.data.profile.hasProfile;
  if (needsPass && !onPlans && path !== '/settings') return <Navigate to="/plans" replace />;
  const needsOnboarding = !status.data.privacy.acknowledged || !status.data.profile.hasProfile;
  // Before onboarding there's nothing else to show, so plans take the whole screen (and confirm a payment there).
  if (plansOn && onPlans && (needsPass || needsOnboarding)) return <Plans standalone />;
  // A new profile starts at onboarding; Profiles stays reachable so you can always switch back.
  if (needsOnboarding && !['/welcome', '/settings', '/profiles'].includes(path)) return <Navigate to="/welcome" replace />;
  if (path === '/welcome') return <Onboarding status={status.data} />;
  return (
    <Shell>
      <Routes>
        <Route path="/" element={<Dashboard />} />
        <Route path="/profile" element={<Profile />} />
        <Route path="/tailor" element={<Tailor />} />
        <Route path="/tailor/:id" element={<FittingPage />} />
        <Route path="/suits" element={<History />} />
        <Route path="/suits/:id" element={<ApplicationPage />} />
        <Route path="/profiles" element={hosted ? <Navigate to="/" replace /> : <Profiles />} />
        <Route path="/plans" element={plansOn ? <Plans /> : <Navigate to="/" replace />} />
        <Route path="/plans/return" element={plansOn ? <Plans /> : <Navigate to="/" replace />} />
        <Route path="/settings" element={<Settings />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Shell>
  );
}
