import { defineConfig } from 'vite';
import { rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const proxy = { '/api': { target: `http://127.0.0.1:${process.env.CARELINK_PORT || 3001}`, changeOrigin: true } };

// The Android APK must never contain public/data.json: it holds the developer's own
// CareLink readings exported from in.csv. On the phone, data comes only from CSV import.
const excludePersonalData = outDir => ({
  name: 'exclude-personal-data',
  apply: 'build',
  async closeBundle() { await rm(path.join(outDir, 'data.json'), { force: true }); },
});

export default defineConfig(({ mode }) => {
  const outDir = fileURLToPath(new URL('./dist', import.meta.url));
  return {
    build: { outDir, rollupOptions: { input: { main: fileURLToPath(new URL('./index.html', import.meta.url)), training: fileURLToPath(new URL('./training.html', import.meta.url)), classifier: fileURLToPath(new URL('./classifier.html', import.meta.url)) } } },
    plugins: mode === 'android' ? [excludePersonalData(outDir)] : [],
    server: { host: '127.0.0.1', port: 5173, strictPort: true, proxy },
    preview: { host: '127.0.0.1', port: 4173, strictPort: true, proxy },
  };
});
