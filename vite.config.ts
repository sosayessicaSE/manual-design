import { defineConfig } from 'vite';
import { resolve } from 'node:path';
import { manualDesignApi } from './src/server/vitePlugin';

export default defineConfig({
  plugins: [manualDesignApi()],
  server: { port: 5173, strictPort: true, host: 'localhost', watch: { ignored: ['**/snapshots/**', '**/.capture-profile/**'] } },
  build: { rollupOptions: { input: { home: resolve(__dirname, 'index.html'), playground: resolve(__dirname, 'playground.html'), editor: resolve(__dirname, 'editor.html') } } },
});
