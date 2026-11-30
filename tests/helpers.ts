import { Hand, Vec3 } from '../src/input/types';

/** Synthetic right hand at (cx, cy) in image space with a given thumb-index gap (pinch ratio ≈ gap). */
export function fakeHand(cx: number, cy: number, gap: number, opts: { handedness?: 'Left' | 'Right'; open?: boolean } = {}): Hand {
  const S = 0.1; // palm size in image units / meters (same for both here)
  const pts: Vec3[] = Array.from({ length: 21 }, () => ({ x: 0, y: 0, z: 0 }));
  const set = (i: number, x: number, y: number) => { pts[i] = { x, y, z: 0 }; };
  set(0, 0, S);                       // wrist below
  set(5, -S * 0.4, 0); set(9, 0, 0); set(13, S * 0.25, 0); set(17, S * 0.5, 0);
  set(1, -S * 0.5, S * 0.7); set(2, -S * 0.6, S * 0.5); set(3, -S * 0.65, S * 0.3);
  // pinch point above-left of palm; thumb and index tips symmetric around it
  const px = -S * 0.6, py = -S * 0.6;
  set(4, px, py + (gap * S) / 2); set(8, px, py - (gap * S) / 2);
  set(6, -S * 0.45, -S * 0.4); set(7, -S * 0.5, -S * 0.6);
  const fingerLen = opts.open ? 0.9 : 0.35;
  for (const [mcp, pip, tip, x] of [[9, 10, 12, 0], [13, 14, 16, 0.25], [17, 18, 20, 0.5]] as const) {
    set(pip, x * S, -S * 0.4); set(mcp + 2, x * S, -S * 0.6); set(tip, x * S, opts.open ? -S * fingerLen : -S * 0.2);
  }
  if (opts.open) set(8, -S * 0.5, -S * 0.95);
  const image = pts.map(p => ({ x: p.x + cx, y: p.y + cy, z: 0 }));
  return { handedness: opts.handedness ?? 'Right', score: 1, image, world: pts.map(p => ({ ...p })) };
}
