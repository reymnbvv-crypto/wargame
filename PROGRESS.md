# PROGRESS.md — 迷霧陣線專案動態進度與跨對話交接檔

本檔案由角色 A 維護，作為跨對話共用記憶體。開發與雙 Agent 協作規範詳見 [`AGENTS.md`](./AGENTS.md)。

---

## 1. 目前檔案架構

- [`index.html`](./index.html) / [`vite.config.ts`](./vite.config.ts) / [`tsconfig.json`](./tsconfig.json) / [`package.json`](./package.json)：Vite 8 + TypeScript 5.8 + React 19 + Tailwind CSS v4 + Vitest 5 現代前端骨架（`base: './'` 相容 GitHub Pages 子路徑）。
- [`public/assets/hd25d/`](./public/assets/hd25d/)：遷移保留之 26 張本地預繪 PNG 棋子、地表與植被素材（供 Phase 5 2.5D 高清圖移植沿用）。
- [`src/contracts/`](./src/contracts/)：**角色 A 鎖定之共用介面契約（角色 B 唯讀）**——[`common.ts`](./src/contracts/common.ts)、[`tactical.ts`](./src/contracts/tactical.ts)、[`campaign.ts`](./src/contracts/campaign.ts)、[`ai.ts`](./src/contracts/ai.ts)、[`index.ts`](./src/contracts/index.ts)。
- [`src/data/`](./src/data/)：資料驅動靜態規則表與地圖生成器——[`units.ts`](./src/data/units.ts)、[`terrains.ts`](./src/data/terrains.ts)（含 `water` 水域）、[`strongholds.ts`](./src/data/strongholds.ts)、[`battleMaps.ts`](./src/data/battleMaps.ts)（`10×10`～`20×20` 參數化地圖）、[`scenarios/defaultScenario.ts`](./src/data/scenarios/defaultScenario.ts)（12 據點 19 道路「邊境裂隙」網狀劇本）。
- [`src/core/`](./src/core/)：無頭純邏輯核心引擎（零 DOM）：
  - [`rng.ts`](./src/core/rng.ts)：獨立確定性 Mulberry32 PRNG（含種子 0 相容）。
  - [`tactical/`](./src/core/tactical/)：完整戰術引擎（[`index.ts`](./src/core/tactical/index.ts) 匯出 `tacticalEngine`，拆分為 `board`、`deployment`、`vision`、`movement`、`combat`、`actions`、`outcome`）。
- [`src/ui/App.tsx`](./src/ui/App.tsx) / [`src/main.tsx`](./src/main.tsx) / [`src/index.css`](./src/index.css)：Phase 1 現代前端啟動殼（網狀大地圖 SVG 預覽、據點／水域／兵種資料與 PNG 確認；待 Phase 2 前端接入戰術試玩）。
- [`tests/`](./tests/)：離線真實 Vitest 測試——[`contracts-and-data.test.ts`](./tests/contracts-and-data.test.ts)（5 項）與 [`tests/tactical/`](./tests/tactical/)（6 個測試檔共 71 項，合計 76 項全過）。
- [`scripts/codex-setup.sh`](./scripts/codex-setup.sh) / [`.github/workflows/pages.yml`](./.github/workflows/pages.yml)：Codex 預裝腳本（`npm ci`）與僅 `main` 觸發之 `typecheck → test → build → deploy` GitHub Pages 流程。
- [`AGENTS.md`](./AGENTS.md) / [`HANDOFF.md`](./HANDOFF.md) / [`PLAN_REFACTOR.md`](./PLAN_REFACTOR.md) / [`docs/BENCHMARKS.md`](./docs/BENCHMARKS.md)：雙 Agent 協作憲法、跨 Agent 交接單、臨時重構總藍圖與舊版 v1 基準歸檔。

---

## 2. 已完成功能

- **Phase 2（核心邏輯）— 戰術層無頭引擎審查並合併（2026-12-10）**：
  - 完整實作 `TacticalEngineApi`（`10×10`～`20×20` 動態矩形地圖、偶數浮動回合上限 120～200、寬度挑兵與部署區布陣、水域 2 MP／防 -1／開闊無隱蔽／禁輕騎衝鋒、防斜角穿縫 DDA 視野與雙向迷霧防火牆、重盾 ZoC 與伏擊 `pendingPostMove` 追擊、多旗光環不疊加與部署區撤退、滿回合決勝敗方自動撤離與永久戰損分類）。
  - **長期架構決策**：事件於發生當下以 `before || after` 視野完成脫敏並隨權威狀態序列化保存（`witnessedEvents`），確保「暗箭永不回填揭密」同時保留「目擊擊殺／倒旗／撤退與敵軍後續入霧之歷史戰報」；`computeReachable` 鍵值統一為 `"x,y"` 且 `path` 含完整起終點；全引擎維持不可變狀態（經深層 `Object.freeze` 逐手重播驗證）。
  - 驗證結果：`npm run typecheck`、`npm test`（7 檔 **76/76 通過**）與 `npm run build` 全數通過。
- **Phase 1 — 現代前端骨架、CI/Setup 與介面契約鎖定（2026-12-10）**：
  - 完成 `Vite 8 + TS 5.8 + React 19 + Tailwind v4 + Vitest 5` 建置環境、遷移 26 張 PNG、鎖定 `src/contracts/` 與 `src/data/`，並更新 `pages.yml` 與 `scripts/codex-setup.sh`。

---

## 3. 進行中與待辦事項（Next Steps）

- [ ] **Phase 2（前端銜接 — 角色 A）**：建立全新 **Canvas 2D 戰術圖渲染器**（支援 `10×10`～`20×20` 任意矩形、**右鍵拖曳平移、滾輪游標中心縮放**、水域／高地／樹林／部署區亮顯、免費旗手撤退操作、戰鬥預測與迷霧零洩密渲染），提供可獨立試玩的戰術戰場沙盒模式。
- [ ] **Phase 3（待開立 `HANDOFF.md` 派單角色 B）**：實作 `src/core/campaign/`（網狀大地圖每日四階段同步推進、宣戰隔日、道路野外遭遇戰、四類據點立即升級改建與徵兵、醫療站回復、透明動態金援與存檔序列化）與 `tests/campaign/` → 合併後由角色 A 銜接網狀 SVG 大地圖與自動存檔。
- [ ] **Phase 4（待派單）**：實作 `src/ai/` 多檔通用戰術 AI（戰士～元帥＋勢力人才權重）與戰略 AI 及零作弊評測 → 角色 A 以 Vite ES Module Worker 串接。
- [ ] **Phase 5（角色 A）**：移植支援動態矩形與水域的 2.5D 高清微縮沙盤（沿用 `public/assets/hd25d/` PNG），驗收收尾並刪除 [`PLAN_REFACTOR.md`](./PLAN_REFACTOR.md)。

---

## 4. 活躍文件導航

- **`HANDOFF.md` 狀態**：`IDLE`（[`HANDOFF.md`](./HANDOFF.md) — Phase 2 戰術核心已合併，待進入 Phase 3 時重新派單）。
- **執行中臨時規劃檔**：[`PLAN_REFACTOR.md`](./PLAN_REFACTOR.md)（《迷霧陣線》雙層大戰略佔地重構總藍圖，Phase 1～5 完工後刪除）。
- **歷史參考歸檔**：[`docs/BENCHMARKS.md`](./docs/BENCHMARKS.md)（舊版 v1 實證基準數據與未來 AI 評測方法論參考）。
