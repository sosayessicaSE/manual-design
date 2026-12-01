import { GestureEngine, GestureSettings, DEFAULT_SETTINGS, GestureState } from '../gesture/engine';
import { computeCalibration, sampleFrame, CalibrationSample } from '../gesture/calibration';
import { HandFrame, InputProvider } from '../input/types';
import { MediaPipeProvider } from '../input/mediapipe';
import { LeapProvider } from '../input/leap';
import { Recorder, RecordingProvider, parseRecording } from '../input/recording';
import { Snapper, DEFAULT_SNAP, SnapSettings, SnapResult } from '../editor/snap';
import { AxisLock, DEFAULT_AXIS_LOCK, AxisLockSettings } from '../editor/axisLock';

type Src = 'hand' | 'mouse';
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const board = $('board'), ring = $('ring'), ringFill = $('ringFill');
const status = (s: string) => ($('status').textContent = s);

// ---------- settings (persisted)
const KEY = 'md.gesture.settings.v1';
function loadSettings(): GestureSettings {
  try { const s = JSON.parse(localStorage.getItem(KEY) || 'null'); if (s) return { ...DEFAULT_SETTINGS, ...s, filter: { ...DEFAULT_SETTINGS.filter, ...s.filter }, thresholds: { ...DEFAULT_SETTINGS.thresholds, ...s.thresholds } }; } catch {}
  return structuredClone(DEFAULT_SETTINGS);
}
const saveSettings = () => { try { localStorage.setItem(KEY, JSON.stringify(engine.s)); } catch {} };
const engine = new GestureEngine(innerWidth, innerHeight, loadSettings());

// ---------- snapping + axis lock settings (persisted)
const EKEY = 'md.editor.settings.v1';
const editorSettings: { snap: SnapSettings; lock: AxisLockSettings } = (() => {
  try { const s = JSON.parse(localStorage.getItem(EKEY) || 'null'); if (s) return { snap: { ...DEFAULT_SNAP, ...s.snap }, lock: { ...DEFAULT_AXIS_LOCK, ...s.lock } }; } catch {}
  return { snap: { ...DEFAULT_SNAP }, lock: { ...DEFAULT_AXIS_LOCK } };
})();
const saveEditor = () => { try { localStorage.setItem(EKEY, JSON.stringify(editorSettings)); } catch {} };
const snapper = new Snapper(editorSettings.snap);
const axisLock = new AxisLock(editorSettings.lock);
let altDown = false, shiftDown = false, handFine = false;
const fineNow = () => shiftDown || handFine;
addEventListener('resize', () => engine.resize(innerWidth, innerHeight));

// ---------- board model
interface Box { el: HTMLDivElement; x: number; y: number; w: number; h: number }
let boxes: Box[] = [];
// px/py: last pointer position applied to this drag (board coords)
let grab: { box: Box; dx: number; dy: number; w0: number; h0: number; cx: number; cy: number; px: number; py: number; label: HTMLDivElement; src: Src } | null = null;
let selected: Box | null = null;
const toBoard = (x: number, y: number) => { const r = board.getBoundingClientRect(); return { x: x - r.left, y: y - r.top }; };

function addBox(x: number, y: number, w: number, h: number, color: string, text = '') {
  const el = document.createElement('div'); el.className = 'box'; el.style.background = color; el.textContent = text;
  board.appendChild(el); const b = { el, x, y, w, h }; place(b); boxes.push(b); return b;
}
function place(b: Box) { Object.assign(b.el.style, { left: b.x + 'px', top: b.y + 'px', width: b.w + 'px', height: b.h + 'px' }); }
function hit(x: number, y: number) { for (let i = boxes.length - 1; i >= 0; i--) { const b = boxes[i]; if (x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) return b; } return null; }
function clearBoard() { board.innerHTML = ''; boxes = []; grab = null; selected = null; }

// ---------- modes
type Mode = 'free' | 'target' | 'drag';
let mode: Mode = 'free';
const results: Record<string, Record<Src, number[]>> = { target: { hand: [], mouse: [] }, drag: { hand: [], mouse: [] } };
let target: { x: number; y: number; el: HTMLDivElement } | null = null;
let goal: { x: number; y: number; el: HTMLDivElement } | null = null;
let moved = false;

