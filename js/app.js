import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import * as Hull from './hull.js';
import { autoMask } from './mask.js';
import { aiMask, AI_MODELS } from './ai.js';

// ---------------------------------------------------------------------------
// 視角定義
// ---------------------------------------------------------------------------
const VIEWS = [
  { key: 'side', name: '側面', required: true, aspect: 3.0,
    hint: '拍車子左側，車頭朝畫面左方。範圍框要剛好框住車頭到車尾、車頂到輪胎著地點。',
    icon: '<path d="M4 24h56M8 24c0-5 2-9 8-10l10-6h14l10 6c6 1 8 5 8 10" fill="none" stroke="currentColor" stroke-width="2.5"/><circle cx="18" cy="24" r="5" fill="none" stroke="currentColor" stroke-width="2.5"/><circle cx="46" cy="24" r="5" fill="none" stroke="currentColor" stroke-width="2.5"/>' },
  { key: 'front', name: '正面', aspect: 1.35,
    hint: '正對車頭、鏡頭與車身中心等高。範圍框左右框到後視鏡外緣，上至車頂、下至輪胎著地。',
    icon: '<path d="M14 28V16l6-10h24l6 10v12M14 16h36M18 28v4M46 28v4M20 21h6M38 21h6" fill="none" stroke="currentColor" stroke-width="2.5"/>' },
  { key: 'rear', name: '後面', aspect: 1.35,
    hint: '正對車尾。範圍框同正面（上至車頂、下至輪胎著地）。',
    icon: '<path d="M14 28V16l6-10h24l6 10v12M14 16h36M18 28v4M46 28v4M18 21h8M38 21h8M28 25h8" fill="none" stroke="currentColor" stroke-width="2.5"/>' },
  { key: 'top', name: '俯視', aspect: 2.5,
    hint: '由正上方往下看，車頭朝畫面左方（空拍機或三視圖）。範圍框左右為車頭到車尾。',
    icon: '<rect x="6" y="8" width="52" height="20" rx="8" fill="none" stroke="currentColor" stroke-width="2.5"/><path d="M22 10v16M42 11v14" stroke="currentColor" stroke-width="2.5"/>' },
];
const VIEW_BY_KEY = Object.fromEntries(VIEWS.map((v) => [v.key, v]));
const MAX_IMG = 1600;      // 工作影像長邊上限
const MASK_RGB = [255, 59, 107];

const state = {
  views: {},               // key -> { img, ctx, data(ImageData), mask, mctx, crop, flip, undo:[] }
  active: 'side',
  tool: 'crop',
  mesh: null,
};

const $ = (s) => document.querySelector(s);
const appEl = $('#app');

// ---------------------------------------------------------------------------
// 共用 UI
// ---------------------------------------------------------------------------
function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => (t.hidden = true), ms);
}
async function busy(text, fn) {
  $('#busyText').textContent = text;
  $('#busy').hidden = false;
  await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 30)));
  try { return await fn(); } finally { $('#busy').hidden = true; }
}
function setBusyText(t) { $('#busyText').textContent = t; }

// 去背方法（記住使用者的選擇）
const aiReady = new Set();
function updateAiStatus() {
  const m = $('#autoMethod').value;
  const isAI = m in AI_MODELS;
  $('#colorOpts').hidden = isAI;
  $('#aiStatus').hidden = !isAI;
  if (isAI) $('#aiStatus').textContent = aiReady.has(m) ? '模型已就緒・離線可用' : `首次使用會載入模型（${AI_MODELS[m].size}）`;
}
try { const saved = localStorage.getItem('car3d.autoMethod'); if (saved) $('#autoMethod').value = saved; } catch {}
$('#autoMethod').addEventListener('change', () => {
  try { localStorage.setItem('car3d.autoMethod', $('#autoMethod').value); } catch {}
  updateAiStatus();
});
updateAiStatus();

function setStep(n) {
  appEl.dataset.step = n;
  document.querySelectorAll('#stepNav button').forEach((b) => b.classList.toggle('on', b.dataset.step == n));
  if (n == 2) requestAnimationFrame(drawEditor);
  if (n == 3) requestAnimationFrame(resizeViewer);
}
document.querySelectorAll('#stepNav button').forEach((b) => b.addEventListener('click', () => setStep(+b.dataset.step)));

