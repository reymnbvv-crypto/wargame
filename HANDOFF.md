# HANDOFF — 跨 Agent 任務交接單

- **任務名稱**：Phase 4 — 雙層多檔通用型 AI（`src/ai/`）與離線零作弊／強度階梯評測
- **狀態**：`TODO` <!-- 可選值：IDLE | TODO | READY_FOR_REVIEW | CHANGES_REQUESTED | BLOCKED -->
- **建議分支**：`backend/universal-ai`（或使用工具預設工作分支，嚴禁操作 `main`）
- **允許修改範圍**：`src/ai/**`、`tests/ai/**`、`tools/**`、`HANDOFF.md`（嚴禁修改 `src/contracts/**`、`src/data/**`、`src/core/**`、`src/ui/**`、`src/render/**`、`.github/**`、`package.json` 與部署設定）
- **必讀既有檔案（Context Files）**：
  - `src/contracts/common.ts`（共用型別、`AiDifficulty`、`TalentProfile`、`TACTICAL_BOARD_LIMITS`）
  - `src/contracts/tactical.ts`（`FogObservation` 零作弊邊界、`TacticalAction`、`TacticalBattleSetup`、`SideDeploymentPlan`）
  - `src/contracts/campaign.ts`（`CampaignState`、`CampaignAction`、`PendingBattle`、`CampaignEngineApi`）
  - `src/contracts/ai.ts`（鎖定 AI 介面契約 `TacticalAiEngine`、`StrategicAiEngine`）
  - `src/data/units.ts`、`src/data/terrains.ts`、`src/data/strongholds.ts`、`src/data/battleMaps.ts`、`src/data/scenarios/defaultScenario.ts`（靜態規則與預設網狀劇本）
  - `src/core/rng.ts`、`src/core/tactical/index.ts`、`src/core/campaign/index.ts`（無頭核心引擎）
  - `docs/BENCHMARKS.md`（舊版評測方法論參考：成對種子互換先後手、零作弊審計與強度階梯驗證）
  - `PLAN_REFACTOR.md`（Phase 4 規格與背景）

## 1. 需求背景與核心邏輯規則

請實作《迷霧陣線》v2 的**無頭模組化雙層通用型 AI**（零 DOM、零瀏覽器全域物件依賴，確保可於 Node.js 離線測試與 Vite ES Module Web Worker 執行），採標準模組化架構透過 `src/ai/shared/` 共用工具與評估器，並維持 `src/core/` 不反向依賴 `src/ai/`。

### A. 戰術層多檔通用 AI（`src/ai/tactical/index.ts`）
須匯出 `tacticalAiEngine: TacticalAiEngine` 及各具名函式（`sampleDifficulty`、`chooseDeployment`、`chooseAction`）：

1. **嚴格零作弊與全尺度通用性**：
   - `chooseAction(request)` 僅接收 `request.observation: FogObservation`，**嚴禁**偷讀權威盤面或繞過迷霧防火牆。
   - 支援任意 `10×10`～`20×20` 矩形非對稱地圖（含平地／高地／樹林／水域）、任意合法兵力編制（含殘血、1～2 名免費旗手）、以及 `pendingPostMove !== null`（踩入隱藏重盾 ZoC 後僅限該單位 `stand_attack` 或 `skip`）等所有合法狀態。
   - 任何情況下回傳的 `action` 皆須 100% 通過 `tacticalEngine.validateAction`，並回傳 `meta: { difficulty, elapsedMs, nodesEvaluated, retreatIntent }`。
2. **勢力人才難度抽樣（`sampleDifficulty`）**：
   - 使用 `createSeededRng(seed)` 依 `TalentProfile` 權重確定性抽樣 `'warrior' | 'general' | 'marshal'`；權重為 0 的檔位絕不會被抽中；若總權重 `<= 0` 安全回退至 `'warrior'`。
3. **動態地形與寬度排兵布陣（`chooseDeployment`）**：
   - 依戰場寬度上限（`min(setup.combatWidth, pool.length)`）從己方名冊挑選主力陣容（有替補時優先帶較健康與編制均衡的兵種），並配齊所有免費旗手落點。
   - 依部署區與地形佈陣：有 2 名免費旗手時傾向 1 名留守後排部署區開啟撤退通道、1 名靠前提供激勵光環；近戰盾／矛前置、弓手居高或後排、輕騎置側翼；避免無故把單位放進水中受防禦 `-1` 懲罰。
   - 輸出必須 100% 通過 `tacticalEngine.validateDeployment`。