function setMode(m: Mode) {
  mode = m; clearBoard();
  for (const [id, mm] of [['modeFree', 'free'], ['modeTarget', 'target'], ['modeDrag', 'drag']] as const) $(id).classList.toggle('on', mm === m);
  $('results').hidden = m === 'free';
  if (m === 'free') {
    const colors = ['#d9572b', '#2b6cd9', '#2f9e6b', '#8a5cd6', '#c9a227'];
    ['Hero', 'Card', 'Button', 'Image', 'Nav'].forEach((t, i) => addBox(120 + i * 190, 140 + (i % 2) * 140, 150, 100, colors[i], t));
  } else nextTrial();
  renderResults();
}
function rand(a: number, b: number) { return a + Math.random() * (b - a); }
function nextTrial() {
  const r = board.getBoundingClientRect();
  if (mode === 'target') {
    target?.el.remove();
    const el = document.createElement('div'); el.className = 'target';
    target = { x: rand(120, r.width - 120), y: rand(100, r.height - 100), el };
    Object.assign(el.style, { left: target.x + 'px', top: target.y + 'px' }); board.appendChild(el);
  } else if (mode === 'drag') {
    clearBoard();
    const el = document.createElement('div'); el.className = 'goal';
    goal = { x: Math.round(rand(r.width * 0.5, r.width - 200)), y: Math.round(rand(80, r.height - 160)), el };
    Object.assign(el.style, { left: goal.x - 2 + 'px', top: goal.y - 2 + 'px', width: 84 + 'px', height: 64 + 'px' }); board.appendChild(el);
    addBox(Math.round(rand(80, r.width * 0.35)), Math.round(rand(80, r.height - 160)), 80, 60, '#2b6cd9');
  }
}
function record(kind: 'target' | 'drag', src: Src, err: number, extra: Record<string, unknown> = {}) {
  results[kind][src].push(err); renderResults();
  recorder?.mark(performance.now(), 'trial', { kind, source: src, err, ...extra });
}
function renderResults() {
  if (mode === 'free') return;
  const stats = (a: number[]) => { if (!a.length) return ['–', '–', '–']; const s = [...a].sort((p, q) => p - q); return [s[Math.floor(s.length / 2)].toFixed(1), (a.reduce((p, q) => p + q, 0) / a.length).toFixed(1), s.at(-1)!.toFixed(1)]; };
  const h = stats(results[mode].hand), m = stats(results[mode].mouse);
  $('results').innerHTML = `<h3>${mode === 'target' ? 'Tap the dot: distance from centre' : 'Drag into the outline: distance off'} (px)</h3>
  <table><tr><td></td><td>trials</td><td>median</td><td>mean</td><td>worst</td></tr>
  <tr><td>Hand</td><td>${results[mode].hand.length}</td><td>${h.join('</td><td>')}</td></tr>
  <tr><td>Mouse</td><td>${results[mode].mouse.length}</td><td>${m.join('</td><td>')}</td></tr></table>
  <p class="muted" style="margin:6px 0 0;font-size:12px">${mode === 'drag' ? 'Use fine adjust (other hand open) for the last few pixels.' : 'Pinch on the dot.'}</p>`;
}