// ---------------------------------------------------------------------------
// 視角卡片
// ---------------------------------------------------------------------------
function renderViewList() {
  const list = $('#viewList');
  list.innerHTML = '';
  for (const def of VIEWS) {
    const v = state.views[def.key];
    const card = document.createElement('div');
    card.className = 'view-card' + (state.active === def.key ? ' active' : '');
    const maskPct = v ? Math.round(maskCoverage(v) * 100) : 0;
    card.innerHTML = `
      <div class="thumb">${v ? '' : `<svg viewBox="0 0 64 36">${def.icon}</svg>`}</div>
      <div>
        <div class="name">${def.name}${def.required ? '<em>必要</em>' : ''}</div>
        <div class="status ${v && maskPct ? 'ok' : ''}">${v ? (maskPct ? `✓ 輪廓 ${maskPct}%` : '尚無輪廓，請去背') : '未拍攝'}</div>
      </div>
      <div class="btns">
        <button data-act="cam">📷 拍照</button>
        <button data-act="file">🖼 選擇</button>
        ${v ? '<button data-act="del" title="移除">✕</button>' : ''}
      </div>`;
    if (v) card.querySelector('.thumb').style.backgroundImage = `url(${thumbURL(v)})`;
    card.addEventListener('click', (e) => {
      const act = e.target.closest('button')?.dataset.act;
      state.active = def.key;
      if (act === 'cam') openCamera(def.key);
      else if (act === 'file') pickFile(def.key, false);
      else if (act === 'del') { delete state.views[def.key]; renderViewList(); }
      else if (v) setStep(2);
      renderViewList();
      syncEditorUI();
      drawEditor();
    });
    list.appendChild(card);
  }
}
function thumbURL(v) {
  if (v._thumb && v._thumbVer === v.ver) return v._thumb;
  const c = document.createElement('canvas');
  const s = 160 / Math.max(v.crop.w, v.crop.h);
  c.width = Math.max(1, v.crop.w * s); c.height = Math.max(1, v.crop.h * s);
  const g = c.getContext('2d');
  g.drawImage(v.img, v.crop.x, v.crop.y, v.crop.w, v.crop.h, 0, 0, c.width, c.height);
  g.globalAlpha = 0.45;
  g.drawImage(v.mask, v.crop.x, v.crop.y, v.crop.w, v.crop.h, 0, 0, c.width, c.height);
  v._thumb = c.toDataURL('image/jpeg', 0.7); v._thumbVer = v.ver;
  return v._thumb;
}
function maskCoverage(v) {
  const d = v.mctx.getImageData(v.crop.x, v.crop.y, v.crop.w, v.crop.h).data;
  let n = 0;
  for (let i = 3; i < d.length; i += 16) if (d[i] > 127) n++;
  return n / (d.length / 16);
}

// ---------------------------------------------------------------------------
// 讀入影像
// ---------------------------------------------------------------------------
let pendingKey = 'side';
function pickFile(key, capture) {
  pendingKey = key;
  const inp = capture ? $('#fileCapture') : $('#fileInput');
  inp.value = '';
  inp.click();
}
for (const id of ['#fileInput', '#fileCapture']) {
  $(id).addEventListener('change', async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    const bmp = await loadBitmap(f);
    await busy('讀取照片並自動去背…', () => setViewImage(pendingKey, bmp));
  });
}
async function loadBitmap(blob) {
  try { return await createImageBitmap(blob, { imageOrientation: 'from-image' }); }
  catch {
    const url = URL.createObjectURL(blob);
    const im = new Image(); im.src = url; await im.decode();
    return im;
  }
}

