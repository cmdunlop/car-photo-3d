// 幾何核心：由多張正投影輪廓（遮罩）以「視覺外殼 (Visual Hull)」雕刻出 3D 體積，
// 再以 Surface Nets 抽取等值面、Taubin 平滑、並依法線把每個三角形投影到最適合的照片做貼圖。
// 純運算、不依賴 DOM，可在瀏覽器或 Node 中執行。
//
// 世界座標（輸出 .glb 使用，單位 mm，匯出時轉公尺）：
//   Y 向上、車頭朝 +Z、車身左側在 +X（車子面向 +Z 時，左手邊為 +X）。
//
// 各視角影像的約定（u: 左→右 0..1，v: 上→下 0..1）：
//   side  側面：看車子左側，車頭朝畫面左方。 u = (L/2 - z)/L, v = (H - y)/H
//   front 正面：正對車頭。                     u = (x + W/2)/W, v = (H - y)/H
//   rear  後面：正對車尾。                     u = (W/2 - x)/W, v = (H - y)/H
//   top   俯視：由上往下，車頭朝畫面左方。     u = (L/2 - z)/L, v = (x + W/2)/W
// 若照片方向相反，使用者可勾選「水平翻轉」(u = 1 - u)。

export const VIEW_KEYS = ['side', 'front', 'rear', 'top'];

/** 依裁切框長寬比推算各視角的實際尺寸（以使用者輸入的車長 L 為基準）。 */
export function computeDims(views, L, fallbackWidthRatio = 0.39) {
  const side = views.side;
  if (!side) throw new Error('需要側面照片才能決定車長與車高');
  const H = (L * side.h) / side.w;
  const d = { L, H, widths: {} };
  if (views.front) d.widths.front = (H * views.front.w) / views.front.h;
  if (views.rear) d.widths.rear = (H * views.rear.w) / views.rear.h;
  if (views.top) d.widths.top = (L * views.top.h) / views.top.w;
  const ws = Object.values(d.widths);
  d.W = ws.length ? Math.max(...ws) : L * fallbackWidthRatio;
  d.guessedWidth = ws.length === 0;
  return d;
}

/** 世界座標 -> 視角影像 (u,v)。 */
export function project(kind, x, y, z, dims, flip) {
  const { L, H } = dims;
  let u, v;
  switch (kind) {
    case 'side': u = (L / 2 - z) / L; v = (H - y) / H; break;
    case 'front': { const W = dims.widths.front ?? dims.W; u = (x + W / 2) / W; v = (H - y) / H; break; }
    case 'rear': { const W = dims.widths.rear ?? dims.W; u = (W / 2 - x) / W; v = (H - y) / H; break; }
    case 'top': { const W = dims.widths.top ?? dims.W; u = (L / 2 - z) / L; v = (x + W / 2) / W; break; }
    default: throw new Error('unknown view ' + kind);
  }
  if (flip) u = 1 - u;
  return [u, v];
}

/** 盒狀模糊（做兩次近似高斯），讓遮罩邊緣變成 0..1 的柔和過渡，等值面更平滑。 */
export function blurMask(data, w, h, r) {
  r = Math.max(0, Math.round(r));
  if (r === 0) return data;
  let src = Float32Array.from(data);
  let tmp = new Float32Array(w * h);
  const pass = (a, b, horizontal) => {
    const n = horizontal ? w : h, m = horizontal ? h : w;
    const norm = 1 / (2 * r + 1);
    for (let line = 0; line < m; line++) {
      const at = (t) => {
        t = t < 0 ? 0 : t >= n ? n - 1 : t; // 邊界延伸
        return horizontal ? line * w + t : t * w + line;
      };
      let acc = 0;
      for (let t = -r; t <= r; t++) acc += a[at(t)];
      for (let t = 0; t < n; t++) {
        b[at(t)] = acc * norm;
        acc += a[at(t + r + 1)] - a[at(t - r)];
      }
    }
  };
  for (let it = 0; it < 2; it++) {
    pass(src, tmp, true);
    pass(tmp, src, false);
  }
  return src;
}

