# PROGRESS.md — 迷霧陣線專案動態進度與跨對話交接檔

本檔案由角色 A 維護，作為跨對話共用記憶體。開發與雙 Agent 協作規範詳見 [`AGENTS.md`](./AGENTS.md)。

---

## 1. 目前檔案架構

- [`index.html`](./index.html) / [`vite.config.ts`](./vite.config.ts) / [`tsconfig.json`](./tsconfig.json) / [`package.json`](./package.json)：Vite 8 + TypeScript 5.8 + React 19 + Tailwind CSS v4 + Vitest 5 現代前端骨架（`base: './'` 相容 GitHub Pages 子路徑，`worker.format: 'es'`）。
- [`public/assets/hd25d/`](./public/assets/hd25d/)：26 張本地預繪高清 PNG 素材（兵種 10、地表 5、植被岩石 11），供標題頁兵種圖鑑與 2.5D 高清微縮沙盤共用。
- [`src/contracts/`](./src/contracts/)：**角色 A 鎖定之共用介面契約（角色 B 唯讀）**——[`common.ts`](./src/contracts/common.ts)、[`tactical.ts`](./src/contracts/tactical.ts)、[`campaign.ts`](./src/contracts/campaign.ts)、[`ai.ts`](./src/contracts/ai.ts)、[`index.ts`](./src/contracts/index.ts)。
- [`src/data/`](./src/data/)：靜態規則表與地圖生成器——[`units.ts`](./src/data/units.ts)、[`terrains.ts`](./src/data/terrains.ts)（含 `water` 水域）、[`strongholds.ts`](./src/data/strongholds.ts)、[`battleMaps.ts`](./src/data/battleMaps.ts)、[`scenarios/defaultScenario.ts`](./src/data/scenarios/defaultScenario.ts)（12 據點 19 道路「邊境裂隙」網狀劇本）。
- [`src/core/`](./src/core/)：無頭純邏輯核心引擎（零 DOM）——[`rng.ts`](./src/core/rng.ts)、[`tactical/`](./src/core/tactical/)（`tacticalEngine`）、[`campaign/`](./src/core/campaign/)（`campaignEngine`）。
- [`src/ai/`](./src/ai/)：無頭模組化雙層通用型 AI（零 DOM）——[`index.ts`](./src/ai/index.ts)、[`shared/`](./src/ai/shared/)、[`tactical/`](./src/ai/tactical/)（`warrior`/`general`/`marshal` 三檔）、[`strategic/`](./src/ai/strategic/)（迷霧隔離每日內政／外交／行軍與戰前棄守）。
- [`src/workers/`](./src/workers/)：Vite ES Module Web Worker 非同步 AI 橋接層——[`aiProtocol.ts`](./src/workers/aiProtocol.ts)（思考預算與背景對戰難度上限將軍級）、[`aiSimulation.ts`](./src/workers/aiSimulation.ts)、[`ai.worker.ts`](./src/workers/ai.worker.ts)、[`aiClient.ts`](./src/workers/aiClient.ts)（含受限環境非同步降級與滿 3 秒思考計時 Hook）。
- [`src/render/`](./src/render/)：雙視圖戰術棋盤渲染引擎——[`board2d.ts`](./src/render/board2d.ts)（2D 戰術圖）、[`board25d.ts`](./src/render/board25d.ts)（動態 `10×10`～`20×20` 矩形＋水域＋360° 旋轉＋高程精確拾取 2.5D 高清微縮沙盤）、[`board25dAssets.ts`](./src/render/board25dAssets.ts)（26 張 PNG 分批排隊預載與重試）。
- [`src/ui/`](./src/ui/)：完整雙層戰役與沙盒 React 介面——[`App.tsx`](./src/ui/App.tsx)、[`TitleScreen.tsx`](./src/ui/TitleScreen.tsx)、[`OverworldMap.tsx`](./src/ui/OverworldMap.tsx)（可縮放平移網狀 SVG 大地圖＋嚴格迷霧）、[`CampaignView.tsx`](./src/ui/CampaignView.tsx)、[`TacticalBattleView.tsx`](./src/ui/TacticalBattleView.tsx)（2.5D 高清 ↔ 2D 戰術即時切換）、[`TacticalSandbox.tsx`](./src/ui/TacticalSandbox.tsx)、[`campaignStorage.ts`](./src/ui/campaignStorage.ts)。
- [`tests/`](./tests/)：17 個離線真實 Vitest 測試檔（共 **161 項全過**：契約資料 5、戰術核心 71、2D 鏡頭 6、2.5D 鏡頭與高程拾取 4、大戰略核心 42、雙層 AI 與強度階梯 29、Worker 背景模擬 4）。
- [`tools/ai-arena.ts`](./tools/ai-arena.ts)：無頭離線成對對戰與迷霧竄改審計 CLI。
- [`scripts/codex-setup.sh`](./scripts/codex-setup.sh) / [`.github/workflows/pages.yml`](./.github/workflows/pages.yml)：Codex 預裝腳本（`npm ci`）與僅 `main` 觸發之 GitHub Pages 自動部署流程。
- [`AGENTS.md`](./AGENTS.md) / [`HANDOFF.md`](./HANDOFF.md) / [`docs/BENCHMARKS.md`](./docs/BENCHMARKS.md)：雙 Agent 協作規範、任務交接單與舊版基準歸檔。

