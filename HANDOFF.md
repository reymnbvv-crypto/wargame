# HANDOFF — 跨 Agent 任務交接單

- **任務名稱**：Phase 3 — 網狀大地圖大戰略無頭核心引擎（`src/core/campaign/`）與真實整合測試
- **狀態**：`READY_FOR_REVIEW` <!-- 可選值：IDLE | TODO | READY_FOR_REVIEW | CHANGES_REQUESTED | BLOCKED -->
- **建議分支**：`backend/campaign-core`（或使用工具預設工作分支，嚴禁操作 `main`）
- **允許修改範圍**：`src/core/campaign/**`、`tests/campaign/**`、`HANDOFF.md`（嚴禁修改 `src/contracts/**`、`src/data/**`、`src/core/tactical/**`、`src/ui/**`、`src/render/**`、`.github/**`、`package.json` 與部署設定）
- **必讀既有檔案（Context Files）**：
  - `src/contracts/common.ts`（共用型別、`TalentProfile`、`AiDifficulty`、`Result`）
  - `src/contracts/tactical.ts`（`TacticalBattleSetup`、`TacticalBattleOutcome`、`RosterUnitSnapshot`）
  - `src/contracts/campaign.ts`（鎖定大戰略引擎介面契約 `CampaignEngineApi`、`CampaignState`、`CampaignAction`、`PendingBattle`、`FundingBreakdown`）
  - `src/data/units.ts`（`UNIT_DEFS` 兵種招募成本與血量上限）
  - `src/data/strongholds.ts`（`STRONGHOLD_DEFS`、`FACILITY_DEFS`、`ECONOMY_RULES`、`getUpgradeEconomyCost`、`getStrongholdDailyIncome`）
  - `src/data/battleMaps.ts`（`generateBattleMap` 確定性戰場生成器）
  - `src/data/scenarios/defaultScenario.ts`（12 據點 19 道路預設網狀劇本 `DEFAULT_CAMPAIGN_SCENARIO`）
  - `src/core/rng.ts`（確定性 Mulberry32 PRNG）
  - `src/core/tactical/index.ts`（共用 `computeFloatingTurnLimit`、`computeFreeFlagCount`）
  - `PLAN_REFACTOR.md`（大戰略玩法規則與 Phase 3 規格）

## 1. 需求背景與核心邏輯規則

請實作《迷霧陣線》v2 的**網狀大地圖大戰略無頭核心引擎**（零 DOM、零瀏覽器 API 依賴，純不可變／確定性狀態流轉），透過 `src/core/campaign/index.ts` 匯出完整實作 `CampaignEngineApi`（同時具名匯出各函式與 `campaignEngine: CampaignEngineApi`）。

### 核心大戰略規則規格（必嚴格遵守）

1. **初始化與外交宣戰（隔日生效）**：
   - `createCampaignState(scenario, seedOverride?)`：`schemaVersion: 2`、`day: 1`、`phase: 'planning'`、`winnerFactionId: null`、`marchOrders: {}`、`pendingBattles: []`、`ledger: []`、`nextIdCounter: 1`，深拷貝靜態劇本不污染原物件。
   - 外交關係配對鍵一律正規化（`factionA < factionB`）；同勢力視同 `'peace'`。
   - `canAttackFactionToday(state, attacker, defender)`：僅於 `attacker !== defender` 且關係為 **`'at_war'`** 時回傳 `true`（`'peace'` 與當日剛宣戰之 `'war_declared'` 皆回傳 `false`）。
   - 於 Day `T` 執行 `declare_war`：須原狀態為 `'peace'`，立即轉為 `'war_declared'`，寫入 `declaredBy`、`declaredOnDay: T`、`warStartsOnDay: T + 1`（Day `T` 當日仍不可派遣部隊進攻該勢力據點！）。
   - 推進進入日終結算（切換至 Day `T + 1`）時，所有滿足 `status === 'war_declared' && warStartsOnDay !== null && nextDay >= warStartsOnDay` 的外交關係自動升級為 `'at_war'`。

