import { Hand, HandFrame } from '../src/input/types';
import { fakeHand } from './helpers';

/** Seeded RNG + gaussian, so simulations are reproducible. */
export function rng(seed = 1) {
  let s = seed >>> 0 || 1;
  const u = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  const g = () => { const a = Math.max(u(), 1e-12), b = u(); return Math.sqrt(-2 * Math.log(a)) * Math.cos(2 * Math.PI * b); };
  return { u, g };
}

export interface HandPose {
  x: number; y: number;      // palm position in image space (0..1)
  gap: number;               // pinch gap (≈ pinch ratio)
  scale?: number;            // 1 = default size; 0.5 = hand twice as far from camera
  rot?: number;              // in-plane rotation (radians)
  open?: boolean;
  handedness?: 'Left' | 'Right';
}

export interface NoiseModel {
  /** Image-space landmark noise (normalized units; 0.002 ≈ 2.5px on a 1280px camera). */
  img: number;
  /** World landmark noise in meters-equivalent of the synthetic hand (palm size = 0.1). */
  world: number;
  /** Probability that a frame has no hand detected. */
  dropout?: number;
  /** Probability that the handedness label is flipped in a frame (known MediaPipe flicker). */
  labelFlip?: number;
}

export const NOISE = {
  none: { img: 0, world: 0 } as NoiseModel,
  /** Roughly what MediaPipe gives at 720p in decent light. */
  typical: { img: 0.0015, world: 0.004, dropout: 0.005, labelFlip: 0.01 } as NoiseModel,
  /** Dim room / low-end webcam. */
  poor: { img: 0.004, world: 0.009, dropout: 0.03, labelFlip: 0.04 } as NoiseModel,
};

export function poseToHand(p: HandPose, n: NoiseModel, r: ReturnType<typeof rng>): Hand | null {
  if (n.dropout && r.u() < n.dropout) return null;
  const base = fakeHand(0, 0, p.gap, { open: p.open, handedness: p.handedness });
  const sc = p.scale ?? 1, rot = p.rot ?? 0, c = Math.cos(rot), s = Math.sin(rot);
  const image = base.image.map(q => ({
    x: p.x + (q.x * c - q.y * s) * sc + r.g() * n.img,
    y: p.y + (q.x * s + q.y * c) * sc + r.g() * n.img,
    z: 0,
  }));
  // world landmarks are metric: independent of distance to camera, but noisy (esp. depth)
  const world = base.world.map(q => ({ x: q.x + r.g() * n.world, y: q.y + r.g() * n.world, z: r.g() * n.world * 1.5 }));
  let handedness = base.handedness;
  if (n.labelFlip && r.u() < n.labelFlip) handedness = handedness === 'Right' ? 'Left' : 'Right';
  return { handedness, score: 0.95, image, world };
}

export function frame(t: number, poses: HandPose[], n: NoiseModel, r: ReturnType<typeof rng>): HandFrame {
  return { t, hands: poses.map(p => poseToHand(p, n, r)).filter((h): h is Hand => !!h) };
}
