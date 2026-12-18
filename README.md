# 車拍 3D — 用照片產生車輛 3D 模型（.glb）

拍車子的 **側面、正面、後面、俯視** 幾張照片（或匯入三視圖/藍圖），在瀏覽器裡框選範圍、修出輪廓，
就能產生帶照片貼圖、**真實尺寸（公尺）** 的 `.glb` 模型。全部在手機/電腦本機運算，**不需伺服器、可離線**。

## 線上使用

部署 GitHub Pages 後：**https://cmdunlop.github.io/car-photo-3d/**（手機開啟後可「加入主畫面」，之後離線可用）

## 快速開始

```bash
cd car-photo-3d
python3 -m http.server 8080
```

瀏覽器開 `http://localhost:8080`，按右上「載入範例（GC8 藍圖）」→「產生 3D 模型」→「下載 .glb」。

> 手機要用相機與離線功能，必須是 **HTTPS** 或 `localhost`（瀏覽器規定）。
> 部署到任何靜態網站（GitHub Pages、Cloudflare Pages、Netlify…）即可在手機上使用並「加入主畫面」。

## 操作流程

| 步驟 | 說明 |
|---|---|
| ① 拍攝 | 每個視角按「📷 拍照」（內建取景框，拍完會自動以取景框當範圍）或「🖼 選擇」匯入照片。**側面為必要**，另外正面/後面/俯視至少一張。 |
| ② 輪廓 | **範圍框**：剛好框住整台車（側面：車頭到車尾、車頂到輪胎著地點）。程式會依「去背方式」自動去背（紅色 = 車體），不準時用「補 / 擦 / 圈選±」修正。照片車頭朝右就勾「水平翻轉」。 |
| ③ 3D | 輸入**車長 (mm)**（例：GC8 = 4340），選解析度、平滑度，按「產生 3D 模型」，預覽沒問題就「下載 .glb」。 |

輸出座標：Y 向上、車頭朝 +Z、單位公尺，可直接丟進 Blender、Unity、Unreal、three.js、`<model-viewer>`、Windows 3D 檢視器、iOS（轉 USDZ）等。

## 去背方式

| 方式 | 適用 | 速度（手機/電腦約略） | 模型大小 |
|---|---|---|---|
| **AI・快速**（預設） | 實拍照片、複雜背景 | 0.3–1.5 秒 | 4.6 MB（U²-Net-p），首次開啟即快取 |
| **AI・精細** | 邊緣要求較高時 | 1–3 秒 | 44 MB（Silueta / U²-Net），第一次使用時下載並快取 |
| **顏色** | 藍圖、線稿、單色背景 | 即時 | 無 |

AI 去背完全在本機執行（ONNX Runtime Web + WebAssembly，放在 Web Worker 不卡畫面），**照片不會上傳**。
流程：範圍框外擴 8% → 縮成 320×320 → U²-Net 顯著物體分割 → 放大回原尺寸 → 以原圖做 Guided Filter 讓邊緣貼齊車身 → 二值化、補洞（車窗）、只保留主要區塊。
畫面中有其他車或人時，範圍框框緊一點，AI 會以框內主體為準。

## 原理

```
照片 ─► 範圍框 + 去背 ─► 輪廓遮罩 ─► 視覺外殼(Visual Hull)體素雕刻 ─► Surface Nets 抽面
     ─► Taubin 平滑 ─► 依法線選最正對的照片做投影貼圖 ─► GLTFExporter 輸出 .glb
```

- **尺寸對齊**：以車長為基準。側面框的長寬比 → 車高；正面/後面框的寬高比 × 車高 → 車寬；俯視框 → 車寬。所以範圍框一定要「剛好」框住車子。
- **視覺外殼**：每個體素投影到每張照片，只要有一張照片說「這裡不是車」就挖掉。這跟藍圖三視圖的概念一樣，適合車子這種外形。
- **限制**：凹面（輪拱內、進氣口、尾翼下方）無法從輪廓得知；手機照片有透視變形，距離越遠、變焦越多越準。

## 檔案結構

