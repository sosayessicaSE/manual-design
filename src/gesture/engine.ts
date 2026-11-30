import { Hand, HandFrame, LM, Vec3 } from '../input/types';
import { OneEuro2D, OneEuroParams } from './oneEuro';
import { DEFAULT_THRESHOLDS, PinchDetector, PinchThresholds, isOpenPalm, pinchRatio } from './pinch';

export interface GestureSettings {
  filter: OneEuroParams;
  thresholds: PinchThresholds;
  /** Which hand points. The other hand is the modifier (fine-adjust / two-hand scale). */
  pointerHand: 'Left' | 'Right';
  /** Fraction of the camera image ignored at each edge, so you don't need to reach the border. */
  margin: number;
  /** Drag gain at slow / fast hand speed (px/s thresholds). Slow = precise, fast = covers distance. */
  gainSlow: number; gainFast: number; speedSlow: number; speedFast: number;
  /** Multiplier applied while fine-adjust is active. */
  fineFactor: number;
  /** Keep a drag alive this long if tracking drops out (ms). */
  lostGraceMs: number;
}

export const DEFAULT_SETTINGS: GestureSettings = {
  filter: { minCutoff: 0.5, beta: 0.004, dCutoff: 1.0 },
  thresholds: { ...DEFAULT_THRESHOLDS },
  pointerHand: 'Right',
  margin: 0.12,
  gainSlow: 0.35, gainFast: 1.25, speedSlow: 60, speedFast: 900,
  fineFactor: 0.2,
  lostGraceMs: 250,
};

export type GesturePhase = 'none' | 'hover' | 'drag';

export interface GestureEvent {
  type: 'down' | 'move' | 'up' | 'scale-start' | 'scale' | 'scale-end';
  x: number; y: number;
  /** For scale events: factor relative to the start of the two-hand pinch. */
  scale?: number;
}

export interface GestureState {
  phase: GesturePhase;
  /** Pointer position on screen (px), filtered. During drag this is the drag position. */
  x: number; y: number;
  /** 0..1: how close the pointer hand is to a pinch. */
  progress: number;
  /** Fine-adjust mode active (off-hand open palm, or forced e.g. by Shift). */
  fine: boolean;
  /** Drag is frozen because the fingers started to open (prevents release nudge). */
  frozen: boolean;
  twoHand: boolean;
  events: GestureEvent[];
  /** Debug: pinch ratio of pointer hand. */
  ratio: number;
}

const mid = (a: Vec3, b: Vec3) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
function palmCenter(h: Hand) {
  const ids = [LM.WRIST, LM.INDEX_MCP, LM.MIDDLE_MCP, LM.RING_MCP, LM.PINKY_MCP];
  let x = 0, y = 0;
  for (const i of ids) { x += h.image[i].x; y += h.image[i].y; }
  return { x: x / ids.length, y: y / ids.length };
}

/**
 * Turns hand frames into precise pointer events.
 *
 * Precision techniques:
 *  1. Stable anchor: the pointer = palm centre + offset to the pinch point. The offset is
 *     frozen as soon as the fingers start closing, so the act of pinching never moves the pointer.
 *  2. One Euro filter on the screen position (jitter vs lag trade-off adapts to speed).
 *  3. Pinch hysteresis + dwell (see PinchDetector).
 *  4. Relative drag with speed-dependent gain (like mouse acceleration): slow = sub-pixel control.
 *  5. Freeze on opening: inside the hysteresis band the drag stops moving, so release is clean.
 *  6. Fine-adjust: the other hand held open scales drag motion by `fineFactor`.
 *  7. After a drag, the pointer eases back from the drag position to the hand position.
 */
export class GestureEngine {
  s: GestureSettings;
  private pinch: PinchDetector;
  private offPinch: PinchDetector;
  private filt: OneEuro2D;
  private offset = { x: 0, y: 0 };
  private hand = { x: 0, y: 0 };          // filtered absolute hand position (px)
  private prevHand?: { x: number; y: number };
  private drag?: { x: number; y: number };
  private ease = { x: 0, y: 0 };            // post-drag offset that decays to 0
  private lastSeen = -Infinity;
  private lastT = 0;
  private scaleStart?: number;
  forceFine = false;

  constructor(public width: number, public height: number, settings: Partial<GestureSettings> = {}) {
    this.s = { ...DEFAULT_SETTINGS, ...settings };
    this.pinch = new PinchDetector(this.s.thresholds);
    this.offPinch = new PinchDetector(this.s.thresholds);
    this.filt = new OneEuro2D(this.s.filter);
  }

  applySettings(p: Partial<GestureSettings>) {
    Object.assign(this.s, p);
    this.pinch.th = this.s.thresholds; this.offPinch.th = this.s.thresholds;
    this.filt.params = this.s.filter;
  }

  resize(w: number, h: number) { this.width = w; this.height = h; }

  private pickHands(f: HandFrame) {
    const primary = f.hands.find(h => h.handedness === this.s.pointerHand) ?? (f.hands.length === 1 ? f.hands[0] : undefined);
    const other = f.hands.find(h => h !== primary);
    return { primary, other };
  }

