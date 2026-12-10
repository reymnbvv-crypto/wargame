# PROGRESS.md — 迷霧陣線專案動態進度與跨對話交接檔

本檔案由角色 A 維護，作為跨對話共用記憶體。開發與雙 Agent 協作規範詳見 [`AGENTS.md`](./AGENTS.md)。

---

## 1. 目前檔案架構

- [`index.html`](./index.html) / [`vite.config.ts`](./vite.config.ts) / [`tsconfig.json`](./tsconfig.json) / [`package.json`](./package.json)：Vite 8 + TypeScript 5.8 + React 19 + Tailwind CSS v4 + Vitest 5 現代前端骨架（`base: './'` 相容 GitHub Pages 子路徑）。
- [`public/assets/hd25d/`](./public/assets/hd25d/)：遷移保留之 26 張本地預繪 PNG 素材（供 Phase 5 2.5D 高清圖移植沿用）。
- [`src/contracts/`](./src/contracts/)：**角色 A 鎖定之共用介面契約（角色 B 唯讀）**——[`common.ts`](./src/contracts/common.ts)、[`tactical.ts`](./src/contracts/tactical.ts)、[`campaign.ts`](./src/contracts/campaign.ts)、[`ai.ts`](./src/contracts/ai.ts)、[`index.ts`](./src/contracts/index.ts)。
- [`src/data/`](./src/data/)：靜態規則表與地圖生成器——[`units.ts`](./src/data/units.ts)、[`terrains.ts`](./src/data/terrains.ts)（含 `water` 水域）、[`strongholds.ts`](./src/data/strongholds.ts)、[`battleMaps.ts`](./src/data/battleMaps.ts)、[`scenarios/defaultScenario.ts`](./src/data/scenarios/defaultScenario.ts)（12 據點 19 道路「邊境裂隙」網狀劇本）。
- [`src/core/`](./src/core/)：無頭純邏輯核心引擎（零 DOM）——[`rng.ts`](./src/core/rng.ts)、[`tactical/`](./src/core/tactical/)（`tacticalEngine`）、[`campaign/`](./src/core/campaign/)（`campaignEngine`）。
- [`src/ai/`](./src/ai/)：無頭模組化雙層通用型 AI（零 DOM，支援瀏覽器 ES Module Worker）——[`index.ts`](./src/ai/index.ts)、[`shared/`](./src/ai/shared/)（動態距離／威脅場、撤退判斷、兵力估值）、[`tactical/`](./src/ai/tactical/)（`warrior`/`general`/`marshal` 三檔與人才抽樣／動態布陣）、[`strategic/`](./src/ai/strategic/)（迷霧隔離 `scoutedState` 每日內政／外交／行軍與戰前棄守）。
- [`src/render/board2d.ts`](./src/render/board2d.ts)：全新 Canvas 2D 戰術棋盤渲染與鏡頭控制（`10×10`～`20×20` 動態矩形、右鍵拖曳平移、滾輪游標中心縮放、水域波紋與嚴格迷霧遮罩）。
- [`src/ui/`](./src/ui/)：[`App.tsx`](./src/ui/App.tsx) 與 [`TacticalSandbox.tsx`](./src/ui/TacticalSandbox.tsx)（Phase 2 完整戰術試玩沙盒）。
- [`tests/`](./tests/)：15 個離線真實 Vitest 測試檔（共 **153 項全過**：契約資料 5、戰術核心 71、2D 鏡頭 6、大戰略核心 42、雙層 AI 與強度階梯 29）。
- [`tools/ai-arena.ts`](./tools/ai-arena.ts)：無頭離線成對對戰與迷霧竄改審計 CLI（`npx tsx tools/ai-arena.ts`）。
- [`scripts/codex-setup.sh`](./scripts/codex-setup.sh) / [`.github/workflows/pages.yml`](./.github/workflows/pages.yml)：Codex 預裝腳本（`npm ci`）與僅 `main` 觸發之 GitHub Pages 自動部署流程。
- [`AGENTS.md`](./AGENTS.md) / [`HANDOFF.md`](./HANDOFF.md) / [`PLAN_REFACTOR.md`](./PLAN_REFACTOR.md) / [`docs/BENCHMARKS.md`](./docs/BENCHMARKS.md)：雙 Agent 協作規範、任務交接單、臨時重構藍圖與舊版基準歸檔。