2. **內政升級、改建與徵兵（皆立即完成，限 `phase === 'planning'`）**：
   - `upgrade_economy`：須擁有 `nodeId`；`getUpgradeEconomyCost(node.strongholdType, node.economyLevel)` 非 `null`；金錢足夠 → 立即扣款並 `economyLevel + 1`。
   - `build_facility`：須擁有 `nodeId`；`node.facilities.length < node.facilitySlots`；不可重複興建同類設施；金錢足夠（`FACILITY_DEFS[facility].buildCost`）→ 立即扣款並加入設施。
   - `recruit_unit`：須擁有 `nodeId` 且該據點已建有 `'barracks'`（徵兵所）；金錢足夠（`UNIT_DEFS[unitType].recruitCost`）→ 立即扣款，建立滿血新 `CampaignUnit`（遞增 `nextIdCounter` 產出唯一 ID）並加入 `state.units` 與 `node.garrisonUnitIds`。

3. **據點駐軍派遣、多日路徑與半途改道（限 `phase === 'planning'`）**：
   - `dispatch_march`：
     - `fromNodeId` 須由 `factionId` 持有；`routeNodeIds.length >= 1`；`unitIds` 非空且無重複，皆屬於 `factionId`、位於 `fromNodeId` 且 `activeOrderId === null`。
     - 驗證 `fromNodeId → routeNodeIds[0] → ...` 每段皆有對應 `RoadCorridor`。
     - 若 `routeNodeIds[0]` 屬於其他勢力 `targetOwner`，必須通過 `canAttackFactionToday(state, factionId, targetOwner)`，否則拒絕！
     - 多日路徑之中繼據點（`routeNodeIds[0 .. len - 2]`）必須為己方持有據點（不可跳過未佔領之敵方據點）。
     - 建立 `MarchOrder`（`nextNodeId: routeNodeIds[0]`、`remainingRoute: routeNodeIds.slice(1)`、`roadId`、`issuedOnDay: state.day`），將該批單位之 `activeOrderId` 設為新訂單 ID。
   - `cancel_or_reroute_march`：
     - 訂單須存在且屬 `factionId`；`newRouteNodeIds === null` 時刪除訂單並清除該批單位 `activeOrderId = null`；否則依上述相同相鄰與外交規則驗證自 `order.fromNodeId` 出發之新路徑並更新。

4. **偵察視野（`getVisibleNodeIds`）**：
   - 己方持有據點距離 0 皆可見；每個己方據點依 `state.roads` 做 BFS，預設可見半徑 `1` 跳，若該據點建有 `'watchtower'`（瞭望哨）則半徑擴大為 `1 + FACILITY_DEFS.watchtower.extraScoutHops`（`2` 跳）；回傳排序去重之節點 ID 陣列。

5. **每日同步推進、空城直佔、道路野外遭遇戰與戰前棄守（`advanceDayMarches`）**：
   - 須於 `phase === 'planning'` 呼叫；紀錄當日有行軍或參戰的單位 ID（日終醫療站僅治療未行軍且未參戰之靜駐傷兵）。
   - **步驟 A — 道路迎頭遭遇戰（`road_encounter`）**：若同一條 `roadId` 上，有分屬兩個 `canAttackFactionToday` 為 `true` 勢力的訂單朝相反方向移動（`A: X→Y` 與 `B: Y→X`），將雙方走此道路的訂單合併為一場 `PendingBattle`（`kind: 'road_encounter'`、`locationNodeId: null`、`roadId`、`canDefenderPreRetreat: false`、`defenderRetreatOptions: []`），以 `road.encounterBattleConfig` 呼叫 `generateBattleMap` 建立 `TacticalBattleSetup`（浮動回合上限與免費旗手數分別呼叫 `computeFloatingTurnLimit` / `computeFreeFlagCount`），並依敵方 `talentProfile` 與確定性種子抽樣 `assignedAiDifficulty`。
   - **步驟 B — 友方增援抵達**：未涉入道路遭遇戰、且 `nextNodeId` 屬於同勢力的訂單，將部隊移入 `nextNodeId` 駐軍；若 `remainingRoute.length > 0` 則保留下日續行訂單（起點改為 `nextNodeId`），否則清除訂單與 `activeOrderId`。
   - **步驟 C — 攻城／奪地接觸（`stronghold_assault`）**：同日同一勢力從多條道路抵達同一敵方據點的訂單自動合流為一支進攻總兵力。
     - 若目標據點**剩餘留守駐軍為 0**（空城）：直接無血佔領！據點易主為攻方並由進攻部隊進駐，無需產生 `PendingBattle`。
     - 若目標據點仍有守軍（≥ 1）：建立 `PendingBattle`（`kind: 'stronghold_assault'`、`locationNodeId: targetNodeId`），計算 `defenderRetreatOptions`（透過 `state.roads` 與目標據點相鄰且目前由守方持有之據點 ID 列表，排序去重），`canDefenderPreRetreat = defenderRetreatOptions.length > 0`；以 `stronghold.battleConfig` 生成 `TacticalBattleSetup` 與抽樣 `assignedAiDifficulty`。
   - 若本輪產生 `pendingBattles.length > 0`，將 `phase` 設為 `'resolving_battles'` 等待逐場結算；若為 0，立即進入下方「步驟 7｜日終結算」。

