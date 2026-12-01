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
  // with two hands in view, never fall back to the other hand (labels flicker, but a wrong sample skews the thresholds)
  const hand = f.hands.find(x => x.handedness === pointerHand) ?? (f.hands.length === 1 ? f.hands[0] : undefined);
  if (!hand) return null;
  return { ratio: pinchRatio(hand), x: hand.image[9].x * w, y: hand.image[9].y * h };
}

/** Fewest samples per phase for a trustworthy result (~0.5 s at 30 fps). */
export const MIN_CALIBRATION_SAMPLES = 15;

export function computeCalibration(open: CalibrationSample[], closed: CalibrationSample[], current: GestureSettings): Partial<GestureSettings> {
  if (open.length < MIN_CALIBRATION_SAMPLES || closed.length < MIN_CALIBRATION_SAMPLES)
    throw new Error('Your hand was not visible long enough. Keep it inside the camera view and try again.');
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
