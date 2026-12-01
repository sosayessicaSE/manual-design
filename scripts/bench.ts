/**
 * Simulated-hand benchmark for the gesture engine. Run: npx tsx scripts/bench.ts
 * Uses a noise model approximating MediaPipe at 720p (see tests/sim.ts).
 */
import { GestureEngine, GestureState } from '../src/gesture/engine';
import { frame, HandPose, NOISE, NoiseModel, rng } from '../tests/sim';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { parseRecording } from '../src/input/recording';
import { analyze } from './analyze';

// `npm run bench -- recording.json` adds a column using the noise measured in your own recording
const models: Record<string, NoiseModel> = { typical: NOISE.typical, poor: NOISE.poor };
const fpsOf: Record<string, number[]> = { typical: [30, 60], poor: [30, 60] };
for (const file of process.argv.slice(2)) {
  const a = analyze(parseRecording(readFileSync(file, 'utf8')));
  const name = basename(file, '.json');
  models[name] = a.noiseModel; fpsOf[name] = [Math.round(a.fps)];
  console.log(`${name}: measured noise ${JSON.stringify(a.noiseModel)} at ${a.fps.toFixed(0)} fps`);
}

const W = 1920, H = 1080;
type Row = Record<string, string | number>;
const rows: Row[] = [];
const fmt = (v: number, d = 1) => (Number.isFinite(v) ? v.toFixed(d) : String(v));
const pct = (a: number[], p: number) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))] ?? NaN; };

function sim(fps: number, noise: NoiseModel, seed = 1) {
  const e = new GestureEngine(W, H); const r = rng(seed); let t = 0; const dt = 1000 / fps;
  const step = (poses: HandPose[]) => e.update(frame((t += dt), poses, noise, r));
  return { e, step, get t() { return t; }, dt };
}