/** 設定某視角的影像；crop 單位為原始影像像素（可省略）。 */
async function setViewImage(key, source, crop = null, opts = {}) {
  const sw = source.width ?? source.videoWidth, sh = source.height ?? source.videoHeight;
  const sc = Math.min(1, MAX_IMG / Math.max(sw, sh));
  const img = document.createElement('canvas');
  img.width = Math.round(sw * sc); img.height = Math.round(sh * sc);
  const ctx = img.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(source, 0, 0, img.width, img.height);
  const mask = document.createElement('canvas');
  mask.width = img.width; mask.height = img.height;
  const mctx = mask.getContext('2d', { willReadFrequently: true });
  let c = crop
    ? { x: crop.x * sc, y: crop.y * sc, w: crop.w * sc, h: crop.h * sc }
    : { x: img.width * 0.03, y: img.height * 0.03, w: img.width * 0.94, h: img.height * 0.94 };
  const v = { img, ctx, data: ctx.getImageData(0, 0, img.width, img.height), mask, mctx, crop: clampCrop(c, img), flip: !!opts.flip, undo: [], ver: 0 };
  state.views[key] = v;
  state.active = key;
  await runAuto(v, opts);
  if (key === 'side' && !colorTouched) $('#carColor').value = medianMaskedColor(v);
  renderViewList();
  syncEditorUI();
  if (!opts.silent) setStep(2);
  drawEditor();
}
function clampCrop(c, img) {
  let x = Math.max(0, Math.min(c.x, img.width - 8)), y = Math.max(0, Math.min(c.y, img.height - 8));
  let w = Math.max(8, Math.min(c.w, img.width - x)), h = Math.max(8, Math.min(c.h, img.height - y));
  return { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
}

// ---------------------------------------------------------------------------
// 遮罩操作
// ---------------------------------------------------------------------------
function pushUndo(v) {
  v.undo.push(v.mctx.getImageData(0, 0, v.mask.width, v.mask.height));
  if (v.undo.length > 6) v.undo.shift();
}
/** 自動去背：依選擇的方法（顏色 / AI 快速 / AI 精細）產生輪廓。 */
async function runAuto(v, opts = {}) {
  const method = opts.method || $('#autoMethod').value;
  pushUndo(v);
  let m;
  if (method in AI_MODELS) {
    const info = AI_MODELS[method];
    try {
      const r = await aiMask(v.img, v.crop, method, {
        onProgress: (f, stage) => setBusyText(stage === 'init' ? `初始化 ${info.label} 模型…` : `下載 ${info.label} 模型 ${Math.round(f * 100)}%（${info.size}，只需一次）`),
      });
      m = r.mask;
      aiReady.add(method); updateAiStatus();
      setBusyText('AI 去背完成');
      console.info(`[AI] ${method} 推論 ${Math.round(r.ms)} ms`);
    } catch (err) {
      console.error(err);
      toast('AI 去背失敗，改用顏色去背：' + err.message, 5000);
    }
  }
  if (!m) m = autoMask(v.data, v.crop, opts.tol ?? +$('#tol').value, opts.gap ?? +$('#gap').value);
  const { x, y, w, h } = v.crop;
  const id = new ImageData(w, h);
  for (let i = 0; i < m.length; i++) {
    if (!m[i]) continue;
    id.data[i * 4] = MASK_RGB[0]; id.data[i * 4 + 1] = MASK_RGB[1]; id.data[i * 4 + 2] = MASK_RGB[2]; id.data[i * 4 + 3] = 255;
  }
  v.mctx.clearRect(0, 0, v.mask.width, v.mask.height);
  v.mctx.putImageData(id, x, y);
  v.ver++;
}
let colorTouched = false;
$('#carColor').addEventListener('input', () => (colorTouched = true));
/** 取側面輪廓內像素的中位數顏色當作預設車色。 */
function medianMaskedColor(v) {
  const { x, y, w, h } = v.crop;
  const m = v.mctx.getImageData(x, y, w, h).data, im = v.ctx.getImageData(x, y, w, h).data;
  const ch = [[], [], []];
  for (let i = 0; i < m.length; i += 4 * 7) if (m[i + 3] > 127) for (let c = 0; c < 3; c++) ch[c].push(im[i + c]);
  if (!ch[0].length) return $('#carColor').value;
  const hex = ch.map((a) => { a.sort((p, q) => p - q); return a[a.length >> 1].toString(16).padStart(2, '0'); });
  return '#' + hex.join('');
}
function getMaskFloat(v) {
  const { x, y, w, h } = v.crop;
  const d = v.mctx.getImageData(x, y, w, h).data;
  const out = new Float32Array(w * h);
  for (let i = 0; i < out.length; i++) out[i] = d[i * 4 + 3] > 127 ? 1 : 0;
  return out;
}

$('#btnAuto').addEventListener('click', () => {
  const v = state.views[state.active];
  if (!v) return toast('這個視角還沒有照片');
  busy('自動去背中…', async () => { await runAuto(v); renderViewList(); drawEditor(); });
});
$('#btnUndo').addEventListener('click', () => {
  const v = state.views[state.active];
  if (!v || !v.undo.length) return;
  v.mctx.putImageData(v.undo.pop(), 0, 0); v.ver++;
  renderViewList(); drawEditor();
});
$('#btnClear').addEventListener('click', () => {
  const v = state.views[state.active];
  if (!v) return;
  pushUndo(v); v.mctx.clearRect(0, 0, v.mask.width, v.mask.height); v.ver++;
  renderViewList(); drawEditor();
});
$('#chkFlip').addEventListener('change', (e) => {
  const v = state.views[state.active];
  if (v) v.flip = e.target.checked;
  syncEditorUI();
});
for (const [id, out] of [['#tol', '#tolOut'], ['#gap', '#gapOut']]) {
  $(id).addEventListener('input', () => ($(out).textContent = $(id).value));
}
document.querySelectorAll('#toolSeg button').forEach((b) => b.addEventListener('click', () => {
  state.tool = b.dataset.tool;
  document.querySelectorAll('#toolSeg button').forEach((x) => x.classList.toggle('on', x === b));
  drawEditor();
}));

function syncEditorUI() {
  const def = VIEW_BY_KEY[state.active];
  const v = state.views[state.active];
  $('#editTitle').textContent = `— ${def.name}`;
  $('#chkFlip').checked = !!v?.flip;
  $('#stageEmpty').hidden = !!v;
  let hint = def.hint;
  if (v?.flip) hint = '（已水平翻轉：照片中車頭朝右）' + hint.replace('車頭朝畫面左方', '車頭朝畫面右方');
  $('#viewHint').textContent = v ? hint + ' 紅色區域 = 車體輪廓。' : def.hint;
}

// ---------------------------------------------------------------------------
// 編輯畫布
// ---------------------------------------------------------------------------
const cv = $('#editCanvas');
const g = cv.getContext('2d');
let view = { s: 1, ox: 0, oy: 0, dpr: 1 };
let drag = null;       // 互動中的狀態
let hover = null;      // 筆刷游標

function drawEditor() {
  const stage = $('#stage');
  const dpr = window.devicePixelRatio || 1;
  const W = Math.max(1, stage.clientWidth * dpr), H = Math.max(1, stage.clientHeight * dpr);
  if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, W, H);
  const v = state.views[state.active];
  if (!v) return;
  const s = Math.min(W / v.img.width, H / v.img.height) * 0.96;
  view = { s, ox: (W - v.img.width * s) / 2, oy: (H - v.img.height * s) / 2, dpr };
  g.setTransform(s, 0, 0, s, view.ox, view.oy);
  g.imageSmoothingQuality = 'high';
  g.drawImage(v.img, 0, 0);
  g.globalAlpha = 0.5;
  g.drawImage(v.mask, 0, 0);
  g.globalAlpha = 1;
  // 框外變暗
  const c = v.crop;
  g.fillStyle = 'rgba(0,0,0,.55)';
  g.beginPath();
  g.rect(0, 0, v.img.width, v.img.height);
  g.rect(c.x, c.y, c.w, c.h);
  g.fill('evenodd');
  g.setTransform(1, 0, 0, 1, 0, 0);
  // 範圍框
  const [x0, y0] = toScreen(c.x, c.y), [x1, y1] = toScreen(c.x + c.w, c.y + c.h);
  g.strokeStyle = '#4fc3ff'; g.lineWidth = 2 * dpr;
  g.setLineDash([8 * dpr, 6 * dpr]); g.strokeRect(x0, y0, x1 - x0, y1 - y0); g.setLineDash([]);
  // 中心線（對稱參考）
  g.strokeStyle = 'rgba(79,195,255,.5)'; g.lineWidth = 1 * dpr;
  g.beginPath();
  if (state.active === 'front' || state.active === 'rear') { g.moveTo((x0 + x1) / 2, y0); g.lineTo((x0 + x1) / 2, y1); }
  if (state.active === 'top') { g.moveTo(x0, (y0 + y1) / 2); g.lineTo(x1, (y0 + y1) / 2); }
  g.stroke();
  if (state.tool === 'crop') {
    g.fillStyle = '#4fc3ff';
    const hs = 7 * dpr;
    for (const [hx, hy] of handlePoints(x0, y0, x1, y1)) g.fillRect(hx - hs, hy - hs, hs * 2, hs * 2);
    // 標示地面
    g.fillStyle = '#4fc3ff'; g.font = `${12 * dpr}px system-ui`;
    if (state.active !== 'top') g.fillText('▼ 輪胎著地線', x0 + 4 * dpr, y1 - 6 * dpr);
  }
  // 套索
  if (drag?.mode === 'lasso' && drag.pts.length > 1) {
    g.strokeStyle = drag.erase ? '#ffb547' : '#7dffb2'; g.lineWidth = 2 * dpr;
    g.beginPath();
    drag.pts.forEach(([x, y], i) => { const [sx, sy] = toScreen(x, y); i ? g.lineTo(sx, sy) : g.moveTo(sx, sy); });
    g.closePath(); g.stroke();
  }
  // 筆刷游標
  if (hover && (state.tool === 'brush' || state.tool === 'erase')) {
    g.strokeStyle = state.tool === 'erase' ? '#ffb547' : '#7dffb2'; g.lineWidth = 1.5 * dpr;
    g.beginPath(); g.arc(hover[0], hover[1], +$('#brushSize').value * dpr / 2, 0, Math.PI * 2); g.stroke();
  }
}
function handlePoints(x0, y0, x1, y1) {
  const mx = (x0 + x1) / 2, my = (y0 + y1) / 2;
  return [[x0, y0], [mx, y0], [x1, y0], [x1, my], [x1, y1], [mx, y1], [x0, y1], [x0, my]];
}
const HANDLE_MODES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
const toScreen = (x, y) => [x * view.s + view.ox, y * view.s + view.oy];
function evtPoint(e) {
  const r = cv.getBoundingClientRect();
  const sx = (e.clientX - r.left) * view.dpr, sy = (e.clientY - r.top) * view.dpr;
  return { sx, sy, x: (sx - view.ox) / view.s, y: (sy - view.oy) / view.s };
}

