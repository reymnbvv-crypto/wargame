/**
 * 戰術層核心引擎與迷霧防火牆介面契約（角色 A 定義與鎖定，角色 B 唯讀不可私改）
 *
 * 涵蓋：10×10～20×20 動態矩形非對稱地圖、水域地形、戰場寬度挑兵、
 * 限定部署區排兵布陣、免費自帶旗手（光環不疊加／部署區撤退樞紐）、
 * 嚴格迷霧隔離觀測邊界（FogObservation）、永久戰損與滿浮動回合上限決算。
 */

import type {
  BattleSide,
  BoardDimensions,
  FactionId,
  GridCoord,
  RecruitableUnitType,
  Result,
  RngSeed,
  TerrainCell,
  UnitType
} from './common.ts';

/** 戰前自大地圖名冊傳入之可用棋子快照（保留當前殘血） */
export interface RosterUnitSnapshot {
  readonly rosterUnitId: string;
  readonly type: RecruitableUnitType;
  readonly hp: number;
  readonly maxHp: number;
}

/** 戰場單位實例（含永久兵力與戰鬥免費自帶旗手） */
export interface TacticalUnit {
  /** 戰場內唯一識別碼（例如 "A_U1"、"D_F1"） */
  readonly id: string;
  /** 對應大地圖永久名冊 ID；免費自帶旗手為 null */
  readonly rosterUnitId: string | null;
  readonly side: BattleSide;
  readonly type: UnitType;
  readonly isFreeFlag: boolean;
  readonly x: number;
  readonly y: number;
  readonly hp: number;
  readonly maxHp: number;
  readonly alive: boolean;
  /** 是否已於部署區在旗手掩護下安全撤離戰場 */
  readonly retreated: boolean;
}

/** 限定部署區域（同時也是有旗手駐守時可觸發撤離的合法格集合） */
export type DeploymentZone = readonly GridCoord[];

/** 建立單場戰術戰鬥所需之完整輸入設定 */
export interface TacticalBattleSetup {
  readonly battleId: string;
  readonly seed: RngSeed;
  readonly dimensions: BoardDimensions;
  /** 二維地形陣列 [y][x]，大小須嚴格吻合 dimensions.height × dimensions.width */
  readonly map: readonly (readonly TerrainCell[])[];
  /** 雙方各可投入上場之非旗手棋子數上限 */
  readonly combatWidth: number;
  /** 本局浮動回合上限（>= 120） */
  readonly maxTurns: number;
  readonly deploymentZones: Readonly<Record<BattleSide, DeploymentZone>>;
  readonly attackerFactionId: FactionId;
  readonly defenderFactionId: FactionId;
  /** 開戰前雙方於該戰場可用之總名冊兵力池（未選入上場者不參戰、不受傷） */
  readonly attackerPool: readonly RosterUnitSnapshot[];
  readonly defenderPool: readonly RosterUnitSnapshot[];
  /** 雙方本局免費配發之旗手數量（依戰場寬度門檻決定） */
  readonly freeFlagCount: Readonly<Record<BattleSide, number>>;
}

/** 單一永久棋子於部署區之落點 */
export interface DeploymentPlacement {
  readonly rosterUnitId: string;
  readonly x: number;
  readonly y: number;
}

/** 單一免費自帶旗手於部署區之落點 */
export interface FreeFlagPlacement {
  /** 旗手槽索引（0 .. freeFlagCount - 1） */
  readonly slotIndex: number;
  readonly x: number;
  readonly y: number;
}

/** 單方提交之挑兵與排兵布陣方案 */
export interface SideDeploymentPlan {
  /** 選入本場戰鬥之永久棋子 rosterUnitId（1 <= 數量 <= min(combatWidth, pool.length)） */
  readonly selectedUnitIds: readonly string[];
  readonly placements: readonly DeploymentPlacement[];
  readonly flagPlacements: readonly FreeFlagPlacement[];
}

export type TacticalPhase = 'deployment' | 'battle' | 'finished';

/** 戰術回合內所有合法動作聯合型別 */
export type TacticalAction =
  | { readonly type: 'stand_attack'; readonly unitId: string; readonly targetId: string }
  | { readonly type: 'move'; readonly unitId: string; readonly path: readonly GridCoord[] }
  | {
      readonly type: 'move_attack';
      readonly unitId: string;
      readonly path: readonly GridCoord[];
      readonly targetId: string;
    }
  | { readonly type: 'retreat'; readonly unitId: string }
  | { readonly type: 'skip' };

