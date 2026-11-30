/**
 * Device-independent hand data. Every tracker (webcam/MediaPipe, Leap, ...) is
 * converted into this shape, so the gesture engine never knows which device is used.
 *
 * Landmark layout follows the 21-point MediaPipe convention:
 *  0 wrist | 1-4 thumb (CMC, MCP, IP, TIP) | 5-8 index (MCP, PIP, DIP, TIP)
 *  9-12 middle | 13-16 ring | 17-20 pinky
 */
export interface Vec3 { x: number; y: number; z: number }

export interface Hand {
  /** 'Left' | 'Right' from the user's point of view (already corrected for mirroring). */
  handedness: 'Left' | 'Right';
  /** Tracker confidence 0..1 */
  score: number;
  /**
   * Position in the camera view, normalized 0..1, already mirrored so that moving
   * the hand to the user's right increases x (like a mirror).
   */
  image: Vec3[];
  /** Metric 3D positions in meters, hand-centred. Used for scale-invariant pinch. */
  world: Vec3[];
}

export interface HandFrame {
  /** Timestamp in milliseconds (performance.now() clock). */
  t: number;
  hands: Hand[];
}

export interface InputProvider {
  readonly name: string;
  start(onFrame: (f: HandFrame) => void): Promise<void>;
  stop(): void;
}

export const LM = {
  WRIST: 0, THUMB_MCP: 2, THUMB_TIP: 4,
  INDEX_MCP: 5, INDEX_PIP: 6, INDEX_TIP: 8,
  MIDDLE_MCP: 9, MIDDLE_PIP: 10, MIDDLE_TIP: 12,
  RING_MCP: 13, RING_PIP: 14, RING_TIP: 16,
  PINKY_MCP: 17, PINKY_PIP: 18, PINKY_TIP: 20,
} as const;
