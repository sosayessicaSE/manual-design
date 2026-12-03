import { Hand, HandFrame, LM, Vec3 } from '../input/types';
import { OneEuro, OneEuro2D, OneEuroParams } from './oneEuro';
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
  /** After a tracking gap longer than this (ms), hand motion during the gap is ignored (re-clutch). */
  reclutchMs: number;
}

export const DEFAULT_SETTINGS: GestureSettings = {
  filter: { minCutoff: 0.5, beta: 0.004, dCutoff: 1.0 },
  thresholds: { ...DEFAULT_THRESHOLDS },
  pointerHand: 'Right',
  margin: 0.12,
  gainSlow: 0.35, gainFast: 1.25, speedSlow: 60, speedFast: 900,
  fineFactor: 0.2,
  lostGraceMs: 250,
  reclutchMs: 100,
};

export type GesturePhase = 'none' | 'hover' | 'drag';

export interface GestureEvent {
  type: 'down' | 'move' | 'up' | 'scale-start' | 'scale' | 'scale-end';
  x: number; y: number;
  /** For scale events: factor relative to the start of the two-hand pinch. */
  scale?: number;
  /**
   * For 'up': 'lost' when the drag ended because the hand left the camera view. The element
   * stays where it was last placed (it does not snap back); the editor makes it undoable.
   */
  reason?: 'release' | 'lost';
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
 *  5. Clean release: the element is dropped where it was before the fingers started to open
 *     (rewind), and motion pauses only when the fingers are clearly opening, so noisy
 *     tracking doesn't make the drag stutter.
 *  6. Fine-adjust: the other hand held open scales drag motion by `fineFactor` (with hysteresis).
 *  7. After a drag, the pointer eases back from the drag position to the hand position.
 *  8. Hand identity by continuity: the pointer hand is followed by position, not only by
 *     MediaPipe's Left/Right label, which flickers between frames.
 *  9. Tracking gaps: short gaps keep the drag; motion during a gap > `reclutchMs` is ignored.
 */
export class GestureEngine {
  s: GestureSettings;
  private pinch: PinchDetector;
  private offPinch: PinchDetector;
  private filt: OneEuro2D;
  private offset = { x: 0, y: 0 };
  private hand = { x: 0, y: 0 };          // filtered absolute hand position (px)
  private prevHand?: { x: number; y: number; t: number };
  private drag?: { x: number; y: number };
  private dragHist: { t: number; x: number; y: number; r: number }[] = [];
  private lastPrimary?: { x: number; y: number; t: number };
  private fineOn = false;
  private fineSince?: number;
  private otherSeen = -Infinity;
  private scaleFilt = new OneEuro({ minCutoff: 0.4, beta: 1.5, dCutoff: 1 });
  private ease = { x: 0, y: 0 };            // post-drag offset that decays to 0
  private lastSeen = -Infinity;
  private lastT = 0;
  private scaleStart?: number;
  forceFine = false;

  constructor(public width: number, public height: number, settings: Partial<GestureSettings> = {}) {
    // deep-copy the nested objects so engines never share (or mutate) DEFAULT_SETTINGS
    this.s = {
      ...DEFAULT_SETTINGS, ...settings,
      filter: { ...DEFAULT_SETTINGS.filter, ...settings.filter },
      thresholds: { ...DEFAULT_SETTINGS.thresholds, ...settings.thresholds },
    };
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
    const hs = f.hands;
    if (hs.length === 0) return { primary: undefined, other: undefined };
    const lp = this.lastPrimary;
    if (hs.length === 1) {
      // If we were tracking the pointer hand a moment ago and this hand is further away than
      // the pointer hand could have moved, it's the other hand (the pointer hand dropped out
      // for a frame). Labels aren't used here because they flicker.
      if (lp && f.t - lp.t < 500) {
        const c = palmCenter(hs[0]);
        // a hand can't plausibly move faster than ~3 camera-widths per second
        const maxMove = 0.06 + 3 * ((f.t - lp.t) / 1000);
        if (Math.hypot(c.x - lp.x, c.y - lp.y) > maxMove) return { primary: undefined, other: hs[0] };
      }
      return { primary: hs[0], other: undefined };
    }
    let primary: Hand;
    if (lp && f.t - lp.t < 500) {
      // follow the hand we were already tracking (labels flicker; positions don't jump)
      const d = (h: Hand) => { const c = palmCenter(h); return Math.hypot(c.x - lp.x, c.y - lp.y); };
      primary = d(hs[0]) <= d(hs[1]) ? hs[0] : hs[1];
    } else {
      const labeled = hs.filter(h => h.handedness === this.s.pointerHand);
      if (labeled.length === 1) primary = labeled[0];
      else { // ambiguous labels: in the mirrored image the right hand is the one further right
        const sorted = [...hs].sort((a, b) => palmCenter(a).x - palmCenter(b).x);
        primary = this.s.pointerHand === 'Right' ? sorted[sorted.length - 1] : sorted[0];
      }
    }
    return { primary, other: hs.find(h => h !== primary) };
  }

