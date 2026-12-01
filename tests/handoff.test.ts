import { describe, it, expect } from 'vitest';
import { buildHandoff, handoffMarkdown, openingTagFor, SnapshotLike } from '../src/handoff/changes';
import { applyOps } from '../src/mcp/ops';
import { outline } from '../src/mcp/outline';
import type { CapturedElement } from '../src/capture/flatten';

// a small page: hero (title, subtitle, button) above a features section with two cards
const els: [number, number | null, string, number, number, number, number, string][] = [
  [1, null, 'main', 0, 0, 1200, 800, ''],
  [2, 1, 'section', 0, 0, 1200, 380, ''],
  [3, 2, 'h1', 100, 100, 400, 60, 'Grow more with less'],
  [4, 2, 'p', 100, 180, 400, 30, 'Smart irrigation for small farms'],
  [5, 2, 'a', 100, 230, 120, 40, 'Start free'],
  [6, 1, 'section', 0, 400, 1200, 300, ''],
  [7, 6, 'div', 100, 450, 200, 200, 'card'],
  [8, 6, 'div', 340, 450, 200, 200, 'card'],
];
const attrs: Record<number, string> = { 2: ' id="hero"', 5: ' class="btn btn-primary" href="/signup"', 6: ' id="features"', 7: ' class="card"', 8: ' class="card"' };
const html = '<!doctype html><html><body>' + els.map(([id, , tag]) => `<${tag}${attrs[id] ?? ''} data-md-id="${id}">`).join('') + '</body></html>';
const snap: SnapshotLike = {
  url: 'https://example.com/', title: 'Example', capturedAt: '2026-12-01T10:00:00.000Z', viewport: { w: 1200, h: 800 }, html,
  elements: els.map(([id, parent, tag, x, y, w, h, label]): CapturedElement => ({ id, parent, tag, x, y, w, h, label, display: 'block' })),
};
const change = (edits: any[]) => buildHandoff(snap, { edits, source: 'editor', updatedAt: '2026-12-01T11:00:00Z' }, 'example');

describe('element references', () => {
  it('finds the opening tag without data-md attributes', () => {
    expect(openingTagFor(html, 5)).toBe('<a class="btn btn-primary" href="/signup">');
  });
  it('anchors the selector on the nearest ancestor id and keeps the text', () => {
    const el = change([{ id: 5, tx: 10, ty: 0 }]).changes[0].element;
    expect(el.selector).toBe('#hero a.btn.btn-primary');
    expect(el.text).toBe('Start free');
    expect(el.path).toEqual(['main', 'section#hero']);
  });
  it('does not present a class-name fallback label as text', () => {
    expect(change([{ id: 7, tx: 0, ty: 10 }]).changes[0].element.text).toBeUndefined();
  });
});

