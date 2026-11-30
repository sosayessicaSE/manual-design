/**
 * One Euro filter (Casiez, Roussel, Vogel, CHI 2012).
 * Low cutoff when the signal moves slowly (kills jitter), higher cutoff when it
 * moves fast (kills lag). Time-based, so it is robust to variable frame rates.
 */
function alpha(cutoffHz: number, dtS: number) {
  const tau = 1 / (2 * Math.PI * cutoffHz);
  return 1 / (1 + tau / dtS);
}

export interface OneEuroParams {
  /** Minimum cutoff (Hz). Lower = smoother when still, but more lag. */
  minCutoff: number;
  /** Speed coefficient. Higher = less lag when moving fast. */
  beta: number;
  /** Cutoff for the derivative (Hz). */
  dCutoff: number;
}

export class OneEuro {
  private x?: number;
  private dx = 0;
  private tPrev?: number;
  constructor(public p: OneEuroParams) {}

  reset() { this.x = undefined; this.dx = 0; this.tPrev = undefined; }

  /** @param tMs timestamp in milliseconds */
  filter(value: number, tMs: number): number {
    if (this.x === undefined || this.tPrev === undefined) {
      this.x = value; this.tPrev = tMs; return value;
    }
    const dt = Math.max((tMs - this.tPrev) / 1000, 1e-4);
    this.tPrev = tMs;
    const rawDx = (value - this.x) / dt;
    this.dx += alpha(this.p.dCutoff, dt) * (rawDx - this.dx);
    const cutoff = this.p.minCutoff + this.p.beta * Math.abs(this.dx);
    this.x += alpha(cutoff, dt) * (value - this.x);
    return this.x;
  }

  /** Current estimated speed (units per second). */
  get speed() { return Math.abs(this.dx); }
}

export class OneEuro2D {
  fx: OneEuro; fy: OneEuro;
  constructor(p: OneEuroParams) { this.fx = new OneEuro({ ...p }); this.fy = new OneEuro({ ...p }); }
  set params(p: OneEuroParams) { this.fx.p = { ...p }; this.fy.p = { ...p }; }
  reset() { this.fx.reset(); this.fy.reset(); }
  filter(x: number, y: number, tMs: number) {
    return { x: this.fx.filter(x, tMs), y: this.fy.filter(y, tMs) };
  }
  get speed() { return Math.hypot(this.fx.speed, this.fy.speed); }
}