  private toScreen(p: { x: number; y: number }) {
    const m = this.s.margin;
    const nx = (p.x - m) / (1 - 2 * m), ny = (p.y - m) / (1 - 2 * m);
    return { x: nx * this.width, y: ny * this.height };
  }

  update(f: HandFrame): GestureState {
    const t = f.t; const dt = Math.max(1, t - this.lastT); this.lastT = t;
    const events: GestureEvent[] = [];
    const { primary, other } = this.pickHands(f);

    if (!primary) {
      // Tracking lost: keep a drag alive briefly, then drop it where it is.
      if (this.drag && t - this.lastSeen > this.s.lostGraceMs) {
        events.push({ type: 'up', ...this.drag });
        this.endDrag();
      }
      if (!this.drag && t - this.lastSeen > this.s.lostGraceMs) { this.filt.reset(); this.pinch.reset(); this.prevHand = undefined; }
      return this.state(this.drag ? 'drag' : 'none', events, false, false);
    }
    this.lastSeen = t;

    // --- pinch state
    const edge = this.pinch.update(pinchRatio(primary), t);

    // --- stable anchor: palm centre + pinch-point offset (offset frozen while closing)
    const palm = palmCenter(primary);
    const pinchPt = mid(primary.image[LM.THUMB_TIP], primary.image[LM.INDEX_TIP]);
    if (this.pinch.phase === 'open' && this.pinch.progress < 0.35) {
      const k = 0.25; // gentle tracking of the offset so hand pose changes are absorbed smoothly
      this.offset.x += k * (pinchPt.x - palm.x - this.offset.x);
      this.offset.y += k * (pinchPt.y - palm.y - this.offset.y);
    }
    const raw = this.toScreen({ x: palm.x + this.offset.x, y: palm.y + this.offset.y });
    this.hand = this.filt.filter(raw.x, raw.y, t);
    const handDelta = this.prevHand ? { x: this.hand.x - this.prevHand.x, y: this.hand.y - this.prevHand.y } : { x: 0, y: 0 };
    this.prevHand = { ...this.hand };

    // --- modifier hand: open palm = fine-adjust, pinch = two-hand scale
    let offPinched = false;
    if (other) { this.offPinch.update(pinchRatio(other), t); offPinched = this.offPinch.phase === 'pinched'; }
    else this.offPinch.reset();
    const fine = this.forceFine || (!!other && !offPinched && isOpenPalm(other));

    // --- two-hand scale
    if (this.drag && offPinched && other) {
      const a = this.toScreen(palmCenter(primary)), b = this.toScreen(palmCenter(other));
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      if (this.scaleStart === undefined) { this.scaleStart = dist; events.push({ type: 'scale-start', ...this.drag }); }
      else events.push({ type: 'scale', ...this.drag, scale: dist / this.scaleStart });
    } else if (this.scaleStart !== undefined) {
      this.scaleStart = undefined;
      events.push({ type: 'scale-end', ...(this.drag ?? this.hand) });
    }

    // --- drag
    if (edge === 'press') {
      this.drag = { x: this.hand.x + this.ease.x, y: this.hand.y + this.ease.y };
      events.push({ type: 'down', ...this.drag });
    } else if (edge === 'release' && this.drag) {
      events.push({ type: 'up', ...this.drag });
      this.endDrag();
    } else if (this.drag && !this.pinch.holding && this.scaleStart === undefined) {
      const speed = Math.hypot(handDelta.x, handDelta.y) / (dt / 1000);
      const s = this.s;
      const u = Math.min(1, Math.max(0, (speed - s.speedSlow) / (s.speedFast - s.speedSlow)));
      let gain = s.gainSlow + (s.gainFast - s.gainSlow) * u * u;
      if (fine) gain *= s.fineFactor;
      this.drag.x = clamp(this.drag.x + handDelta.x * gain, 0, this.width);
      this.drag.y = clamp(this.drag.y + handDelta.y * gain, 0, this.height);
      events.push({ type: 'move', ...this.drag });
    }

    if (!this.drag) {
      // ease the hover pointer back to the hand position after a drag (no jump)
      const decay = Math.exp(-dt / 120);
      this.ease.x *= decay; this.ease.y *= decay;
    }
    return this.state(this.drag ? 'drag' : 'hover', events, fine, !!other);
  }

  private endDrag() {
    if (this.drag) { this.ease = { x: this.drag.x - this.hand.x, y: this.drag.y - this.hand.y }; }
    this.drag = undefined; this.scaleStart = undefined;
  }

  private state(phase: GesturePhase, events: GestureEvent[], fine: boolean, twoHand: boolean): GestureState {
    const p = this.drag ?? { x: this.hand.x + this.ease.x, y: this.hand.y + this.ease.y };
    return {
      phase, x: p.x, y: p.y, progress: this.pinch.progress, fine, twoHand,
      frozen: !!this.drag && this.pinch.holding, events, ratio: this.pinch.ratio,
    };
  }
}

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