cv.addEventListener('pointerdown', (e) => {
  const v = state.views[state.active];
  if (!v) return;
  cv.setPointerCapture(e.pointerId);
  const p = evtPoint(e);
  if (state.tool === 'crop') {
    const c = v.crop;
    const [x0, y0] = toScreen(c.x, c.y), [x1, y1] = toScreen(c.x + c.w, c.y + c.h);
    const tol = 16 * view.dpr;
    let mode = null;
    handlePoints(x0, y0, x1, y1).forEach(([hx, hy], i) => {
      if (!mode && Math.abs(p.sx - hx) < tol && Math.abs(p.sy - hy) < tol) mode = HANDLE_MODES[i];
    });
    if (!mode && p.sx > x0 && p.sx < x1 && p.sy > y0 && p.sy < y1) mode = 'move';
    if (!mode) mode = 'new';
    drag = { mode, start: p, orig: { ...c } };
  } else if (state.tool === 'brush' || state.tool === 'erase') {
    pushUndo(v);
    drag = { mode: 'paint', last: p };
    paint(v, p, p);
  } else {
    drag = { mode: 'lasso', pts: [[p.x, p.y]], erase: state.tool === 'lassoErase' };
  }
  drawEditor();
});
cv.addEventListener('pointermove', (e) => {
  const p = evtPoint(e);
  hover = [p.sx, p.sy];
  const v = state.views[state.active];
  if (!drag || !v) { if (state.tool === 'brush' || state.tool === 'erase') drawEditor(); return; }
  if (drag.mode === 'paint') { paint(v, drag.last, p); drag.last = p; }
  else if (drag.mode === 'lasso') drag.pts.push([p.x, p.y]);
  else {
    const o = drag.orig, dx = p.x - drag.start.x, dy = p.y - drag.start.y;
    let { x, y, w, h } = o;
    const m = drag.mode;
    if (m === 'move') { x += dx; y += dy; x = Math.max(0, Math.min(x, v.img.width - w)); y = Math.max(0, Math.min(y, v.img.height - h)); }
    else if (m === 'new') { x = Math.min(drag.start.x, p.x); y = Math.min(drag.start.y, p.y); w = Math.abs(dx); h = Math.abs(dy); }
    else {
      if (m.includes('w')) { x = o.x + dx; w = o.w - dx; }
      if (m.includes('e')) w = o.w + dx;
      if (m.includes('n')) { y = o.y + dy; h = o.h - dy; }
      if (m.includes('s')) h = o.h + dy;
      if (w < 0) { x += w; w = -w; }
      if (h < 0) { y += h; h = -h; }
    }
    v.crop = clampCrop({ x, y, w, h }, v.img);
  }
  drawEditor();
});
const endDrag = () => {
  const v = state.views[state.active];
  if (!drag || !v) { drag = null; return; }
  if (drag.mode === 'lasso' && drag.pts.length > 2) {
    pushUndo(v);
    const m = v.mctx;
    m.save();
    m.globalCompositeOperation = drag.erase ? 'destination-out' : 'source-over';
    m.fillStyle = `rgb(${MASK_RGB})`;
    m.beginPath(); drag.pts.forEach(([x, y], i) => (i ? m.lineTo(x, y) : m.moveTo(x, y))); m.closePath(); m.fill();
    m.restore();
  }
  const wasCrop = drag.mode !== 'paint' && drag.mode !== 'lasso';
  drag = null;
  v.ver++;
  if (wasCrop) {
    busy('依新範圍重新去背…', () => runAuto(v)).then(() => {
      toast('已依新範圍重新自動去背（可按「復原」還原）');
      renderViewList(); drawEditor();
    });
  }
  renderViewList();
  drawEditor();
};
cv.addEventListener('pointerup', endDrag);
cv.addEventListener('pointercancel', endDrag);
cv.addEventListener('pointerleave', () => { hover = null; drawEditor(); });

