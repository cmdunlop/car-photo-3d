// AI 去背（主執行緒端）：裁切 → 縮成 320×320 送進 Worker → 機率圖放大回原尺寸
// → 以原圖做引導濾波 (Guided Filter) 讓邊緣貼齊車身 → 二值化、補洞、去雜點。
import { keepLargeComponents, fillHoles } from './mask.js';

export const AI_MODELS = {
  'ai-fast': { file: 'u2netp', label: 'AI 去背・快速', size: '4.6 MB' },
  'ai-fine': { file: 'silueta', label: 'AI 去背・精細', size: '44 MB' },
};
const SIZE = 320;
let worker = null, seq = 0;
const pending = new Map();

function getWorker() {
  if (!worker) {
    worker = new Worker(new URL('./segWorker.js', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }) => {
      const p = pending.get(data.id);
      if (!p) return;
      if (data.progress !== undefined) return p.onProgress?.(data.progress, data.stage);
      pending.delete(data.id);
      data.error ? p.reject(new Error(data.error)) : p.resolve(data);
    };
    worker.onerror = (e) => {
      for (const p of pending.values()) p.reject(new Error(e.message || 'AI Worker 載入失敗'));
      pending.clear();
      worker = null;
    };
  }
  return worker;
}

function predict(model, rgba, onProgress) {
  const id = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject, onProgress });
    getWorker().postMessage({ id, model, rgba }, [rgba.buffer]);
  });
}

/**
 * @param {HTMLCanvasElement} img 工作影像
 * @param {{x,y,w,h}} crop
 * @param {'ai-fast'|'ai-fine'} method
 * @returns {Promise<{mask:Uint8Array, ms:number}>} crop.w*crop.h
 */
export async function aiMask(img, crop, method, { onProgress, threshold = 0.5 } = {}) {
  const model = AI_MODELS[method].file;
  // 1) 外擴 8% 給模型一點背景脈絡
  const mx = Math.round(crop.w * 0.08), my = Math.round(crop.h * 0.08);
  const ex = {
    x: Math.max(0, crop.x - mx), y: Math.max(0, crop.y - my),
  };
  ex.w = Math.min(img.width, crop.x + crop.w + mx) - ex.x;
  ex.h = Math.min(img.height, crop.y + crop.h + my) - ex.y;

  const small = document.createElement('canvas');
  small.width = small.height = SIZE;
  const sg = small.getContext('2d', { willReadFrequently: true });
  sg.imageSmoothingQuality = 'high';
  sg.drawImage(img, ex.x, ex.y, ex.w, ex.h, 0, 0, SIZE, SIZE);
  const rgba = new Uint8Array(sg.getImageData(0, 0, SIZE, SIZE).data.buffer.slice(0));

  const { prob, ms } = await predict(model, rgba, onProgress);

  // 2) 機率圖放大回裁切框（雙線性）
  const { w, h } = crop;
  const p = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const sy = ((crop.y + y + 0.5 - ex.y) / ex.h) * SIZE - 0.5;
    const y0 = Math.max(0, Math.min(SIZE - 1, Math.floor(sy))), y1 = Math.min(SIZE - 1, y0 + 1), fy = Math.max(0, Math.min(1, sy - y0));
    for (let x = 0; x < w; x++) {
      const sx = ((crop.x + x + 0.5 - ex.x) / ex.w) * SIZE - 0.5;
      const x0 = Math.max(0, Math.min(SIZE - 1, Math.floor(sx))), x1 = Math.min(SIZE - 1, x0 + 1), fx = Math.max(0, Math.min(1, sx - x0));
      p[y * w + x] = (prob[y0 * SIZE + x0] * (1 - fx) + prob[y0 * SIZE + x1] * fx) * (1 - fy) +
                     (prob[y1 * SIZE + x0] * (1 - fx) + prob[y1 * SIZE + x1] * fx) * fy;
    }
  }

  // 3) 引導濾波：以原圖灰階為引導，讓放大後的模糊邊緣對齊真實邊緣
  const guide = new Float32Array(w * h);
  const d = img.getContext('2d', { willReadFrequently: true }).getImageData(crop.x, crop.y, w, h).data;
  for (let i = 0; i < guide.length; i++) guide[i] = (0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]) / 255;
  const r = Math.max(2, Math.round(Math.max(w, h) / 160));
  const q = guidedFilter(guide, p, w, h, r, 1e-3);

  // 4) 二值化 → 補洞（車窗等）→ 只留主要區塊
  let mask = new Uint8Array(w * h);
  for (let i = 0; i < mask.length; i++) mask[i] = q[i] > threshold ? 1 : 0;
  mask = fillHoles(mask, w, h);
  mask = keepLargeComponents(mask, w, h, 0.15);
  return { mask, ms };
}

/** He et al. Guided Filter（灰階引導），O(N) 以積分影像做盒狀平均。 */
export function guidedFilter(I, p, w, h, r, eps) {
  const n = w * h;
  const II = new Float32Array(n), Ip = new Float32Array(n);
  for (let i = 0; i < n; i++) { II[i] = I[i] * I[i]; Ip[i] = I[i] * p[i]; }
  const mI = boxMean(I, w, h, r), mp = boxMean(p, w, h, r), mII = boxMean(II, w, h, r), mIp = boxMean(Ip, w, h, r);
  const a = new Float32Array(n), b = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const varI = mII[i] - mI[i] * mI[i], cov = mIp[i] - mI[i] * mp[i];
    a[i] = cov / (varI + eps);
    b[i] = mp[i] - a[i] * mI[i];
  }
  const ma = boxMean(a, w, h, r), mb = boxMean(b, w, h, r);
  const q = new Float32Array(n);
  for (let i = 0; i < n; i++) q[i] = ma[i] * I[i] + mb[i];
  return q;
}

function boxMean(src, w, h, r) {
  const W = w + 1;
  const S = new Float64Array(W * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) { row += src[y * w + x]; S[(y + 1) * W + x + 1] = S[y * W + x + 1] + row; }
  }
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1);
      const sum = S[y1 * W + x1] - S[y0 * W + x1] - S[y1 * W + x0] + S[y0 * W + x0];
      out[y * w + x] = sum / ((x1 - x0) * (y1 - y0));
    }
  }
  return out;
}
