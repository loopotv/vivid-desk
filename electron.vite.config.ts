import { resolve } from 'node:path';
import { defineConfig, externalizeDepsPlugin } from 'electron-vite';
import react from '@vitejs/plugin-react';
import { APP_CSP } from './src/shared/csp';

/** The app window's CSP, in the built index.html only (the dev server needs its inline scripts). render.html is left as is. */
const csp = () => ({
  name: 'vdesk-csp',
  apply: 'build' as const,
  transformIndexHtml(html: string, ctx: { path: string }) {
    if (!ctx.path.endsWith('/index.html')) return html;
    return html.replace('<head>', `<head>\n    <meta http-equiv="Content-Security-Policy" content="${APP_CSP}" />`);
  },
});

export default defineConfig({
  main: {
    build: {
      outDir: 'out/main',
      lib: { entry: resolve(__dirname, 'src/main/index.ts') },
      // ESM main: the Agent SDK is ESM-only.
      rollupOptions: { output: { entryFileNames: 'index.mjs', format: 'es' } },
    },
    plugins: [externalizeDepsPlugin()],
  },
  preload: {
    build: {
      outDir: 'out/preload',
      lib: { entry: resolve(__dirname, 'src/preload/index.ts') },
      rollupOptions: { output: { entryFileNames: 'index.cjs', format: 'cjs' } },
    },
    plugins: [externalizeDepsPlugin()],
  },
  renderer: {
    root: 'src/renderer',
    build: { outDir: resolve(__dirname, 'out/renderer'), rollupOptions: { input: { index: resolve(__dirname, 'src/renderer/index.html'), render: resolve(__dirname, 'src/renderer/render.html') } } },
    plugins: [react(), csp()],
  },
});