function paint(v, a, b) {
  const m = v.mctx;
  m.save();
  m.globalCompositeOperation = state.tool === 'erase' ? 'destination-out' : 'source-over';
  m.strokeStyle = m.fillStyle = `rgb(${MASK_RGB})`;
  m.lineCap = 'round';
  m.lineWidth = (+$('#brushSize').value * view.dpr) / view.s;
  m.beginPath(); m.moveTo(a.x, a.y); m.lineTo(b.x + 0.01, b.y); m.stroke();
  m.restore();
}
new ResizeObserver(() => drawEditor()).observe($('#stage'));

// ---------------------------------------------------------------------------
// 相機（含拍攝輔助框）
// ---------------------------------------------------------------------------
let camStream = null, camKey = 'side';
async function openCamera(key) {
  camKey = key;
  if (!navigator.mediaDevices?.getUserMedia) return pickFile(key, true);
  try {
    camStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 3840 }, height: { ideal: 2160 } }, audio: false,
    });
  } catch (err) {
    console.warn(err);
    toast('無法開啟相機，改用系統拍照/選擇照片');
    return pickFile(key, true);
  }
  const video = $('#camVideo');
  video.srcObject = camStream;
  const def = VIEW_BY_KEY[key];
  $('#camGuideText').textContent = `${def.name}：讓車子剛好填滿框線`;
  $('#camDialog').showModal();
  await video.play().catch(() => {});
  layoutGuide();
}
function guideRectInVideo() {
  // 在影片（原始解析度）中的輔助框位置
  const video = $('#camVideo');
  const vw = video.videoWidth, vh = video.videoHeight;
  const a = VIEW_BY_KEY[camKey].aspect;
  let w = vw * 0.86, h = w / a;
  if (h > vh * 0.8) { h = vh * 0.8; w = h * a; }
  return { x: (vw - w) / 2, y: (vh - h) / 2, w, h };
}
function layoutGuide() {
  const video = $('#camVideo');
  if (!video.videoWidth) return requestAnimationFrame(layoutGuide);
  const r = video.getBoundingClientRect();
  const s = Math.min(r.width / video.videoWidth, r.height / video.videoHeight);
  const gr = guideRectInVideo();
  const f = $('#camGuide .frame');
  f.style.width = gr.w * s + 'px'; f.style.height = gr.h * s + 'px';
}
window.addEventListener('resize', () => { if ($('#camDialog').open) layoutGuide(); });
function closeCamera() {
  camStream?.getTracks().forEach((t) => t.stop());
  camStream = null;
  $('#camDialog').close();
}
$('#camCancel').addEventListener('click', closeCamera);
$('#camDialog').addEventListener('cancel', closeCamera);
$('#camFile').addEventListener('click', () => { closeCamera(); pickFile(camKey, false); });
$('#camShot').addEventListener('click', async () => {
  const video = $('#camVideo');
  const c = document.createElement('canvas');
  c.width = video.videoWidth; c.height = video.videoHeight;
  c.getContext('2d').drawImage(video, 0, 0);
  const crop = guideRectInVideo();
  closeCamera();
  await busy('處理照片…', () => setViewImage(camKey, c, crop));
});