6. **戰前棄守撤退與戰術結果回寫（`resolvePreBattleRetreat` / `applyBattleOutcome`）**：
   - `resolvePreBattleRetreat(state, battleId, retreatToNodeId)`：限 `resolving_battles`、該戰 `canDefenderPreRetreat === true` 且 `retreatToNodeId` 位於 `defenderRetreatOptions`；將守方部隊全部移至 `retreatToNodeId`（保留現有 HP），據點立即歸攻方所有並由攻方部隊進駐；移除該待決戰鬥，若全部結算完畢則自動執行日終結算。
   - `applyBattleOutcome(state, battleId, outcome, defenderRetreatNodeId?)`：
     - **永久死亡**：從 `state.units` 與據點駐軍徹底刪除 `outcome.fallenRosterUnitIds.attacker` 與 `defender`。
     - **殘血與歷戰次數更新**：依 `survivingRosterUnits`、`retreatedRosterUnits` 更新各單位最新 `hp` 並 `battlesFought += 1`（`reserveRosterUnits` 保留原 `hp`）。
     - **戰利品與聲望／免費旗手折損評價**：
       - 若有勝方：勝方金錢增加 `ECONOMY_RULES.winSpoilsBase + enemyCount * ECONOMY_RULES.winSpoilsPerEnemyUnit`，勝方 `reputationScore += ECONOMY_RULES.winReputationGain`，敗方 `reputationScore -= ECONOMY_RULES.lossReputationPenalty`。
       - 雙方各自依 `outcome.fallenFreeFlags[side] * ECONOMY_RULES.fallenFreeFlagReputationPenalty` 扣減 `reputationScore`，最終皆夾制於 `[0, 100]`。
     - **據點歸屬與部隊安置**：
       - `stronghold_assault`：
         - 攻方勝：據點易主為 `attackerFactionId`，攻方 `surviving + reserve` 進駐該據點成為起始守軍（攻方局中主動 `retreated` 退回 `attackerOriginNodeId`）；守方 `retreated + reserve` 退至合法 `defenderRetreatNodeId`（未指定時取 `defenderRetreatOptions[0]`；若被完全包圍無任何相鄰友方據點則嘗試退回己方仍持有之首都，若無任何己方據點則視同潰散除名）。
         - 守方勝或平手：據點維持 `defenderFactionId`，守方 `surviving + reserve` 留守（局中主動 `retreated` 退至合法相鄰友方據點或無路可退時留原地），攻方所有未陣亡部隊（`surviving + retreated + reserve`）退回 `attackerOriginNodeId`。
       - `road_encounter`：雙方未陣亡部隊均各自退回原出發據點（勝方獲得戰利品與聲望，避免同日連鎖引發無限次遭遇戰）。
     - 移除該筆 `PendingBattle`；若 `pendingBattles` 清空則立即自動執行「日終結算」。

