import { describe, expect, it } from 'vitest';
import { Snapper, DEFAULT_SNAP } from '../src/editor/snap';
import { AxisLock } from '../src/editor/axisLock';
import { rng } from './sim';

const box = (x: number, y: number, w = 100, h = 60) => ({ x, y, w, h });

describe('Snapper', () => {
  it('snaps a left edge to another element\'s left edge and reports a guide', () => {
    const s = new Snapper({ ...DEFAULT_SNAP, grid: 0 }); s.begin([box(200, 100)]);
    const r = s.snap(box(204, 300));
    expect(r.rect.x).toBe(200);
    expect(r.guides.some(g => g.axis === 'x' && g.pos === 200)).toBe(true);
  });
  it('snaps centres', () => {
    const s = new Snapper({ ...DEFAULT_SNAP, grid: 0 }); s.begin([box(200, 100, 200, 60)]);
    const r = s.snap(box(253, 300, 100, 60)); // centre 303 vs 300
    expect(r.rect.x).toBe(250);
    expect(r.guides.some(g => g.kind === 'center')).toBe(true);
  });
  it('does not snap beyond the threshold', () => {
    const s = new Snapper({ ...DEFAULT_SNAP, grid: 0 }); s.begin([box(200, 100)]);
    expect(s.snap(box(220, 300)).rect.x).toBe(220);
  });
  it('is sticky: jitter around the snap line never makes it flicker', () => {
    const s = new Snapper({ ...DEFAULT_SNAP, grid: 0 }); s.begin([box(200, 100)]);
    const r = rng(5); let flips = 0, prev = s.snap(box(203, 300)).snapped.x;
    for (let i = 0; i < 300; i++) { // ~1px hand jitter (what a held drag shows in the benchmark) around a point 7px away (just past the 6px threshold)
      const cur = s.snap(box(207 + r.g() * 1, 300)).snapped.x; if (cur !== prev) flips++; prev = cur;
    }
    expect(flips).toBe(0);
    expect(s.snap(box(215, 300)).snapped.x).toBe(false); // a deliberate move releases it
  });
  it('centres an element between two neighbours (equal spacing)', () => {
    const s = new Snapper({ ...DEFAULT_SNAP, grid: 0, edges: false, centers: false }); s.begin([box(0, 100), box(400, 100)]);
    const r = s.snap(box(203, 110)); // equal gaps (100px each side) put x at 200
    expect(r.rect.x).toBe(200);
    expect(r.gaps).toHaveLength(2);
    expect(r.gaps[0].b - r.gaps[0].a).toBe(r.gaps[1].b - r.gaps[1].a);
  });
  it('repeats an existing gap', () => {
    const s = new Snapper({ ...DEFAULT_SNAP, grid: 0, edges: false, centers: false }); s.begin([box(0, 100), box(140, 100)]); // gap 40
    const r = s.snap(box(283, 100)); // 240 + 40 = 280
    expect(r.rect.x).toBe(280);
  });
  it('falls back to the grid when nothing else is near', () => {
    const s = new Snapper({ ...DEFAULT_SNAP, grid: 8 }); s.begin([]);
    expect(s.snap(box(203, 301)).rect).toMatchObject({ x: 200, y: 304 });
  });
  it('uses a smaller threshold in fine mode, and Alt-style bypass turns it off', () => {
    const s = new Snapper({ ...DEFAULT_SNAP, grid: 0 }); s.begin([box(200, 100)]);
    expect(s.snap(box(205, 300), { fine: true }).rect.x).toBe(205);
    s.end(); expect(s.snap(box(201, 300), { fine: true }).rect.x).toBe(200);
    s.end(); expect(s.snap(box(201, 300), { bypass: true }).rect.x).toBe(201);
  });
  it('snaps sizes to other elements or the grid', () => {
    const s = new Snapper({ ...DEFAULT_SNAP, grid: 8 }); s.begin([box(0, 0, 150, 90)]);
    expect(s.snapSize(147, 61)).toMatchObject({ w: 150, h: 64 });
  });
});

describe('snapping with a simulated hand drag', () => {
  it('a noisy hand drag that ends within a few px of an edge lands on it exactly, every time', () => {
    const r = rng(9);
    for (let trial = 0; trial < 50; trial++) {
      const s = new Snapper({ ...DEFAULT_SNAP, grid: 0 }); s.begin([box(400, 100)]);
      let x = 100, out = 0;
      for (let i = 0; i < 60; i++) { x += (400 + r.g() * 3 - x) * 0.15 + r.g() * 1.2; out = s.snap(box(x, 300)).rect.x; }
      expect(out).toBe(400);
    }
  });
});

describe('AxisLock', () => {
  it('locks a mostly horizontal drag to the starting y', () => {
    const a = new AxisLock(); a.begin(100, 100);
    a.apply(120, 103);
    const p = a.apply(300, 108);
    expect(p).toMatchObject({ x: 300, y: 100, axis: 'x' });
  });
  it('does not lock a diagonal drag', () => {
    const a = new AxisLock(); a.begin(100, 100);
    expect(a.apply(115, 112).axis).toBeNull();
    expect(a.apply(200, 180)).toMatchObject({ x: 200, y: 180 });
  });
  it('breaks free on a deliberate sideways move', () => {
    const a = new AxisLock(); a.begin(0, 0);
    a.apply(20, 2); expect(a.apply(100, 20).axis).toBe('x');
    expect(a.apply(110, 40)).toMatchObject({ x: 110, y: 40, axis: null });
  });
});