// ---------------------------------------------------------------------------
// 3D 預覽
// ---------------------------------------------------------------------------
const viewerEl = $('#viewer');
const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
viewerEl.appendChild(renderer.domElement);
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(35, 1, 0.01, 200);
camera.position.set(5, 2.5, 6);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.target.set(0, 0.6, 0);
scene.add(new THREE.HemisphereLight(0xdfeaff, 0x334466, 1.6));
const sun = new THREE.DirectionalLight(0xffffff, 2.2); sun.position.set(4, 8, 5); scene.add(sun);
const fill = new THREE.DirectionalLight(0xbfd8ff, 0.8); fill.position.set(-5, 3, -4); scene.add(fill);
const grid = new THREE.GridHelper(10, 20, 0x4fc3ff, 0x2b5596);
grid.material.opacity = 0.35; grid.material.transparent = true;
scene.add(grid);

function resizeViewer() {
  const w = viewerEl.clientWidth, h = viewerEl.clientHeight;
  if (!w || !h) return;
  renderer.setSize(w, h, false);
  camera.aspect = w / h; camera.updateProjectionMatrix();
}
new ResizeObserver(resizeViewer).observe(viewerEl);
renderer.setAnimationLoop(() => { controls.update(); renderer.render(scene, camera); });

// ---------------------------------------------------------------------------
// 建模
// ---------------------------------------------------------------------------
function buildAtlas(keys) {
  const AW = 2048, gap = 8;
  const rows = [];
  if (keys.includes('side')) rows.push(['side']);
  if (keys.includes('top')) rows.push(['top']);
  const fr = keys.filter((k) => k === 'front' || k === 'rear');
  if (fr.length) rows.push(fr);
  const place = [];
  let y = 0;
  for (const row of rows) {
    const cellW = (AW - gap * (row.length + 1)) / row.length;
    let rowH = 0;
    row.forEach((k, i) => {
      const c = state.views[k].crop;
      const h = Math.round(cellW * c.h / c.w);
      rowH = Math.max(rowH, h);
      place.push({ k, x: gap + i * (cellW + gap), y: y + gap, w: cellW, h });
    });
    y += rowH + gap;
  }
  const solidY = y + gap; y += 24 + gap; // 車色區塊（給沒有照片正對的面使用）
  const AH = Math.ceil(y + gap);
  const canvas = document.createElement('canvas');
  const sc = Math.min(1, 4096 / AH);
  canvas.width = Math.round(AW * sc); canvas.height = Math.round(AH * sc);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = $('#carColor').value; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingQuality = 'high';
  const rects = {};
  for (const p of place) {
    const v = state.views[p.k], c = v.crop;
    // 稍微外擴繪製以避免取樣時出現縫
    ctx.drawImage(v.img, c.x, c.y, c.w, c.h, (p.x - 2) * sc, (p.y - 2) * sc, (p.w + 4) * sc, (p.h + 4) * sc);
    ctx.drawImage(v.img, c.x, c.y, c.w, c.h, p.x * sc, p.y * sc, p.w * sc, p.h * sc);
    rects[p.k] = { x: p.x / AW, y: p.y / AH, w: p.w / AW, h: p.h / AH };
  }
  rects.solid = { x: 0.25, y: (solidY + 4) / AH, w: 0.5, h: 16 / AH };
  return { canvas, rects };
}