7. **日終結算、醫療回復、透明金援與勝負判定**：
   - **醫療站回復**：針對每個含 `'medical'` 設施之據點，對停駐其中、未滿血且**當日未行軍也未參戰**的己方單位，回復 `FACILITY_DEFS.medical.healPerDay`（不超過 `maxHp`）。
   - **補給線與透明動態金援（`computeFundingPreview`）**：
     - 透過己方持有據點自 `capitalNodeId` 做 BFS（若首都已失守則所有剩餘據點皆視為孤立）；連通據點享 100% `getStrongholdDailyIncome`，孤立據點乘以 `ECONOMY_RULES.isolatedStrongholdIncomeMultiplier`（向下取整）。
     - 依 `ECONOMY_RULES` 計算 `baseCrisisAid = Math.round(Math.max(baseFundingFloor, baseFundingCeiling - industryIncome * industryOffsetRate))`、`performanceModifier = Math.round((reputationScore - neutralReputation) * reputationAidPerPoint)`、`supplyAndDiplomacyModifier = (有任一 at_war 關係 ? atWarDiplomacyAidBonus : 0) + (首都失守 ? -15 : 0)`，`totalAid = Math.max(0, baseCrisisAid + performanceModifier + supplyAndDiplomacyModifier)`，附可讀中文 `notes`。
   - 發放 `industryIncome + funding.totalAid` 至各未滅亡勢力金庫，寫入本日 `DailyLedgerEntry`。
   - 推進宣戰倒數：將 `warStartsOnDay <= state.day + 1` 之 `'war_declared'` 升級為 `'at_war'`。
   - `day += 1`，檢查勢力滅亡（0 據點且 0 存活單位 → `eliminated: true`）與戰役終局（玩家滅亡或所有非中立敵對勢力皆滅亡 → `phase: 'game_over'` 並填入 `winnerFactionId`；否則 `phase: 'planning'`）。

8. **存檔序列化（`serializeCampaign` / `deserializeCampaign`）**：
   - 純 JSON 輸出與嚴格驗證反序列化（非 JSON、缺少必要欄位或 `schemaVersion !== 2` 須回傳 `{ ok: false, error }`，絕不拋出未捕捉例外）。

## 2. 鎖定介面契約（API / Module Contract，角色 B 唯讀不可私改）

- 全部型別與 `CampaignEngineApi` 簽名已鎖定於 `src/contracts/campaign.ts`（角色 B 嚴禁修改）。
- `src/core/campaign/index.ts` 須匯出：
  - `export const campaignEngine: CampaignEngineApi`
  - 以及 `CampaignEngineApi` 內的全部具名函式。

## 3. 驗收標準與必測項目（禁止跳過或對核心機制假 Mock）

請於 `tests/campaign/` 撰寫完整真實 Vitest 測試並確保 `npm run typecheck && npm test` 全數通過：
- [x] **劇本初始化與多勢力相容**：以 `DEFAULT_CAMPAIGN_SCENARIO` 建局並深層凍結檢查不可變性；驗證 12 據點、19 道路與 3 勢力正常運作，且額外測 4 勢力自訂小劇本無寫死雙勢力假設。
- [x] **宣戰隔日開攻嚴格狀態機**：Day 1 和平時派遣進攻敵據點被拒；Day 1 `declare_war` 後轉為 `'war_declared'` 且 **Day 1 當日仍拒絕進攻**；推進至 Day 2 後自動轉為 `'at_war'`，Day 2 方可合法派遣進攻並觸發攻城戰。
- [x] **立即內政（農莊／礦區／城鎮／關隘）**：驗證升級據點強化產金與滿級拒絕、改建醫療站／徵兵所／瞭望哨與超槽位／重複改建拒絕、無徵兵所據點招募被拒、有徵兵所據點立即扣款並加入駐軍、瞭望哨確實使 `getVisibleNodeIds` 擴大至 2 跳。
- [x] **同步行軍、多路合流、空城直佔、改道與道路野外遭遇戰**：
  - 多路友軍同日抵達敵方據點自動合流進同一 `PendingBattle`；
  - 攻打敵方 0 守軍據點直接無血佔領（不進 `resolving_battles`）；
  - 規劃階段 `cancel_or_reroute_march` 可取消歸隊或改道；
  - 敵我同日沿同一條 `RoadCorridor` 相向行軍觸發 `kind: 'road_encounter'`，採用該道路的野外地形模板（例如 `wilderness_river` 含水域）與寬度。