4. **三檔通用戰術難度（`warrior` → `general` → `marshal`）**：
   - **`warrior`（戰士級）**：快速單層戰術評分＋局部風險（利用 `previewCombat` 算交換盈虧、高地優勢、避開水中暴露減防與禁衝鋒、優先打擊水中「半渡」敵軍、基本推進與探索迷霧）。
   - **`general`（將軍級）**：加入動態 `width × height` 距離場與地形威脅圖、通用迷霧未探明區域警戒、前段候選動作 2-Ply 反擊／夾擊／破盾前瞻評估，以及局勢明顯劣勢時的撤退意識。
   - **`marshal`（元帥級）**：深化多步 Alpha-Beta / Beam 搜尋（於 `request.timeBudgetMs` 內自適應動態控制搜尋寬度與深度，確保 `10×10` 夠深且 `20×20` 絕不超時卡死）、納入迷霧隱藏威脅風險評估（林內伏擊／輕騎破盾／免費旗手保護防聲望扣分）、協同夾擊、殘局回合上限 HP／高地收官，以及**惜命戰術撤退**（明顯必敗時優先掩護旗手駐守部署區，引導殘血／主力單位退入部署區執行 `retreat`，於 `meta.retreatIntent` 標示 `true`）。

### B. 大地圖戰略層 AI（`src/ai/strategic/index.ts`）
須匯出 `strategicAiEngine: StrategicAiEngine` 及各具名函式（`planDailyActions`、`decidePreBattleRetreat`）：

1. **每日規劃（`planDailyActions`）**：
   - 僅針對存續且非中立（`!faction.eliminated && !faction.isNeutral`）勢力主動規劃完整戰略行動（中立勢力 `isNeutral` 採被動守土回傳空陣列或僅守城內政，不主動對外宣戰擴張）。
   - 須遵守大地圖偵察邊界：透過 `campaignEngine.getVisibleNodeIds(state, factionId)` 檢視視野內敵情，不作弊偷看迷霧外敵方精確駐軍。
   - 完整涵蓋五大戰略行為：
     1. **傷兵後送**：將位於無醫療站據點之重傷單位（在維持基本防線下）調往鄰近己方醫療站據點休養；
     2. **內政升級與改建**：依金庫合理分配建造缺口設施（徵兵所／醫療站／前線瞭望哨）、升級高產礦區／城鎮／農莊經濟、於有徵兵所據點招募均衡兵種；
     3. **宣戰判斷**：當己方兵力準備就緒且與目標相鄰時，主動發起 `declare_war`（配合隔日開攻規則，次日進軍）；
     4. **兵力集結與進攻／防守調度**：將後方新兵／健康駐軍往前線集結，並對已 `'at_war'` 且勝算足夠或空虛之鄰近敵據點派遣 `dispatch_march`。
   - **嚴格連續合法性**：回傳的 `CampaignAction[]` 必須能依序逐筆套用至 `campaignEngine.applyCampaignAction` 並 **100% 全部回傳 `{ ok: true }`**（內部可逐步模擬推進草稿狀態驗證，杜絕透支金錢、重複派遣同單位或對未交戰目標發兵）。
2. **戰前棄守撤退評估（`decidePreBattleRetreat`）**：
   - 非守方、`!battle.canDefenderPreRetreat` 或無合法退路時必回 `null`。
   - 綜合考量攻守兵力對比、傷勢、戰場寬度（窄寬度關隘如 `width <= 6` 具以少守多優勢，不易輕易棄守）；若明顯懸殊必敗，則優先挑選有醫療站或接近己方首都的合法相鄰友方據點 ID 回傳以保全戰力。

### C. 無頭離線評測工具（`tools/ai-arena.ts`）
- 新增可透過 `npx tsx tools/ai-arena.ts` 執行的零外部新增依賴 CLI 工具（參考 `docs/BENCHMARKS.md` 方法論），支援指定兩檔難度、戰場模板與尺寸（如 `10×10`、`10×16`、`16×14`）、成對種子互換攻守進行無頭對戰，並輸出勝率、回合數、終局型態、平均步耗時與合法性／零作弊檢核摘要。

## 2. 鎖定介面契約（API / Module Contract，角色 B 唯讀不可私改）

