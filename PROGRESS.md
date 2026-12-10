# PROGRESS.md — 迷霧陣線專案動態進度與跨對話交接檔

本檔案由角色 A 維護，作為跨對話共用記憶體。開發與雙 Agent 協作規範詳見 [`AGENTS.md`](./AGENTS.md)。

---

## 1. 目前檔案架構

> 目前儲存庫仍為**舊版 v1 純靜態基線**；重構目標架構與清理計畫已定案於 [`PLAN_REFACTOR.md`](./PLAN_REFACTOR.md)，將於 Phase 1 正式切換至現代前端骨架。

- [`index.html`](./index.html)：舊版遊戲 UI、戰略圖 DOM、2.5D 橋接、人機／熱座／AI 對弈觀戰、回放與網頁匯入 AI。
- [`core/engine.js`](./core/engine.js)：舊版純規則核心引擎（10×10 地形、視野 DDA、ZoC、移動、戰鬥公式、勝負判定，無 DOM 依賴）。
- [`core/ai-host.js`](./core/ai-host.js)：舊版 TFC AI Protocol v1 宿主、迷霧防火牆（`FogFirewall`）、Rules SDK 與對戰管理。
- [`render/`](./render/)：舊版 2.5D 高清奇幻微縮沙盤 Canvas 2D 渲染器（`board-25d.js`、`board-25d-assets.js`、`board-25d-terrain.js`、`board-25d-units.js`）。
- [`assets/hd25d/`](./assets/hd25d/)：26 張本地預繪 PNG 棋子、地表與裝飾素材（Phase 1 將遷至 `public/assets/hd25d/`，供 Phase 5 2.5D 移植沿用）。
- [`ai/`](./ai/)：舊版五階 10×10 演算法（`recruit.js`、`warrior.js`、`general.js`、`marshal.js`、`wargod.js`；重構已解鎖鎖定）。
- [`tools/`](./tools/)：Node.js 無頭驗證工具（[`verify-ai.mjs`](./tools/verify-ai.mjs)、[`arena.mjs`](./tools/arena.mjs)）。
- [`.github/workflows/pages.yml`](./.github/workflows/pages.yml)：GitHub Pages 靜態部署流程（僅 `main` push 觸發，`build` / `deploy` 雙 Job）。
- [`AGENTS.md`](./AGENTS.md)：雙 Agent 串行接力協作憲法與本專案專屬設定（重構過渡期）。
- [`AI_PROTOCOL.md`](./AI_PROTOCOL.md)：舊版 TFC AI Protocol v1 規範書（將於 Phase 1 隨舊基線移除，改採 `src/contracts/` TS 契約）。
- [`README.md`](./README.md)：玩家與開發者手冊（目前反映舊版 v1 規格）。
- [`docs/BENCHMARKS.md`](./docs/BENCHMARKS.md)：舊版 v1 實證基準數據與 AI 評測方法論歸檔。
- [`PLAN_REFACTOR.md`](./PLAN_REFACTOR.md)：【臨時】新版雙層大戰略佔地重構總藍圖（Phase 1～5）。

---

## 2. 已完成功能

- **重構設計定案與藍圖建檔（2026-12-10）**：
  - 完成新版雙層佔地遊戲核心玩法拍板：網狀大地圖（農莊／礦區／城鎮／關隘＋野外途經點道路遭遇戰＋宣戰隔日開攻＋立即升級改建與徵兵＋醫療站回復＋透明動態金援）、戰術層（`10×10`～`20×20` 矩形非對稱地圖＋水域地形＋單步 1 動 1 子與 120 起始浮動回合上限＋戰場寬度與部署區布陣＋免費自帶旗手撤退樞紐＋永久死亡＋滿回合原規則決勝敗方撤離）與多檔通用 AI（戰士～元帥＋勢力人才權重＋戰略 AI）。
  - 拍板技術與渲染路線：`Vite + TypeScript + React + Tailwind CSS + Vitest`、網狀 SVG 大地圖、路線 1 兩階段戰術渲染（先全新 Canvas 2D 支援動態矩形＋右鍵拖曳＋滾輪縮放，Phase 5 再移植 2.5D 高清圖沿用 26 張 PNG），並寫入 [`PLAN_REFACTOR.md`](./PLAN_REFACTOR.md)。
- **開發策略基礎切換（2026-12-10）**：
  - 將 [`AGENTS.md`](./AGENTS.md) 改版為雙 Agent 串行接力協作規範（角色 A：前端／契約／部署；角色 B：無頭核心／通用 AI／測試），並將舊版實證數據與評測方法歸檔至 [`docs/BENCHMARKS.md`](./docs/BENCHMARKS.md)。
- **舊版 v1 完整可玩基線**：
  - 10×10 中心對稱戰爭迷霧戰棋、戰略圖與 2.5D 高清圖切換、人機／熱座／AI 對弈、五階零作弊 AI 與 v1 回放系統。

---

## 3. 進行中與待辦事項（Next Steps）

- [ ] **Phase 1（角色 A）**：初始化 `Vite + TS + React + Tailwind + Vitest` 骨架、遷移 `assets/hd25d/` 並清理舊版純靜態碼、建立 `scripts/codex-setup.sh`、更新 `pages.yml` 與 `AGENTS.md` 第 7 節指令，並鎖定第一版 `src/contracts/` 與 `src/data/`。
- [ ] **Phase 2（角色 B → 角色 A）**：派發 `HANDOFF.md` 實作 `src/core/tactical/` 與真實測試；合併後建立支援動態矩形、右鍵拖曳與滾輪縮放的 Canvas 2D 戰術圖試玩版。
- [ ] **Phase 3（角色 B → 角色 A）**：派發 `HANDOFF.md` 實作 `src/core/campaign/`（網狀大地圖每日循環、宣戰隔日、遭遇戰、改建升級、醫療與金援）與測試；合併後銜接網狀 SVG 大地圖與自動存檔。
- [ ] **Phase 4（角色 B → 角色 A）**：派發 `HANDOFF.md` 實作 `src/ai/` 多檔通用戰術 AI（戰士～元帥＋勢力人才權重）與戰略 AI 及離線合規／零作弊測試；合併後以 Vite ES Module Worker 串接。
- [ ] **Phase 5（角色 A）**：移植重構支援動態矩形與水域的 2.5D 高清微縮沙盤（沿用 26 張 PNG）、完成驗收並依規範清理 [`PLAN_REFACTOR.md`](./PLAN_REFACTOR.md)。

---

## 4. 活躍文件導航

- **`HANDOFF.md` 狀態**：尚未初始化（將於 Phase 1 完成契約鎖定後首次派單時由角色 A 建立）。
- **執行中臨時規劃檔**：[`PLAN_REFACTOR.md`](./PLAN_REFACTOR.md)（《迷霧陣線》雙層大戰略佔地重構總藍圖，Phase 1～5 完工後須刪除）。
- **歷史參考歸檔**：[`docs/BENCHMARKS.md`](./docs/BENCHMARKS.md)（舊版 v1 實證基準數據與未來 AI 評測方法論參考）。
