import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import {
  api,
  type AppSettings,
  type ApplicationSummary,
  type ApplicationView,
  type FittingSummary,
  type FittingView,
  type OperationView,
  type ProfileVersionView,
  type ProfileView,
  type SystemStatus,
} from './api.ts';

export const qk = {
  status: ['status'] as const,
  settings: ['settings'] as const,
  profile: ['profile'] as const,
  fittings: ['fittings'] as const,
  fitting: (id: string) => ['fitting', id] as const,
  applications: ['applications'] as const,
  application: (id: string) => ['application', id] as const,
  operation: (id: string) => ['operation', id] as const,
  diagnostics: ['diagnostics'] as const,
};

export function useStatus() {
  return useQuery({ queryKey: qk.status, queryFn: () => api<SystemStatus>('GET', '/api/system/status'), refetchInterval: 30_000 });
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
    refetchInterval: (q) => (q.state.data?.some((f) => f.analyzing) ? 3000 : false),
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
