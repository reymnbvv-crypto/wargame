# HANDOFF — 跨 Agent 任務交接單

- **任務名稱**：Phase 2 — 戰術層無頭核心引擎（`src/core/tactical/`）與真實離線測試
- **狀態**：`READY_FOR_REVIEW` <!-- 可選值：IDLE | TODO | READY_FOR_REVIEW | CHANGES_REQUESTED | BLOCKED -->
- **建議分支**：`backend/tactical-core`（或使用工具預設工作分支，嚴禁操作 `main`）
- **允許修改範圍**：`src/core/tactical/**`、`src/core/rng.ts`、`tests/tactical/**`、`HANDOFF.md`（嚴禁修改 `src/contracts/**`、`src/data/**`、`src/ui/**`、`src/render/**`、`.github/**`、`package.json` 與部署設定）
- **必讀既有檔案（Context Files）**：
  - `src/contracts/common.ts`（鎖定共用常數與型別：`TACTICAL_BOARD_LIMITS`、`BASE_TURN_LIMIT`、`FREE_FLAG_WIDTH_THRESHOLD`、`Result`）
  - `src/contracts/tactical.ts`（鎖定戰術引擎介面契約 `TacticalEngineApi`、`FogObservation`、`TacticalAction`、`TacticalBattleOutcome`）
  - `src/data/units.ts`（純規則兵種數值表 `UNIT_DEFS`）
  - `src/data/terrains.ts`（純規則地形規則表 `TERRAIN_DEFS`，含新版 `water` 水域規則）
  - `src/data/battleMaps.ts`（參數化矩形地圖與部署區生成器，供整合測試使用）
  - `PLAN_REFACTOR.md`（完整玩法規則與 Phase 2 里程碑背景）

## 1. 需求背景與核心邏輯規則

請實作《迷霧陣線》v2 的**戰術層無頭核心引擎**（零 DOM、零瀏覽器 API 依賴，純不可變／確定性狀態流轉），透過 `src/core/tactical/index.ts` 匯出完整實作 `TacticalEngineApi`（同時具名匯出各方法與 `tacticalEngine: TacticalEngineApi`），並於 `src/core/rng.ts` 提供確定性 PRNG 工具（供後續模組共用）。

### 核心戰術規則規格（必嚴格遵守）
1. **動態矩形棋盤與常數**：
   - 支援任意矩形尺寸：`width ∈ [10, 20]`、`height ∈ [10, 20]`；不可寫死 `10×10`。
   - `computeFloatingTurnLimit(dimensions)`：自 `BASE_TURN_LIMIT = 120` 起始隨面積平滑浮動上調（例如：`10×10 → 120`，`120 + Math.floor(((width * height - 100) / 300) * 80)` 並向下取偶數使攻守雙方總動數對等，確保 `10×10 = 120`、`20×20 = 200` 且恆為偶數 `>= 120`）。
   - `computeFreeFlagCount(combatWidth)`：依 `FREE_FLAG_WIDTH_THRESHOLD = 8`，`combatWidth <= 8` 回傳 `1`，`combatWidth >= 9` 回傳 `2`。
2. **開局挑兵與限定部署區排兵布陣**：
   - `createBattleState(setup)` 起始位於 `phase: 'deployment'`、`turn: 0`、`activeSide: 'attacker'`。
   - `validateDeployment` / `submitDeployment`：
     - 驗證 `1 <= selectedUnitIds.length <= Math.min(setup.combatWidth, pool.length)`，無重複 ID，且全部存在於該側 pool。
     - `placements` 須與 `selectedUnitIds` 1-to-1 對應，所有座標位於 `setup.deploymentZones[side]` 內。
     - `flagPlacements` 數量須嚴格等於 `setup.freeFlagCount[side]`（`slotIndex` 為 `0..count-1` 不重複），所有座標位於 `setup.deploymentZones[side]` 內。
     - 該側所有 unit 與 freeFlag 落點座標不可互相重疊。
     - 雙方皆完成 `submitDeployment` 後，立即轉入 `phase: 'battle'`、`turn: 1`、`activeSide: 'attacker'`。
     - 免費旗手單位標記 `isFreeFlag: true`、`rosterUnitId: null`、`hp: UNIT_DEFS.flag.maxHp`、`maxHp: UNIT_DEFS.flag.maxHp`；非旗手單位保留 `pool` 內既有的當前 `hp`（允許帶殘血進場！）與 `maxHp`。