export function sampleBilinear(m, u, v) {
  if (u < 0 || u > 1 || v < 0 || v > 1) return 0;
  const x = u * m.w - 0.5, y = v * m.h - 0.5;
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const fx = x - x0, fy = y - y0;
  const d = m.data, w = m.w, h = m.h;
  const g = (xx, yy) => (xx < 0 || yy < 0 || xx >= w || yy >= h ? 0 : d[yy * w + xx]);
  return (g(x0, y0) * (1 - fx) + g(x0 + 1, y0) * fx) * (1 - fy) +
         (g(x0, y0 + 1) * (1 - fx) + g(x0 + 1, y0 + 1) * fx) * fy;
}

/**
 * 建立體素佔有率場 f ∈ [0,1]（>0.5 視為車體內部）。
 * views[k] = { w, h, data: Float32Array(柔化遮罩), flip }
 */
export function buildField(views, dims, res = 160, opts = {}) {
  const { symmetric = true } = opts;
  const pad = 2;
  const s = dims.L / res;
  const nx = Math.ceil(dims.W / s) + 2 * pad + 1;
  const ny = Math.ceil(dims.H / s) + 2 * pad + 1;
  const nz = Math.ceil(dims.L / s) + 2 * pad + 1;
  const X = (i) => (i - (nx - 1) / 2) * s;
  const Y = (j) => (j - pad) * s;
  const Z = (k) => (k - (nz - 1) / 2) * s;

  // 每個視角只與兩個軸有關，預先建 2D 表即可。
  const sym = (fn, x, a, b) => (symmetric ? 0.5 * (fn(x, a, b) + fn(-x, a, b)) : fn(x, a, b));
  const samp = (kind) => (x, y, z) => {
    const [u, v] = project(kind, x, y, z, dims, views[kind].flip);
    return sampleBilinear(views[kind], u, v);
  };

  let sideT = null, frontT = null, rearT = null, topT = null;
  if (views.side) {
    sideT = new Float32Array(ny * nz);
    const f = samp('side');
    for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) sideT[k * ny + j] = f(0, Y(j), Z(k));
  }
  for (const kind of ['front', 'rear']) {
    if (!views[kind]) continue;
    const t = new Float32Array(nx * ny);
    const f = samp(kind);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) t[j * nx + i] = sym((x, y) => f(x, y, 0), X(i), Y(j));
    if (kind === 'front') frontT = t; else rearT = t;
  }
  if (views.top) {
    topT = new Float32Array(nx * nz);
    const f = samp('top');
    for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) topT[k * nx + i] = sym((x, y, z) => f(x, 0, z), X(i), 0, Z(k));
  }
  // 若只有側面：以猜測車寬做為擠出寬度（四方盒）
  const halfW = dims.W / 2;

  const F = new Float32Array(nx * ny * nz);
  for (let k = 0; k < nz; k++) {
    for (let j = 0; j < ny; j++) {
      const sv = sideT ? sideT[k * ny + j] : 1;
      if (sv <= 0) continue;
      for (let i = 0; i < nx; i++) {
        let f = sv;
        if (frontT) f = Math.min(f, frontT[j * nx + i]);
        if (rearT) f = Math.min(f, rearT[j * nx + i]);
        if (topT) f = Math.min(f, topT[k * nx + i]);
        if (!frontT && !rearT && !topT) f = Math.min(f, Math.max(0, Math.min(1, 0.5 + (halfW - Math.abs(X(i))) / s)));
        F[i + nx * (j + ny * k)] = f;
      }
    }
  }
  // 確保邊界為空（封閉網格）
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    if (i < 1 || j < 1 || k < 1 || i >= nx - 1 || j >= ny - 1 || k >= nz - 1) F[i + nx * (j + ny * k)] = 0;
  }
  return { F, nx, ny, nz, s, X, Y, Z, origin: [X(0), Y(0), Z(0)] };
}

