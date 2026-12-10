# PROGRESS.md — 迷霧陣線專案動態進度與跨對話交接檔

本檔案由角色 A 維護，作為跨對話共用記憶體。開發與雙 Agent 協作規範詳見 [`AGENTS.md`](./AGENTS.md)。

---

## 1. 目前檔案架構

- [`index.html`](./index.html) / [`vite.config.ts`](./vite.config.ts) / [`tsconfig.json`](./tsconfig.json) / [`package.json`](./package.json)：Vite 8 + TypeScript 5.8 + React 19 + Tailwind CSS v4 + Vitest 5 現代前端骨架（`base: './'` 相容 GitHub Pages 子路徑）。
- [`public/assets/hd25d/`](./public/assets/hd25d/)：遷移保留之 26 張本地預繪 PNG 棋子、地表與植被素材（供 Phase 5 2.5D 高清圖移植沿用）。
- [`src/contracts/`](./src/contracts/)：**角色 A 鎖定之共用介面契約（角色 B 唯讀）**——[`common.ts`](./src/contracts/common.ts)、[`tactical.ts`](./src/contracts/tactical.ts)、[`campaign.ts`](./src/contracts/campaign.ts)、[`ai.ts`](./src/contracts/ai.ts)、[`index.ts`](./src/contracts/index.ts)。
- [`src/data/`](./src/data/)：資料驅動靜態規則表與地圖生成器——[`units.ts`](./src/data/units.ts)（五兵種與招募成本）、[`terrains.ts`](./src/data/terrains.ts)（含半渡而擊 `water` 水域）、[`strongholds.ts`](./src/data/strongholds.ts)（農莊／礦區／城鎮／關隘、設施與動態金援參數）、[`battleMaps.ts`](./src/data/battleMaps.ts)（`10×10`～`20×20` 非對稱地圖生成器）、[`scenarios/defaultScenario.ts`](./src/data/scenarios/defaultScenario.ts)（12 據點 19 道路「邊境裂隙」網狀劇本）。
- [`src/ui/App.tsx`](./src/ui/App.tsx) / [`src/main.tsx`](./src/main.tsx) / [`src/index.css`](./src/index.css)：Phase 1 現代前端啟動殼，提供「邊境裂隙」網狀 SVG 預覽、據點／水域／兵種資料與本地 PNG 載入驗證。
- [`tests/contracts-and-data.test.ts`](./tests/contracts-and-data.test.ts)：契約常數、水域地形、據點計算、非對稱地圖生成與網狀劇本結構一致性之離線 Vitest 測試。
- [`scripts/codex-setup.sh`](./scripts/codex-setup.sh) / [`.github/workflows/pages.yml`](./.github/workflows/pages.yml)：Codex 斷網沙盒預裝腳本（`npm ci`）與僅 `main` 觸發之 `typecheck → test → build → deploy` GitHub Pages 流程。
- [`AGENTS.md`](./AGENTS.md) / [`HANDOFF.md`](./HANDOFF.md) / [`PLAN_REFACTOR.md`](./PLAN_REFACTOR.md) / [`docs/BENCHMARKS.md`](./docs/BENCHMARKS.md)：雙 Agent 協作憲法、跨 Agent 交接單、臨時重構總藍圖與舊版 v1 實證基準歸檔。

---

## 2. 已完成功能

- **Phase 1 — 現代前端骨架、CI/Setup 與介面契約鎖定（2026-12-10）**：
  - 清理舊版 v1 純靜態程式碼、遷移 26 張本地 PNG 至 `public/assets/hd25d/`，完成 `Vite + TypeScript + React + Tailwind + Vitest` 初始化與 `package-lock.json` 鎖定。
  - 建立 `scripts/codex-setup.sh`，更新 [`.github/workflows/pages.yml`](./.github/workflows/pages.yml) 與 [`AGENTS.md`](./AGENTS.md) 第 7 節正式指令。
  - 完整定義並鎖定 `src/contracts/` 四大契約與 `src/data/` 靜態資料層（含水域、四類據點、改建設施、金援規則、參數化矩形戰場生成器與 12 據點網狀劇本「邊境裂隙」）。
  - 完成 Phase 1 實機驗證：`npm run typecheck`、`npm test`（5/5 通過）與 `npm run build`（產出 `dist/` 含 `hd25d` PNG）全數通過，並已開立 Phase 2 [`HANDOFF.md`](./HANDOFF.md)（`TODO`）。

---

## 3. 進行中與待辦事項（Next Steps）

- [ ] **Phase 2（進行中 — 已派單角色 B）**：由角色 B 輸入 `後端開工` 依 [`HANDOFF.md`](./HANDOFF.md) 實作 `src/core/tactical/`（動態矩形地圖、水域、DDA 迷霧防火牆、布陣、多旗不疊加與部署區撤退、滿回合決勝）與 `tests/tactical/` 真實測試；合併後角色 A 建立支援右鍵拖曳與滾輪縮放的 Canvas 2D 戰術圖試玩版。
- [ ] **Phase 3（待派單）**：`src/core/campaign/` 網狀大地圖每日核心與 `tests/campaign/` → 角色 A 銜接網狀 SVG 大地圖互動面板與 `localStorage` 自動存檔。
- [ ] **Phase 4（待派單）**：`src/ai/` 多檔通用戰術 AI（戰士～元帥＋勢力人才權重）與戰略 AI 及零作弊評測 → 角色 A 以 Vite ES Module Worker 串接。
- [ ] **Phase 5（角色 A）**：移植支援動態矩形與水域的 2.5D 高清微縮沙盤（沿用 `public/assets/hd25d/` PNG），驗收收尾並刪除 [`PLAN_REFACTOR.md`](./PLAN_REFACTOR.md)。

---

## 4. 活躍文件導航

- **`HANDOFF.md` 狀態**：`TODO`（[`HANDOFF.md`](./HANDOFF.md) — Phase 2 戰術層無頭核心引擎，已就緒，可切至角色 B 輸入 `後端開工`）。
- **執行中臨時規劃檔**：[`PLAN_REFACTOR.md`](./PLAN_REFACTOR.md)（《迷霧陣線》雙層大戰略佔地重構總藍圖，Phase 1～5 完工後刪除）。
- **歷史參考歸檔**：[`docs/BENCHMARKS.md`](./docs/BENCHMARKS.md)（舊版 v1 實證基準數據與未來 AI 評測方法論參考）。
