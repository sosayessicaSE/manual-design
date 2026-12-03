import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, GestureEngine, GestureEvent } from '../src/gesture/engine';
import { computeCalibration, sampleFrame, MIN_CALIBRATION_SAMPLES } from '../src/gesture/calibration';
import { parseRecording, Recorder } from '../src/input/recording';
import { fakeHand } from './helpers';
import { frame, HandPose, NOISE, rng } from './sim';

function sim() {
  const e = new GestureEngine(1920, 1080); const r = rng(1); let t = 0;
  const events: GestureEvent['type'][] = [];
  const step = (p: HandPose[]) => { const s = e.update(frame((t += 33), p, NOISE.none, r)); events.push(...s.events.map(x => x.type)); return s; };
  return { e, step, events };
}
const R = (gap: number): HandPose => ({ x: 0.6, y: 0.5, gap });
const L = (gap: number, x = 0.3): HandPose => ({ x, y: 0.5, gap, handedness: 'Left' });

describe('gesture event lifecycle', () => {
  it('closes an open two-hand scale when tracking is lost mid-scale', () => {
    const s = sim();
    for (let i = 0; i < 30; i++) s.step([R(0.9), L(0.9)]);
    for (let i = 0; i < 15; i++) s.step([R(0.1), L(0.9)]);
    for (let i = 0; i < 15; i++) s.step([R(0.1), L(0.1)]);
    expect(s.events).toContain('scale-start');
    for (let i = 0; i < 20; i++) s.step([]);
    const end = s.events.lastIndexOf('scale-end'), up = s.events.lastIndexOf('up');
    expect(end).toBeGreaterThan(-1);
    expect(end).toBeLessThan(up); // scale-end comes before up
  });

  it('closes an open two-hand scale when the pointer hand lets go first', () => {
    const s = sim();
    for (let i = 0; i < 30; i++) s.step([R(0.9), L(0.9)]);
    for (let i = 0; i < 15; i++) s.step([R(0.1), L(0.9)]);
    for (let i = 0; i < 15; i++) s.step([R(0.1), L(0.1)]);
    for (let i = 0; i < 15; i++) s.step([R(0.9), L(0.1)]);
    expect(s.events.filter(x => x === 'scale-start').length).toBe(s.events.filter(x => x === 'scale-end').length);
    expect(s.events.at(-1)).toBe('up');
  });

  it('engines do not share or mutate the default settings', () => {
    const a = new GestureEngine(100, 100), b = new GestureEngine(100, 100);
    a.s.thresholds.engage = 0.5; a.s.filter.minCutoff = 2;
    expect(b.s.thresholds.engage).toBe(DEFAULT_SETTINGS.thresholds.engage);
    expect(DEFAULT_SETTINGS.thresholds.engage).not.toBe(0.5);
    expect(DEFAULT_SETTINGS.filter.minCutoff).not.toBe(2);
  });
});

describe('calibration', () => {
  const samples = (ratio: number, n: number) => Array.from({ length: n }, () => ({ ratio, x: 500, y: 500 }));
  it('refuses to calibrate when the hand was barely visible in a step', () => {
    expect(() => computeCalibration(samples(0.85, 60), samples(0.1, 3), DEFAULT_SETTINGS)).toThrow(/visible/);
    expect(() => computeCalibration([], samples(0.1, 60), DEFAULT_SETTINGS)).toThrow(/visible/);
    expect(() => computeCalibration(samples(0.85, MIN_CALIBRATION_SAMPLES), samples(0.1, MIN_CALIBRATION_SAMPLES), DEFAULT_SETTINGS)).not.toThrow();
  });
  it('never samples the other hand when both are in view', () => {
    const left = fakeHand(0.3, 0.5, 0.9, { handedness: 'Left' });
    expect(sampleFrame({ t: 0, hands: [left, left] }, 'Right', 100, 100)).toBeNull();
    expect(sampleFrame({ t: 0, hands: [left] }, 'Right', 100, 100)).not.toBeNull(); // single hand: label may just be flickering
  });
});

describe('recording validation', () => {
  it('rejects a recording with damaged landmarks instead of crashing during replay', () => {
    const rec = new Recorder('test', { w: 100, h: 100 });
    rec.add({ t: 0, hands: [fakeHand(0.5, 0.5, 0.9)] });
    const good = rec.finish();
    expect(() => parseRecording(JSON.stringify(good))).not.toThrow();
    const bad = structuredClone(good); bad.frames[0].hands[0].i = bad.frames[0].hands[0].i.slice(0, 30);
    expect(() => parseRecording(bad)).toThrow(/Damaged/);
  });
});

describe('hand leaves the camera view mid-drag', () => {
  it('drops the element where it was last placed (no snap back) and says why', () => {
    const e = new GestureEngine(1920, 1080); const r = rng(1); let t = 0;
    const step = (p: HandPose[]) => e.update(frame((t += 33), p, NOISE.none, r));
    for (let i = 0; i < 30; i++) step([R(0.9)]);
    const down = (() => { for (let i = 0; i < 15; i++) { const d = step([R(0.1)]).events.find(x => x.type === 'down'); if (d) return d; } })()!;
    let x = 0.6, last = { x: 0, y: 0 };
    for (let i = 0; i < 30; i++) { x += 0.003; const m = step([{ x, y: 0.5, gap: 0.1 }]).events.find(ev => ev.type === 'move'); if (m) last = m; }
    expect(last.x - down.x).toBeGreaterThan(50); // it really moved
    let up: GestureEvent | undefined;
    for (let i = 0; i < 20 && !up; i++) up = step([]).events.find(ev => ev.type === 'up');
    expect(up?.reason).toBe('lost');
    expect(up!.x).toBeCloseTo(last.x, 6);
    expect(up!.y).toBeCloseTo(last.y, 6);
  });

  it('marks a normal finger release as a release', () => {
    const s = sim();
    for (let i = 0; i < 30; i++) s.step([R(0.9)]);
    for (let i = 0; i < 15; i++) s.step([R(0.1)]);
    let up: GestureEvent | undefined;
    for (let i = 0; i < 15 && !up; i++) up = s.step([R(0.9)]).events.find(ev => ev.type === 'up');
    expect(up?.reason).toBe('release');
  });
});