/** Naive Surface Nets：每個跨越等值面的體素格產生一個頂點，每條跨越的邊產生一個四邊形。 */
export function surfaceNets(field, iso = 0.5) {
  const { F, nx, ny, nz, s, origin } = field;
  const idx = (i, j, k) => i + nx * (j + ny * k);
  const cell = new Int32Array(nx * ny * nz).fill(-1);
  const pos = [];
  const EDGES = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
  const g = new Float32Array(8);
  for (let k = 0; k < nz - 1; k++) for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
    let m = 0;
    for (let c = 0; c < 8; c++) {
      g[c] = F[idx(i + (c & 1), j + ((c >> 1) & 1), k + ((c >> 2) & 1))] - iso;
      if (g[c] > 0) m |= 1 << c;
    }
    if (m === 0 || m === 255) continue;
    let sx = 0, sy = 0, sz = 0, n = 0;
    for (const [a, b] of EDGES) {
      if ((g[a] > 0) === (g[b] > 0)) continue;
      const t = g[a] / (g[a] - g[b]);
      sx += (a & 1) + t * ((b & 1) - (a & 1));
      sy += ((a >> 1) & 1) + t * (((b >> 1) & 1) - ((a >> 1) & 1));
      sz += ((a >> 2) & 1) + t * (((b >> 2) & 1) - ((a >> 2) & 1));
      n++;
    }
    cell[idx(i, j, k)] = pos.length / 3;
    pos.push(origin[0] + (i + sx / n) * s, origin[1] + (j + sy / n) * s, origin[2] + (k + sz / n) * s);
  }
  const tri = [];
  const quad = (a, b, c, d, flip) => {
    if (flip) tri.push(a, d, c, a, c, b); else tri.push(a, b, c, a, c, d);
  };
  for (let k = 1; k < nz - 1; k++) for (let j = 1; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) {
    const inA = F[idx(i, j, k)] > iso;
    // x 方向的邊
    if (inA !== (F[idx(i + 1, j, k)] > iso)) {
      quad(cell[idx(i, j, k)], cell[idx(i, j - 1, k)], cell[idx(i, j - 1, k - 1)], cell[idx(i, j, k - 1)], !inA);
    }
    if (inA !== (F[idx(i, j + 1, k)] > iso)) {
      quad(cell[idx(i, j, k)], cell[idx(i, j, k - 1)], cell[idx(i - 1, j, k - 1)], cell[idx(i - 1, j, k)], !inA);
    }
    if (inA !== (F[idx(i, j, k + 1)] > iso)) {
      quad(cell[idx(i, j, k)], cell[idx(i - 1, j, k)], cell[idx(i - 1, j - 1, k)], cell[idx(i, j - 1, k)], !inA);
    }
  }
  return { positions: new Float32Array(pos), indices: new Uint32Array(tri) };
}

/** Taubin 平滑（λ/μ 交替），可去除體素階梯感又不會明顯縮小。 */
export function taubinSmooth(positions, indices, iterations = 8, lambda = 0.5, mu = -0.53) {
  const n = positions.length / 3;
  const p = Float32Array.from(positions);
  const acc = new Float32Array(n * 3);
  const cnt = new Float32Array(n);
  const step = (f) => {
    acc.fill(0); cnt.fill(0);
    for (let t = 0; t < indices.length; t += 3) {
      for (let e = 0; e < 3; e++) {
        const a = indices[t + e], b = indices[t + ((e + 1) % 3)];
        acc[a * 3] += p[b * 3]; acc[a * 3 + 1] += p[b * 3 + 1]; acc[a * 3 + 2] += p[b * 3 + 2]; cnt[a]++;
        acc[b * 3] += p[a * 3]; acc[b * 3 + 1] += p[a * 3 + 1]; acc[b * 3 + 2] += p[a * 3 + 2]; cnt[b]++;
      }
    }
    for (let v = 0; v < n; v++) {
      if (!cnt[v]) continue;
      for (let c = 0; c < 3; c++) p[v * 3 + c] += f * (acc[v * 3 + c] / cnt[v] - p[v * 3 + c]);
    }
  };
  for (let i = 0; i < iterations; i++) { step(lambda); step(mu); }
  return p;
}

