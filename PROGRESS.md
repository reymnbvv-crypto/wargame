# PROGRESS.md — 迷霧陣線專案動態進度與跨對話交接檔

本檔案由角色 A 維護，作為跨對話共用記憶體。開發與雙 Agent 協作規範詳見 [`AGENTS.md`](./AGENTS.md)。

---

## 1. 目前檔案架構

- [`index.html`](./index.html) / [`vite.config.ts`](./vite.config.ts) / [`tsconfig.json`](./tsconfig.json) / [`package.json`](./package.json)：Vite 8 + TypeScript 5.8 + React 19 + Tailwind CSS v4 + Vitest 5 現代前端骨架（`base: './'` 相容 GitHub Pages 子路徑，`worker.format: 'es'`）。
- [`public/assets/hd25d/`](./public/assets/hd25d/)：遷移保留之 26 張本地預繪 PNG 素材（標題頁兵種徽章與 Phase 5 2.5D 高清圖移植沿用）。
- [`src/contracts/`](./src/contracts/)：**角色 A 鎖定之共用介面契約（角色 B 唯讀）**——[`common.ts`](./src/contracts/common.ts)、[`tactical.ts`](./src/contracts/tactical.ts)、[`campaign.ts`](./src/contracts/campaign.ts)、[`ai.ts`](./src/contracts/ai.ts)、[`index.ts`](./src/contracts/index.ts)。
- [`src/data/`](./src/data/)：靜態規則表與地圖生成器——[`units.ts`](./src/data/units.ts)、[`terrains.ts`](./src/data/terrains.ts)（含 `water` 水域）、[`strongholds.ts`](./src/data/strongholds.ts)、[`battleMaps.ts`](./src/data/battleMaps.ts)、[`scenarios/defaultScenario.ts`](./src/data/scenarios/defaultScenario.ts)（12 據點 19 道路「邊境裂隙」網狀劇本）。
- [`src/core/`](./src/core/)：無頭純邏輯核心引擎（零 DOM）——[`rng.ts`](./src/core/rng.ts)、[`tactical/`](./src/core/tactical/)（`tacticalEngine`）、[`campaign/`](./src/core/campaign/)（`campaignEngine`）。
- [`src/ai/`](./src/ai/)：無頭模組化雙層通用型 AI（零 DOM）——[`index.ts`](./src/ai/index.ts)、[`shared/`](./src/ai/shared/)、[`tactical/`](./src/ai/tactical/)（`warrior`/`general`/`marshal` 三檔）、[`strategic/`](./src/ai/strategic/)（迷霧隔離每日內政／外交／行軍與戰前棄守）。
- [`src/workers/`](./src/workers/)：Vite ES Module Web Worker 非同步 AI 橋接層——[`aiProtocol.ts`](./src/workers/aiProtocol.ts)（思考預算與背景對戰難度夾制）、[`aiSimulation.ts`](./src/workers/aiSimulation.ts)（每日 AI 規劃與背景 AI vs AI 靜默真實快算，上限將軍級）、[`ai.worker.ts`](./src/workers/ai.worker.ts)、[`aiClient.ts`](./src/workers/aiClient.ts)（含冷啟動重試與滿 3 秒思考計時 Hook）。
- [`src/render/board2d.ts`](./src/render/board2d.ts)：Canvas 2D 戰術棋盤渲染與鏡頭控制（`10×10`～`20×20` 動態矩形、右鍵拖曳平移、滾輪游標中心縮放、水域波紋與嚴格迷霧遮罩）。
- [`src/ui/`](./src/ui/)：完整雙層戰役與沙盒 React 介面——[`App.tsx`](./src/ui/App.tsx)、[`TitleScreen.tsx`](./src/ui/TitleScreen.tsx)（獨立標題啟動畫面）、[`OverworldMap.tsx`](./src/ui/OverworldMap.tsx)（可縮放平移網狀 SVG 大地圖＋嚴格迷霧）、[`CampaignView.tsx`](./src/ui/CampaignView.tsx)（內政／外交／金援日報／行軍選路／戰前簡報／自動存檔）、[`TacticalBattleView.tsx`](./src/ui/TacticalBattleView.tsx)（共用 2D 戰術實戰元件）、[`TacticalSandbox.tsx`](./src/ui/TacticalSandbox.tsx)（單局沙盒含三檔 AI 與熱座）、[`campaignStorage.ts`](./src/ui/campaignStorage.ts)（`localStorage` 每日存檔與 JSON 匯出／匯入）。
- [`tests/`](./tests/)：16 個離線真實 Vitest 測試檔（共 **157 項全過**：契約資料 5、戰術核心 71、2D 鏡頭 6、大戰略核心 42、雙層 AI 與強度階梯 29、Worker 背景模擬 4）。
- [`tools/ai-arena.ts`](./tools/ai-arena.ts)：無頭離線成對對戰與迷霧竄改審計 CLI。
- [`scripts/codex-setup.sh`](./scripts/codex-setup.sh) / [`.github/workflows/pages.yml`](./.github/workflows/pages.yml)：Codex 預裝腳本（`npm ci`）與僅 `main` 觸發之 GitHub Pages 自動部署流程。
- [`AGENTS.md`](./AGENTS.md) / [`HANDOFF.md`](./HANDOFF.md) / [`PLAN_REFACTOR.md`](./PLAN_REFACTOR.md) / [`docs/BENCHMARKS.md`](./docs/BENCHMARKS.md)：雙 Agent 協作規範、任務交接單、臨時重構藍圖與舊版基準歸檔。