for (const [nName, noise] of Object.entries(models)) {
  for (const fps of fpsOf[nName]) {
    const tag = `${nName} ${fps}fps`;
    // A. hover jitter
    { const s = sim(fps, noise); const xs: GestureState[] = [];
      for (let i = 0; i < fps * 4; i++) { const st = s.step([{ x: 0.5, y: 0.5, gap: 0.9 }]); if (i > fps) xs.push(st); }
      const mx = xs.reduce((a, b) => a + b.x, 0) / xs.length, my = xs.reduce((a, b) => a + b.y, 0) / xs.length;
      const d = xs.map(p => Math.hypot(p.x - mx, p.y - my));
      rows.push({ test: 'A hover jitter p95 (px)', [tag]: fmt(pct(d, 0.95), 2) }); }
    // B. false pinches while hovering (open + half-open)
    for (const gap of [0.9, 0.5, 0.4]) { const s = sim(fps, noise, 2); let n = 0;
      for (let i = 0; i < fps * 20; i++) n += s.step([{ x: 0.5 + 0.05 * Math.sin(i / 40), y: 0.5, gap }]).events.filter(e => e.type === 'down').length;
      rows.push({ test: `B false pinches /20s, gap ${gap}`, [tag]: n }); }
    // C. false releases while holding pinch
    for (const gap of [0.12, 0.2]) { const s = sim(fps, noise, 3); let n = 0;
      for (let i = 0; i < fps; i++) s.step([{ x: 0.5, y: 0.5, gap: 0.9 }]);
      for (let i = 0; i < fps; i++) s.step([{ x: 0.5, y: 0.5, gap }]);
      let frozen = 0, total = 0;
      for (let i = 0; i < fps * 20; i++) { const st = s.step([{ x: 0.5 + 0.08 * Math.sin(i / 50), y: 0.5, gap }]); n += st.events.filter(e => e.type === 'up').length; if (st.frozen) frozen++; total++; }
      rows.push({ test: `C false releases /20s, gap ${gap}`, [tag]: n });
      rows.push({ test: `C drag frozen % of time, gap ${gap}`, [tag]: fmt((100 * frozen) / total) }); }
    // D. pointer displacement at press, several hand poses
    for (const [label, extra] of [['upright', {}], ['far (0.5x)', { scale: 0.5 }], ['rotated 35°', { rot: 0.6 }]] as const) {
      const errs: number[] = [];
      for (let k = 0; k < 20; k++) { const s = sim(fps, noise, 10 + k); const pre: GestureState[] = [];
        for (let i = 0; i < fps * 1.5; i++) { const st = s.step([{ x: 0.5, y: 0.5, gap: 0.9, ...extra }]); if (i > fps) pre.push(st); }
        const px = pre.reduce((a, b) => a + b.x, 0) / pre.length, py = pre.reduce((a, b) => a + b.y, 0) / pre.length;
        const n = Math.round(fps * 0.15); let down: any;
        for (let i = 0; i < n + fps * 0.3; i++) { const st = s.step([{ x: 0.5, y: 0.5, gap: Math.max(0.1, 0.9 - (0.8 * i) / n), ...extra }]); down ??= st.events.find(e => e.type === 'down'); }
        if (down) errs.push(Math.hypot(down.x - px, down.y - py)); else errs.push(NaN); }
      rows.push({ test: `D press displacement median (px), ${label}`, [tag]: fmt(pct(errs, 0.5)) });
    }
    // E. release nudge
    { const errs: number[] = [];
      for (let k = 0; k < 20; k++) { const s = sim(fps, noise, 40 + k);
        for (let i = 0; i < fps; i++) s.step([{ x: 0.5, y: 0.5, gap: 0.9 }]);
        let st!: GestureState; for (let i = 0; i < fps; i++) st = s.step([{ x: 0.5, y: 0.5, gap: 0.1 }]);
        const held = { x: st.x, y: st.y }; const n = Math.round(fps * 0.15); let up: any;
        for (let i = 0; i < n + fps * 0.3; i++) { const g = Math.min(0.9, 0.1 + (0.8 * i) / n); const s2 = s.step([{ x: 0.5 + 0.01 * Math.min(1, i / n), y: 0.5 + 0.006 * Math.min(1, i / n), gap: g }]); up ??= s2.events.find(e => e.type === 'up'); }
        errs.push(up ? Math.hypot(up.x - held.x, up.y - held.y) : NaN); }
      rows.push({ test: 'E release nudge median (px)', [tag]: fmt(pct(errs, 0.5)) }); }
    // F. hover latency: step and ramp
    { const s = sim(fps, NOISE.none); for (let i = 0; i < fps; i++) s.step([{ x: 0.4, y: 0.5, gap: 0.9 }]);
      const a = s.step([{ x: 0.4, y: 0.5, gap: 0.9 }]).x; let tt = NaN; const t0 = s.t; let b = 0;
      for (let i = 0; i < fps * 2; i++) { const st = s.step([{ x: 0.5, y: 0.5, gap: 0.9 }]); if (!b) b = st.x; }
      const s2 = sim(fps, NOISE.none); for (let i = 0; i < fps; i++) s2.step([{ x: 0.4, y: 0.5, gap: 0.9 }]);
      const target = a + ((0.1) / (1 - 2 * 0.12)) * W; const t1 = s2.t;
      for (let i = 0; i < fps * 2; i++) { const st = s2.step([{ x: 0.5, y: 0.5, gap: 0.9 }]); if (Number.isNaN(tt) && st.x - a >= 0.9 * (target - a)) tt = s2.t - t1; }
      rows.push({ test: 'F hover step latency to 90% (ms)', [tag]: fmt(tt, 0) }); void t0; void b;
      // ramp at 0.3 image-width/s (~760 px/s)
      const s3 = sim(fps, NOISE.none); let lag = 0;
      for (let i = 0; i < fps * 2; i++) { const x = 0.3 + 0.3 * (i / fps) * 0.5; const st = s3.step([{ x, y: 0.5, gap: 0.9 }]); if (i === fps * 2 - 1) { const ideal = ((x - 0.06 - 0.12) / 0.76) * W; lag = ideal - st.x; } }
      rows.push({ test: 'F hover ramp lag at ~380px/s (px)', [tag]: fmt(lag, 0) }); }
    // G. engage latency: time from true gap crossing engage threshold to press
    { const s = sim(fps, NOISE.none); for (let i = 0; i < fps; i++) s.step([{ x: 0.5, y: 0.5, gap: 0.9 }]);
      const n = Math.round(fps * 0.15); let tc = NaN, tp = NaN;
      for (let i = 0; i < n + fps; i++) { const g = Math.max(0.1, 0.9 - (0.8 * i) / n); const st = s.step([{ x: 0.5, y: 0.5, gap: g }]);
        if (Number.isNaN(tc) && g < 0.28) tc = s.t; if (Number.isNaN(tp) && st.events.some(e => e.type === 'down')) tp = s.t; }
      rows.push({ test: 'G pinch engage latency (ms)', [tag]: fmt(tp - tc, 0) }); }
    // H. tracking dropout mid-drag: hand vanishes 150ms while moving, reappears further along
    { const s = sim(fps, NOISE.none); for (let i = 0; i < fps; i++) s.step([{ x: 0.4, y: 0.5, gap: 0.9 }]);
      for (let i = 0; i < fps * 0.5; i++) s.step([{ x: 0.4, y: 0.5, gap: 0.1 }]);
      let x = 0.4, last!: GestureState;
      for (let i = 0; i < fps * 0.5; i++) { x += 0.002; last = s.step([{ x, y: 0.5, gap: 0.1 }]); }
      const before = last.x; const gapN = Math.round(fps * 0.15);
      for (let i = 0; i < gapN; i++) { x += 0.002; s.step([]); }
      x += 0.002; const after = s.step([{ x, y: 0.5, gap: 0.1 }]);
      rows.push({ test: 'H element jump on re-acquire after 150ms dropout (px)', [tag]: fmt(after.x - before, 0) }); }
    // I. two hands visible, handedness label flicker during a drag
    { const s = sim(fps, { ...noise, labelFlip: 0.05 }, 7); let jumps = 0, maxJump = 0, ups = 0;
      for (let i = 0; i < fps; i++) s.step([{ x: 0.6, y: 0.5, gap: 0.9 }, { x: 0.25, y: 0.55, gap: 0.6, handedness: 'Left' }]);
      for (let i = 0; i < fps; i++) s.step([{ x: 0.6, y: 0.5, gap: 0.1 }, { x: 0.25, y: 0.55, gap: 0.6, handedness: 'Left' }]);
      let prev = NaN;
      for (let i = 0; i < fps * 10; i++) { const st = s.step([{ x: 0.6, y: 0.5, gap: 0.1 }, { x: 0.25, y: 0.55, gap: 0.6, handedness: 'Left' }]);
        ups += st.events.filter(e => e.type === 'up').length; if (!Number.isNaN(prev)) { const j = Math.abs(st.x - prev); maxJump = Math.max(maxJump, j); if (j > 20) jumps++; } prev = st.x; }
      rows.push({ test: 'I label flicker (5%): jumps >20px /10s', [tag]: jumps });
      rows.push({ test: 'I label flicker: max jump (px)', [tag]: fmt(maxJump, 0) });
      rows.push({ test: 'I label flicker: spurious releases', [tag]: ups }); }
    // K. fine-adjust flicker: other hand held open during a drag
    { const s = sim(fps, noise, 9); let toggles = 0, prev = false, onFrames = 0, total = 0;
      for (let i = 0; i < fps; i++) s.step([{ x: 0.6, y: 0.5, gap: 0.9 }]);
      for (let i = 0; i < fps * 0.5; i++) s.step([{ x: 0.6, y: 0.5, gap: 0.1 }]);
      for (let i = 0; i < fps * 10; i++) { const st = s.step([{ x: 0.6, y: 0.5, gap: 0.1 }, { x: 0.25, y: 0.55, gap: 0.9, open: true, handedness: 'Left' }]);
        if (i > fps * 0.3) { if (st.fine !== prev) toggles++; total++; if (st.fine) onFrames++; } prev = st.fine; }
      rows.push({ test: 'K fine mode: % on while off-hand open', [tag]: fmt((100 * onFrames) / total) });
      rows.push({ test: 'K fine mode: toggles /10s (want 0)', [tag]: toggles }); }
    // L. two-hand scale jitter: both hands pinched and held still
    { const s = sim(fps, noise, 11); const sc: number[] = [];
      for (let i = 0; i < fps; i++) s.step([{ x: 0.6, y: 0.5, gap: 0.9 }, { x: 0.3, y: 0.5, gap: 0.9, handedness: 'Left' }]);
      for (let i = 0; i < fps * 0.5; i++) s.step([{ x: 0.6, y: 0.5, gap: 0.1 }, { x: 0.3, y: 0.5, gap: 0.9, handedness: 'Left' }]);
      for (let i = 0; i < fps * 5; i++) { const st = s.step([{ x: 0.6, y: 0.5, gap: 0.1 }, { x: 0.3, y: 0.5, gap: 0.1, handedness: 'Left' }]);
        const ev = st.events.find(e => e.type === 'scale'); if (ev && i > fps) sc.push(ev.scale!); }
      const spread = sc.length ? Math.max(...sc) - Math.min(...sc) : NaN;
      rows.push({ test: 'L two-hand scale jitter: size wobble on a 300px box (px)', [tag]: fmt(spread * 300, 1) }); }
    // J. closed-loop drag task (simulated user), normal vs fine on approach
    for (const useFine of [false, true]) { const errs: number[] = [], times: number[] = [];
      for (let k = 0; k < 15; k++) { const s = sim(fps, noise, 100 + k); const r = rng(500 + k);
        let hx = 0.3, hy = 0.4; for (let i = 0; i < fps; i++) s.step([{ x: hx, y: hy, gap: 0.9 }]);
        let st!: GestureState; for (let i = 0; i < fps * 0.4; i++) st = s.step([{ x: hx, y: hy, gap: 0.1 }]);
        const goal = { x: st.x + 600 + k * 7, y: st.y + 150 - k * 5 }; const t0 = s.t; let settle = 0;
        for (let i = 0; i < fps * 8; i++) {
          const ex = goal.x - st.x, ey = goal.y - st.y, dist = Math.hypot(ex, ey);
          // user moves hand proportionally toward goal with motor noise (tremor ~0.0008)
          const kgain = 0.0009 * (30 / fps);
          // hand speed capped at ~1 camera-width per second (a brisk but realistic movement)
          const cap = 1 / fps; let vx = kgain * ex / 1.5, vy = kgain * ey / 1.5; const v = Math.hypot(vx, vy); if (v > cap) { vx *= cap / v; vy *= cap / v; }
          hx += vx + r.g() * 0.0004; hy += vy + r.g() * 0.0004;
          const fine = useFine && dist < 25;
          s.e.forceFine = fine;
          st = s.step([{ x: hx, y: hy, gap: 0.1 }]);
          if (dist < 1.0) settle++; else settle = 0;
          if (settle > fps * 0.2) break;
        }
        // release cleanly
        let up: any; for (let i = 0; i < fps * 0.5; i++) { const g = Math.min(0.9, 0.1 + i * 0.1); const s2 = s.step([{ x: hx, y: hy, gap: g }]); up ??= s2.events.find(e => e.type === 'up'); }
        errs.push(up ? Math.hypot(up.x - goal.x, up.y - goal.y) : NaN); times.push((s.t - t0) / 1000); }
      rows.push({ test: `J drag-to-target error median/p90 (px)${useFine ? ', fine near target' : ''}`, [tag]: `${fmt(pct(errs, 0.5))} / ${fmt(pct(errs, 0.9))}` });
      rows.push({ test: `J drag-to-target time median (s)${useFine ? ', fine' : ''}`, [tag]: fmt(pct(times, 0.5)) });
    }
  }
}
// merge rows by test
const merged = new Map<string, Row>();
for (const r of rows) { const m = merged.get(r.test as string) ?? { test: r.test }; Object.assign(m, r); merged.set(r.test as string, m); }
console.table([...merged.values()]);
