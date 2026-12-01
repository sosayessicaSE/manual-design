import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { Recorder, parseRecording, frames } from '../src/input/recording';
import { analyze } from '../scripts/analyze';
import { frame, NOISE, rng } from './sim';

function synthetic(seconds = 20, fps = 30) {
  const r = rng(21), rec = new Recorder('sim', { w: 1920, h: 1080 });
  let t = 1000;
  for (let i = 0; i < seconds * fps; i++) {
    const x = 0.5 + 0.15 * Math.sin(i / 60), gap = i % 150 < 60 ? 0.12 : 0.9; // slow motion + periodic pinches
    const f = frame((t += 1000 / fps), [{ x, y: 0.5, gap }], NOISE.typical, r);
    rec.add(f);
    if (i % 150 === 0) rec.mark(f.t, 'trial', { kind: 'target', source: 'hand', err: 1.5 });
  }
  return rec.finish();
}

describe('hand recordings', () => {
  it('round-trips through JSON with sub-0.01px precision', () => {
    const rec = synthetic(2);
    const back = parseRecording(JSON.stringify(rec));
    const a = [...frames(back)][10].hands[0].image[8], b = [...frames(rec)][10].hands[0].image[8];
    expect(Math.abs(a.x - b.x)).toBeLessThan(1e-5);
    expect(back.marks[0].type).toBe('trial');
    expect(() => parseRecording('{"format":"other"}')).toThrow();
  });

  it('estimates the noise of a recording close to the truth', () => {
    const a = analyze(synthetic());
    expect(a.fps).toBeGreaterThan(29); expect(a.fps).toBeLessThan(31);
    expect(a.imgNoise).toBeGreaterThan(NOISE.typical.img * 0.6);
    expect(a.imgNoise).toBeLessThan(NOISE.typical.img * 1.6);
    expect(a.labelFlipRate).toBeLessThan(0.03);
    expect(a.engine.presses).toBeGreaterThanOrEqual(3);
  });

  // Real recordings dropped into tests/recordings/ are replayed here automatically.
  const dir = 'tests/recordings';
  const files = existsSync(dir) ? readdirSync(dir).filter(f => f.endsWith('.json')) : [];
  for (const f of files) {
    it(`real recording ${f}: no pointer jumps while dragging`, () => {
      const a = analyze(parseRecording(readFileSync(`${dir}/${f}`, 'utf8')));
      expect(a.engine.maxDragJumpPx).toBeLessThan(120);
      expect(a.engine.frozenPct).toBeLessThan(10);
    });
  }
});
