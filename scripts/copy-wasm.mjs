// Copies MediaPipe's WASM runtime into public/ so it is served locally (no CDN version drift).
import { cpSync, mkdirSync } from 'node:fs';
mkdirSync('public/mediapipe', { recursive: true });
cpSync('node_modules/@mediapipe/tasks-vision/wasm', 'public/mediapipe/wasm', { recursive: true });
console.log('MediaPipe WASM copied to public/mediapipe/wasm');
