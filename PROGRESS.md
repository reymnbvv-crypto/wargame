# PROGRESS.md — 迷霧陣線專案動態進度與跨對話交接檔

本檔案由角色 A 維護，作為跨對話共用記憶體。開發與雙 Agent 協作規範詳見 [`AGENTS.md`](./AGENTS.md)。

---

## 1. 目前檔案架構

- [`index.html`](./index.html) / [`vite.config.ts`](./vite.config.ts) / [`tsconfig.json`](./tsconfig.json) / [`package.json`](./package.json)：Vite 8 + TypeScript 5.8 + React 19 + Tailwind CSS v4 + Vitest 5 現代前端骨架（`base: './'` 相容 GitHub Pages 子路徑）。
- [`public/assets/hd25d/`](./public/assets/hd25d/)：遷移保留之 26 張本地預繪 PNG 素材（供 Phase 5 2.5D 高清圖移植沿用）。
- [`src/contracts/`](./src/contracts/)：**角色 A 鎖定之共用介面契約（角色 B 唯讀）**——[`common.ts`](./src/contracts/common.ts)、[`tactical.ts`](./src/contracts/tactical.ts)、[`campaign.ts`](./src/contracts/campaign.ts)、[`ai.ts`](./src/contracts/ai.ts)、[`index.ts`](./src/contracts/index.ts)。
- [`src/data/`](./src/data/)：靜態規則表與地圖生成器——[`units.ts`](./src/data/units.ts)、[`terrains.ts`](./src/data/terrains.ts)（含 `water` 水域）、[`strongholds.ts`](./src/data/strongholds.ts)、[`battleMaps.ts`](./src/data/battleMaps.ts)、[`scenarios/defaultScenario.ts`](./src/data/scenarios/defaultScenario.ts)（12 據點 19 道路「邊境裂隙」網狀劇本）。
- [`src/core/`](./src/core/)：無頭純邏輯核心引擎（零 DOM）：
  - [`rng.ts`](./src/core/rng.ts)：獨立確定性 Mulberry32 PRNG。
  - [`tactical/`](./src/core/tactical/)：完整戰術引擎（[`index.ts`](./src/core/tactical/index.ts) 匯出 `tacticalEngine`，含 `board`、`deployment`、`vision`、`movement`、`combat`、`actions`、`outcome`）。
- [`src/render/board2d.ts`](./src/render/board2d.ts)：全新 Canvas 2D 戰術棋盤渲染與鏡頭控制（支援 `10×10`～`20×20` 動態矩形、右鍵拖曳平移、滾輪游標中心縮放、水域微動波紋、未探明林地迷霧、路徑與衝鋒預覽、懸停戰鬥小窗）。
- [`src/ui/`](./src/ui/)：[`App.tsx`](./src/ui/App.tsx)（雙檢視導航）與 [`TacticalSandbox.tsx`](./src/ui/TacticalSandbox.tsx)（Phase 2 完整戰術沙盒：預設／自訂尺寸布陣、兩段移動攻擊、隱藏 ZoC 追擊、免費旗手撤退、定高戰鬥預測卡與迷霧戰報）。
- [`tests/`](./tests/)：8 個離線真實 Vitest 測試檔（共 82 項全過：契約資料 5、戰術引擎 71、2D 鏡頭投影 6）。
- [`scripts/codex-setup.sh`](./scripts/codex-setup.sh) / [`.github/workflows/pages.yml`](./.github/workflows/pages.yml)：Codex 預裝腳本（`npm ci`）與僅 `main` 觸發之 GitHub Pages 自動驗證部署流程。
- [`AGENTS.md`](./AGENTS.md) / [`HANDOFF.md`](./HANDOFF.md) / [`PLAN_REFACTOR.md`](./PLAN_REFACTOR.md) / [`docs/BENCHMARKS.md`](./docs/BENCHMARKS.md)：雙 Agent 協作規範、任務交接單、臨時重構藍圖與舊版基準歸檔。

---

## 2. 已完成功能

- **Phase 2（前端試玩版）— Canvas 2D 可縮放戰術沙盒與 Phase 3 派單（2026-12-10）**：
  - 建立 [`src/render/board2d.ts`](./src/render/board2d.ts) 與 [`src/ui/TacticalSandbox.tsx`](./src/ui/TacticalSandbox.tsx)，支援 `10×10`～`20×20` 矩形自訂開局、**右鍵拖曳平移與滾輪游標中心縮放**（含觸控單指平移／雙指縮放與 `R` 重置鏡頭）、部署區手動／一鍵自動布陣、兩段式移動攻擊暫存、隱藏重盾 ZoC 追擊、部署區旗手撤退通道指示、固定高度即時戰鬥預測與嚴格迷霧過濾戰報。
  - 新增 [`tests/render/board2d-camera.test.ts`](./tests/render/board2d-camera.test.ts)（6 項鏡頭與點格不變量測試），`typecheck`、82/82 測試與 `vite build` 及實機瀏覽器煙霧驗證皆通過，並已開立 Phase 3 [`HANDOFF.md`](./HANDOFF.md)（`TODO`）。
- **Phase 2（核心邏輯）— 戰術層無頭引擎審查並合併（2026-12-10）**：
  - 完整實作 `TacticalEngineApi`（動態矩形、水域、DDA 雙向迷霧防火牆、`witnessedEvents` 事件脫敏、ZoC 伏擊、多旗不疊加與撤退、滿回合決勝敗方自動撤離，71 項真實測試通過）。
- **Phase 1 — 現代前端骨架、CI/Setup 與介面契約鎖定（2026-12-10）**：
  - 完成 `Vite 8 + TS 5.8 + React 19 + Tailwind v4 + Vitest 5` 建置環境、遷移 26 張 PNG、鎖定 `src/contracts/` 與 `src/data/`。

---

## 3. 進行中與待辦事項（Next Steps）

- [ ] **Phase 3（進行中 — 已派單角色 B）**：由角色 B 輸入 `後端開工` 依 [`HANDOFF.md`](./HANDOFF.md) 實作 `src/core/campaign/`（網狀大地圖每日四階段同步推進、宣戰隔日、道路野外遭遇戰、立即升級改建徵兵、醫療站、透明動態金援與序列化存檔）與 `tests/campaign/` → 合併後由角色 A 銜接網狀 SVG 大地圖互動介面與自動存檔。
- [ ] **Phase 4（待派單）**：實作 `src/ai/` 多檔通用戰術 AI（戰士～元帥＋勢力人才權重）與戰略 AI 及零作弊評測 → 角色 A 以 Vite ES Module Worker 串接。
- [ ] **Phase 5（角色 A）**：移植支援動態矩形與水域的 2.5D 高清微縮沙盤（沿用 `public/assets/hd25d/` PNG），驗收收尾並刪除 [`PLAN_REFACTOR.md`](./PLAN_REFACTOR.md)。

---

## 4. 活躍文件導航

- **`HANDOFF.md` 狀態**：`TODO`（[`HANDOFF.md`](./HANDOFF.md) — Phase 3 網狀大地圖大戰略無頭核心引擎，已就緒，可切至角色 B 輸入 `後端開工`）。
- **執行中臨時規劃檔**：[`PLAN_REFACTOR.md`](./PLAN_REFACTOR.md)（《迷霧陣線》雙層大戰略佔地重構總藍圖，Phase 1～5 完工後刪除）。
- **歷史參考歸檔**：[`docs/BENCHMARKS.md`](./docs/BENCHMARKS.md)（舊版 v1 實證基準數據與未來 AI 評測方法論參考）。
