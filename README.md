# Manual Design

Edit any website by hand: open it full-screen as an editable copy, then move, resize and
scale elements with precise hand gestures (webcam) or the mouse. Claude connects through MCP
to read the edited layout and turn it into code.

**Status:** step 1 of the MVP, the gesture engine and a playground to tune and measure precision.
Next: site capture ("flatten" any URL), the editor, the MCP server and HTML export.

## Run it

Requires Node 20+.

```bash
npm install
npm run dev
```

Open http://localhost:5173 in Chrome or Edge, click **Start camera**, allow the webcam, then **Calibrate**.

## Gestures

| Action | Gesture |
| --- | --- |
| Point | Move your hand (right hand by default; change it in Tuning) |
| Grab | Pinch thumb and index finger |
| Let go | Open the fingers |
| Fine adjust | Hold your other hand open (or hold Shift): movement is 5x slower |
| Scale | While grabbing, pinch with the other hand and spread or close the hands |
| Nudge | Arrow keys move the selected element 1px (Shift = 10px) |

The pointer ring fills as you close a pinch, turns orange while dragging, blue in fine mode,
and dashed when the drag is paused because your fingers started opening.

## How the precision works (`src/gesture`)

1. **Scale-invariant pinch.** Thumb-index gap divided by palm size, using MediaPipe's metric 3D
   landmarks, so it behaves the same near or far from the camera.
2. **Hysteresis + dwell.** Engages below one threshold, releases above a higher one, and each
   must hold for ~30-50 ms. No flicker at the boundary. The pinch measure fuses 3D and 2D landmarks.
3. **Stable anchor.** The pointer is the palm centre plus an offset to the pinch point; the offset
   freezes as the fingers close, so pinching never moves the pointer.
4. **One Euro filter** on the pointer: heavy smoothing when slow, little lag when fast.
5. **Relative drag with speed-based gain** (like mouse acceleration): slow movements are scaled
   down to ~0.35x for sub-pixel control; fast ones cover distance.
6. **Clean release.** On release the element goes back to where it was before the fingers started
   opening, so letting go never nudges it, without pausing the drag on noisy frames.
7. **Fine-adjust clutch** with the other hand (open palm), 0.2x by default.
8. **Robust tracking.** The pointer hand is followed by position (MediaPipe's Left/Right label
   flickers), and hand motion during tracking gaps is ignored.
9. **Calibration** learns your open and pinched hand and your tremor, then sets thresholds and filter strength.

The precision tests (tap a 12px dot, drag a box into an outline) report median / mean / worst
error in pixels for hand and mouse side by side, so tuning changes can be measured.

## Input devices (`src/input`)

All trackers implement `InputProvider` and emit the same 21-point `HandFrame`, so the gesture
engine doesn't care where data comes from.

- `mediapipe.ts`: webcam + MediaPipe Hand Landmarker in the browser (GPU, falls back to CPU).
- `leap.ts`: Ultraleap / Leap Motion via the local tracking WebSocket. Written but untested without hardware.

## Tests

```bash
npm test
```

Covers the filter, pinch hysteresis, "pinching doesn't move the pointer", slow-drag and fine gain,
clean release, jitter while holding a drag, and robustness to noisy tracking (label flicker,
dropouts, loose pinches, fast swipes).

## Benchmark

```bash
npm run bench
```

Simulated hands with a MediaPipe-like noise model. Results and history: [docs/precision-benchmark.md](docs/precision-benchmark.md).
