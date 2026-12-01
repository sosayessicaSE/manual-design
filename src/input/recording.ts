import { Hand, HandFrame, InputProvider, Vec3 } from './types';

/**
 * Hand-data recordings: landmark streams only (no video, no images), so they are small
 * and contain nothing identifying beyond hand shape. Used to replay real tracking noise
 * in tests and the benchmark, and to reproduce bugs exactly.
 */
export interface RecordingMark { t: number; type: string; [k: string]: unknown }
export interface Recording {
  format: 'manual-design-hands';
  version: 1;
  createdAt: string;
  provider: string;
  screen: { w: number; h: number };
  /** Gesture settings in effect while recording (for reference). */
  settings?: unknown;
  frames: { t: number; hands: { h: 'L' | 'R'; s: number; i: number[]; w: number[] }[] }[];
  /** Events and ground truth, e.g. precision-test targets and results. */
  marks: RecordingMark[];
}

const flat = (pts: Vec3[], d: number) => pts.flatMap(p => [+(p.x.toFixed(d)), +(p.y.toFixed(d)), +(p.z.toFixed(d))]);
const unflat = (a: number[]): Vec3[] => { const o: Vec3[] = []; for (let k = 0; k + 2 < a.length; k += 3) o.push({ x: a[k], y: a[k + 1], z: a[k + 2] }); return o; };

export class Recorder {
  private rec: Recording;
  private t0?: number;
  constructor(provider: string, screen: { w: number; h: number }, settings?: unknown) {
    this.rec = { format: 'manual-design-hands', version: 1, createdAt: new Date().toISOString(), provider, screen, settings, frames: [], marks: [] };
  }
  add(f: HandFrame) {
    this.t0 ??= f.t;
    this.rec.frames.push({
      t: Math.round((f.t - this.t0) * 10) / 10,
      hands: f.hands.map(h => ({ h: h.handedness === 'Left' ? 'L' : 'R', s: +h.score.toFixed(3), i: flat(h.image, 5), w: flat(h.world, 5) })),
    });
  }
  mark(t: number, type: string, data: Record<string, unknown> = {}) { this.rec.marks.push({ ...data, t: Math.round((t - (this.t0 ?? t)) * 10) / 10, type }); }
  get frameCount() { return this.rec.frames.length; }
  get durationMs() { const f = this.rec.frames; return f.length ? f[f.length - 1].t : 0; }
  finish(): Recording { return this.rec; }
}

export function parseRecording(json: string | unknown): Recording {
  const r = (typeof json === 'string' ? JSON.parse(json) : json) as Recording;
  if (r?.format !== 'manual-design-hands' || r.version !== 1 || !Array.isArray(r.frames)) throw new Error('Not a Manual Design hand recording');
  // reject malformed frames up front, so replay can't crash halfway on a missing landmark
  for (const f of r.frames) {
    if (typeof f?.t !== 'number' || !Array.isArray(f.hands)) throw new Error('Damaged hand recording (bad frame)');
    for (const h of f.hands) if (!Array.isArray(h?.i) || h.i.length !== 63 || !Array.isArray(h.w) || (h.w.length !== 63 && h.w.length !== 0)) throw new Error('Damaged hand recording (bad hand landmarks)');
  }
  if (!Array.isArray(r.marks)) r.marks = [];
  return r;
}

export function decodeFrame(f: Recording['frames'][number], tOffset = 0): HandFrame {
  return {
    t: f.t + tOffset,
    hands: f.hands.map((h): Hand => ({ handedness: h.h === 'L' ? 'Left' : 'Right', score: h.s, image: unflat(h.i), world: unflat(h.w) })),
  };
}

export function* frames(r: Recording): Generator<HandFrame> { for (const f of r.frames) yield decodeFrame(f); }

/** Plays a recording back in real time, as if it were a live tracker. */
export class RecordingProvider implements InputProvider {
  readonly name: string;
  private timer = 0;
  constructor(private rec: Recording, private loop = false) { this.name = `Recording (${rec.provider})`; }
  async start(onFrame: (f: HandFrame) => void) {
    let i = 0; let start = performance.now();
    const tick = () => {
      const now = performance.now() - start;
      while (i < this.rec.frames.length && this.rec.frames[i].t <= now) onFrame(decodeFrame(this.rec.frames[i++], start));
      if (i >= this.rec.frames.length) { if (!this.loop) return; i = 0; start = performance.now(); }
      this.timer = requestAnimationFrame(tick);
    };
    tick();
  }
  stop() { cancelAnimationFrame(this.timer); }
}