---

## 2. 已完成功能

- **Phase 4（雙層通用 AI）— 戰術三檔 AI、戰略 AI 與評測工具審查並合併（2026-12-10）**：
  - 完整實作 `TacticalAiEngine`（`warrior`/`general`/`marshal` 跨 `10×10`～`20×20` 非對稱與水域戰場、依預算／面積／兵數換算確定性工作量、必敗殘局主動掩護旗手從部署區撤退、末回合登高決勝）與 `StrategicAiEngine`（物理隔離 `scoutedState` 遵守 `getVisibleNodeIds` 零作弊、醫療後送、內政升級改建徵兵、宣戰隔日進軍、窄關隘留守與劣勢棄守撤退）。
  - **實證基準**：10×10 成對 16 種子（32 局，36ms 預算）實測 **元帥 vs 戰士 28–0–4（87.5%，符號檢定 `p = 1/4096`）**、將軍 vs 戰士 27–0–5（84.4%）、元帥 vs 將軍 17–2–13（53.1%）；20×20 護城河 406 步全數於 40ms 內完成；`npm run typecheck`、`npm test`（15 檔 **153/153 通過**）與 `npm run build` 全過。
- **Phase 3（大戰略核心）— 網狀大地圖無頭引擎審查並合併（2026-12-10）**：完成 `CampaignEngineApi`（42 項測試）。
- **Phase 2（戰術核心＋2D 試玩）— 戰術無頭引擎與 Canvas 2D 戰術沙盒（2026-12-10）**：完成 `TacticalEngineApi`（71 項測試）與右鍵拖曳／滾輪縮放 2D 戰術沙盒。
- **Phase 1 — 現代前端骨架、CI/Setup 與鎖定介面契約（2026-12-10）**：完成 `Vite 8 + TS 5.8 + React 19 + Tailwind v4 + Vitest 5`、26 張 PNG 遷移、`src/contracts/` 與 `src/data/`。

---

## 3. 進行中與待辦事項（Next Steps）

- [ ] **Phase 3＋4（前端大整合 — 角色 A）**：建立**可縮放平移之網狀 SVG 大地圖**與完整 React 戰役面板（駐軍派遣與改道、據點升級與醫療站／徵兵所／瞭望哨立即改建及徵兵、透明金援日報、宣戰隔日、戰前簡報與棄守撤退、每日 `localStorage` 自動存檔與 JSON 匯出／匯入），並透過 `src/workers/` Vite ES Module Worker 串接雙層多檔通用 AI（含滿 3 秒顯示思考秒數、勢力難度提示與無縫進出 2D 戰術戰場）。
- [ ] **Phase 5（角色 A）**：移植支援動態矩形與水域的 2.5D 高清微縮沙盤（沿用 `public/assets/hd25d/` PNG），恢復雙地圖即時切換，完成端對端視覺驗收並依規範刪除 [`PLAN_REFACTOR.md`](./PLAN_REFACTOR.md)。

---

## 4. 活躍文件導航

- **`HANDOFF.md` 狀態**：`IDLE`（[`HANDOFF.md`](./HANDOFF.md) — 核心引擎與雙層 AI 均已合併至 `main`，後續前端大整合與 2.5D 移植由角色 A 執行）。
- **執行中臨時規劃檔**：[`PLAN_REFACTOR.md`](./PLAN_REFACTOR.md)（《迷霧陣線》雙層大戰略佔地重構總藍圖，Phase 5 完工後刪除）。
- **歷史參考歸檔**：[`docs/BENCHMARKS.md`](./docs/BENCHMARKS.md)（舊版 v1 實證基準數據與 AI 評測方法論參考）。
