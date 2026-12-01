import { Recording, frames } from '../src/input/recording';
import { HandFrame, LM } from '../src/input/types';
import { pinchRatio } from '../src/gesture/pinch';
import { GestureEngine, GestureSettings } from '../src/gesture/engine';
import type { NoiseModel } from '../tests/sim';

const median = (a: number[]) => { const s = [...a].sort((p, q) => p - q); return s.length ? s[Math.floor(s.length / 2)] : NaN; };
const mad = (a: number[]) => { const m = median(a); return median(a.map(v => Math.abs(v - m))) * 1.4826; }; // robust std
const palm = (h: HandFrame['hands'][number]) => { const ids: number[] = [LM.WRIST, LM.INDEX_MCP, LM.MIDDLE_MCP, LM.RING_MCP, LM.PINKY_MCP]; return { x: ids.reduce((s, i) => s + h.image[i].x, 0) / 5, y: ids.reduce((s, i) => s + h.image[i].y, 0) / 5 }; };

export interface Analysis {
  frames: number; durationS: number; fps: number;
  dropoutRate: number; labelFlipRate: number;
  /** Robust per-landmark noise estimate in normalized image units (0.001 ≈ 1.3px on a 1280px camera). */
  imgNoise: number;
  /** Noise of the pinch ratio (fraction of palm size). */
  ratioNoise: number;
  noiseModel: NoiseModel;
  engine: { presses: number; frozenPct: number; maxDragJumpPx: number; fineToggles: number };
  marks: Record<string, number>;
}

/**
 * Estimates the noise of a real recording, using second differences (x[t-1] - 2x[t] + x[t+1])
 * so that real hand motion largely cancels out and mostly sensor noise is left.
 */
export function analyze(rec: Recording, settings?: Partial<GestureSettings>): Analysis {
  const fs = [...frames(rec)];
  const dts: number[] = []; for (let i = 1; i < fs.length; i++) dts.push(fs[i].t - fs[i - 1].t);
  const fps = 1000 / median(dts);
  let present = 0, dropped = 0, flips = 0, pairs = 0, lastSeen = -Infinity;
  let prev: { x: number; y: number; h: string } | undefined;
  const track: { x: number; y: number; r: number }[] = [];
  for (const f of fs) {
    if (!f.hands.length) { if (f.t - lastSeen < 300) dropped++; track.length && track.push({ x: NaN, y: NaN, r: NaN }); prev = undefined; continue; }
    present++; lastSeen = f.t;
    // follow the hand nearest to the previous one
    let h = f.hands[0];
    if (prev && f.hands.length > 1) { const d = (q: typeof h) => { const c = palm(q); return Math.hypot(c.x - prev!.x, c.y - prev!.y); }; h = f.hands.reduce((a, b) => (d(a) <= d(b) ? a : b)); }
    const c = palm(h);
    if (prev) { pairs++; if (prev.h !== h.handedness) flips++; }
    prev = { ...c, h: h.handedness };
    track.push({ ...c, r: pinchRatio(h) });
  }
  const dd = (k: 'x' | 'y' | 'r') => { const o: number[] = []; for (let i = 1; i + 1 < track.length; i++) { const v = track[i - 1][k] - 2 * track[i][k] + track[i + 1][k]; if (Number.isFinite(v)) o.push(v); } return o; };
  // var(x[t-1]-2x[t]+x[t+1]) = 6σ² for white noise; palm centre averages 5 landmarks (σ/√5)
  const palmNoise = (mad(dd('x')) + mad(dd('y'))) / 2 / Math.sqrt(6);
  const imgNoise = palmNoise * Math.sqrt(5);
  const ratioNoise = mad(dd('r')) / Math.sqrt(6);

  const e = new GestureEngine(rec.screen.w, rec.screen.h, settings);
  let presses = 0, frozen = 0, dragFrames = 0, maxJump = 0, fineToggles = 0, prevFine = false, prevDrag: { x: number; y: number } | undefined;
  for (const f of fs) {
    const s = e.update(f);
    presses += s.events.filter(ev => ev.type === 'down').length;
    if (s.phase === 'drag') { dragFrames++; if (s.frozen) frozen++; if (prevDrag) maxJump = Math.max(maxJump, Math.hypot(s.x - prevDrag.x, s.y - prevDrag.y)); prevDrag = { x: s.x, y: s.y }; } else prevDrag = undefined;
    if (s.fine !== prevFine) fineToggles++; prevFine = s.fine;
  }
  const marks: Record<string, number> = {};
  for (const m of rec.marks) marks[m.type] = (marks[m.type] ?? 0) + 1;
  const dropoutRate = present ? dropped / (present + dropped) : 0, labelFlipRate = pairs ? flips / 2 / pairs : 0; // a one-frame flip shows as two label changes
  return {
    frames: fs.length, durationS: (fs.at(-1)?.t ?? 0) / 1000, fps, dropoutRate, labelFlipRate, imgNoise, ratioNoise,
    // world noise isn't observable separately; ratio noise ≈ combined, so attribute it to world landmarks
    noiseModel: { img: imgNoise, world: Math.max(0, ratioNoise * 0.1 * 1.2), dropout: dropoutRate, labelFlip: labelFlipRate },
    engine: { presses, frozenPct: dragFrames ? (100 * frozen) / dragFrames : 0, maxDragJumpPx: maxJump, fineToggles },
    marks,
  };
}
