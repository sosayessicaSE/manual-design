/**
 * Analyse real hand recordings made with the playground's Record button.
 *   npm run replay -- path/to/hand-recording.json [more.json ...]
 * Prints frame rate, dropouts, left/right flicker, estimated tracking noise, how the gesture
 * engine behaved, and precision-test results captured during the recording.
 */
import { readFileSync } from 'node:fs';
import { parseRecording } from '../src/input/recording';
import { analyze } from './analyze';

const files = process.argv.slice(2);
if (!files.length) { console.error('Usage: npm run replay -- <recording.json> [...]'); process.exit(1); }
for (const file of files) {
  const rec = parseRecording(readFileSync(file, 'utf8'));
  const a = analyze(rec);
  const px = (n: number) => (n * rec.screen.w / 0.76).toFixed(2);
  console.log(`\n${file}  (${rec.provider}, ${rec.createdAt})`);
  console.table({
    'duration (s)': a.durationS.toFixed(1), 'camera fps': a.fps.toFixed(1),
    'dropped frames %': (100 * a.dropoutRate).toFixed(2), 'left/right flicker %': (100 * a.labelFlipRate).toFixed(2),
    'landmark noise (normalized)': a.imgNoise.toFixed(5), 'landmark noise (screen px, before filtering)': px(a.imgNoise),
    'pinch-ratio noise': a.ratioNoise.toFixed(4),
    'pinches detected': a.engine.presses, 'drag paused %': a.engine.frozenPct.toFixed(1),
    'max drag step (px)': a.engine.maxDragJumpPx.toFixed(1), 'fine-mode toggles': a.engine.fineToggles,
  });
  const trials = rec.marks.filter(m => m.type === 'trial');
  for (const kind of ['target', 'drag']) {
    const errs = trials.filter(m => m.kind === kind && m.source === 'hand').map(m => m.err as number).sort((x, y) => x - y);
    if (errs.length) console.log(`  ${kind} test (hand): ${errs.length} trials, median ${errs[Math.floor(errs.length / 2)].toFixed(1)}px, worst ${errs.at(-1)!.toFixed(1)}px`);
  }
  console.log('  noise model for the benchmark:', JSON.stringify(a.noiseModel));
}
