// 自動去背：以裁切框邊緣的顏色當作「背景色」，從邊框往內做洪水填充 (flood fill)，
// 凡是與背景色差距大於容許值的像素視為「邊界/車體」，填不到的區域就是車子的輪廓。
// 適用：藍圖/線稿、單色背景（白牆、棚拍、空地）的照片。複雜背景請用筆刷/套索手動修正。

/**
 * @param {ImageData} img  完整工作影像
 * @param {{x,y,w,h}} crop 裁切框（整數像素）
 * @param {number} tol     顏色容許差 (RGB 歐氏距離)
 * @param {number} gap     缺口封閉半徑（像素），可補起線稿的小斷線
 * @returns {Uint8Array}   crop.w*crop.h，1 = 車體
 */
export function autoMask(img, crop, tol = 60, gap = 2) {
  const { x: cx, y: cy, w, h } = crop;
  const W = img.width, src = img.data;
  const px = (x, y) => ((cy + y) * W + (cx + x)) * 4;

  // 1) 背景色：邊框像素各通道中位數
  const rs = [], gs = [], bs = [];
  const push = (x, y) => { const o = px(x, y); rs.push(src[o]); gs.push(src[o + 1]); bs.push(src[o + 2]); };
  for (let x = 0; x < w; x += 2) { push(x, 0); push(x, h - 1); }
  for (let y = 0; y < h; y += 2) { push(0, y); push(w - 1, y); }
  const med = (a) => { a.sort((p, q) => p - q); return a[a.length >> 1]; };
  const bg = [med(rs), med(gs), med(bs)];

  // 2) 邊界圖
  let barrier = new Uint8Array(w * h);
  const t2 = tol * tol;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = px(x, y);
    const dr = src[o] - bg[0], dg = src[o + 1] - bg[1], db = src[o + 2] - bg[2];
    if (dr * dr + dg * dg + db * db > t2) barrier[y * w + x] = 1;
  }
  if (gap > 0) barrier = dilate(barrier, w, h, gap);

  // 3) 從邊框洪水填充背景
  const reached = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  let sp = 0;
  const seed = (i) => { if (!barrier[i] && !reached[i]) { reached[i] = 1; stack[sp++] = i; } };
  for (let x = 0; x < w; x++) { seed(x); seed((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { seed(y * w); seed(y * w + w - 1); }
  while (sp > 0) {
    const i = stack[--sp];
    const x = i % w, y = (i / w) | 0;
    if (x > 0) seed(i - 1);
    if (x < w - 1) seed(i + 1);
    if (y > 0) seed(i - w);
    if (y < h - 1) seed(i + w);
  }

  // 4) 背景外擴 gap（抵銷邊界膨脹），剩下的就是車體
  const bgMask = gap > 0 ? dilate(reached, w, h, gap) : reached;
  let mask = new Uint8Array(w * h);
  for (let i = 0; i < mask.length; i++) mask[i] = bgMask[i] ? 0 : 1;

  // 5) 移除小雜點（保留大於最大區塊 3% 的區塊）
  return keepLargeComponents(mask, w, h, 0.03);
}

export function dilate(m, w, h, r) {
  const tmp = new Uint8Array(w * h), out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    let last = -1e9;
    for (let x = 0; x < w; x++) { if (m[y * w + x]) last = x; if (x - last <= r) tmp[y * w + x] = 1; }
    last = 1e9;
    for (let x = w - 1; x >= 0; x--) { if (m[y * w + x]) last = x; if (last - x <= r) tmp[y * w + x] = 1; }
  }
  for (let x = 0; x < w; x++) {
    let last = -1e9;
    for (let y = 0; y < h; y++) { if (tmp[y * w + x]) last = y; if (y - last <= r) out[y * w + x] = 1; }
    last = 1e9;
    for (let y = h - 1; y >= 0; y--) { if (tmp[y * w + x]) last = y; if (last - y <= r) out[y * w + x] = 1; }
  }
  return out;
}

export function keepLargeComponents(mask, w, h, ratio) {
  const label = new Int32Array(w * h);
  const sizes = [0];
  const stack = new Int32Array(w * h);
  for (let s = 0; s < mask.length; s++) {
    if (!mask[s] || label[s]) continue;
    const id = sizes.length;
    let sp = 0, n = 0;
    label[s] = id; stack[sp++] = s;
    while (sp) {
      const i = stack[--sp]; n++;
      const x = i % w;
      const nb = [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w];
      for (const j of nb) if (j >= 0 && j < mask.length && mask[j] && !label[j]) { label[j] = id; stack[sp++] = j; }
    }
    sizes.push(n);
  }
  const max = Math.max(0, ...sizes);
  const out = new Uint8Array(w * h);
  for (let i = 0; i < out.length; i++) if (label[i] && sizes[label[i]] >= max * ratio) out[i] = 1;
  return out;
}

/** 補洞：從邊框做背景洪水填充，填不到的空洞（如車窗被判為背景）都補成車體。 */
export function fillHoles(mask, w, h) {
  const reached = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  let sp = 0;
  const seed = (i) => { if (!mask[i] && !reached[i]) { reached[i] = 1; stack[sp++] = i; } };
  for (let x = 0; x < w; x++) { seed(x); seed((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { seed(y * w); seed(y * w + w - 1); }
  while (sp > 0) {
    const i = stack[--sp], x = i % w, y = (i / w) | 0;
    if (x > 0) seed(i - 1);
    if (x < w - 1) seed(i + 1);
    if (y > 0) seed(i - w);
    if (y < h - 1) seed(i + w);
  }
  const out = new Uint8Array(w * h);
  for (let i = 0; i < out.length; i++) out[i] = reached[i] ? 0 : 1;
  return out;
}
