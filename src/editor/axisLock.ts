/**
 * Automatic axis lock for drags. After the first few pixels of a drag, if the motion is
 * clearly horizontal (or vertical), the other axis is locked to where the drag started, so
 * hand wobble can't knock an element out of alignment. A deliberate sideways move breaks the lock.
 */
export interface AxisLockSettings {
  enabled: boolean;
  /** Distance (px) of travel before deciding whether to lock. */
  decide: number;
  /** Dominant axis must be this many times larger than the other to lock. */
  ratio: number;
  /** Perpendicular movement (px) that breaks the lock. */
  breakAway: number;
}
export const DEFAULT_AXIS_LOCK: AxisLockSettings = { enabled: true, decide: 14, ratio: 2.5, breakAway: 28 };

export class AxisLock {
  axis: 'x' | 'y' | null = null;
  private start = { x: 0, y: 0 };
  private decided = false;
  constructor(public s: AxisLockSettings = { ...DEFAULT_AXIS_LOCK }) {}

  begin(x: number, y: number) { this.start = { x, y }; this.axis = null; this.decided = false; }

  apply(x: number, y: number, opts: { bypass?: boolean } = {}) {
    if (!this.s.enabled || opts.bypass) return { x, y, axis: null as 'x' | 'y' | null };
    const dx = x - this.start.x, dy = y - this.start.y;
    if (!this.decided && Math.hypot(dx, dy) >= this.s.decide) {
      this.decided = true;
      if (Math.abs(dx) >= this.s.ratio * Math.abs(dy)) this.axis = 'x';
      else if (Math.abs(dy) >= this.s.ratio * Math.abs(dx)) this.axis = 'y';
    }
    if (this.axis === 'x' && Math.abs(dy) > this.s.breakAway) this.axis = null;
    if (this.axis === 'y' && Math.abs(dx) > this.s.breakAway) this.axis = null;
    if (this.axis === 'x') return { x, y: this.start.y, axis: this.axis };
    if (this.axis === 'y') return { x: this.start.x, y, axis: this.axis };
    return { x, y, axis: null };
  }
}
