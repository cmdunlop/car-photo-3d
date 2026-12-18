// AI 去背 Web Worker：在背景執行 U²-Net（ONNX Runtime Web / WebAssembly），不卡住畫面。
// 模型與執行檔都是本機檔案，會被 Service Worker 快取，離線可用。
import * as ort from '../vendor/ort/ort.wasm.min.mjs';

ort.env.wasm.wasmPaths = new URL('../vendor/ort/', import.meta.url).href;
ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;

export const SIZE = 320;
const MEAN = [0.485, 0.456, 0.406], STD = [0.229, 0.224, 0.225];
const sessions = new Map();

async function fetchWithProgress(url, onProgress) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`無法載入模型 ${url}（${res.status}）`);
  const total = +res.headers.get('content-length') || 0;
  if (!res.body || !total) return new Uint8Array(await res.arrayBuffer());
  // 注意：伺服器若用 gzip 壓縮（如 GitHub Pages），content-length 是壓縮後大小，
  // 解壓後的資料會更多，所以不能預先配置固定大小，改成收集後再合併。
  const reader = res.body.getReader();
  const chunks = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value); got += value.length;
    onProgress(Math.min(0.99, got / total));
  }
  const buf = new Uint8Array(got);
  let off = 0;
  for (const c of chunks) { buf.set(c, off); off += c.length; }
  return buf;
}

async function getSession(model, id) {
  if (!sessions.has(model)) {
    const p = (async () => {
      const url = new URL(`../models/${model}.onnx`, import.meta.url).href;
      const bytes = await fetchWithProgress(url, (f) => postMessage({ id, progress: f }));
      postMessage({ id, progress: 1, stage: 'init' });
      return ort.InferenceSession.create(bytes, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
    })();
    sessions.set(model, p);
    p.catch(() => sessions.delete(model));
  }
  return sessions.get(model);
}

self.onmessage = async ({ data }) => {
  const { id, model, rgba } = data; // rgba: SIZE*SIZE*4 已縮放好的影像
  try {
    const session = await getSession(model, id);
    const n = SIZE * SIZE;
    // 前處理（同 rembg）：除以最大值 → 減平均 / 除標準差，NCHW
    let max = 1e-6;
    for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) max = Math.max(max, rgba[i * 4 + c]);
    const input = new Float32Array(3 * n);
    for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) input[c * n + i] = (rgba[i * 4 + c] / max - MEAN[c]) / STD[c];
    const t0 = performance.now();
    const out = await session.run({ [session.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, SIZE, SIZE]) });
    const pred = out[session.outputNames[0]].data;
    let mi = Infinity, ma = -Infinity;
    for (let i = 0; i < n; i++) { mi = Math.min(mi, pred[i]); ma = Math.max(ma, pred[i]); }
    const prob = new Float32Array(n);
    for (let i = 0; i < n; i++) prob[i] = (pred[i] - mi) / (ma - mi || 1);
    postMessage({ id, prob, ms: performance.now() - t0 }, [prob.buffer]);
  } catch (err) {
    postMessage({ id, error: String(err?.message || err) });
  }
};