/** 單一陣營之視野與敵軍偵測結果 */
export interface VisionData {
  readonly width: number;
  readonly height: number;
  /** [y][x]：一般地形是否處於可見視野內 */
  readonly tileVisible: readonly (readonly boolean[])[];
  /** [y][x]：樹林格是否處於近距探明範圍內（有射線且歐距 <= 2.05） */
  readonly forestReveal: readonly (readonly boolean[])[];
  /** 當前視野合法偵測到的敵軍戰場單位 ID 清單（已排序以利確定性） */
  readonly detectedEnemyIds: readonly string[];
}

/** 經過迷霧防火牆過濾後之防洩密戰場事件 */
export type FogSafeBattleEvent =
  | { readonly kind: 'moved'; readonly unitId: string; readonly side: BattleSide; readonly from: GridCoord; readonly to: GridCoord }
  | {
      readonly kind: 'ambushed_by_unit';
      readonly unitId: string;
      readonly stoppedAt: GridCoord;
      readonly revealedEnemyId: string;
      readonly enemyPos: GridCoord;
    }
  | {
      readonly kind: 'stopped_by_hidden_zoc';
      readonly unitId: string;
      readonly stoppedAt: GridCoord;
      readonly revealedShieldIds: readonly string[];
    }
  | {
      readonly kind: 'combat';
      readonly attackerId: string | null;
      readonly attackerSide: BattleSide;
      /** 僅於攻方處於觀察者可見視野內時填入座標，暗箭偷襲為 null 防洩密 */
      readonly attackerPos: GridCoord | null;
      readonly targetId: string;
      readonly targetPos: GridCoord;
      readonly damage: number;
      readonly counterDamage: number;
      readonly targetDefeated: boolean;
      readonly attackerDefeated: boolean;
      readonly shattered: boolean;
    }
  | { readonly kind: 'unit_retreated'; readonly unitId: string; readonly side: BattleSide; readonly from: GridCoord }
  | { readonly kind: 'flag_fallen'; readonly unitId: string; readonly side: BattleSide; readonly at: GridCoord }
  | { readonly kind: 'skipped'; readonly side: BattleSide };

/** 踏入隱藏敵方重盾 ZoC 停步後，若仍有合法目標可攻，供該單位追擊或結束回合之暫態 */
export interface PendingPostMoveState {
  readonly unitId: string;
  readonly movedFrom: GridCoord;
  readonly chargeDisplacement: number;
}

/**
 * 嚴格零作弊觀測視角（FogFirewall 唯一輸出邊界）
 *
 * 所有戰術 AI 決策與前端玩家視角渲染僅能讀取本物件；
 * visibleUnits 絕不包含未經 vision.detectedEnemyIds 偵測之隱藏敵軍。
 */
export interface FogObservation {
  readonly battleId: string;
  readonly perspective: BattleSide;
  readonly phase: TacticalPhase;
  readonly turn: number;
  readonly maxTurns: number;
  readonly activeSide: BattleSide;
  readonly dimensions: BoardDimensions;
  readonly map: readonly (readonly TerrainCell[])[];
  readonly deploymentZones: Readonly<Record<BattleSide, DeploymentZone>>;
  readonly vision: VisionData;
  /** 僅包含己方存活未撤離單位，以及當前視野合法偵測到的敵方單位 */
  readonly visibleUnits: readonly TacticalUnit[];
  /** 己方目前是否有至少一名存活旗手站在己方部署區內（決定是否可執行 retreat） */
  readonly canRetreatNow: boolean;
  /** 己方已安全撤離之非旗手單位數 */
  readonly ownRetreatedCount: number;
  /** 己方在布陣階段未上場之待命單位數 */
  readonly ownReserveCount: number;
  /** 若剛踩入隱藏敵盾 ZoC 等待追擊或結束，紀錄於此；否則為 null */
  readonly pendingPostMove: PendingPostMoveState | null;
  /** 僅含對該視角合法可見之最近事件紀錄 */
  readonly recentEvents: readonly FogSafeBattleEvent[];
}

/** 單格可達路徑資訊 */
export interface ReachableTile {
  readonly x: number;
  readonly y: number;
  readonly cost: number;
  readonly steps: number;
  readonly entersZoc: boolean;
  readonly path: readonly GridCoord[];
}

/** 攻防公式單項拆解 */
export interface CombatModifierItem {
  readonly label: string;
  readonly value: number;
}

/** 有效攻擊或防禦計算拆解 */
export interface CombatStatBreakdown {
  readonly total: number;
  readonly items: readonly CombatModifierItem[];
}

/** 戰鬥預測完整拆解（供核心結算與 UI 預測卡共用） */
export interface CombatPreview {
  readonly dist: number;
  readonly atkBreakdown: CombatStatBreakdown;
  readonly defBreakdown: CombatStatBreakdown;
  readonly isCharged: boolean;
  readonly isShattered: boolean;
  readonly isFlanked: boolean;
  readonly damage: number;
  readonly defenderSurvives: boolean;
  readonly canCounter: boolean;
  readonly noCounterReason: string;
  readonly counterDamage: number;
  readonly counterAtkBreakdown: CombatStatBreakdown | null;
  readonly counterDefBreakdown: CombatStatBreakdown | null;
  readonly attackerSurvives: boolean;
}

