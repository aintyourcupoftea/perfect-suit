import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';

const apiPort = Number(process.env.PERFECT_SUIT_PORT ?? 7848);

export default defineConfig({
  root: resolve(import.meta.dirname, 'src/web'),
  plugins: [react()],
  build: {
    outDir: resolve(import.meta.dirname, 'dist/web'),
    emptyOutDir: true,
    sourcemap: false,
    chunkSizeWarningLimit: 900,
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    fs: { allow: [resolve(import.meta.dirname)] },
    proxy: {
      '/api': { target: `http://127.0.0.1:${apiPort}`, changeOrigin: true },
      // Sign in with Google, GitHub or LinkedIn (hosted mode) leaves and comes back through these.
      '/auth': { target: `http://127.0.0.1:${apiPort}`, changeOrigin: true },
    },
  },
});