3. **視野與迷霧防火牆（嚴格零作弊）**：
   - 每個己方存活未撤離單位提供視野半徑 `radius = UNIT_DEFS[type].vision + (obsElev === 1 ? 1 : 0)`；可見距離條件 `Math.hypot(dx, dy) <= radius + 0.5`。
   - **防斜角穿縫 DDA 射線（`hasLineOfSight`）**：
     - 平地（`elev === 0`，含 `plain` / `forest` / `water`）看不到高地（`elev === 1`），除非曼距 `=== 1` 相鄰仰望；射線中途遇 `elev > 0` 或 `terrain === 'forest'`（即 `TERRAIN_DEFS[t].blocksLowSight`）即阻斷後方。**注意：`water` 水域 `blocksLowSight === false`，絕不阻擋視線！**
     - 高地（`elev === 1`）視線可越過低地樹林與水域，但經過另一座高地會遮蔽其後方低地（`targetElev < obsElev`）。
     - 射線精準經過格角（`|tMaxX - tMaxY| < 1e-9`）時，若兩側相鄰格皆為阻擋物，禁止穿縫透視。
   - **樹林隱蔽**：樹林格內敵軍須同時滿足有射線且 `Math.hypot(dx, dy) <= 2.05`（`forestReveal[y][x] === true`）才現形。**水域無隱蔽**（只要 `tileVisible[y][x] === true` 即現形）。
   - `createFogObservation(state, side)`：**絕不可在 `visibleUnits` 或 `recentEvents` 中洩漏任何未經 `vision.detectedEnemyIds` 偵測之敵軍單位或暗箭攻方座標**。
4. **移動、水域消耗、重盾 ZoC 與迷霧伏擊**：
   - 每步消耗：進入 `forest` 耗 `2 MP`；進入 `water` 耗 `2 MP`；由 `elev 0` 上 `hill` 耗 `2 MP`；其餘（平地／下高地／高地間）耗 `1 MP`（均引用 `TERRAIN_DEFS`）。
   - 可穿行友軍但終點不可與友軍重疊；不可踏入可見敵軍格。
   - **重盾 ZoC（上下左右 4 格）**：回合初已在敵重盾 ZoC 內，離開第一步額外 `+1 MP`；移動途中踏入敵重盾 ZoC 立即停步。
   - **實際步進迷霧伏擊（`applyAction` 以真實盤面逐步結算）**：
     - 步進撞上隱藏敵軍格：停在前一格、揭露敵軍並**強制結束回合（不可攻擊）**，紀錄 `ambushed_by_unit` 事件。
     - 步進踏入隱藏敵方重盾 ZoC：停在該格、揭露該重盾，紀錄 `stopped_by_hidden_zoc` 事件。
       - 若原動作為 `move_attack` 且原目標 `targetId` 於停步點仍合法可攻 → 立即執行攻擊並結束回合；
       - 若原動作為 `move`（或 `move_attack` 原目標已超出射程）且於停步點存在至少 1 個合法可見攻擊目標 → 進入 `pendingPostMove: { unitId, movedFrom, chargeDisplacement }`（維持同一 `activeSide` 與 `turn`，下一步僅允許該單位 `stand_attack` 或 `skip` 放棄追擊結束回合）；否則直接結束回合。
5. **戰鬥公式（含水域防 -1、多旗光環不疊加與輕騎水中禁衝鋒）**：
   - **長矛距 2 直線突刺**：須同列或同行、`dist === 2`、不可平地打高地或隔高地、中間格不可有敵軍（可越過友軍）、距 2 攻 `-1`；對輕騎「反騎槍陣」攻 `+2`。
   - **弓手**：射程曼距 `2～3`（高地 `2～4`），曲射陣營共享視野內目標，不可攻距 1、不可反擊。
   - **軍旗激勵（不疊加）**：非旗手單位周圍曼距 `1～2` 格內存在**至少 1 名**存活未撤離己方旗手時，攻 `+1`、防 `+1`（即使身邊有 2 名旗手仍只加一次 `+1`）。
   - **地形修正**：高打低攻 `+1`／低打高攻 `-1`；守方位於 `forest` 防 `+1`（受距 `>= 2` 遠程再 `+1`）；守方位於 `water` 防 `-1`（引自 `TERRAIN_DEFS.water.defenseModifier`）。
   - **輕騎衝鋒與破盾**：起終曼距 `>= 3` 且停步終點 `TERRAIN_DEFS[terrain].forbidsCavalryCharge === false`（即**不可為樹林、亦不可為水域**）時觸發衝鋒（攻 `+2`）；衝鋒攻擊重盾觸發破盾衝散（重盾防 `-3` 且無法反擊，鄰接援護照算）。
   - **布陣與傷害**：重盾受距 `>= 2` 遠程防 `+2`；鄰接友軍援護每名 `+1`（上限 `+2`）；鄰接敵軍 `>= 2` 觸發夾擊（防 `-2` 且無法反擊）。
   - `damage = Math.max(1, atkTotal - defTotal)`；`counterDamage = Math.max(0, counterAtkTotal - 1 - counterDefTotal)`（僅限守方存活、`dist === 1`、非夾擊、非破盾衝散、非弓手）。
