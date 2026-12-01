import { describe, expect, it } from 'vitest';
import { GestureEngine, GestureState } from '../src/gesture/engine';
import { frame, HandPose, NOISE, NoiseModel, rng } from './sim';

// Regression tests from the simulated-hand benchmark (scripts/bench.ts).
function sim(fps: number, noise: NoiseModel, seed = 1) {
  const e = new GestureEngine(1920, 1080); const r = rng(seed); let t = 0;
  return { e, step: (p: HandPose[]) => e.update(frame((t += 1000 / fps), p, noise, r)) };
}
const R = (x: number, gap: number, extra: Partial<HandPose> = {}): HandPose => ({ x, y: 0.5, gap, ...extra });
const L = (gap: number, extra: Partial<HandPose> = {}): HandPose => ({ x: 0.25, y: 0.55, gap, handedness: 'Left', ...extra });

describe('robustness with noisy tracking', () => {
  it('a loose pinch in poor light does not stutter (drag rarely paused)', () => {
    const s = sim(30, NOISE.poor, 3); let frozen = 0;
    for (let i = 0; i < 30; i++) s.step([R(0.5, 0.9)]);
    for (let i = 0; i < 30; i++) s.step([R(0.5, 0.2)]);
    for (let i = 0; i < 600; i++) if (s.step([R(0.5 + 0.08 * Math.sin(i / 50), 0.2)]).frozen) frozen++;
    expect(frozen / 600).toBeLessThan(0.05); // was ~70% before the rewind-on-release change
  });

  it('handedness label flicker with two hands never makes the pointer jump to the other hand', () => {
    const s = sim(60, { ...NOISE.poor, labelFlip: 0.05 }, 7);
    for (let i = 0; i < 60; i++) s.step([R(0.6, 0.9), L(0.6)]);
    for (let i = 0; i < 60; i++) s.step([R(0.6, 0.1), L(0.6)]);
    let prev = NaN, maxJump = 0, ups = 0;
    for (let i = 0; i < 600; i++) {
      const st = s.step([R(0.6, 0.1), L(0.6)]);
      ups += st.events.filter(e => e.type === 'up').length;
      if (!Number.isNaN(prev)) maxJump = Math.max(maxJump, Math.abs(st.x - prev)); prev = st.x;
    }
    expect(maxJump).toBeLessThan(10); // was 500-750px
    expect(ups).toBe(0);
  });

  it('motion during a tracking dropout is not applied as a jump', () => {
    const s = sim(60, NOISE.none);
    for (let i = 0; i < 60; i++) s.step([R(0.4, 0.9)]);
    for (let i = 0; i < 30; i++) s.step([R(0.4, 0.1)]);
    let x = 0.4, last!: GestureState;
    for (let i = 0; i < 30; i++) { x += 0.002; last = s.step([R(x, 0.1)]); }
    for (let i = 0; i < 9; i++) s.step([]);
    const after = s.step([R(x + 0.02, 0.1)]);
    expect(Math.abs(after.x - last.x)).toBeLessThan(3);
    expect(after.phase).toBe('drag');
  });

  it('fine mode stays on steadily while the other hand is held open', () => {
    const s = sim(60, NOISE.poor, 9); let toggles = 0, prev: boolean | undefined;
    for (let i = 0; i < 60; i++) s.step([R(0.6, 0.9)]);
    for (let i = 0; i < 30; i++) s.step([R(0.6, 0.1)]);
    for (let i = 0; i < 600; i++) {
      const st = s.step([R(0.6, 0.1), L(0.9, { open: true })]);
      if (i > 20) { if (prev !== undefined && st.fine !== prev) toggles++; prev = st.fine; }
    }
    expect(prev).toBe(true);
    expect(toggles).toBe(0);
  });

  it('pinch engages within ~70ms at 30fps with no false pinches while hovering', () => {
    const s = sim(30, NOISE.typical, 2); let downs = 0;
    for (let i = 0; i < 600; i++) downs += s.step([R(0.5 + 0.05 * Math.sin(i / 40), 0.4)]).events.filter(e => e.type === 'down').length;
    expect(downs).toBe(0);
    const c = sim(30, NOISE.none); for (let i = 0; i < 30; i++) c.step([R(0.5, 0.9)]);
    let crossed = -1, pressed = -1;
    for (let i = 0; i < 30; i++) { const g = Math.max(0.1, 0.9 - (0.8 * i) / 5); const st = c.step([R(0.5, g)]);
      if (crossed < 0 && g < 0.28) crossed = i; if (pressed < 0 && st.events.some(e => e.type === 'down')) pressed = i; }
    expect((pressed - crossed) * 33.3).toBeLessThanOrEqual(70);
  });

  it('a fast swipe of the pointer hand is still followed (not mistaken for the other hand)', () => {
    const s = sim(30, NOISE.typical, 4);
    for (let i = 0; i < 30; i++) s.step([R(0.2, 0.9)]);
    let st!: GestureState;
    for (let i = 0; i < 8; i++) st = s.step([R(0.2 + i * 0.08, 0.9)]); // ~2.4 camera-widths/s
    for (let i = 0; i < 20; i++) st = s.step([R(0.76, 0.9)]);
    expect(st.phase).toBe('hover');
    expect(st.x).toBeGreaterThan(1300);
  });
});
