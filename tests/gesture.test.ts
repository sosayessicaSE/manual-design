import { describe, expect, it } from 'vitest';
import { OneEuro } from '../src/gesture/oneEuro';
import { PinchDetector, pinchRatio } from '../src/gesture/pinch';
import { GestureEngine } from '../src/gesture/engine';
import { fakeHand } from './helpers';

const rng = (seed: number) => () => ((seed = (seed * 16807) % 2147483647) / 2147483647) - 0.5;

describe('OneEuro', () => {
  it('removes most jitter from a still signal', () => {
    const f = new OneEuro({ minCutoff: 0.5, beta: 0.004, dCutoff: 1 });
    const r = rng(1); const out: number[] = [];
    for (let i = 0; i < 300; i++) out.push(f.filter(500 + r() * 8, i * 33));
    const tail = out.slice(100);
    const spread = Math.max(...tail) - Math.min(...tail);
    expect(spread).toBeLessThan(3.5); // raw noise spread is 8px; slow-drag gain divides the rest by ~3
  });
  it('follows fast motion with little lag', () => {
    const f = new OneEuro({ minCutoff: 0.5, beta: 0.004, dCutoff: 1 });
    let v = 0;
    for (let i = 0; i < 60; i++) v = f.filter(i * 40, i * 16); // 2500 px/s
    expect(59 * 40 - v).toBeLessThan(120);
  });
});

describe('PinchDetector', () => {
  it('measures pinch ratio from the synthetic hand', () => {
    expect(pinchRatio(fakeHand(0.5, 0.5, 0.1))).toBeLessThan(0.15);
    expect(pinchRatio(fakeHand(0.5, 0.5, 0.9))).toBeGreaterThan(0.8);
  });
  it('needs dwell to engage and ignores flicker in the hysteresis band', () => {
    const p = new PinchDetector();
    let t = 0; const step = (r: number) => p.update(r, (t += 16));
    for (let i = 0; i < 20; i++) step(0.9);
    expect(step(0.1)).toBeNull(); // one frame is not enough
    let pressed = false;
    for (let i = 0; i < 10; i++) if (step(0.1) === 'press') pressed = true;
    expect(pressed).toBe(true);
    // wobble between engage and release thresholds: must stay pinched
    for (let i = 0; i < 30; i++) expect(step(i % 2 ? 0.3 : 0.38)).not.toBe('release');
    expect(p.phase).toBe('pinched');
  });
});

describe('GestureEngine', () => {
  const W = 1000, H = 1000;
  function run(e: GestureEngine, frames: [number, number, number][], t0 = 0) {
    const all = [] as ReturnType<GestureEngine['update']>[];
    frames.forEach(([x, y, gap], i) => all.push(e.update({ t: t0 + i * 16, hands: [fakeHand(x, y, gap)] })));
    return all;
  }
  it('pinching in place does not move the pointer', () => {
    const e = new GestureEngine(W, H);
    const open = run(e, Array.from({ length: 60 }, () => [0.5, 0.5, 0.9] as [number, number, number]));
    const before = open.at(-1)!;
    const closing = run(e, Array.from({ length: 30 }, (_, i) => [0.5, 0.5, Math.max(0.1, 0.9 - i * 0.06)] as [number, number, number]), 60 * 16);
    const down = closing.flatMap(s => s.events).find(ev => ev.type === 'down')!;
    expect(down).toBeTruthy();
    expect(Math.hypot(down.x - before.x, down.y - before.y)).toBeLessThan(3);
  });
  it('slow drags are scaled down for precision, fine mode even more', () => {
    const drag = (fine: boolean) => {
      const e = new GestureEngine(W, H); e.forceFine = fine;
      run(e, Array.from({ length: 40 }, () => [0.5, 0.5, 0.9] as [number, number, number]));
      run(e, Array.from({ length: 20 }, () => [0.5, 0.5, 0.1] as [number, number, number]), 40 * 16);
      const start = run(e, [[0.5, 0.5, 0.1]], 60 * 16).at(-1)!;
      // move hand very slowly: 0.0002/frame ≈ 16 px/s on screen
      const moved = run(e, Array.from({ length: 120 }, (_, i) => [0.5 + i * 0.0002, 0.5, 0.1] as [number, number, number]), 61 * 16).at(-1)!;
      return moved.x - start.x;
    };
    const handMovePx = 119 * 0.0002 * W / (1 - 2 * 0.12);
    const normal = drag(false), fine = drag(true);
    expect(normal).toBeGreaterThan(0);
    expect(normal).toBeLessThan(handMovePx * 0.5);
    expect(fine).toBeLessThan(normal * 0.3);
  });
  it('opening the fingers to release does not nudge the dragged element', () => {
    const e = new GestureEngine(W, H);
    run(e, Array.from({ length: 40 }, () => [0.5, 0.5, 0.9] as [number, number, number]));
    const held = run(e, Array.from({ length: 20 }, () => [0.5, 0.5, 0.1] as [number, number, number]), 40 * 16).at(-1)!;
    // release while the hand drifts a bit (typical when opening fingers)
    const rel = run(e, Array.from({ length: 20 }, (_, i) => [0.5 + i * 0.002, 0.5, 0.1 + i * 0.05] as [number, number, number]), 60 * 16);
    const up = rel.flatMap(s => s.events).find(ev => ev.type === 'up')!;
    expect(up).toBeTruthy();
    expect(Math.hypot(up.x - held.x, up.y - held.y)).toBeLessThan(4);
  });
});

describe('GestureEngine jitter', () => {
  it('a held drag with noisy tracking keeps the element within ~1.5px', () => {
    const e = new GestureEngine(1280, 720);
    const r = rng(7); let t = 0;
    const f = (gap: number) => e.update({ t: (t += 33), hands: [fakeHand(0.5 + r() * 0.004, 0.5 + r() * 0.004, gap)] }); // ±2.5px raw noise
    for (let i = 0; i < 40; i++) f(0.9);
    for (let i = 0; i < 10; i++) f(0.1);
    const xs: number[] = [];
    for (let i = 0; i < 150; i++) { const s = f(0.1); xs.push(s.x); }
    expect(Math.max(...xs) - Math.min(...xs)).toBeLessThan(1.5);
  });
});
