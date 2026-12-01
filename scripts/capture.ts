/** npm run capture -- <url> [--width 1440] [--height 900]  -> snapshots/<name>.json */
import { mkdirSync, writeFileSync } from 'node:fs';
import { capture } from '../src/capture/capture';
const args = process.argv.slice(2); const url = args.find(a => !a.startsWith('--'));
const opt = (k: string) => { const i = args.indexOf('--' + k); return i >= 0 ? Number(args[i + 1]) : undefined; };
if (!url) { console.error('Usage: npm run capture -- <url> [--width 1440] [--height 900]'); process.exit(1); }
const snap = await capture(url, { width: opt('width'), height: opt('height') });
mkdirSync('snapshots', { recursive: true });
const name = new URL(snap.url).hostname.replace(/[^a-z0-9.-]/gi, '-') + '-' + Date.now();
writeFileSync(`snapshots/${name}.json`, JSON.stringify(snap));
console.log(`Saved snapshots/${name}.json: "${snap.title}", ${snap.elements.length} elements, ${Math.round(snap.html.length / 1024)} KB`);