// ---------- unified pointer handlers (mouse and hand behave identically)
function down(cx: number, cy: number, src: Src) {
  if (grab) return; // one drag at a time: the mouse can't steal a hand drag, or the other way round
  const { x, y } = toBoard(cx, cy); moved = false;
  if (mode === 'target' && target) { record('target', src, Math.hypot(x - target.x, y - target.y), { target: { x: target.x, y: target.y }, hit: { x, y } }); nextTrial(); return; }
  const b = hit(x, y); selected = b;
  if (!b) return;
  boxes.splice(boxes.indexOf(b), 1); boxes.push(b); board.appendChild(b.el); // bring to front
  const label = document.createElement('div'); label.className = 'coords'; board.appendChild(label);
  grab = { box: b, dx: x - b.x, dy: y - b.y, w0: b.w, h0: b.h, cx: b.x + b.w / 2, cy: b.y + b.h / 2, px: x, py: y, label, src };
  const r = board.getBoundingClientRect();
  snapper.begin(boxes.filter(o => o !== b).map(o => ({ x: o.x, y: o.y, w: o.w, h: o.h })), { x: 0, y: 0, w: r.width, h: r.height });
  axisLock.begin(b.x, b.y);
  b.el.classList.add('grabbed'); updateLabel();
}
function move(cx: number, cy: number, src: Src) {
  if (!grab || grab.src !== src) return; const { x, y } = toBoard(cx, cy);
  const b = grab.box; grab.px = x; grab.py = y;
  // raw position -> axis lock -> snapping. Alt bypasses both; the drag test measures raw precision.
  const bypass = altDown || mode === 'drag';
  const locked = axisLock.apply(x - grab.dx, y - grab.dy, { bypass });
  const res = snapper.snap({ x: locked.x, y: locked.y, w: b.w, h: b.h }, { fine: fineNow(), bypass });
  b.x = Math.round(res.rect.x * 10) / 10; b.y = Math.round(res.rect.y * 10) / 10;
  drawGuides(res, locked.axis);
  moved = true; place(b); updateLabel();
}
function scale(f: number) {
  if (!grab) return; const b = grab.box; const s = Math.max(0.2, Math.min(5, f));
  const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
  const sized = snapper.snapSize(grab.w0 * s, grab.h0 * s, { fine: fineNow(), bypass: altDown });
  b.w = Math.round(sized.w); b.h = Math.round(sized.h); b.x = cx - b.w / 2; b.y = cy - b.h / 2; place(b); updateLabel();
}
function scaleEnd() {
  if (!grab) return; const b = grab.box;
  grab.w0 = b.w; grab.h0 = b.h;
  // the box was resized around its centre: re-anchor the grab offset and the axis lock to the new
  // top-left, otherwise the next move snaps the old top-left back under the pointer (a visible jump)
  grab.dx = grab.px - b.x; grab.dy = grab.py - b.y;
  axisLock.begin(b.x, b.y);
}
/** `at`: final pointer position (screen px), e.g. the hand engine's rewound release point. */
function up(src: Src, at?: { x: number; y: number }) {
  if (!grab || grab.src !== src) return;
  if (at) { const p = toBoard(at.x, at.y); if (Math.abs(p.x - grab.px) > 0.01 || Math.abs(p.y - grab.py) > 0.01) move(at.x, at.y, src); }
  const b = grab.box;
  b.el.classList.remove('grabbed'); grab.label.remove(); snapper.end(); clearGuides();
  b.x = Math.round(b.x); b.y = Math.round(b.y); place(b);
  if (mode === 'drag' && goal && moved) { record('drag', src, Math.hypot(b.x - goal.x, b.y - goal.y), { goal: { x: goal.x, y: goal.y }, placed: { x: b.x, y: b.y } }); grab = null; setTimeout(nextTrial, 350); return; }
  grab = null;
}
function updateLabel() { if (!grab) return; const b = grab.box; grab.label.textContent = `x ${Math.round(b.x)}  y ${Math.round(b.y)}  ${b.w}×${b.h}`; Object.assign(grab.label.style, { left: b.x + b.w / 2 + 'px', top: b.y + 'px' }); }

// ---------- alignment guides
const guideLayer = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
guideLayer.id = 'guides';
function clearGuides() { guideLayer.innerHTML = ''; }
function drawGuides(res: SnapResult, lockAxis: 'x' | 'y' | null) {
  board.appendChild(guideLayer); // keep on top
  const parts: string[] = [];
  for (const g of res.guides) {
    const [x1, y1, x2, y2] = g.axis === 'x' ? [g.pos, g.from - 8, g.pos, g.to + 8] : [g.from - 8, g.pos, g.to + 8, g.pos];
    parts.push(`<line class="guide ${g.kind}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/>`);
  }
  for (const m of res.gaps) {
    const [x1, y1, x2, y2] = m.axis === 'x' ? [m.a, m.at, m.b, m.at] : [m.at, m.a, m.at, m.b];
    const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
    parts.push(`<line class="gap" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/><text class="gapLabel" x="${mx}" y="${my - 5}">${Math.round(Math.abs(m.b - m.a))}</text>`);
  }
  if (lockAxis && grab) {
    const b = grab.box; const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
    parts.push(lockAxis === 'x' ? `<line class="lock" x1="0" y1="${cy}" x2="9999" y2="${cy}"/>` : `<line class="lock" x1="${cx}" y1="0" x2="${cx}" y2="9999"/>`);
  }
  guideLayer.innerHTML = parts.join('');
}

