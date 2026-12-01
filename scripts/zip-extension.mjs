// Zips dist-extension/ into dist/manual-design-extension.zip so the website can offer the extension
// as a download (unzip, then chrome://extensions → Load unpacked). Run after both builds.
import { readdirSync, readFileSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { zipSync } from 'fflate';

const src = 'dist-extension', out = 'dist/manual-design-extension.zip';
const files = {};
(function walk(dir) {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) walk(p);
    else files['manual-design-extension/' + relative(src, p).split('\\').join('/')] = readFileSync(p);
  }
})(src);
if (!files['manual-design-extension/manifest.json']) throw new Error('Build the extension first (npm run build:extension)');
mkdirSync('dist', { recursive: true });
writeFileSync(out, zipSync(files, { level: 9 }));
console.log(`${out}: ${Object.keys(files).length} files, ${(statSync(out).size / 1024 / 1024).toFixed(1)} MB`);