- 全部型別與介面已鎖定於 `src/contracts/ai.ts`（角色 B 嚴禁修改）：
  - `src/ai/tactical/index.ts` → 匯出 `tacticalAiEngine: TacticalAiEngine` 與 `sampleDifficulty`、`chooseDeployment`、`chooseAction`。
  - `src/ai/strategic/index.ts` → 匯出 `strategicAiEngine: StrategicAiEngine` 與 `planDailyActions`、`decidePreBattleRetreat`。
  - `src/ai/index.ts` → 統一匯出上述雙層 AI 引擎供前端／Worker 導入。

## 3. 驗收標準與必測項目（禁止跳過或對核心機制假 Mock）

請於 `tests/ai/` 撰寫完整真實 Vitest 測試並確保 `npm run typecheck && npm test && npm run build` 全數通過：
- [ ] **跨尺寸與非對稱地形全合規驗證**：在 `10×10`、`10×16`（關隘含水域）、`16×14`（農莊）與 `20×20`（大城）四種真實生成戰場上，三檔難度（`warrior` / `general` / `marshal`）的 `chooseDeployment` 皆通過 `validateDeployment`，且對局每步 `chooseAction` 皆 100% 通過 `validateAction` 並完整跑至終局不卡死、不逾越合理時間預算。
- [ ] **雙向迷霧零作弊審計（真實竄改測試）**：對攻守雙方與三檔難度，於迷霧外竄改隱藏敵軍座標／血量／兵種建立兩組隱藏世界，驗證 `chooseAction` 面對相同 `FogObservation` 與相同 `seed` 輸出完全一致的動作（零偷讀權威狀態）。
- [ ] **核心戰術行為與水域／伏擊／撤退驗證**：
  - `pendingPostMove` 狀態下三檔 AI 僅回傳該受阻單位的合法 `stand_attack` 或 `skip`；
  - 面對水中低防敵軍與平地敵軍的對稱選擇，AI 正確優先把握水域「半渡而擊」或高地優勢，且避免輕騎白走入水域失去衝鋒；
  - 驗證 `marshal`（或 `general`）在己方僅剩殘血孤軍、旗手立於部署區且面對絕對壓倒性敵軍的必敗殘局中，確實能觸發 `retreat` 動作（且 `meta?.retreatIntent === true`）保存兵力；
  - 驗證 `sampleDifficulty` 對零權重檔位絕不抽中且同種子確定性重現。
- [ ] **難度強度階梯實證測試**：使用成對種子互換攻守（避免單場隨機噪音）實打真實無頭對局，驗證 `marshal` 整體對 `warrior` 具備顯著勝率優勢（且在真實測試時間內穩定跑完）。
- [ ] **戰略層 AI 真實戰役多日整合驗證**：
  - 於 `DEFAULT_CAMPAIGN_SCENARIO`（「邊境裂隙」）連續模擬多日戰役（由 `strategicAiEngine.planDailyActions` 操控 `crimson` 及任意非中立 AI 勢力，驗證所有回傳指令 100% 通過 `campaignEngine.applyCampaignAction`）；
  - 驗證 AI 會真實執行內政（升級／改建／徵兵）、宣戰並於隔日發動進攻、將重傷單位調往醫療站、且對 `isNeutral` 勢力不主動宣戰；
  - 驗證 `decidePreBattleRetreat` 在懸殊劣勢且有退路時選擇合法退路（優先安全／有醫療站／近首都據點），但在窄關隘可守或無退路時正確回傳 `null`；
  - 驗證戰略 AI 面對視野外迷霧據點駐軍竄改時，`planDailyActions` 決策維持一致（不偷讀迷霧外駐軍）。
- [ ] **CLI 評測工具實機驗證**：實際執行 `npx tsx tools/ai-arena.ts` 跑一組小型成對對戰並於第 4 節貼上終端機原始摘要。

---
## 4. 實作回報（由角色 B 完工或卡關時填寫）
- **變更檔案清單**：
- **新增環境變數（須同步更新 `.env.example`）**：無
- **測試執行指令與原始結果摘要**：
- **規格偏離／卡關說明／需前端配合事項**：

---
## 5. 審查與返工意見（Review Feedback，由角色 A 退件時追加）
<!-- 範例：### Round 1 — 列出具體檔案、行號與須修正項目 -->
