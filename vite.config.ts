import { defineConfig } from 'vite';
import { resolve } from 'node:path';
import { manualDesignApi } from './src/server/vitePlugin';
import { guidePage } from './src/guide/vitePlugin';

export default defineConfig({
  plugins: [manualDesignApi(), guidePage()],
  server: { port: 5173, strictPort: true, host: 'localhost', watch: { ignored: ['**/snapshots/**', '**/.capture-profile/**'] } },
  build: { rollupOptions: { input: { home: resolve(__dirname, 'index.html'), playground: resolve(__dirname, 'playground.html'), editor: resolve(__dirname, 'editor.html'), guide: resolve(__dirname, 'guide.html') } } },
});
