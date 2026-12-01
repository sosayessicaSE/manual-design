import { Hand, LM, Vec3 } from '../input/types';
import { OneEuro } from './oneEuro';

const d3 = (a: Vec3, b: Vec3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const d2 = (a: Vec3, b: Vec3) => Math.hypot(a.x - b.x, a.y - b.y);

function ratioWith(p: Vec3[], d: (a: Vec3, b: Vec3) => number) {
  const palm = (d(p[LM.WRIST], p[LM.MIDDLE_MCP]) + d(p[LM.INDEX_MCP], p[LM.PINKY_MCP])) / 2;
  return d(p[LM.THUMB_TIP], p[LM.INDEX_TIP]) / Math.max(palm, 1e-6);
}

/**
 * Pinch openness as a ratio of thumb-index gap to palm size. Both lengths come from
 * the same hand, so the value does not depend on distance to the camera.
 * ~0.1 = touching, ~0.8+ = wide open.
 *
 * Two independent estimates are fused: the metric 3D world landmarks (robust when
 * the thumb is hidden behind the index in the camera view) and the 2D image
 * landmarks (less noisy). Averaging them cuts the noise by roughly a third in
 * simulation compared to world landmarks alone.
 */
export function pinchRatio(h: Hand): number {
  const img = ratioWith(h.image, d2);
  if (h.world.length !== 21) return img;
  return (ratioWith(h.world, d3) + img) / 2;
}

/** True when the four fingers are extended (open palm), used for the fine-adjust clutch. */
export function isOpenPalm(h: Hand): boolean {
  const w = h.world.length === 21 ? h.world : h.image;
  const wrist = w[LM.WRIST];
  const ext = (tip: number, pip: number) => d3(w[tip], wrist) > d3(w[pip], wrist) * 1.15;
  const n = [ext(LM.INDEX_TIP, LM.INDEX_PIP), ext(LM.MIDDLE_TIP, LM.MIDDLE_PIP),
    ext(LM.RING_TIP, LM.RING_PIP), ext(LM.PINKY_TIP, LM.PINKY_PIP)].filter(Boolean).length;
  return n >= 4 && pinchRatio(h) > 0.5;
}

export interface PinchThresholds {
  /** Ratio below which a pinch engages. */
  engage: number;
  /** Ratio above which a pinch releases (must be > engage: hysteresis band). */
  release: number;
  /** Ratio of a relaxed open hand (for the progress ring). */
  open: number;
  /** Ratio must stay below `engage` this long before the pinch counts (ms). */
  engageDwellMs: number;
  /** Ratio must stay above `release` this long before release counts (ms). */
  releaseDwellMs: number;
}

export const DEFAULT_THRESHOLDS: PinchThresholds = {
  engage: 0.28, release: 0.42, open: 0.85, engageDwellMs: 30, releaseDwellMs: 50,
};

export type PinchPhase = 'open' | 'pinched';

/**
 * Pinch state machine with hysteresis + dwell. Exposes `holding` = the hand is in
 * the hysteresis band while pinched (starting to open). The engine freezes drag
 * movement while holding, so opening the fingers never nudges the element.
 */
export class PinchDetector {
  phase: PinchPhase = 'open';
  ratio = 1;
  private below?: number; // time ratio first went below engage
  private above?: number; // time ratio first went above release
  private smooth = new OneEuro({ minCutoff: 4, beta: 3, dCutoff: 1 });
  constructor(public th: PinchThresholds = { ...DEFAULT_THRESHOLDS }) {}

  reset() { this.phase = 'open'; this.below = this.above = undefined; this.smooth.reset(); }

  /** Returns 'press' | 'release' on transitions, otherwise null. */
  update(rawRatio: number, t: number): 'press' | 'release' | null {
    const r = (this.ratio = this.smooth.filter(rawRatio, t));
    const { engage, release, engageDwellMs, releaseDwellMs } = this.th;
    if (this.phase === 'open') {
      if (r < engage) {
        this.below ??= t;
        if (t - this.below >= engageDwellMs) { this.phase = 'pinched'; this.above = undefined; return 'press'; }
      } else this.below = undefined;
    } else {
      if (r > release) {
        this.above ??= t;
        if (t - this.above >= releaseDwellMs) { this.phase = 'open'; this.below = undefined; return 'release'; }
      } else this.above = undefined;
    }
    return null;
  }

  /** 0 = relaxed open hand, 1 = at the engage threshold. Drives the pointer ring. */
  get progress() {
    const { engage, open } = this.th;
    return Math.min(1, Math.max(0, (open - this.ratio) / (open - engage)));
  }

  /** Pinched but fingers have started to open (inside the hysteresis band). */
  get holding() { return this.phase === 'pinched' && this.ratio > this.th.engage; }
}