6. **部署區自帶旗手撤退規則**：
   - `retreat` 動作（`{ type: 'retreat', unitId }`）合法條件：
     1. 不可處於 `pendingPostMove` 狀態；
     2. `unit` 屬於當前 `activeSide`、存活、未撤離且 **`!unit.isFreeFlag`**（免費旗手本身不可執行 `retreat`）；
     3. `unit` 當前座標位於 `setup.deploymentZones[side]` 內；
     4. 場上存在**至少 1 名存活己方旗手**（`u.side === side && u.type === 'flag' && u.alive`）其座標亦位於 `setup.deploymentZones[side]` 內。
   - 執行後將該單位標記 `retreated: true`（從棋盤移除但保留當前 `hp`，寫入 `unit_retreated` 事件），消耗本回合並換邊。
   - 免費旗手陣亡時，寫入 `flag_fallen` 事件並於終局累加 `fallenFreeFlags[side]`。
7. **終局判定與滿回合上限決算**：
   - **局中立即終局**：定義「有效戰力」為存活且未撤離之**非旗手**單位（`!u.isFreeFlag && u.alive && !u.retreated`）。
     - 若雙方皆剩 0 有效戰力 → `winner: 'draw'`, `reason: 'annihilation'`。
     - 若僅一方剩 0 有效戰力 → 另一方獲勝；敗方若有至少 1 名非旗手撤離則 `reason: 'retreat'`，否則 `reason: 'annihilation'`（當一方所有非旗手皆已撤離、場上只剩免費旗手時會立即觸發終局！）。
   - **滿浮動回合上限（`turn > setup.maxTurns`）**：
     - 比較雙方場上所有存活未撤離單位之總剩餘 HP（`reason: 'turn_limit_hp'`）→ 平分再比佔領高地格數（`reason: 'turn_limit_hills'`）→ 再平分則 `winner: 'draw'`, `reason: 'turn_limit_draw'`。
     - **敗方自動撤離規則**：若分出勝負，勝方場上存活非旗手歸入 `survivingRosterUnits[winner]`，**敗方場上存活非旗手自動移入 `retreatedRosterUnits[loser]`**（合併局中已撤離者），`survivingRosterUnits[loser]` 為空陣列！若平手，守方留守於 `survivingRosterUnits.defender`、攻方存活者退入 `retreatedRosterUnits.attacker`。
     - `reserveRosterUnits` 恆保留布陣階段未被選入上場之 `pool` 單位原快照；`fallenRosterUnitIds` 記錄陣亡非旗手 ID；免費旗手絕不出現在 `survivingRosterUnits` / `retreatedRosterUnits` / `fallenRosterUnitIds` 中。

## 2. 鎖定介面契約（API / Module Contract，角色 B 唯讀不可私改）

- 全部型別與 `TacticalEngineApi` 簽名已鎖定於 `src/contracts/common.ts` 與 `src/contracts/tactical.ts`（角色 B 嚴禁修改）。
- `src/core/tactical/index.ts` 須匯出：
  - `export const tacticalEngine: TacticalEngineApi`
  - 以及 `TacticalEngineApi` 內的具名函式。
- `src/core/rng.ts` 須匯出確定性 PRNG（如 `createSeededRng(seed: RngSeed)`），純函式無全域可變狀態污染。

## 3. 驗收標準與必測項目（禁止跳過或對核心機制假 Mock）

