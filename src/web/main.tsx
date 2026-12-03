import '@fontsource-variable/archivo/wdth.css';
import './styles/tokens.css';
import './styles/app.css';
import { MutationCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { App } from './App.tsx';
import { qk } from './lib/hooks.ts';
import { applyTheme, storedTheme } from './lib/theme.ts';

applyTheme(storedTheme());

const queryClient: QueryClient = new QueryClient({
  // Most actions start, stop or remove background work, so the list of it is checked after each one.
  mutationCache: new MutationCache({ onSuccess: () => void queryClient.invalidateQueries({ queryKey: qk.activity }) }),
  defaultOptions: {
    queries: { retry: (count, err) => count < 1 && !(err as { status?: number }).status, refetchOnWindowFocus: true, staleTime: 2000 },
  },
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
