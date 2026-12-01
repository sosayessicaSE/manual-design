# Gesture precision benchmark (simulated hands)

`npm run bench` drives the gesture engine with synthetic hands and a noise model
(`tests/sim.ts`) that approximates MediaPipe Hand Landmarker on a 1920×1080 screen:

| Model | Landmark noise | World (3D) noise | Dropped frames | Left/Right label flips |
| --- | --- | --- | --- | --- |
| typical | ≈2px (0.0015) | 4% of palm | 0.5% | 1% |
| poor (dim room, cheap webcam) | ≈5px (0.004) | 9% of palm | 3% | 4% |

These are estimates, not measurements of a real webcam. They are useful for comparing
changes; real-world numbers come from the playground's precision tests.

## Results, 2026-12-01 (before → after this round of fixes)

Columns: typical 30fps / typical 60fps / poor 30fps / poor 60fps.

| Check | Before | After |
| --- | --- | --- |
| Hover jitter, p95 (px) | 1.3 / 0.8 / 2.2 / 1.9 | 1.3 / 0.8 / 2.3 / 1.9 (unchanged) |
| False pinches while hovering (per 20s) | 0 everywhere | 0 everywhere |
| False releases, loose pinch (per 20s) | 0 / 0 / 1 / 1 | 0 everywhere |
| **Drag paused ("frozen") with a loose pinch** | 9% / 4% / **69%** / **77%** | 0% / 0% / 1.8% / 1% |
| Pointer moves when you pinch (median px) | 1.0 / 0.7 / 3.5 / some pinches missed | 0.8 / 0.6 / 2.3 / 2.8 |
| Element moves when you let go (median px) | 0.2 / 0.4 / 0.1 / 0.1 | 0.2 everywhere |
| **Pinch engage latency (ms)** | 100 everywhere | 67 / 50 / 67 / 50 |
| Hover latency, step to 90% (ms) | 100 / 67 | unchanged |
| **Jump after a 150ms tracking dropout (px)** | 32 / 59 | 0 |
| **Pointer jump from Left/Right label flicker (max px)** | 141 / 260 / 653 / 532 | 0 / 0 / 1 / 1 |
| Spurious drops from label flicker (per 10s) | 0 / 0 / 2 / 2 | 0 |
| Fine mode flicker while other hand is open (toggles per 10s) | 2 / 0 / 12 / 37 | 0 |
| Two-hand scale wobble on a 300px box (px) | 2.6 / 2.0 / 7.5 / 8.0 | 2.0 / 1.5 / 6.2 / 6.7 |
| Drag to a target, simulated user: error median (px) | 0.7 / 0.7 / 0.4 / 0.6 | 0.7 / 0.7 / 0.6 / 0.6 |
| Same, with fine mode near the target (px) | 0.4–0.7 | 0.5–0.6 |

## What changed

1. **Rewind on release instead of freezing.** The drag used to pause whenever the pinch
   ratio crossed the engage threshold, which noisy tracking does constantly. Now it pauses
   only when the fingers are clearly opening, and on release the element goes back to where
   it was before they started opening.
2. **Pointer hand followed by position.** MediaPipe's Left/Right label flickers. With two
   hands visible, the engine now follows the hand it was already tracking, and ignores a lone
   hand that is further away than the pointer hand could have moved.
3. **Tracking gaps.** Hand motion during a gap longer than 100ms is ignored (like lifting a
   mouse), and drag speed is computed over the real time between samples.
4. **Fused pinch measurement.** Average of the 3D (world) and 2D (image) thumb-index ratios;
   about a third less noise in simulation.
5. **Faster pinch.** Dwell 60 → 30ms and a more responsive ratio filter, with no new false pinches.
6. **Fine mode hysteresis** (80ms in, 250ms out) that survives brief dropouts of either hand.
7. **Smoothed two-hand scale.**
8. **Camera loop** uses `requestVideoFrameCallback`, so each frame is processed as soon as it
   arrives (up to one display frame less latency) and exactly once.

`tests/robustness.test.ts` locks these in; all six tests fail on the previous engine.