let hovered: Box | null = null;
function hover(cx: number, cy: number) {
  const { x, y } = toBoard(cx, cy); const b = grab ? null : hit(x, y);
  if (b !== hovered) { hovered?.el.classList.remove('hover'); b?.el.classList.add('hover'); hovered = b; }
}

// ---------- mouse (Shift = fine adjust, same factor as hands)
let mouse: { x: number; y: number; lx: number; ly: number } | null = null;
board.addEventListener('pointerdown', e => { if (e.button !== 0) return; board.setPointerCapture(e.pointerId); mouse = { x: e.clientX, y: e.clientY, lx: e.clientX, ly: e.clientY }; down(e.clientX, e.clientY, 'mouse'); });
board.addEventListener('pointermove', e => {
  if (!mouse) { hover(e.clientX, e.clientY); return; }
  const k = e.shiftKey ? engine.s.fineFactor : 1;
  mouse.x += (e.clientX - mouse.lx) * k; mouse.y += (e.clientY - mouse.ly) * k; mouse.lx = e.clientX; mouse.ly = e.clientY;
  move(mouse.x, mouse.y, 'mouse');
});
const mouseUp = () => { if (!mouse) return; mouse = null; up('mouse'); };
board.addEventListener('pointerup', mouseUp);
board.addEventListener('pointercancel', mouseUp); // e.g. touch gesture taken over by the browser
addEventListener('keydown', e => {
  if (e.key === 'Shift') { engine.forceFine = true; shiftDown = true; }
  if (e.key === 'Alt') { altDown = true; e.preventDefault(); }
  const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
  if (d && selected) { const m = e.shiftKey ? 10 : 1; selected.x += d[0] * m; selected.y += d[1] * m; place(selected); e.preventDefault(); }
});
addEventListener('keyup', e => { if (e.key === 'Shift') { engine.forceFine = false; shiftDown = false; } if (e.key === 'Alt') altDown = false; });
addEventListener('blur', () => { altDown = shiftDown = false; engine.forceFine = false; });

// ---------- hands
let provider: InputProvider | null = null;
let calib: { phase: 'open' | 'closed'; samples: CalibrationSample[]; open?: CalibrationSample[]; until: number } | null = null;
let frames = 0, fpsT = performance.now(), fps = 0;

