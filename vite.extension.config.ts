/**
 * Builds the Chrome extension into dist-extension/ (load it with chrome://extensions → Load unpacked).
 * The editor is the same editor.html/app.ts as the local app; in the extension it stores pages in
 * IndexedDB instead of calling the local server.
 */
import { defineConfig, Plugin } from 'vite';
import { resolve } from 'node:path';
import { readFileSync, readdirSync } from 'node:fs';

function extensionFiles(): Plugin {
  return {
    name: 'manual-design-extension-files',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'manifest.json', source: readFileSync(resolve(__dirname, 'extension/manifest.json')) });
      for (const f of readdirSync(resolve(__dirname, 'extension/icons'))) this.emitFile({ type: 'asset', fileName: `icons/${f}`, source: readFileSync(resolve(__dirname, 'extension/icons', f)) });
    },
  };
}

export default defineConfig({
  plugins: [extensionFiles()],
  publicDir: 'public', // MediaPipe's WASM runtime (copied there by `npm install`)
  build: {
    outDir: 'dist-extension',
    emptyOutDir: true,
    modulePreload: { polyfill: false },
    rollupOptions: {
      input: {
        editor: resolve(__dirname, 'editor.html'),
        options: resolve(__dirname, 'extension/options.html'),
        background: resolve(__dirname, 'src/extension/background.ts'),
      },
      output: { entryFileNames: c => (c.name === 'background' ? 'background.js' : 'assets/[name]-[hash].js') },
    },
  },
});
