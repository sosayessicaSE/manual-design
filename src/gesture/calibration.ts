import { HandFrame } from '../input/types';
import { pinchRatio } from './pinch';
import { GestureSettings } from './engine';

/**
 * Two-step calibration: (1) open hand held still, (2) pinch held.
 * Learns the user's own open/closed pinch ratios and hand tremor, and derives
 * thresholds and filter strength from them.
 */
export interface CalibrationSample { ratio: number; x: number; y: number }

const median = (a: number[]) => { const s = [...a].sort((p, q) => p - q); return s[Math.floor(s.length / 2)] ?? 0; };
const std = (a: number[]) => { const m = a.reduce((p, q) => p + q, 0) / a.length; return Math.sqrt(a.reduce((p, q) => p + (q - m) ** 2, 0) / a.length); };

export function sampleFrame(f: HandFrame, pointerHand: 'Left' | 'Right', w: number, h: number): CalibrationSample | null {
  const hand = f.hands.find(x => x.handedness === pointerHand) ?? f.hands[0];
  if (!hand) return null;
  return { ratio: pinchRatio(hand), x: hand.image[9].x * w, y: hand.image[9].y * h };
}

export function computeCalibration(open: CalibrationSample[], closed: CalibrationSample[], current: GestureSettings): Partial<GestureSettings> {
  const o = median(open.map(s => s.ratio));
  const c = median(closed.map(s => s.ratio));
  if (!(o > c + 0.15)) throw new Error('Open and pinched hand looked too similar. Try again with a wider open hand.');
  // tremor in px (std of position while holding still); use the larger of the two phases
  const jitter = Math.max(std(open.map(s => s.x)) + std(open.map(s => s.y)), std(closed.map(s => s.x)) + std(closed.map(s => s.y))) / 2;
  const minCutoff = Math.min(1.5, Math.max(0.3, 1.6 / Math.max(jitter, 0.5)));
  return {
    thresholds: { ...current.thresholds, open: o, engage: c + 0.25 * (o - c), release: c + 0.42 * (o - c) },
    filter: { ...current.filter, minCutoff },
  };
}
