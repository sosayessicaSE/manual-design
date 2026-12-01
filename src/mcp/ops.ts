/** Turn Claude's edit operations (moveBy, moveTo, width, scale...) into the editor's saved edits. */
import type { SavedEdit, SnapshotLike } from '../handoff/changes';

export interface EditOp {
  id: number;
  moveBy?: { dx: number; dy: number }; moveTo?: { x: number; y: number };
  width?: number; height?: number; scale?: number; hidden?: boolean; reset?: boolean;
}

export function applyOps(snap: SnapshotLike, current: SavedEdit[], ops: EditOp[]): { edits: SavedEdit[]; notes: string[] } {
  const byId = new Map(snap.elements.map(e => [e.id, e]));
  const map = new Map(current.map(e => [e.id, { ...e }]));
  const notes: string[] = [];
  for (const op of ops) {
    const el = byId.get(op.id);
    if (!el) { notes.push(`Skipped id ${op.id}: no such visible element (use get_page_outline).`); continue; }
    if (op.reset) { map.delete(op.id); continue; }
    const e: SavedEdit = map.get(op.id) ?? { id: op.id, tx: 0, ty: 0 };
    if (op.moveTo) { e.tx = op.moveTo.x - el.x; e.ty = op.moveTo.y - el.y; }
    if (op.moveBy) { e.tx += op.moveBy.dx; e.ty += op.moveBy.dy; }
    if (op.width !== undefined) e.w = op.width;
    if (op.height !== undefined) e.h = op.height;
    if (op.scale !== undefined) { if (op.scale === 1) delete e.k; else e.k = op.scale; delete e.fontSizeBefore; delete e.fontSizeAfter; }
    if (op.hidden !== undefined) { if (op.hidden) e.hidden = true; else delete e.hidden; }
    e.tx = Math.round(e.tx * 10) / 10; e.ty = Math.round(e.ty * 10) / 10;
    // the rendered box is stale now; the editor recomputes it when it loads the change
    delete e.after;
    e.tag ??= el.tag; e.label ??= el.label; e.before ??= { x: el.x, y: el.y, w: el.w, h: el.h };
    const identity = !e.tx && !e.ty && e.w === undefined && e.h === undefined && !e.hidden && (e.k === undefined || e.k === 1);
    if (identity) map.delete(op.id); else map.set(op.id, e);
  }
  return { edits: [...map.values()], notes };
}