export type TacticalVictoryReason =
  | 'annihilation'
  | 'retreat'
  | 'turn_limit_hp'
  | 'turn_limit_hills'
  | 'turn_limit_draw';

/** 單場戰術戰鬥終局結算（直接回餵大地圖戰役引擎） */
export interface TacticalBattleOutcome {
  readonly winner: BattleSide | 'draw';
  readonly reason: TacticalVictoryReason;
  readonly turnsElapsed: number;
  /** 勝方留在戰場上的存活非旗手單位（以及平手時守方留守單位），保留殘血 */
  readonly survivingRosterUnits: Readonly<Record<BattleSide, readonly RosterUnitSnapshot[]>>;
  /** 戰中經部署區撤離，或滿回合決算敗方自動撤離之非旗手單位（含未上場待命者於戰役層合併處理） */
  readonly retreatedRosterUnits: Readonly<Record<BattleSide, readonly RosterUnitSnapshot[]>>;
  /** 未上場之待命非旗手單位（保留滿額原狀態，不損血） */
  readonly reserveRosterUnits: Readonly<Record<BattleSide, readonly RosterUnitSnapshot[]>>;
  /** 永久陣亡之非旗手 rosterUnitId 清單 */
  readonly fallenRosterUnitIds: Readonly<Record<BattleSide, readonly string[]>>;
  /** 雙方於本戰陣亡之免費自帶旗手數（供大地圖計算金援／聲望扣分） */
  readonly fallenFreeFlags: Readonly<Record<BattleSide, number>>;
  readonly summaryText: string;
}

/** 權威戰術戰場狀態（僅存在於核心引擎與宿主層，嚴禁直接傳入 AI） */
export interface TacticalBattleState {
  readonly setup: TacticalBattleSetup;
  readonly phase: TacticalPhase;
  readonly turn: number;
  readonly activeSide: BattleSide;
  readonly deploymentSubmitted: Readonly<Record<BattleSide, boolean>>;
  readonly selectedRosterIds: Readonly<Record<BattleSide, readonly string[]>>;
  readonly units: readonly TacticalUnit[];
  readonly pendingPostMove: PendingPostMoveState | null;
  readonly eventLog: readonly FogSafeBattleEvent[];
  readonly outcome: TacticalBattleOutcome | null;
}

/** 戰術動作執行結果 */
export interface ApplyTacticalActionOutput {
  readonly state: TacticalBattleState;
  /** 各視角過濾後之事件（確保迷霧零洩漏） */
  readonly eventsBySide: Readonly<Record<BattleSide, readonly FogSafeBattleEvent[]>>;
  /** 全圖觀戰用完整事件 */
  readonly omniscientEvents: readonly FogSafeBattleEvent[];
}

/**
 * 戰術核心引擎鎖定匯出介面（由角色 B 於 src/core/tactical/index.ts 實作並匯出）
 */
export interface TacticalEngineApi {
  computeFloatingTurnLimit(dimensions: BoardDimensions): number;
  computeFreeFlagCount(combatWidth: number): number;
  createBattleState(setup: TacticalBattleSetup): TacticalBattleState;
  validateDeployment(
    state: TacticalBattleState,
    side: BattleSide,
    plan: SideDeploymentPlan
  ): Result<SideDeploymentPlan>;
  submitDeployment(
    state: TacticalBattleState,
    side: BattleSide,
    plan: SideDeploymentPlan
  ): Result<TacticalBattleState>;
  computeVision(state: TacticalBattleState, side: BattleSide): VisionData;
  createFogObservation(state: TacticalBattleState, side: BattleSide): FogObservation;
  computeReachable(observation: FogObservation, unitId: string): ReadonlyMap<string, ReachableTile>;
  getValidAttackTargets(observation: FogObservation, unitId: string): readonly string[];
  previewCombat(
    observation: FogObservation,
    attackerId: string,
    targetId: string,
    chargeDisplacement?: number
  ): CombatPreview | null;
  canUnitRetreat(observation: FogObservation, unitId: string): boolean;
  generateLegalActions(observation: FogObservation): readonly TacticalAction[];
  validateAction(
    state: TacticalBattleState,
    side: BattleSide,
    action: TacticalAction
  ): Result<TacticalAction>;
  applyAction(
    state: TacticalBattleState,
    action: TacticalAction
  ): Result<ApplyTacticalActionOutput>;
  evaluateBattleOutcome(state: TacticalBattleState): TacticalBattleOutcome | null;
}