function onFrame(f: HandFrame) {
  frames++; if (f.t - fpsT > 1000) { fps = (frames * 1000) / (f.t - fpsT); frames = 0; fpsT = f.t; }
  drawLandmarks(f);
  recorder?.add(f);
  if (recorder) $('recordBtn').textContent = `Stop recording (${(recorder.durationMs / 1000).toFixed(0)}s)`;
  if (calib) { stepCalibration(f); return; }
  const s = engine.update(f);
  handFine = s.fine;
  if (recorder) for (const ev of s.events) recorder.mark(f.t, ev.type, { x: Math.round(ev.x), y: Math.round(ev.y) });
  for (const ev of s.events) {
    if (ev.type === 'down') down(ev.x, ev.y, 'hand');
    else if (ev.type === 'move') move(ev.x, ev.y, 'hand');
    else if (ev.type === 'up') up('hand', ev); // engine rewinds the release point to before the fingers opened
    else if (ev.type === 'scale') scale(ev.scale!);
    else if (ev.type === 'scale-end') scaleEnd();
  }
  if (s.phase === 'hover') hover(s.x, s.y);
  drawRing(s, f.hands.length > 0);
  $('hud').textContent = `${fps.toFixed(0)} fps · pinch ${s.ratio.toFixed(2)} · ${s.phase}${s.fine ? ' · FINE' : ''}${s.frozen ? ' · hold' : ''}`;
}
function drawRing(s: GestureState, visible: boolean) {
  ring.style.display = visible || s.phase === 'drag' ? 'flex' : 'none';
  ring.style.transform = `translate(${s.x}px, ${s.y}px)`;
  ring.className = [s.phase === 'drag' ? 'drag' : '', s.fine ? 'fine' : '', s.frozen ? 'frozen' : ''].join(' ');
  ringFill.style.transform = `scale(${s.phase === 'drag' ? 0.35 : s.progress * 0.8})`;
}
const canvas = $<HTMLCanvasElement>('overlay'); const ctx = canvas.getContext('2d')!;
const BONES = [[0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12], [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [17, 18], [18, 19], [19, 20], [0, 17]];
function drawLandmarks(f: HandFrame) {
  if (canvas.width !== 480) { canvas.width = 480; canvas.height = 270; } // avoid re-allocating every frame
  ctx.clearRect(0, 0, 480, 270);
  const m = engine.s.margin; ctx.strokeStyle = '#ffffff55'; ctx.setLineDash([4, 4]); ctx.strokeRect(m * 480, m * 270, (1 - 2 * m) * 480, (1 - 2 * m) * 270); ctx.setLineDash([]);
  for (const h of f.hands) {
    ctx.strokeStyle = h.handedness === engine.s.pointerHand ? '#ff8a5c' : '#7fb0ff'; ctx.lineWidth = 2;
    for (const [a, b] of BONES) { ctx.beginPath(); ctx.moveTo(h.image[a].x * 480, h.image[a].y * 270); ctx.lineTo(h.image[b].x * 480, h.image[b].y * 270); ctx.stroke(); }
  }
}

$('start').onclick = async () => {
  if (provider) { stopRecording(); provider.stop(); provider = null; $('start').textContent = 'Start camera'; $<HTMLButtonElement>('recordBtn').disabled = true; ring.style.display = 'none'; $('preview').style.display = 'none'; return; }
  const src = $<HTMLSelectElement>('source').value;
  status('Starting… (first load downloads the hand model, ~8 MB)');
  const startBtn = $<HTMLButtonElement>('start'); startBtn.disabled = true; // a second click would open a second camera
  try {
    const p = src === 'leap' ? new LeapProvider() : new MediaPipeProvider();
    await p.start(onFrame);
    provider = p; $('start').textContent = 'Stop'; $<HTMLButtonElement>('calibrate').disabled = false; $<HTMLButtonElement>('recordBtn').disabled = false;
    if (p instanceof MediaPipeProvider) { const v = $<HTMLVideoElement>('video'); v.srcObject = p.video.srcObject; v.play(); }
    $('preview').style.display = 'block';
    status(`${p.name} running. Calibrate once for best precision.`);
  } catch (e: any) { status('Could not start: ' + (e?.message ?? e)); }
  finally { startBtn.disabled = false; }
};

// ---------- calibration
const CAL_MS = 2200;
$('calibrate').onclick = () => { calib = { phase: 'open', samples: [], until: performance.now() + CAL_MS + 800 }; $('calib').hidden = false; showCalib(); };
function showCalib() {
  if (!calib) return;
  $('calibTitle').textContent = calib.phase === 'open' ? 'Step 1 of 2: open hand' : 'Step 2 of 2: pinch';
  $('calibText').textContent = calib.phase === 'open' ? `Hold your ${engine.s.pointerHand.toLowerCase()} hand open, relaxed, and as still as you can.` : 'Now touch your thumb and index finger together and hold still.';
}
function stepCalibration(f: HandFrame) {
  if (!calib) return;
  const left = calib.until - f.t;
  $('calibBar').style.width = `${Math.max(0, Math.min(100, 100 - (left / CAL_MS) * 100))}%`;
  if (left < CAL_MS) { const s = sampleFrame(f, engine.s.pointerHand, innerWidth, innerHeight); if (s) calib.samples.push(s); }
  if (left > 0) return;
  if (calib.phase === 'open') { calib = { phase: 'closed', samples: [], open: calib.samples, until: f.t + CAL_MS + 800 }; showCalib(); return; }
  try {
    const res = computeCalibration(calib.open!, calib.samples, engine.s);
    engine.applySettings(res); saveSettings(); renderSettings();
    status(`Calibrated: pinch engages at ${res.thresholds!.engage.toFixed(2)}, releases at ${res.thresholds!.release.toFixed(2)}, smoothing ${res.filter!.minCutoff.toFixed(2)} Hz.`);
  } catch (e: any) { status(e.message); }
  calib = null; $('calib').hidden = true;
}

// ---------- tuning panel
const SLIDERS: [string, string, number, number, number, (s: GestureSettings) => number, (s: GestureSettings, v: number) => void][] = [
  ['Smoothing when still (min cutoff, Hz)', 'Lower = steadier, more lag', 0.05, 3, 0.05, s => s.filter.minCutoff, (s, v) => (s.filter.minCutoff = v)],
  ['Responsiveness when fast (beta)', 'Higher = less lag on quick moves', 0, 0.03, 0.001, s => s.filter.beta, (s, v) => (s.filter.beta = v)],
  ['Pinch engages below', '', 0.05, 0.8, 0.01, s => s.thresholds.engage, (s, v) => (s.thresholds.engage = v)],
  ['Pinch releases above', 'Gap to engage = hysteresis', 0.1, 1, 0.01, s => s.thresholds.release, (s, v) => (s.thresholds.release = v)],
  ['Pinch must hold (ms)', '', 0, 200, 10, s => s.thresholds.engageDwellMs, (s, v) => (s.thresholds.engageDwellMs = v)],
  ['Drag gain, slow hand', 'Lower = finer control', 0.05, 1.5, 0.05, s => s.gainSlow, (s, v) => (s.gainSlow = v)],
  ['Drag gain, fast hand', '', 0.3, 3, 0.05, s => s.gainFast, (s, v) => (s.gainFast = v)],
  ['Fine-adjust factor', '', 0.05, 1, 0.05, s => s.fineFactor, (s, v) => (s.fineFactor = v)],
  ['Camera edge margin', 'Reach the screen edge with less arm movement', 0, 0.3, 0.01, s => s.margin, (s, v) => (s.margin = v)],
];
const EDITOR_SLIDERS: [string, number, number, number, () => number, (v: number) => void][] = [
  ['Snap distance (px)', 0, 20, 1, () => editorSettings.snap.threshold, v => { editorSettings.snap.threshold = v; editorSettings.snap.release = Math.max(v + 3, Math.round(v * 1.8)); }],
  ['Grid (px, 0 = off)', 0, 32, 1, () => editorSettings.snap.grid, v => (editorSettings.snap.grid = v)],
  ['Axis lock breaks after (px)', 8, 80, 1, () => editorSettings.lock.breakAway, v => (editorSettings.lock.breakAway = v)],
];
function renderEditorSettings(el: HTMLElement) {
  const h = document.createElement('div'); h.className = 'row'; h.style.marginTop = '14px'; h.innerHTML = '<b>Snapping</b><span class="muted" style="font-size:11px">hold Alt to place freely</span>'; el.appendChild(h);
  EDITOR_SLIDERS.forEach(([name, min, max, step, get, set]) => {
    const l = document.createElement('label');
    l.innerHTML = `<div class="row"><span>${name}</span><span>${get()}</span></div><input type="range" min="${min}" max="${max}" step="${step}" value="${get()}">`;
    const input = l.querySelector('input')!;
    input.oninput = () => { set(+input.value); saveEditor(); l.querySelector('.row span:last-child')!.textContent = input.value; };
    el.appendChild(l);
  });
}
function renderSettings() {
  const el = $('settings'); el.innerHTML = '<div class="row"><b>Tuning</b><span><button id="swap">Pointer: ' + engine.s.pointerHand + ' hand</button></span></div>';
  SLIDERS.forEach(([name, hint, min, max, step, get, set]) => {
    const l = document.createElement('label'); const v = get(engine.s);
    l.innerHTML = `<div class="row"><span>${name}</span><span>${v.toFixed(step < 0.01 ? 3 : 2)}</span></div><input type="range" min="${min}" max="${max}" step="${step}" value="${v}">${hint ? `<span style="font-size:11px">${hint}</span>` : ''}`;
    const input = l.querySelector('input')!;
    input.oninput = () => { const s = engine.s; set(s, +input.value); engine.applySettings(s); saveSettings(); l.querySelector('.row span:last-child')!.textContent = (+input.value).toFixed(step < 0.01 ? 3 : 2); };
    el.appendChild(l);
  });
  renderEditorSettings(el);
  const reset = document.createElement('button'); reset.textContent = 'Reset to defaults'; reset.style.marginTop = '12px';
  reset.onclick = () => { engine.applySettings(structuredClone(DEFAULT_SETTINGS)); Object.assign(editorSettings.snap, DEFAULT_SNAP); Object.assign(editorSettings.lock, DEFAULT_AXIS_LOCK); saveSettings(); saveEditor(); renderSettings(); };
  el.appendChild(reset);
  $('swap').onclick = () => { engine.applySettings({ pointerHand: engine.s.pointerHand === 'Right' ? 'Left' : 'Right' }); saveSettings(); renderSettings(); };
}
$('settingsBtn').onclick = () => { const el = $('settings'); el.hidden = !el.hidden; $('settingsBtn').classList.toggle('on', !el.hidden); };
$('modeFree').onclick = () => setMode('free');
$('modeTarget').onclick = () => setMode('target');
$('modeDrag').onclick = () => setMode('drag');

// ---------- snap / axis-lock toggles
function syncToggles() {
  $('snapBtn').classList.toggle('on', editorSettings.snap.enabled);
  $('lockBtn').classList.toggle('on', editorSettings.lock.enabled);
}
$('snapBtn').onclick = () => { editorSettings.snap.enabled = !editorSettings.snap.enabled; saveEditor(); syncToggles(); };
$('lockBtn').onclick = () => { editorSettings.lock.enabled = !editorSettings.lock.enabled; saveEditor(); syncToggles(); };

// ---------- record real hand data (landmarks only, no video) / replay a recording
let recorder: Recorder | null = null;
function stopRecording() {
  if (!recorder) return;
  const rec = recorder.finish(); recorder = null;
  $('recordBtn').textContent = 'Record'; $('recordBtn').classList.remove('rec');
  const blob = new Blob([JSON.stringify(rec)], { type: 'application/json' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
  a.download = `hand-recording-${rec.createdAt.replace(/[:.]/g, '-').slice(0, 19)}.json`; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  status(`Saved ${rec.frames.length} frames (${((rec.frames.at(-1)?.t ?? 0) / 1000).toFixed(0)}s). Send the file to Claude, or put it in tests/recordings/.`);
}
$('recordBtn').onclick = () => {
  if (recorder) { stopRecording(); return; }
  recorder = new Recorder(provider?.name ?? 'unknown', { w: innerWidth, h: innerHeight }, { gesture: engine.s, editor: editorSettings });
  recorder.mark(performance.now(), 'mode', { mode });
  $('recordBtn').classList.add('rec');
  status('Recording hand landmarks (no video). Try the precision tests, then press Stop.');
};
$('loadBtn').onclick = () => $<HTMLInputElement>('loadFile').click();
$<HTMLInputElement>('loadFile').onchange = async e => {
  const file = (e.target as HTMLInputElement).files?.[0]; if (!file) return;
  try {
    const rec = parseRecording(await file.text());
    stopRecording(); provider?.stop();
    const p = new RecordingProvider(rec); await p.start(onFrame); provider = p;
    $('start').textContent = 'Stop'; $('preview').style.display = 'block';
    status(`Replaying ${file.name}: ${rec.frames.length} frames recorded with ${rec.provider}.`);
  } catch (err: any) { status('Could not load: ' + (err?.message ?? err)); }
};

syncToggles(); renderSettings(); setMode('free');
(window as any).__mdFeed = onFrame; // test hook: feed synthetic HandFrames
