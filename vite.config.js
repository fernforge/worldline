import { defineConfig } from 'vite';
import { fileURLToPath, URL } from 'node:url';

export default defineConfig({
  root: 'client',
  // On GitHub Pages the app is served from a repo subpath (/worldline/), so asset URLs must be
  // prefixed. The standalone Node server serves dist/ at the root, so it leaves PAGES_BASE unset.
  base: process.env.PAGES_BASE || '/',
  publicDir: '../public',
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./client', import.meta.url)),
      '@shared': fileURLToPath(new URL('./shared', import.meta.url)),
    },
  },
  server: {
    host: '0.0.0.0',
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8787',
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: '../dist',
    emptyOutDir: true,
  },
});
