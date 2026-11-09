import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

const proxy = { '/api': { target: `http://127.0.0.1:${process.env.CARELINK_PORT || 3001}`, changeOrigin: true } };
export default defineConfig({
  build: { rollupOptions: { input: { main: fileURLToPath(new URL('./index.html', import.meta.url)), training: fileURLToPath(new URL('./training.html', import.meta.url)) } } },
  server: { host: '127.0.0.1', port: 5173, strictPort: true, proxy },
  preview: { host: '127.0.0.1', port: 4173, strictPort: true, proxy },
});