請於 `tests/tactical/` 撰寫完整真實 Vitest 測試並確保 `npm run typecheck && npm test` 全數通過：
- [x] **矩形尺寸與浮動回合／旗手配發**：驗證 `10×10`、`10×16`、`16×14`、`20×20` 皆可正常建局、移動與搜尋邊界不越界；驗證 `computeFloatingTurnLimit`（`10×10 = 120` 且隨尺寸上浮為偶數）與 `computeFreeFlagCount`（寬度 8 → 1、寬度 9 → 2）。
- [x] **布陣驗證（正向與失敗案例）**：超寬度選兵、重疊座標、落於部署區外、旗手數不足／重複槽位皆回傳 `{ ok: false }`；合法布陣後正確帶入殘血單位並切換至 `battle` 階段。
- [x] **水域規則完整驗證**：入水耗 2 MP、水中防禦 `-1`（與平地對照傷害驗證）、水面不阻斷低地 DDA 射線且無林地隱蔽、輕騎起終距 ≥3 停於水域時**不觸發**衝鋒。
- [x] **DDA 視野、樹林隱蔽與嚴格迷霧零作弊驗證**：平地不可見遠距高地但相鄰仰望可見、格角雙阻擋禁止穿縫、樹林距 ≤ 2.05 才現形；竄改未偵測敵軍位置／血量後，`createFogObservation` 輸出 100% 相同（零洩密）。
- [x] **ZoC、暗箭防洩密與迷霧伏擊**：重盾 ZoC 踏入即停、離開 +1 MP；步進撞隱藏敵停前一格並強制結束回合；步進踩入隱藏重盾 ZoC 停該格揭露重盾並正確觸發 `pendingPostMove`（可 `stand_attack` 或 `skip`）；未偵測弓手遠射時事件 `attackerPos` 為 `null`。
- [x] **多旗不疊加與部署區撤退完整流程**：
  - 雙旗手同在曼距 1～2 內時光環僅 `+1/+1`（不可變 `+2/+2`）；
  - 旗手不在部署區時，`canUnitRetreat` 與 `validateAction(retreat)` 皆拒絕撤退；
  - 旗手站在部署區時，部署區內非旗手可合法撤退（免費旗手本身不可 `retreat`）；
  - 該側最後一名非旗手撤離、僅剩免費旗手時，立刻觸發 `reason: 'retreat'` 終局；
  - 擊殺免費旗手不導致立即判負，但正確累積 `fallenFreeFlags` 並封鎖對應撤退條件。
- [x] **滿浮動回合上限決算與永久戰損分類**：驗證 `turn_limit_hp`、`turn_limit_hills`、`turn_limit_draw` 三種分支，確認勝方留在 `survivingRosterUnits`、敗方存活非旗手自動移入 `retreatedRosterUnits`、未上場兵力保留於 `reserveRosterUnits`、陣亡非旗手進 `fallenRosterUnitIds` 且免費旗手不混入名冊陣列。

---
## 4. 實作回報（由角色 B 完工或卡關時填寫）

分支為 `backend/tactical-core`，起點為 `47a608b`。

| 變更檔案 | 內容 |
| --- | --- |
| `src/core/rng.ts` | 可重播的獨立種子亂數序列 |
| `src/core/tactical/{index,board,deployment}.ts` | 戰術 API、棋盤座標、選兵與布陣 |
| `src/core/tactical/{vision,movement,combat,actions,outcome}.ts` | 雙方視野與事件遮蔽、逐格移動、攻防、回合流轉、撤離與戰損名冊 |
| `tests/tactical/fixtures.ts` | 經正式 API 選兵、布陣及建立測試戰場 |
| `tests/tactical/` 下的 `deployment`、`vision`、`movement`、`combat`、`outcome`、`replay` 六個 `.test.ts` 檔 | 規則驗收、雙向迷霧測試，以及凍結狀態後的整局重播 |
| `HANDOFF.md` | 驗收勾選與本次回報 |

**驗證結果**

| 指令 | 終端機結果摘要 |
| --- | --- |
| `npm run typecheck && npm test` | `tsc --noEmit` 通過。Vitest 5.1.2 輸出 `Test Files  7 passed (7)`、`Tests  72 passed (72)`，其中 67 項為本次戰術測試。 |
| `npm run build` | Vite 8.4.2 輸出 `✓ 27 modules transformed.`、`✓ built in 340ms`，產出 `dist/index.html`。 |

實測涵蓋兩方迷霧外棋子的位置與血量竄改、暗箭在讀檔及重新偵測後的遮蔽、伏擊後的追擊與換邊，以及 10×10 的第 120 手和 20×20 的第 200 手決算。建置與測試沿用既有鎖定套件，新增環境變數為零。

**前端串接**

- 由 `src/core/tactical/index.ts` 取得 `tacticalEngine` 或各具名函式。`computeReachable` 的鍵為 `"x,y"`，每條 `path` 含起點與終點，可直接交給 `applyAction`。
- 玩家與 AI 使用 `createFogObservation(state, side)`，播放當手動畫時使用 `eventsBySide[side]`。存讀檔保留完整引擎狀態，就能保留各方在事件發生時的視野紀錄。

---
## 5. 審查與返工意見（Review Feedback，由角色 A 退件時追加）
<!-- 範例：### Round 1 — 列出具體檔案、行號與須修正項目 -->
