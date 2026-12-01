import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';
import { Hand, HandFrame, InputProvider } from './types';

const WASM = '/mediapipe/wasm';
const MODEL = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

/** Webcam + MediaPipe Hand Landmarker, running fully in the browser (GPU when available). */
export class MediaPipeProvider implements InputProvider {
  readonly name = 'Webcam (MediaPipe)';
  video = document.createElement('video');
  private lm?: HandLandmarker;
  private raf = 0;
  private stream?: MediaStream;
  private lastVideoTime = -1;
  private gen = 0;

  async start(onFrame: (f: HandFrame) => void) {
    this.stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 60 }, facingMode: 'user' },
    });
    this.video.srcObject = this.stream;
    this.video.playsInline = true; this.video.muted = true;
    await this.video.play();
    const fileset = await FilesetResolver.forVisionTasks(WASM);
    const make = (delegate: 'GPU' | 'CPU') => HandLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: MODEL, delegate },
      runningMode: 'VIDEO', numHands: 2,
      minHandDetectionConfidence: 0.6, minHandPresenceConfidence: 0.6, minTrackingConfidence: 0.6,
    });
    this.lm = await make('GPU').catch(() => make('CPU'));
    // Process each camera frame exactly once, as soon as it arrives. requestVideoFrameCallback
    // (Chrome/Edge/Safari) avoids up to one display frame of extra latency versus polling with
    // requestAnimationFrame, and gives a capture-accurate timestamp for the filters.
    const v = this.video as HTMLVideoElement & { requestVideoFrameCallback?: (cb: (now: number, meta: { mediaTime: number }) => void) => number };
    const process = () => {
      if (!this.lm || this.video.currentTime === this.lastVideoTime) return;
      this.lastVideoTime = this.video.currentTime;
      const t = performance.now();
      const r = this.lm.detectForVideo(this.video, t);
      const hands: Hand[] = r.landmarks.map((lms, i) => ({
        // MediaPipe labels assume a mirrored (selfie) image; we feed the raw camera, so swap.
        handedness: r.handedness[i]?.[0]?.categoryName === 'Left' ? 'Right' : 'Left',
        score: r.handedness[i]?.[0]?.score ?? 0,
        image: lms.map(p => ({ x: 1 - p.x, y: p.y, z: p.z })), // mirror so it feels like a mirror
        world: (r.worldLandmarks[i] ?? []).map(p => ({ x: -p.x, y: p.y, z: p.z })),
      }));
      onFrame({ t, hands });
    };
    if (v.requestVideoFrameCallback) {
      const gen = ++this.gen; // a stop()/start() cycle ends the old callback chain
      const onVideoFrame = () => { if (!this.lm || gen !== this.gen) return; process(); v.requestVideoFrameCallback!(onVideoFrame); };
      v.requestVideoFrameCallback(onVideoFrame);
    } else {
      const loop = () => { this.raf = requestAnimationFrame(loop); process(); };
      loop();
    }
  }

  stop() {
    cancelAnimationFrame(this.raf); this.gen++;
    this.stream?.getTracks().forEach(t => t.stop());
    this.lm?.close(); this.lm = undefined;
  }
}