- [x] **戰前棄守撤退與包圍斷後**：有相鄰友方據點時 `canDefenderPreRetreat === true`，呼叫 `resolvePreBattleRetreat` 後守軍安全退至指定據點、攻方接管原據點；當四面無相鄰友方據點時 `canDefenderPreRetreat === false` 且拒絕棄守。
- [x] **戰術終局整合（永久死亡、殘血、滿回合敗方撤離、免費旗手折損扣金援）**：
  - 串接真實 `tacticalEngine`（非假 Mock！）或真實 `TacticalBattleOutcome` 回寫 `applyBattleOutcome`：驗證陣亡棋子永久自名冊消失、殘血單位保留殘血、未上場待命者不損血、滿回合決算後敗方自動撤離且勝方剩餘軍隊成為新守軍、免費旗手陣亡確實拉低 `reputationScore` 並反映在隔日 `computeFundingPreview` 減額。
- [x] **醫療站回復與透明動態金援／孤立補給線**：
  - 傷兵靜駐醫療站日終回復 `3 HP`（不超 `maxHp`），但當日有行軍或參戰的傷兵**不回復**；
  - 驗證自有產業變高時 `baseCrisisAid` 遞減、切斷首都連線時孤立據點產業減半、`at_war` 獲得戰時加給。
- [x] **序列化存檔健壯性**：完整戰役經 `serializeCampaign` → `deserializeCampaign` 100% 還原（含進行中訂單、外交狀態與日報），且壞 JSON 與錯誤 `schemaVersion` 穩定回傳 `{ ok: false }`。

---
## 4. 實作回報（由角色 B 完工或卡關時填寫）

### 變更檔案

- `src/core/campaign/index.ts` 匯出 `campaignEngine` 與契約的 11 個具名方法。`state.ts`、`planning.ts`、`marches.ts`、`battles.ts`、`economy.ts`、`save.ts` 分別處理戰役狀態、規劃、同步行軍、戰術回寫、日終財務與存檔。
- `tests/campaign/fixtures.ts` 建立可重播的小型劇本並呼叫真實戰棋引擎。`planning.test.ts`、`marches.test.ts`、`battles.test.ts`、`economy-save.test.ts` 涵蓋上述八組驗收。
- `HANDOFF.md` 已更新狀態與驗收紀錄。環境沿用既有套件與設定，新增環境變數為零。

### 實際驗證

| 指令 | 終端機結果 |
| --- | --- |
| `npm run typecheck` | `tsc --noEmit`，結束碼 `0` |
| `npm test -- tests/campaign/` | `Test Files 4 passed (4)`，`Tests 42 passed (42)` |
| `npm test` | `Test Files 12 passed (12)`，`Tests 124 passed (124)` |
| `npm run build` | `37 modules transformed`，`built in 176ms`，產出 `dist/index.html` |

實戰回寫測試從戰役生成的棋盤正式布陣，走完移動、攻擊與 120 回合結算，再核對傷兵 HP、永久陣亡、未上場名冊、旗手折損及次日金援。另外以「邊境裂隙」種子 0～11 各驗證 16 個行軍日，共處理 1,383 筆命令、398 場接戰與 1,985 次 JSON 存讀，逐次比對重新序列化的內容均相同。

### 前端銜接與同日判定

- `advanceDayMarches` 進入 `resolving_battles` 時，使用待決戰鬥的 `battleSetup` 開戰，將真實結算連同該戰 `id` 交給 `applyBattleOutcome`。每次結算後讀取新狀態的戰鬥清單與可撤退據點。
- 自動存檔與匯入分別使用 `serializeCampaign`、`deserializeCampaign`。當日活動會隨存檔保留，讓讀檔後的醫療、收支與同日接戰順序一致。
- 同方多路合流以 ID 排序最前的出發據點作為契約中的共同退路。不同勢力同日攻同一城時依勢力 ID 逐場結算，後到者依新的城主與外交狀態決定是否接戰。
- 首選退路失守後，優先返回己方首都，其次選仍持有且 ID 排序最前的據點。戰利品依敵方實際上場的名冊數計算。玩家滅亡且多個主要對手仍存時，優先判給持有玩家首都的主要對手。

---
## 5. 審查與返工意見（Review Feedback，由角色 A 退件時追加）
<!-- 範例：### Round 1 — 列出具體檔案、行號與須修正項目 -->