  /** Pause drag motion only when the fingers are clearly opening (upper part of the hysteresis band). */
  private get freezing() {
    const th = this.s.thresholds;
    return this.pinch.phase === 'pinched' && this.pinch.ratio > th.engage + 0.6 * (th.release - th.engage);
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
      // Tracking lost: keep a drag alive briefly, then drop it where it was last placed (no snap back).
      if (this.drag && t - this.lastSeen > this.s.lostGraceMs) this.endDrag(events, 'lost');
      if (!this.drag && t - this.lastSeen > this.s.lostGraceMs) { this.filt.reset(); this.pinch.reset(); this.prevHand = undefined; }
      return this.state(this.drag ? 'drag' : 'none', events, this.forceFine || this.fineOn, !!other);
    }
    if (t - this.lastSeen > this.s.reclutchMs) this.prevHand = undefined; // ignore motion during the gap
    this.lastSeen = t;
    { const c = palmCenter(primary); this.lastPrimary = { x: c.x, y: c.y, t }; }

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
    const moveDt = this.prevHand ? Math.max(1, t - this.prevHand.t) : dt;
    this.prevHand = { x: this.hand.x, y: this.hand.y, t };

    // --- modifier hand: open palm = fine-adjust, pinch = two-hand scale
    let offPinched = false;
    if (other) { this.offPinch.update(pinchRatio(other), t); offPinched = this.offPinch.phase === 'pinched'; }
    else this.offPinch.reset();
    // fine-adjust with hysteresis: open palm for 80ms to enter, not-open for 250ms to leave
    // (if the other hand briefly disappears, keep the current state instead of dropping out of fine mode)
    const openNow = other ? !offPinched && isOpenPalm(other) : (t - this.otherSeen < 300 ? this.fineOn : false);
    if (other) this.otherSeen = t;
    if (openNow !== this.fineOn) {
      this.fineSince ??= t;
      if (t - this.fineSince >= (openNow ? 80 : 250)) { this.fineOn = openNow; this.fineSince = undefined; }
    } else this.fineSince = undefined;
    const fine = this.forceFine || this.fineOn;

    // --- two-hand scale
    if (this.drag && offPinched && other) {
      const a = this.toScreen(palmCenter(primary)), b = this.toScreen(palmCenter(other));
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      if (this.scaleStart === undefined) { this.scaleStart = dist; this.scaleFilt.reset(); this.scaleFilt.filter(1, t); events.push({ type: 'scale-start', ...this.drag }); }
      else events.push({ type: 'scale', ...this.drag, scale: this.scaleFilt.filter(dist / this.scaleStart, t) });
    } else if (this.scaleStart !== undefined) {
      this.scaleStart = undefined;
      events.push({ type: 'scale-end', ...(this.drag ?? this.hand) });
    }

    // --- drag
    if (edge === 'press') {
      this.drag = { x: this.hand.x + this.ease.x, y: this.hand.y + this.ease.y };
      this.dragHist = [];
      events.push({ type: 'down', ...this.drag });
    } else if (edge === 'release' && this.drag) {
      // rewind to where the element was before the fingers started to open
      const th = this.s.thresholds;
      for (let i = this.dragHist.length - 1; i >= 0; i--) {
        const h = this.dragHist[i];
        if (t - h.t > 400) break;
        if (h.r <= th.engage) { this.drag = { x: h.x, y: h.y }; break; }
      }
      this.endDrag(events);
    } else if (this.drag && !this.freezing && this.scaleStart === undefined) {
      const speed = Math.hypot(handDelta.x, handDelta.y) / (moveDt / 1000);
      const s = this.s;
      const u = Math.min(1, Math.max(0, (speed - s.speedSlow) / (s.speedFast - s.speedSlow)));
      let gain = s.gainSlow + (s.gainFast - s.gainSlow) * u * u;
      if (fine) gain *= s.fineFactor;
      this.drag.x = clamp(this.drag.x + handDelta.x * gain, 0, this.width);
      this.drag.y = clamp(this.drag.y + handDelta.y * gain, 0, this.height);
      events.push({ type: 'move', ...this.drag });
    }
    if (this.drag) {
      this.dragHist.push({ t, x: this.drag.x, y: this.drag.y, r: this.pinch.ratio });
      while (this.dragHist.length && t - this.dragHist[0].t > 500) this.dragHist.shift();
    }

    if (!this.drag) {
      // ease the hover pointer back to the hand position after a drag (no jump)
      const decay = Math.exp(-dt / 120);
      this.ease.x *= decay; this.ease.y *= decay;
    }
    return this.state(this.drag ? 'drag' : 'hover', events, fine, !!other);
  }

  /** Ends the drag: closes an open two-hand scale first, so every scale-start gets a scale-end. */
  private endDrag(events: GestureEvent[], reason: 'release' | 'lost' = 'release') {
    if (!this.drag) return;
    if (this.scaleStart !== undefined) events.push({ type: 'scale-end', ...this.drag });
    events.push({ type: 'up', ...this.drag, reason });
    this.ease = { x: this.drag.x - this.hand.x, y: this.drag.y - this.hand.y };
    this.drag = undefined; this.scaleStart = undefined;
  }

  private state(phase: GesturePhase, events: GestureEvent[], fine: boolean, twoHand: boolean): GestureState {
    const p = this.drag ?? { x: this.hand.x + this.ease.x, y: this.hand.y + this.ease.y };
    return {
      phase, x: p.x, y: p.y, progress: this.pinch.progress, fine, twoHand,
      frozen: !!this.drag && this.freezing, events, ratio: this.pinch.ratio,
    };
  }
}

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
