# PROGRESS.md — 迷霧陣線專案動態進度與跨對話交接檔

本檔案由角色 A 維護，作為跨對話共用記憶體。開發與雙 Agent 協作規範詳見 [`AGENTS.md`](./AGENTS.md)。

---

## 1. 目前檔案架構

> 目前儲存庫仍為**舊版 v1 純靜態基線**（封存標籤：`v1-legacy-skirmish`），後續將依重構計畫遷移至現代前端與可變地圖劇情闖關架構。

- [`index.html`](./index.html)：舊版遊戲 UI、戰略圖 DOM、2.5D 橋接、人機／熱座／AI 對弈觀戰、回放與網頁匯入 AI。
- [`core/engine.js`](./core/engine.js)：舊版純規則核心引擎（10×10 地形、視野 DDA、ZoC、移動、戰鬥公式、勝負判定，無 DOM 依賴）。
- [`core/ai-host.js`](./core/ai-host.js)：舊版 TFC AI Protocol v1 宿主、迷霧防火牆（`FogFirewall`）、Rules SDK 與對戰管理。
- [`render/`](./render/)：舊版 2.5D 高清奇幻微縮沙盤 Canvas 2D 渲染器（`board-25d.js`、`board-25d-assets.js`、`board-25d-terrain.js`、`board-25d-units.js`）。
- [`assets/hd25d/`](./assets/hd25d/)：26 張本地預繪 PNG 棋子、地表與裝飾素材（重構時可評估沿用或替換）。
- [`ai/`](./ai/)：舊版五階 10×10 演算法（`recruit.js`、`warrior.js`、`general.js`、`marshal.js`、`wargod.js`；重構已解鎖鎖定）。
- [`tools/`](./tools/)：Node.js 無頭驗證工具（[`verify-ai.mjs`](./tools/verify-ai.mjs) 合規與迷霧零作弊審計、[`arena.mjs`](./tools/arena.mjs) 自動對戰裁判）。
- [`.github/workflows/pages.yml`](./.github/workflows/pages.yml)：GitHub Pages 靜態部署流程（僅 `main` push 觸發，`build` / `deploy` 雙 Job）。
- [`AGENTS.md`](./AGENTS.md)：雙 Agent 串行接力協作憲法與本專案專屬設定（重構過渡期）。
- [`AI_PROTOCOL.md`](./AI_PROTOCOL.md)：舊版 TFC AI Protocol v1 規則與介面規範書（待隨新規則與通用 AI 重構）。
- [`README.md`](./README.md)：玩家與開發者手冊（目前反映舊版 v1 規格）。
- [`docs/BENCHMARKS.md`](./docs/BENCHMARKS.md)：舊版 v1 實證基準數據（BO8 循環賽、讓 1 子實證）與 AI 評測方法論歸檔。

---

## 2. 已完成功能

- **開發策略基礎切換（2026-12-10）**：
  - 將 [`AGENTS.md`](./AGENTS.md) 改版為雙 Agent 串行接力協作規範（角色 A：主控／前端／契約／部署；角色 B：無頭核心邏輯／演算法／測試）。
  - 明確重構大方向：轉向現代前端、可變尺寸與非對稱地圖、新地形元素（如水域）、偏劇情闖關與多情況通用 AI；取消舊版單檔 AI／零 `ai/shared/`／10×10 對稱與舊 AI 鎖定限制，保留「無頭核心解耦」、「迷霧隔離零作弊」與「資料驅動」三大原則。
  - 建立舊版封存標籤 `v1-legacy-skirmish`，並將舊版實證數據與評測方法論歸檔至 [`docs/BENCHMARKS.md`](./docs/BENCHMARKS.md)，同時將本檔重整至標準四段精簡格式。
- **舊版 v1 完整可玩基線（`v1-legacy-skirmish`）**：
  - 10×10 中心對稱戰爭迷霧戰棋核心規則（5 兵種、高地／樹林、DDA 防穿縫射線、ZoC、迷霧伏擊、衝鋒破盾、120 回合決勝）。
  - 戰略圖與 2.5D 高清圖（跨格碎石坡、連片森林、雙地圖統一未探明林地迷霧、環形 HP 分級 HUD、360° 自由旋轉）即時切換。
  - 人機（`pve`）、雙人熱座（`hotseat`）、AI 對弈觀戰（`aivai`，三視野切換）與 `.tfc-replay.json` v1 回放。
  - 五階零作弊 AI（新兵／戰士／將軍／元帥／軍神）與 CLI 驗證／循環賽工具。

---

## 3. 進行中與待辦事項（Next Steps）

- [ ] **重構技術棧選型**：拍板現代前端框架、語言（如 TypeScript + Vite）、渲染技術（沿用或升級 2D / 2.5D Canvas／DOM）與測試框架，並建立依賴鎖定檔與 `scripts/codex-setup.sh`、回填 [`AGENTS.md`](./AGENTS.md) 第 7 節。
- [ ] **新版核心規則與資料格式設計**：定義可變尺寸非對稱地圖 schema、新地形（如水域及通行／視野／戰鬥特性）、劇情闖關目標與事件觸發機制，整理為臨時規劃檔 `PLAN_*.md`。
- [ ] **新版通用型 AI 契約與架構設計**：廢除 10×10 鏡像假設，設計適用於任意尺寸、非對稱地形與多元勝利目標的無頭核心介面與模組化通用 AI 架構，再派發首張 `HANDOFF.md` 給角色 B 實作。
- [ ] **現代前端重構與部署更新**：建立新前端目錄與關卡畫面、評估沿用 [`assets/hd25d/`](./assets/hd25d/) 素材，並將 [`.github/workflows/pages.yml`](./.github/workflows/pages.yml) 更新為現代前端建置部署流程。

---

## 4. 活躍文件導航

- **`HANDOFF.md` 狀態**：尚未初始化（依約定將於首次派發角色 B 任務時由角色 A 建立）。
- **執行中臨時規劃檔（`PLAN_*.md`）**：目前無。
- **歷史參考歸檔**：[`docs/BENCHMARKS.md`](./docs/BENCHMARKS.md)（舊版 v1 實證基準數據與未來 AI 評測方法論參考）。