```
index.html              介面（繁中，RWD：桌機三欄 / 手機分步驟）
css/style.css
js/app.js               UI、相機、編輯器、3D 預覽、匯出
js/hull.js              幾何核心（視覺外殼、Surface Nets、平滑、UV），無 DOM 依賴，可在 Node 測試
js/mask.js              顏色去背（背景色洪水填充）、補洞、區塊過濾
js/ai.js                AI 去背（前後處理、Guided Filter）
js/segWorker.js         AI 推論 Web Worker（ONNX Runtime Web）
models/u2netp.onnx      AI 快速模型（Apache-2.0）
models/silueta.onnx     AI 精細模型（Apache-2.0，來自 rembg 專案）
sw.js                   Service Worker（離線快取）
manifest.webmanifest    PWA（可安裝到主畫面）
vendor/three/           three.js r170（本機檔，不走 CDN → 可離線）
vendor/ort/             onnxruntime-web 1.20.1（WASM，MIT）
samples/gc8-blueprint.jpg
```

---

## 研究：離線使用方案比較

| 方案 | 離線 | 需要的照片 | 品質 | 平台 / 成本 | 備註 |
|---|---|---|---|---|---|
| **A. 本專案：PWA + 輪廓雕刻**（已實作） | ✅ 完全離線 | 2–4 張（側/正/後/俯） | 中：外形比例準、細節靠貼圖 | 任何手機/電腦瀏覽器 | 最輕量；三視圖/藍圖效果最好 |
| B. Apple Object Capture（RealityKit `PhotogrammetrySession`） | ✅ 裝置端運算 | 20–200 張環繞照 | 高（真實掃描） | iPhone 12 Pro+/M 系列 Mac，需寫原生 Swift App | 輸出 USDZ，可轉 GLB；車子太大時適合在 Mac 上跑 |
| C. 攝影測量 COLMAP + OpenMVS / Meshroom（AliceVision） | ✅ 本機 | 50–300 張 | 高 | 桌機 + NVIDIA GPU，開源免費 | 車漆反光、玻璃是弱點（可噴消光噴霧或陰天拍） |
| D. 3D Gaussian Splatting / NeRF（nerfstudio、gsplat） | ✅ 本機 | 影片或 100+ 張 | 視覺最逼真 | 需 GPU；轉 mesh 品質普通 | 適合展示，不適合做乾淨的網格 |
| E. AI 單張/多張生成 3D（TripoSR、InstantMesh、Hunyuan3D、TRELLIS 等開源模型） | ✅ 本機（模型數 GB） | 1–4 張 | 外形「像」但尺寸不準、細節會被猜 | 桌機 GPU 6–24 GB VRAM | 可與本專案輸出的輪廓/尺寸互相校正 |
| F. 雲端 API（Meshy、Tripo、Luma 等） | ❌ 需網路 | 1–多張 | 高 | 付費、上傳照片 | 不符合離線需求 |

### 建議路線

1. **現在（已完成）**：PWA 版，手機打開就能拍、離線建模、匯出 `.glb`。適合三視圖、展示用、快速建立比例正確的白模。
2. **AI 自動去背（已完成）**：U²-Net 離線執行，複雜背景的實拍照片一鍵去背。之後可再加 WebGPU 加速，或換成更精細的 BiRefNet / ISNet。
3. **包成原生 App**：用 Capacitor 把同一套網頁包成 Android/iOS App（離線、可存相簿、可分享檔案）。
4. **高品質模式**：iOS 版接 Apple Object Capture（環繞拍 30–80 張，裝置端產生 USDZ → 轉 GLB）；桌機版提供 COLMAP/OpenMVS 匯入流程。
5. **AI 補細節**：桌機版可選擇用 TripoSR/InstantMesh 產生細節，再用本專案的尺寸與輪廓去縮放、對齊。

### 實拍技巧

- 用**長焦/2x–3x 鏡頭站遠拍**，透視變形小，輪廓最準（越接近正投影越好）。
- 鏡頭高度：側面、正/後面約在車身中段高度；俯視用空拍機或找高處。
- 背景單純（牆面、空曠停車場）、陰天光線，避免強烈反光。
- 範圍框務必**貼齊**：側面左右 = 車頭到車尾（含保桿），上下 = 車頂到輪胎著地點。
