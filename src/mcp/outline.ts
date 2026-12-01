/** Text outline of a captured page's element tree, for Claude to find element ids. */
import { PageIndex, SnapshotLike } from '../handoff/changes';

export function outline(snap: SnapshotLike, o: { root?: number; depth: number; query?: string }): string {
  const idx = new PageIndex(snap);
  const line = (id: number, indent: number) => {
    const e = idx.byId.get(id)!; const ref = idx.ref(id);
    const t = ref.text ? ` “${ref.text.slice(0, 50)}”` : '';
    return `${'  '.repeat(indent)}[${id}] ${idx.short(id)}${t}  ${Math.round(e.w)}×${Math.round(e.h)} @ (${Math.round(e.x)}, ${Math.round(e.y)})`;
  };
  const out: string[] = []; const MAX = 400;
  if (o.query) {
    const q = o.query.toLowerCase();
    for (const e of snap.elements) {
      if (out.length >= MAX) break;
      const ref = idx.ref(e.id);
      if ((ref.text ?? '').toLowerCase().includes(q) || ref.classes.some(c => c.toLowerCase().includes(q)) || ref.htmlId?.toLowerCase().includes(q)) out.push(line(e.id, 0) + `  in ${ref.path.join(' › ') || 'body'}`);
    }
    return out.length ? out.join('\n') : `Nothing matches "${o.query}".`;
  }
  const walk = (id: number | null, indent: number) => {
    for (const c of idx.children.get(id) ?? []) {
      if (out.length >= MAX) return;
      out.push(line(c.id, indent));
      if (indent < o.depth) walk(c.id, indent + 1);
      else { const n = idx.children.get(c.id)?.length ?? 0; if (n) out.push(`${'  '.repeat(indent + 1)}… ${n} children (use root: ${c.id})`); }
    }
  };
  if (o.root !== undefined) {
    if (!idx.byId.has(o.root)) return `No element ${o.root}.`;
    out.push(line(o.root, 0)); walk(o.root, 1);
  } else {
    // top level = elements whose parent isn't in the index (children of body)
    const tops = snap.elements.filter(e => e.parent === null || !idx.byId.has(e.parent));
    for (const t of tops) { if (out.length >= MAX) break; out.push(line(t.id, 0)); if (o.depth > 0) walk(t.id, 1); }
  }
  if (out.length >= MAX) out.push(`… cut at ${MAX} lines; narrow it with root, depth or query.`);
  return `${snap.title || snap.url} (${snap.viewport.w}px wide, ${snap.elements.length} elements)\n` + out.join('\n');
}

