import { Hand, HandFrame, InputProvider, Vec3 } from './types';

/**
 * Ultraleap / Leap Motion provider via the local tracking WebSocket
 * (Ultraleap "Tracking WebSocket" service, ws://localhost:6437/v7.json).
 * Converts Leap's finger bones (mm) into the same 21-point layout as MediaPipe.
 * NOTE: untested without hardware. Leap gives true 3D at ~120 Hz, so the same
 * gesture engine should get noticeably steadier input.
 */
export class LeapProvider implements InputProvider {
  readonly name = 'Ultraleap (WebSocket)';
  private ws?: WebSocket;
  constructor(private url = 'ws://localhost:6437/v7.json') {}

  start(onFrame: (f: HandFrame) => void) {
    return new Promise<void>((resolve, reject) => {
      const ws = (this.ws = new WebSocket(this.url));
      ws.onopen = () => { ws.send(JSON.stringify({ enableGestures: false })); ws.send(JSON.stringify({ background: true })); resolve(); };
      ws.onerror = () => reject(new Error('Could not reach the Ultraleap tracking service on ' + this.url));
      ws.onmessage = ev => {
        let d: any;
        try { d = JSON.parse(ev.data); } catch { return; }
        if (!Array.isArray(d?.hands)) return;
        const pointables: any[] = Array.isArray(d.pointables) ? d.pointables : [];
        // a hand with missing finger joints would crash the gesture engine, so skip it
        const hands = d.hands.map((h: any) => toHand(h, pointables.filter(p => p.handId === h.id))).filter((h: Hand | null): h is Hand => !!h);
        onFrame({ t: performance.now(), hands });
      };
    });
  }
  stop() { this.ws?.close(); }
}

// Interaction box (mm) mapped to 0..1 image space.
const X = [-180, 180], Y = [80, 420];
function toHand(h: any, fingers: any[]): Hand | null {
  const world: Vec3[] = new Array(21);
  const mm = (p: number[]) => ({ x: p[0] / 1000, y: -p[1] / 1000, z: p[2] / 1000 });
  world[0] = mm(h.wrist ?? h.palmPosition);
  for (const f of fingers.sort((a, b) => a.type - b.type)) {
    const base = f.type === 0 ? 1 : 1 + f.type * 4;
    const joints = f.type === 0
      ? [f.mcpPosition, f.pipPosition, f.dipPosition, f.btipPosition ?? f.tipPosition]
      : [f.mcpPosition, f.pipPosition, f.dipPosition, f.btipPosition ?? f.tipPosition];
    joints.forEach((j: number[], k: number) => { world[base + k] = mm(j); });
  }
  for (let k = 0; k < 21; k++) if (!world[k]) return null;
  const image = world.map(p => ({
    x: (p.x * 1000 - X[0]) / (X[1] - X[0]),
    y: 1 - (-p.y * 1000 - Y[0]) / (Y[1] - Y[0]),
    z: p.z,
  }));
  return { handedness: h.type === 'left' ? 'Left' : 'Right', score: h.confidence ?? 1, image, world };
}