---

## 2. 已完成功能（v2 雙層大戰略重構 Phase 1～5 全數完工）

- **Phase 5｜2.5D 高清微縮沙盤移植與最終打磨（角色 A，2026-12-10）**：
  - 建立 [`board25dAssets.ts`](./src/render/board25dAssets.ts)（26 張本地 PNG 分批排隊預載與重試，於應用啟動時背景預載）與 [`board25d.ts`](./src/render/board25d.ts)（支援 `10×10`～`20×20` 任意非對稱矩形、木石台座、高地岩壁、松林遮擋深度排序、凹陷動態波紋水域、迷霧雲層、360° 旋轉、游標中心縮放、逆畫家序高程精確拾取與聚焦型頭頂血量膠囊）。
  - 於 [`TacticalBattleView.tsx`](./src/ui/TacticalBattleView.tsx) 恢復「**2.5D 高清 ↔ 2D 戰術**」無縫即時切換（預設 2.5D 並記憶偏好，共用同一份迷霧安全狀態，支援 `Q/E` 與 `Shift+右鍵` 旋轉），並調整 2D 最小縮放與手機窄屏適配。
  - 完成跨桌機（`1280×720`）與手機（`390×844`）端對端視覺實測（零 Console 錯誤、26 張 PNG 全數載入、雙圖置中無裁切）；`npm run typecheck`、`npm test`（17 檔 **161/161 通過**）與 `npm run build` 全過；依規範刪除臨時藍圖 `PLAN_REFACTOR.md`。
- **Phase 3＋4｜網狀大地圖與雙層 AI 前端大整合（角色 A，2026-12-10）**：獨立標題啟動頁、可縮放平移網狀 SVG 迷霧大地圖、立即升級改建徵兵、多日選路、透明金援日報、宣戰隔日、背景 AI 互打靜默真實快算（上限將軍級）、戰役隱藏實戰難度徽章、戰術三檔思考預算與滿 3 秒計時、自動存檔與單局三檔 AI 沙盒。
- **Phase 4｜雙層通用 AI 核心（2026-12-10）**：`TacticalAiEngine`（戰士／將軍／元帥，10×10 元帥 vs 戰士 28–0–4）與 `StrategicAiEngine`（29 項測試）。
- **Phase 3｜大戰略核心引擎（2026-12-10）**：`CampaignEngineApi`（42 項測試）。
- **Phase 2｜戰術無頭引擎＋2D 渲染器（2026-12-10）**：`TacticalEngineApi`（71 項測試）與 Canvas 2D 可拖曳縮放渲染器。
- **Phase 1｜現代前端骨架與鎖定契約（2026-12-10）**：Vite 8 + TS 5.8 + React 19 + Tailwind v4 + Vitest 5、26 張 PNG 遷移、`src/contracts/` 與 `src/data/`。

---

## 3. 進行中與待辦事項（Next Steps）

- v2 雙層大戰略佔地重構（Phase 1～5）已全部交付並部署就緒；後續可依需求擴充多勢力劇本、新大地圖、戰報回放或音效系統。

---

## 4. 活躍文件導航

- **`HANDOFF.md` 狀態**：`IDLE`（[`HANDOFF.md`](./HANDOFF.md) — 目前無進行中之角色 B 任務）。
- **歷史參考歸檔**：[`docs/BENCHMARKS.md`](./docs/BENCHMARKS.md)（舊版 v1 實證基準數據與 AI 評測方法論參考）。
