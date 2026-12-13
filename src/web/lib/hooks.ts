import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import {
  api,
  currentProfile,
  rememberProfile,
  switchedProfile,
  type ActivityItem,
  type AppSettings,
  type BillingView,
  type ApplicationSummary,
  type ApplicationView,
  type FittingSummary,
  type FittingView,
  type OperationView,
  type ProfileVersionView,
  type ProfileView,
  type SessionInfo,
  type SystemStatus,
  type WorkspaceView,
} from './api.ts';

export const qk = {
  session: ['session'] as const,
  status: ['status'] as const,
  connection: ['ai-connection'] as const,
  aiModels: ['ai-models'] as const,
  settings: ['settings'] as const,
  profile: ['profile'] as const,
  fittings: ['fittings'] as const,
  fitting: (id: string) => ['fitting', id] as const,
  applications: ['applications'] as const,
  application: (id: string) => ['application', id] as const,
  operation: (id: string) => ['operation', id] as const,
  activity: ['activity'] as const,
  diagnostics: ['diagnostics'] as const,
  workspaces: ['workspaces'] as const,
  suitFolder: ['suit-folder'] as const,
  billing: ['billing'] as const,
};

/** Which kind of server this is, and who is signed in. Asked before anything else. */
export function useSession() {
  return useQuery({ queryKey: qk.session, queryFn: () => api<SessionInfo>('GET', '/api/auth/session'), staleTime: 60_000 });
}

export function useStatus() {
  return useQuery({
    queryKey: qk.status,
    queryFn: async () => {
      const askedAs = currentProfile();
      const status = await api<SystemStatus>('GET', '/api/system/status');
      rememberProfile(status.workspace.id, askedAs);
      return status;
    },
    refetchInterval: 30_000,
  });
}

export function useWorkspaces() {
  return useQuery({ queryKey: qk.workspaces, queryFn: () => api<{ activeId: string; workspaces: WorkspaceView[] }>('GET', '/api/workspaces') });
}

/**
 * Switch to another profile (or create one and switch to it). Everything
 * cached belongs to the old profile, so the cache is reset and the app starts
 * again from the dashboard, or from onboarding for a new profile.
 */
export function useSwitchProfile() {
  const qc = useQueryClient();
  const nav = useNavigate();
  return useMutation({
    mutationFn: (to: { id: string } | { name: string }) =>
      'id' in to ? api<WorkspaceView>('POST', `/api/workspaces/${to.id}/activate`) : api<WorkspaceView>('POST', '/api/workspaces', { name: to.name, activate: true }),
    onSuccess: (active) => {
      switchedProfile(active.id);
      nav('/');
      void qc.resetQueries();
    },
  });
}

/** Hosted: the plans, this person's passes, and how to pay. */
export function useBilling() {
  return useQuery({ queryKey: qk.billing, queryFn: () => api<BillingView>('GET', '/api/billing') });
}

export function useSettings() {
  return useQuery({ queryKey: qk.settings, queryFn: () => api<AppSettings>('GET', '/api/settings') });
}

export function useProfile() {
  return useQuery({
    queryKey: qk.profile,
    queryFn: () => api<{ profile: ProfileView | null; versions: ProfileVersionView[] }>('GET', '/api/profile'),
    refetchInterval: (q) => (q.state.data?.profile?.operation ? 2500 : false),
  });
}

export function useFittings() {
  return useQuery({
    queryKey: qk.fittings,
    queryFn: () => api<FittingSummary[]>('GET', '/api/fittings'),
    refetchInterval: (q) => (q.state.data?.some((f) => f.analyzing || f.generating) ? 3000 : false),
  });
}

export function useFitting(id: string) {
  return useQuery({
    queryKey: qk.fitting(id),
    queryFn: () => api<FittingView>('GET', `/api/fittings/${id}`),
    refetchInterval: (q) => (q.state.data?.operation || q.state.data?.generation ? 2000 : false),
  });
}

export function useApplications() {
  return useQuery({ queryKey: qk.applications, queryFn: () => api<ApplicationSummary[]>('GET', '/api/applications') });
}

export function useApplication(id: string) {
  return useQuery({ queryKey: qk.application(id), queryFn: () => api<ApplicationView>('GET', `/api/applications/${id}`) });
}

/** Poll an operation until it settles; returns the latest view. */
export function useOperation(id: string | null) {
  return useQuery({
    queryKey: qk.operation(id ?? 'none'),
    queryFn: () => api<OperationView>('GET', `/api/operations/${id}`),
    enabled: Boolean(id),
    refetchInterval: (q) => {
      const s = q.state.data?.status;
      return s === 'queued' || s === 'running' || s === undefined ? 1200 : false;
    },
  });
}

export const isActive = (op: OperationView | null | undefined): boolean => op?.status === 'queued' || op?.status === 'running';

/** Everything under way and what finished lately. Checked often while something is running, now and then otherwise. */
export function useActivity() {
  return useQuery({
    queryKey: qk.activity,
    queryFn: () => api<ActivityItem[]>('GET', '/api/activity'),
    refetchInterval: (q) => (q.state.data?.some(isActive) ? 2000 : 20_000),
  });
}

/** Invalidate everything that depends on profile or fitting state. */
export function useRefreshAll() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries();
  };
}

/** Seconds since a timestamp, ticking once a second while mounted. */
export function useElapsed(since: string | null | undefined, running: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [running]);
  if (!since) return 0;
  return Math.max(0, Math.round((now - Date.parse(since)) / 1000));
}
