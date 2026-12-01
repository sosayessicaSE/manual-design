/**
 * Snapping and alignment guides for free-form layout editing.
 *
 * Works in screen pixels on plain rectangles, so it serves both the playground and the
 * site editor, with mouse or hands. Precision features:
 *  - Edge, centre, equal-spacing and grid targets, nearest wins (ties favour edges).
 *  - Sticky hysteresis: once snapped, a line holds until you move `release` px past it,
 *    so hand jitter near a snap line never makes the element flicker in and out.
 *  - Smaller threshold in fine-adjust mode, so the last pixels stay fully under your control.
 */
export interface Rect { x: number; y: number; w: number; h: number }

export interface SnapSettings {
  enabled: boolean;
  /** Snap when within this many px of a target. */
  threshold: number;
  /** Once snapped, stay snapped until this many px away (must be > threshold). */
  release: number;
  /** Threshold multiplier in fine-adjust mode. */
  fineFactor: number;
  edges: boolean;
  centers: boolean;
  spacing: boolean;
  /** Grid size in px; 0 = off. Used only when nothing else is in range. */
  grid: number;
}

export const DEFAULT_SNAP: SnapSettings = {
  enabled: true, threshold: 6, release: 11, fineFactor: 0.35,
  edges: true, centers: true, spacing: true, grid: 8,
};

export type GuideKind = 'edge' | 'center' | 'spacing' | 'grid';
/** A line to draw: on axis 'x' it is vertical at x = pos, spanning from..to in y. */
export interface Guide { axis: 'x' | 'y'; pos: number; from: number; to: number; kind: GuideKind }
/** Equal-gap marker: a gap segment on an axis, drawn between a and b at cross position `at`. */
export interface GapMark { axis: 'x' | 'y'; a: number; b: number; at: number }

interface Candidate { value: number; kind: GuideKind; refs: Rect[]; gap?: GapMark[] }
type Axis = 'x' | 'y';
const KIND_RANK: Record<GuideKind, number> = { edge: 0, center: 1, spacing: 2, grid: 3 };

const lo = (r: Rect, a: Axis) => (a === 'x' ? r.x : r.y);
const len = (r: Rect, a: Axis) => (a === 'x' ? r.w : r.h);
const hi = (r: Rect, a: Axis) => lo(r, a) + len(r, a);
const cross: Record<Axis, Axis> = { x: 'y', y: 'x' };
const overlaps = (a: Rect, b: Rect, ax: Axis) => lo(a, ax) < hi(b, ax) && lo(b, ax) < hi(a, ax);

export interface SnapResult { rect: Rect; guides: Guide[]; gaps: GapMark[]; snapped: { x: boolean; y: boolean } }

export class Snapper {
  private others: Rect[] = [];
  private container?: Rect;
  private held: Partial<Record<Axis, { value: number; anchor: 'lo' | 'mid' | 'hi'; kind: GuideKind }>> = {};
  constructor(public s: SnapSettings = { ...DEFAULT_SNAP }) {}

  /** Call when a drag starts. `others` = every element except the one being moved. */
  begin(others: Rect[], container?: Rect) { this.others = others; this.container = container; this.held = {}; }
  end() { this.held = {}; }

  snap(proposed: Rect, opts: { fine?: boolean; bypass?: boolean } = {}): SnapResult {
    const out: SnapResult = { rect: { ...proposed }, guides: [], gaps: [], snapped: { x: false, y: false } };
    if (!this.s.enabled || opts.bypass) { this.held = {}; return out; }
    const k = opts.fine ? this.s.fineFactor : 1;
    for (const ax of ['x', 'y'] as Axis[]) this.snapAxis(ax, proposed, out, this.s.threshold * k, this.s.release * k);
    // guides are computed from the final rect, so they line up exactly
    for (const ax of ['x', 'y'] as Axis[]) if (out.snapped[ax]) this.addGuides(ax, out);
    return out;
  }

