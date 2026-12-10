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
  - [`campaign/`](./src/core/campaign/)：完整網狀大地圖大戰略引擎（[`index.ts`](./src/core/campaign/index.ts) 匯出 `campaignEngine`，含 `state`、`planning`、`marches`、`battles`、`economy`、`save`）。
- [`src/render/board2d.ts`](./src/render/board2d.ts)：全新 Canvas 2D 戰術棋盤渲染與鏡頭控制（支援 `10×10`～`20×20` 動態矩形、右鍵拖曳平移、滾輪游標中心縮放、水域波紋與嚴格迷霧遮罩）。
- [`src/ui/`](./src/ui/)：[`App.tsx`](./src/ui/App.tsx)（雙檢視導航）與 [`TacticalSandbox.tsx`](./src/ui/TacticalSandbox.tsx)（Phase 2 完整戰術試玩沙盒）。
- [`tests/`](./tests/)：12 個離線真實 Vitest 測試檔（共 **124 項全過**：契約資料 5、戰術核心 71、2D 鏡頭 6、大戰略核心 42）。
- [`scripts/codex-setup.sh`](./scripts/codex-setup.sh) / [`.github/workflows/pages.yml`](./.github/workflows/pages.yml)：Codex 預裝腳本（`npm ci`）與僅 `main` 觸發之 GitHub Pages 自動驗證部署流程。
- [`AGENTS.md`](./AGENTS.md) / [`HANDOFF.md`](./HANDOFF.md) / [`PLAN_REFACTOR.md`](./PLAN_REFACTOR.md) / [`docs/BENCHMARKS.md`](./docs/BENCHMARKS.md)：雙 Agent 協作規範、任務交接單、臨時重構藍圖與舊版基準歸檔。

---

## 2. 已完成功能

- **Phase 3（核心邏輯）— 網狀大地圖大戰略無頭引擎審查並合併（2026-12-10）**：
  - 完整實作 `CampaignEngineApi`（11 項介面）：原生支援多勢力劇本、宣戰隔日開攻狀態機、農莊／礦區／城鎮／關隘立即升級與醫療站／徵兵所／瞭望哨改建及徵兵、瞭望哨 2 跳偵察、多日路徑與半途改道／取消、同日同步推進與多路合流、空城無血直佔、道路雙向迎頭野外遭遇戰、戰前棄守撤退與包圍斷後、串接真實 `tacticalEngine` 戰損／殘血／待命／免費旗手折損評價回寫、靜駐醫療回復、首都補給線孤立折減與透明動態金援，以及嚴格交叉一致性檢查的 JSON 存讀檔。
  - **長期架構決策**：以 `dayActivity`（`busyUnitIds`、`accounts`、`waitingArrivals`）隨存檔一併序列化，確保於 `resolving_battles` 中途讀檔後，醫療資格、同日多方攻城排隊順序與動態重算之 `defenderRetreatOptions` 100% 一致；同日多路合流以 ID 最前出發據點為退路；戰利品依敵方實際上場名冊數計發。
  - 驗證結果：`npm run typecheck`、`npm test`（12 檔 **124/124 通過**）與 `npm run build` 全數通過。
- **Phase 2 — 戰術層無頭核心引擎與 Canvas 2D 可縮放戰術沙盒（2026-12-10）**：
  - 完成 `TacticalEngineApi`（71 項測試）與全新 Canvas 2D 戰術圖試玩版（右鍵拖曳平移、滾輪游標中心縮放、布陣、水域、隱藏 ZoC 追擊、免費旗手撤退與迷霧戰報）。
- **Phase 1 — 現代前端骨架、CI/Setup 與介面契約鎖定（2026-12-10）**：
  - 完成 `Vite 8 + TS 5.8 + React 19 + Tailwind v4 + Vitest 5` 環境、遷移 26 張 PNG、鎖定 `src/contracts/` 與 `src/data/`。

---

## 3. 進行中與待辦事項（Next Steps）

- [ ] **Phase 4（進行中 — 已派單角色 B）**：由角色 B 輸入 `後端開工` 依 [`HANDOFF.md`](./HANDOFF.md) 實作 `src/ai/` 多檔通用戰術 AI（戰士～元帥＋勢力人才權重＋撤退意識）、大地圖戰略 AI、`tests/ai/` 零作弊與強度驗證及 `tools/ai-arena.ts` CLI 評測工具。
- [ ] **Phase 3＋4（前端整合 — 角色 A）**：待 Phase 4 合併後，一併建置**可縮放平移之網狀 SVG 大地圖**、完整 React 內政／宣戰／派遣／金援日報／戰前簡報面板、每日 `localStorage` 自動存檔與 JSON 匯出／匯入，並透過 `src/workers/` Vite ES Module Worker 串接雙層通用 AI，完整打通「大地圖 ⇄ 戰術戰場」主循環。
- [ ] **Phase 5（角色 A）**：移植支援動態矩形與水域的 2.5D 高清微縮沙盤（沿用 `public/assets/hd25d/` PNG），驗收收尾並刪除 [`PLAN_REFACTOR.md`](./PLAN_REFACTOR.md)。

---

## 4. 活躍文件導航

- **`HANDOFF.md` 狀態**：`TODO`（[`HANDOFF.md`](./HANDOFF.md) — Phase 4 雙層多檔通用型戰術與戰略 AI，已就緒，可切至角色 B 輸入 `後端開工`）。
- **執行中臨時規劃檔**：[`PLAN_REFACTOR.md`](./PLAN_REFACTOR.md)（《迷霧陣線》雙層大戰略佔地重構總藍圖，Phase 1～5 完工後刪除）。
- **歷史參考歸檔**：[`docs/BENCHMARKS.md`](./docs/BENCHMARKS.md)（舊版 v1 實證基準數據與未來 AI 評測方法論參考）。
