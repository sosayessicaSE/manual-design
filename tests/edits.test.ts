import { describe, expect, it } from 'vitest';
import { EditStore, sameEdit, isIdentity } from '../src/editor/edits';

describe('EditStore', () => {
  it('returns a blank edit for untouched elements', () => {
    const s = new EditStore();
    expect(s.get(7)).toEqual({ id: 7, tx: 0, ty: 0 });
    expect(s.size).toBe(0);
  });
  it('commits, undoes and redoes', () => {
    const s = new EditStore();
    const b = s.get(1), a = { ...b, tx: 12, ty: -3 };
    s.commit(b, a);
    expect(s.get(1)).toEqual(a);
    expect(s.undo()).toEqual(b);
    expect(s.size).toBe(0);
    expect(s.redo()).toEqual(a);
    expect(s.get(1).tx).toBe(12);
  });
  it('previews without history and drops identity edits', () => {
    const s = new EditStore();
    s.preview({ id: 2, tx: 5, ty: 0 });
    expect(s.canUndo).toBe(false);
    s.preview({ id: 2, tx: 0, ty: 0 });
    expect(s.size).toBe(0);
  });
  it('clears redo on a new commit and ignores no-op commits', () => {
    const s = new EditStore();
    s.commit(s.get(1), { id: 1, tx: 1, ty: 1 });
    s.undo();
    s.commit(s.get(1), { id: 1, tx: 0, ty: 0 });
    expect(s.canUndo).toBe(false);
    s.commit(s.get(3), { id: 3, tx: 0, ty: 0, w: 40 });
    expect(s.canRedo).toBe(false);
    expect(s.all()).toEqual([{ id: 3, tx: 0, ty: 0, w: 40 }]);
  });
  it('reset loads saved edits and skips junk', () => {
    const s = new EditStore();
    s.reset([{ id: 4, tx: 2, ty: 3, hidden: true }, { id: 'x' } as any, null as any]);
    expect(s.all()).toEqual([{ id: 4, tx: 2, ty: 3, hidden: true }]);
  });
  it('compares edits', () => {
    expect(sameEdit({ id: 1, tx: 1, ty: 2 }, { id: 1, tx: 1, ty: 2, hidden: false })).toBe(true);
    expect(sameEdit({ id: 1, tx: 1, ty: 2 }, { id: 1, tx: 1, ty: 2, w: 3 })).toBe(false);
    expect(isIdentity({ id: 1, tx: 0, ty: 0, hidden: false })).toBe(true);
  });
});

describe('scale edits', () => {
  it('keeps scale through undo and drops k=1', () => {
    const s = new EditStore();
    s.commit(s.get(5), { id: 5, tx: 0, ty: 0, k: 1.5 });
    expect(s.all()).toEqual([{ id: 5, tx: 0, ty: 0, k: 1.5 }]);
    s.commit(s.get(5), { id: 5, tx: 0, ty: 0, k: 1 });
    expect(s.size).toBe(0);
    expect(s.undo()).toEqual({ id: 5, tx: 0, ty: 0, k: 1.5 });
    expect(sameEdit({ id: 1, tx: 0, ty: 0 }, { id: 1, tx: 0, ty: 0, k: 1 })).toBe(true);
  });
});