  private candidates(ax: Axis, moving: Rect): Candidate[] {
    const c: Candidate[] = [];
    const refs = this.container ? [...this.others, this.container] : this.others;
    for (const r of refs) {
      if (this.s.edges) { c.push({ value: lo(r, ax), kind: 'edge', refs: [r] }, { value: hi(r, ax), kind: 'edge', refs: [r] }); }
      if (this.s.centers) c.push({ value: lo(r, ax) + len(r, ax) / 2, kind: 'center', refs: [r] });
    }
    if (this.s.spacing) c.push(...this.spacingCandidates(ax, moving));
    return c;
  }

  /**
   * Equal spacing along `ax` among elements in the same row/column as the moving one:
   * (a) centred between its two neighbours, (b) same gap as an existing pair of neighbours.
   * Values are expressed for the moving rect's low edge (anchor 'lo').
   */
  private spacingCandidates(ax: Axis, m: Rect): Candidate[] {
    const row = this.others.filter(r => overlaps(r, m, cross[ax])).sort((a, b) => lo(a, ax) - lo(b, ax));
    const mid = lo(m, ax) + len(m, ax) / 2;
    const before = row.filter(r => lo(r, ax) + len(r, ax) / 2 < mid);
    const after = row.filter(r => lo(r, ax) + len(r, ax) / 2 >= mid);
    const L = before[before.length - 1], R = after[0];
    const out: Candidate[] = [];
    const at = (a: Rect, b: Rect) => (Math.max(lo(a, cross[ax]), lo(b, cross[ax])) + Math.min(hi(a, cross[ax]), hi(b, cross[ax]))) / 2;
    if (L && R && lo(R, ax) - hi(L, ax) > len(m, ax)) {
      const v = (hi(L, ax) + lo(R, ax) - len(m, ax)) / 2;
      out.push({ value: v, kind: 'spacing', refs: [L, R], gap: [
        { axis: ax, a: hi(L, ax), b: v, at: at(L, m) }, { axis: ax, a: v + len(m, ax), b: lo(R, ax), at: at(R, m) }] });
    }
    // existing gaps between consecutive neighbours in this row
    const gaps: { g: number; a: Rect; b: Rect }[] = [];
    for (let i = 0; i + 1 < row.length; i++) { const g = lo(row[i + 1], ax) - hi(row[i], ax); if (g > 0) gaps.push({ g, a: row[i], b: row[i + 1] }); }
    for (const { g, a, b } of gaps) {
      const marks = (v: number, nb: Rect, side: 'L' | 'R'): GapMark[] => [
        { axis: ax, a: hi(a, ax), b: lo(b, ax), at: at(a, b) },
        side === 'L' ? { axis: ax, a: hi(nb, ax), b: v, at: at(nb, m) } : { axis: ax, a: v + len(m, ax), b: lo(nb, ax), at: at(nb, m) },
      ];
      if (L) { const v = hi(L, ax) + g; out.push({ value: v, kind: 'spacing', refs: [L], gap: marks(v, L, 'L') }); }
      if (R) { const v = lo(R, ax) - g - len(m, ax); out.push({ value: v, kind: 'spacing', refs: [R], gap: marks(v, R, 'R') }); }
    }
    return out;
  }