async function buildModel() {
  if (!state.views.side) { toast('請先拍攝「側面」照片'); setStep(1); return; }
  const keys = Hull.VIEW_KEYS.filter((k) => state.views[k] && maskCoverage(state.views[k]) > 0.01);
  if (!keys.includes('side')) { toast('側面還沒有輪廓，請先去背或塗抹'); return; }
  const L = Math.max(500, +$('#carLen').value || 4340);
  const res = +$('#res').value;
  const t0 = performance.now();
  const sizes = Object.fromEntries(keys.map((k) => [k, { w: state.views[k].crop.w, h: state.views[k].crop.h }]));
  const dims = Hull.computeDims(sizes, L);
  const hv = {};
  for (const k of keys) {
    const v = state.views[k];
    const { w, h } = v.crop;
    const pxPerVoxel = k === 'side' || k === 'top' ? w / res : (h * L) / (dims.H * res);
    hv[k] = { w, h, flip: v.flip, data: Hull.blurMask(getMaskFloat(v), w, h, pxPerVoxel * 0.6) };
  }
  const field = Hull.buildField(hv, dims, res, { symmetric: $('#chkSym').checked });
  const raw = Hull.surfaceNets(field);
  if (!raw.indices.length) { toast('輪廓互相對不上，產生不出模型。請檢查範圍框與方向。'); return; }
  const p = Hull.taubinSmooth(raw.positions, raw.indices, +$('#smooth').value);
  const nrm = Hull.vertexNormals(p, raw.indices);

  const geo = new THREE.BufferGeometry();
  let material;
  const S = 0.001; // mm -> m
  if ($('#chkTex').checked) {
    const { canvas, rects } = buildAtlas(keys);
    const out = Hull.buildUVs(p, nrm, raw.indices, dims, hv, rects);
    geo.setAttribute('position', new THREE.BufferAttribute(out.positions.map((x) => x * S), 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(out.normals, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(out.uvs, 2));
    geo.setIndex(new THREE.BufferAttribute(out.indices, 1));
    const tex = new THREE.CanvasTexture(canvas);
    tex.flipY = false;
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    tex.userData.mimeType = 'image/jpeg'; // 匯出時用 JPEG，檔案小很多
    material = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.55, metalness: 0.1 });
  } else {
    geo.setAttribute('position', new THREE.BufferAttribute(p.map((x) => x * S), 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
    geo.setIndex(new THREE.BufferAttribute(raw.indices, 1));
    material = new THREE.MeshStandardMaterial({ color: $('#carColor').value, roughness: 0.35, metalness: 0.4 });
  }
  geo.computeBoundingBox();
  material.wireframe = $('#chkWire').checked;
  if (state.mesh) { scene.remove(state.mesh); state.mesh.geometry.dispose(); state.mesh.material.map?.dispose(); state.mesh.material.dispose(); }
  const mesh = new THREE.Mesh(geo, material);
  mesh.name = 'car_body';
  scene.add(mesh);
  state.mesh = mesh;
  viewerEl.querySelector('.empty')?.remove();
  state.dims = dims;

  const bb = geo.boundingBox, size = bb.getSize(new THREE.Vector3());
  controls.target.set(0, size.y * 0.45, 0);
  const d = Math.max(size.x, size.y, size.z) * 1.35;
  camera.position.set(d * 0.9, d * 0.55, d * 1.0);
  controls.update();
  grid.scale.setScalar(Math.max(0.5, size.z / 5));

  const ms = Math.round(performance.now() - t0);
  const tri = geo.index.count / 3;
  $('#stats').innerHTML =
    `尺寸：長 ${(size.z * 1000).toFixed(0)} × 寬 ${(size.x * 1000).toFixed(0)} × 高 ${(size.y * 1000).toFixed(0)} mm` +
    `（使用 ${keys.map((k) => VIEW_BY_KEY[k].name).join('、')}）<br>${tri.toLocaleString()} 個三角形・${ms} ms` +
    (dims.guessedWidth ? '<br>⚠ 只有側面，車寬為推估值，請補拍正面/後面/俯視。' : '');
  $('#btnExport').disabled = false;
}
$('#btnBuild').addEventListener('click', () => busy('雕刻 3D 模型中…', buildModel).then(() => setStep(3)));
$('#chkWire').addEventListener('change', (e) => { if (state.mesh) state.mesh.material.wireframe = e.target.checked; });

// ---------------------------------------------------------------------------
// 匯出 .glb
// ---------------------------------------------------------------------------
$('#btnExport').addEventListener('click', async () => {
  if (!state.mesh) return;
  await busy('匯出 .glb…', async () => {
    const exportMesh = state.mesh.clone();
    exportMesh.material = state.mesh.material.clone();
    exportMesh.material.wireframe = false;
    const root = new THREE.Group();
    root.name = 'Car';
    root.add(exportMesh);
    const glb = await new GLTFExporter().parseAsync(root, { binary: true, maxTextureSize: 4096 });
    const blob = new Blob([glb], { type: 'model/gltf-binary' });
    const name = `car-model-${new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')}.glb`;
    const file = new File([blob], name, { type: 'model/gltf-binary' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(file);
    a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    toast(`已匯出 ${name}（${(blob.size / 1024 / 1024).toFixed(1)} MB）`);
  });
});

// ---------------------------------------------------------------------------
// 範例：使用 GC8 三視圖藍圖
// ---------------------------------------------------------------------------
$('#btnSample').addEventListener('click', () => busy('載入範例…', async () => {
  const im = new Image();
  im.src = 'samples/gc8-blueprint.jpg';
  await im.decode();
  // 藍圖 1493×2000：俯視 / 側面 / 正面 三個區塊（像素座標）
  const crops = {
    top: { x: 116, y: 127, w: 1261, h: 551 },
    side: { x: 117, y: 804, w: 1258, h: 416 },
    front: { x: 451, y: 1356, w: 591, h: 440 },
  };
  delete state.views.rear;
  // 藍圖是線稿，用顏色去背最準
  for (const [k, c] of Object.entries(crops)) await setViewImage(k, im, c, { silent: true, method: 'color', tol: 70, gap: 2 });
  $('#carLen').value = 4340;
  state.active = 'side';
  renderViewList(); syncEditorUI(); drawEditor();
  toast('已載入 GC8 範例（俯視、側面、正面），可直接按「產生 3D 模型」');
}));

// ---------------------------------------------------------------------------
// 離線 / PWA
// ---------------------------------------------------------------------------
function updateNet(swReady) {
  const b = $('#netBadge');
  if (swReady) { b.textContent = navigator.onLine ? '✓ 可離線使用' : '離線模式'; b.className = 'badge ok'; }
  else { b.textContent = navigator.onLine ? '線上（尚未快取）' : '離線'; b.className = 'badge warn'; }
}
let swOK = false;
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
  navigator.serviceWorker.register('sw.js').then(() => navigator.serviceWorker.ready).then(() => { swOK = true; updateNet(true); })
    .catch((e) => { console.warn('SW', e); updateNet(false); });
} else updateNet(false);
window.addEventListener('online', () => updateNet(swOK));
window.addEventListener('offline', () => updateNet(swOK));
let installEvt = null;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; $('#btnInstall').hidden = false; });
$('#btnInstall').addEventListener('click', async () => { installEvt?.prompt(); installEvt = null; $('#btnInstall').hidden = true; });

// 啟動
renderViewList();
syncEditorUI();
// 測試用掛勾
window.__app = { state, buildModel, setViewImage, camera, controls };