export function vertexNormals(p, indices) {
  const nrm = new Float32Array(p.length);
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t] * 3, b = indices[t + 1] * 3, c = indices[t + 2] * 3;
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    for (const q of [a, b, c]) { nrm[q] += nx; nrm[q + 1] += ny; nrm[q + 2] += nz; }
  }
  for (let i = 0; i < nrm.length; i += 3) {
    const l = Math.hypot(nrm[i], nrm[i + 1], nrm[i + 2]) || 1;
    nrm[i] /= l; nrm[i + 1] /= l; nrm[i + 2] /= l;
  }
  return nrm;
}

/** 帶號體積（>0 代表法線朝外）。 */
export function signedVolume(p, indices) {
  let v = 0;
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t] * 3, b = indices[t + 1] * 3, c = indices[t + 2] * 3;
    v += p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) -
         p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) +
         p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
  }
  return v / 6;
}

/**
 * 依三角形法線選擇最正對的照片，計算貼圖座標。
 * rects[kind] = {x,y,w,h}（貼圖集中的 0..1 座標，原點左上，flipY=false）
 * 回傳重新索引後的 positions / normals / uvs / indices（同一頂點在不同視角會被複製，以免接縫錯位）。
 */
export function buildUVs(p, nrm, indices, dims, views, rects) {
  const avail = Object.keys(rects).filter((k) => k !== 'solid');
  const MIN_SCORE = 0.35; // 沒有照片正對的面（例如缺後面照、車底）改用車色
  const outP = [], outN = [], outUV = [], outI = [];
  const map = new Map();
  const pick = (nx, ny, nz) => {
    let best = null, bs = -Infinity;
    for (const k of avail) {
      const sc = k === 'side' ? Math.abs(nx) : k === 'front' ? nz : k === 'rear' ? -nz : ny;
      if (sc > bs) { bs = sc; best = k; }
    }
    return best;
  };
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t] * 3, b = indices[t + 1] * 3, c = indices[t + 2] * 3;
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    let fx = uy * vz - uz * vy, fy = uz * vx - ux * vz, fz = ux * vy - uy * vx;
    const l = Math.hypot(fx, fy, fz) || 1; fx /= l; fy /= l; fz /= l;
    let kind = pick(fx, fy, fz);
    const sc = kind === 'side' ? Math.abs(fx) : kind === 'front' ? fz : kind === 'rear' ? -fz : fy;
    if (rects.solid && sc < MIN_SCORE) kind = 'solid';
    const vi = kind === 'solid' ? 7 : avail.indexOf(kind);
    for (let e = 0; e < 3; e++) {
      const src = indices[t + e];
      const key = src * 8 + vi;
      let ni = map.get(key);
      if (ni === undefined) {
        ni = outP.length / 3;
        map.set(key, ni);
        const x = p[src * 3], y = p[src * 3 + 1], z = p[src * 3 + 2];
        outP.push(x, y, z);
        outN.push(nrm[src * 3], nrm[src * 3 + 1], nrm[src * 3 + 2]);
        let [u, v] = kind === 'solid' ? [0.5, 0.5] : project(kind, x, y, z, dims, views[kind]?.flip);
        u = Math.min(1, Math.max(0, u)); v = Math.min(1, Math.max(0, v));
        const r = rects[kind];
        outUV.push(r.x + u * r.w, r.y + v * r.h);
      }
      outI.push(ni);
    }
  }
  return {
    positions: new Float32Array(outP), normals: new Float32Array(outN),
    uvs: new Float32Array(outUV), indices: new Uint32Array(outI),
  };
}