describe('design intent', () => {
  it('reports a move with its new alignment', () => {
    // button centred under the 400px-wide subtitle: x = 100 + (400-120)/2 = 240 (nearest match wins)
    const c = change([{ id: 5, tx: 140, ty: 0 }]).changes[0];
    expect(c.moved).toEqual({ dx: 140, dy: 0 });
    expect(c.alignedWith[0]).toMatchObject({ edge: 'centerX', with: { id: 4 } });
    expect(c.summary).toMatch(/Move a “Start free” 140px right; its horizontal centre lines up with p “Smart irrigation for small farms”/);
    expect(c.css).toEqual({ translate: '140px 0px' });
  });
  it('detects reordering among siblings', () => {
    // subtitle dragged below the button
    const c = change([{ id: 4, tx: 0, ty: 100 }]).changes[0];
    expect(c.reordered?.nowAfter?.id).toBe(5);
    expect(c.summary).toContain('now comes after a “Start free”');
  });
  it('reports the gap to neighbours and what it was', () => {
    const c = change([{ id: 5, tx: 0, ty: 20 }]).changes[0];
    expect(c.gaps.above).toMatchObject({ px: 40, was: 20, to: { id: 4 } });
  });
  it('compares a gap with the same neighbour, and flags new overlaps', () => {
    // title moved 40px down now overlaps the subtitle; the neighbour below changes to the features section
    const c = change([{ id: 3, tx: 0, ty: 40 }]).changes[0];
    expect(c.overlaps?.map(o => o.id)).toEqual([4]);
    expect(c.summary).toContain('now overlaps p “Smart irrigation');
    if (c.gaps.below) expect(c.gaps.below.to.id).not.toBe(4);
    // both edited: only the title, whose move caused it, reports the overlap
    const both = change([{ id: 3, tx: 0, ty: 40 }, { id: 4, tx: 0, ty: 0, k: 1.1 }]).changes;
    expect(both.find(x => x.element.id === 3)?.overlaps?.map(o => o.id)).toEqual([4]);
    expect(both.find(x => x.element.id === 4)?.overlaps).toBeUndefined();
    const moved = change([{ id: 5, tx: 0, ty: 20 }]).changes[0];
    expect(moved.overlaps).toBeUndefined();
  });
  it('detects a move into another section', () => {
    const c = change([{ id: 5, tx: 500, ty: 300 }]).changes[0];
    expect(c.movedInto).toMatchObject({ from: { id: 2 }, to: { id: 6 } });
    expect(c.summary).toContain('moves out of section#hero into section#features');
  });
  it('turns a text scale into a font-size change', () => {
    const c = change([{ id: 3, tx: 0, ty: 0, k: 1.25, fontSizeBefore: 40, fontSizeAfter: 50 }]).changes[0];
    expect(c.textScaled).toEqual({ factor: 1.25, fontSizeBefore: 40, fontSizeAfter: 50 });
    expect(c.css['font-size']).toBe('50px');
    expect(c.summary).toContain('font-size 40px → 50px');
  });
  it('lists hidden elements as removals', () => {
    const c = change([{ id: 8, tx: 0, ty: 0, hidden: true }]).changes[0];
    expect(c.summary).toMatch(/^Remove div\.card from the page \(in the editor its space was kept/);
    expect(handoffMarkdown(change([{ id: 8, tx: 0, ty: 0, hidden: true }]))).toContain('Exact CSS (keeps its space, as in the editor)');
  });
  it('accounts for a moved parent when placing children', () => {
    const h = change([{ id: 6, tx: 0, ty: 50 }, { id: 7, tx: 20, ty: 0 }]);
    expect(h.changes.map(c => c.element.id)).toEqual([6, 7]); // outer first
    expect(h.changes[1].after).toMatchObject({ x: 120, y: 500 });
  });
  it('renders markdown with the instructions and each change', () => {
    const md = handoffMarkdown(change([{ id: 5, tx: 140, ty: 0 }]));
    expect(md).toContain('# Design changes for Example');
    expect(md).toContain('real layout');
    expect(md).toContain('`#hero a.btn.btn-primary` with text “Start free”');
    expect(md).toContain('**Exact CSS:** `translate: 140px 0px;`');
    expect(handoffMarkdown(change([]))).toContain('No edits yet');
  });
});

describe('Claude edit operations', () => {
  it('moves, resizes, scales, resets and reports unknown ids', () => {
    let { edits, notes } = applyOps(snap, [], [{ id: 5, moveTo: { x: 240, y: 230 } }, { id: 3, scale: 1.5 }, { id: 99, hidden: true }]);
    expect(edits.find(e => e.id === 5)).toMatchObject({ tx: 140, ty: 0, tag: 'a', label: 'Start free' });
    expect(edits.find(e => e.id === 3)?.k).toBe(1.5);
    expect(notes).toHaveLength(1);
    ({ edits } = applyOps(snap, edits, [{ id: 5, moveBy: { dx: -140, dy: 0 } }, { id: 3, reset: true }, { id: 7, width: 220 }]));
    expect(edits.map(e => e.id)).toEqual([7]);
    expect(edits[0]).toMatchObject({ w: 220, tx: 0, ty: 0 });
  });
});

describe('outline', () => {
  it('lists the tree with ids and finds elements by text', () => {
    const o = outline(snap, { depth: 4 });
    expect(o).toContain('[5] a.btn.btn-primary “Start free”  120×40 @ (100, 230)');
    expect(outline(snap, { depth: 4, query: 'irrigation' })).toMatch(/^\[4\] p “Smart irrigation/);
    expect(outline(snap, { depth: 1 })).toContain('… 2 children (use root: 6)');
  });
});