  private snapAxis(ax: Axis, p: Rect, out: SnapResult, thr: number, rel: number) {
    const anchors = { lo: lo(p, ax), mid: lo(p, ax) + len(p, ax) / 2, hi: hi(p, ax) };
    const setLo = (v: number) => { if (ax === 'x') out.rect.x = v; else out.rect.y = v; };
    const toLo = (value: number, anchor: 'lo' | 'mid' | 'hi') => anchor === 'lo' ? value : anchor === 'mid' ? value - len(p, ax) / 2 : value - len(p, ax);

    // sticky: keep the held snap while within the release distance
    const h = this.held[ax];
    if (h && Math.abs(anchors[h.anchor] - h.value) <= rel) {
      setLo(toLo(h.value, h.anchor)); out.snapped[ax] = true; this.lastKind[ax] = h.kind; this.lastGap[ax] = this.heldGap[ax]; return;
    }
    delete this.held[ax];

    let best: { d: number; value: number; anchor: 'lo' | 'mid' | 'hi'; c: Candidate } | undefined;
    for (const c of this.candidates(ax, p)) {
      const anchorsFor: ('lo' | 'mid' | 'hi')[] = c.kind === 'spacing' ? ['lo'] : c.kind === 'center' ? ['mid', 'lo', 'hi'] : ['lo', 'hi', 'mid'];
      for (const a of anchorsFor) {
        const d = Math.abs(anchors[a] - c.value);
        if (d > thr) continue;
        if (!best || d < best.d - 0.01 || (Math.abs(d - best.d) <= 0.01 && KIND_RANK[c.kind] < KIND_RANK[best.c.kind])) best = { d, value: c.value, anchor: a, c };
      }
    }
    if (!best && this.s.grid > 0) {
      const g = this.s.grid, v = Math.round(anchors.lo / g) * g;
      if (Math.abs(v - anchors.lo) <= Math.min(thr, g / 2)) best = { d: Math.abs(v - anchors.lo), value: v, anchor: 'lo', c: { value: v, kind: 'grid', refs: [] } };
    }
    if (!best) { this.lastKind[ax] = undefined; this.lastGap[ax] = undefined; return; }
    this.held[ax] = { value: best.value, anchor: best.anchor, kind: best.c.kind };
    this.heldGap[ax] = best.c.gap; this.lastKind[ax] = best.c.kind; this.lastGap[ax] = best.c.gap;
    setLo(toLo(best.value, best.anchor)); out.snapped[ax] = true;
  }
  private lastKind: Partial<Record<Axis, GuideKind>> = {};
  private lastGap: Partial<Record<Axis, GapMark[]>> = {};
  private heldGap: Partial<Record<Axis, GapMark[]>> = {};

  private addGuides(ax: Axis, out: SnapResult) {
    const r = out.rect, kind = this.lastKind[ax]!;
    if (kind === 'spacing') { out.gaps.push(...(this.lastGap[ax] ?? [])); return; }
    if (kind === 'grid') return; // grid snaps are silent
    const c = cross[ax];
    const lines = [lo(r, ax), lo(r, ax) + len(r, ax) / 2, hi(r, ax)];
    const refs = this.container ? [...this.others, this.container] : this.others;
    for (const v of lines) {
      const matching = refs.filter(o => [lo(o, ax), lo(o, ax) + len(o, ax) / 2, hi(o, ax)].some(w => Math.abs(w - v) < 0.5));
      if (!matching.length) continue;
      const from = Math.min(lo(r, c), ...matching.map(o => lo(o, c)));
      const to = Math.max(hi(r, c), ...matching.map(o => hi(o, c)));
      out.guides.push({ axis: ax, pos: v, from, to, kind: Math.abs(v - (lo(r, ax) + len(r, ax) / 2)) < 0.5 ? 'center' : 'edge' });
    }
  }

  /** Snap a size (e.g. during two-hand scale) to other elements' widths/heights or the grid. */
  snapSize(w: number, h: number, opts: { fine?: boolean; bypass?: boolean } = {}): { w: number; h: number; matched: boolean } {
    if (!this.s.enabled || opts.bypass) return { w, h, matched: false };
    const thr = this.s.threshold * (opts.fine ? this.s.fineFactor : 1);
    const pick = (v: number, list: number[]) => {
      let best = v, bd = thr + 1;
      for (const c of list) { const d = Math.abs(c - v); if (d <= thr && d < bd) { best = c; bd = d; } }
      if (bd > thr && this.s.grid > 0) { const g = Math.round(v / this.s.grid) * this.s.grid; if (Math.abs(g - v) <= Math.min(thr, this.s.grid / 2)) return { v: g, m: true }; }
      return { v: best, m: bd <= thr };
    };
    const a = pick(w, this.others.map(o => o.w)), b = pick(h, this.others.map(o => o.h));
    return { w: a.v, h: b.v, matched: a.m || b.m };
  }
}