---

## 2. 已完成功能

- **Phase 3＋4 前端大整合（角色 A，2026-12-10）**：
  - **標題啟動頁與存檔系統**：實作獨立標題啟動畫面（繼續戰役、開始新戰役含自訂種子、匯入 `.json` 存檔、單局戰術沙盒），並支援瀏覽器 `localStorage` 每日自動存檔與手動匯出／匯入。
  - **網狀 SVG 大地圖與完整戰役循環**：實作可縮放平移網狀 SVG 大地圖（嚴格遵守 `getVisibleNodeIds` 迷霧遮蔽未探明據點之駐軍與設施）、立即據點升級／設施改建（醫療站／徵兵所／瞭望哨）／徵兵招募、多日行軍自動選路與改道取消、透明金援拆解日報、外交宣戰隔日開攻、敵我戰前棄守撤退與無縫進出 2D 戰術實戰。
  - **Web Worker 非同步雙層 AI 串接**：建立 `src/workers/` ES Module Worker；背景 AI vs AI 戰鬥完全靜默自動以真實戰術快算結算且難度強制上限為**將軍級（不使用元帥）**；戰役內僅顯示敵方勢力人才分佈、隱藏本場實際抽中難度徽章；戰術 HUD 提供快速／標準／深思三檔思考預算切換（標準 `30/90/240ms`，深思上限 `500ms`）且滿 3 秒自動顯示即時思考秒數；單局戰術沙盒同步升級支援三檔通用戰術 AI 對戰與雙人熱座。
  - **驗證結果**：`npm run typecheck`、`npm test`（16 檔 **157/157 通過**）、`npm run build`（含 `ai.worker` ES 打包）全過，並以內建瀏覽器完成端對端視覺與互動實測。
- **Phase 4（雙層通用 AI 核心，2026-12-10）**：完成 `TacticalAiEngine` 與 `StrategicAiEngine`（29 項測試；10×10 元帥 vs 戰士 28–0–4）。
- **Phase 3（大戰略核心，2026-12-10）**：完成 `CampaignEngineApi`（42 項測試）。
- **Phase 2（戰術核心＋2D 試玩，2026-12-10）**：完成 `TacticalEngineApi`（71 項測試）與 Canvas 2D 渲染器。
- **Phase 1（現代前端骨架與契約鎖定，2026-12-10）**：完成 Vite 8 + TS + React + Tailwind + Vitest、26 張 PNG 遷移、`src/contracts/` 與 `src/data/`。

---

## 3. 進行中與待辦事項（Next Steps）

- [ ] **Phase 5（角色 A）**：移植支援動態 `10×10`～`20×20` 矩形與水域地形的 2.5D 高清微縮沙盤（沿用 `public/assets/hd25d/` PNG），恢復 2D 戰術圖 ↔ 2.5D 高清圖即時切換，完成跨桌機與手機視窗端對端視覺驗收，並依規範刪除 [`PLAN_REFACTOR.md`](./PLAN_REFACTOR.md)。

---

## 4. 活躍文件導航

- **`HANDOFF.md` 狀態**：`IDLE`（[`HANDOFF.md`](./HANDOFF.md) — 所有核心引擎與雙層 AI 均已合併至 `main`，Phase 5 2.5D 移植與最終打磨由角色 A 執行）。
- **執行中臨時規劃檔**：[`PLAN_REFACTOR.md`](./PLAN_REFACTOR.md)（《迷霧陣線》雙層大戰略佔地重構總藍圖，Phase 5 完工後刪除）。
- **歷史參考歸檔**：[`docs/BENCHMARKS.md`](./docs/BENCHMARKS.md)（舊版 v1 實證基準數據與 AI 評測方法論參考）。
