/**
 * 大戰略層（網狀大地圖與每日時間軸）核心介面契約（角色 A 定義與鎖定，角色 B 唯讀不可私改）
 *
 * 涵蓋：農莊／礦區／城鎮／關隘據點、野外途經點遭遇戰、宣戰隔日開攻外交狀態機、
 * 立即升級與設施改建（醫療站／徵兵所／瞭望哨）、每日四階段同步推進、
 * 透明動態金援、永久死亡與戰役序列化存檔。
 */

import type {
  AiDifficulty,
  BoardDimensions,
  FactionId,
  RecruitableUnitType,
  Result,
  RngSeed,
  TalentProfile
} from './common.ts';
import type { TacticalBattleOutcome, TacticalBattleSetup } from './tactical.ts';

/** 四類正式據點（可佔領、可駐守、可升級產金、可改建設施） */
export type StrongholdType = 'farm' | 'mine' | 'town' | 'pass';

/** 道路上野外途經點地形主題（僅用於同日雙向遭遇戰，無法駐守與產錢） */
export type WildernessTerrainType = 'forest' | 'mountain' | 'river' | 'plain';

/** 可於據點立即改建之功能設施 */
export type FacilityType = 'medical' | 'barracks' | 'watchtower';

/** 兩勢力間之外交狀態：和平 → 宣戰預告（當日不可攻）→ 交戰（次日起可攻） */
export type DiplomacyStatus = 'peace' | 'war_declared' | 'at_war';

/** 大地圖 SVG 節點平面座標（正規化 0..1000 畫布空間） */
export interface MapPoint {
  readonly x: number;
  readonly y: number;
}

/** 據點類型靜態模板定義 */
export interface StrongholdTypeDefinition {
  readonly type: StrongholdType;
  readonly name: string;
  readonly baseIncome: number;
  readonly incomePerLevel: number;
  readonly maxEconomyLevel: number;
  readonly baseUpgradeCost: number;
  readonly upgradeCostStep: number;
  readonly defaultFacilitySlots: number;
  readonly defaultDimensions: BoardDimensions;
  readonly defaultCombatWidth: number;
  readonly description: string;
}

/** 據點可改建設施靜態定義 */
export interface FacilityDefinition {
  readonly type: FacilityType;
  readonly name: string;
  readonly buildCost: number;
  /** 醫療站每日回復 HP；非醫療設施為 0 */
  readonly healPerDay: number;
  /** 瞭望哨額外偵察跳數；非瞭望哨為 0 */
  readonly extraScoutHops: number;
  readonly description: string;
}

/** 戰場尺寸與地形樣板設定 */
export interface BattleTemplateConfig {
  readonly dimensions: BoardDimensions;
  readonly combatWidth: number;
  readonly mapTemplateId: string;
}

/** 網狀大地圖中之正式據點節點 */
export interface StrongholdNode {
  readonly id: string;
  readonly name: string;
  readonly strongholdType: StrongholdType;
  readonly pos: MapPoint;
  readonly ownerFactionId: FactionId;
  readonly economyLevel: number;
  readonly facilitySlots: number;
  readonly facilities: readonly FacilityType[];
  readonly battleConfig: BattleTemplateConfig;
  readonly garrisonUnitIds: readonly string[];
}

/** 連接兩相鄰據點之道路與野外途經點（單日抵達；僅迎頭相遇時觸發野外遭遇戰） */
export interface RoadCorridor {
  readonly id: string;
  readonly fromNodeId: string;
  readonly toNodeId: string;
  readonly wildernessName: string;
  readonly wildernessTerrain: WildernessTerrainType;
  readonly encounterBattleConfig: BattleTemplateConfig;
}

/** 永久名冊中之戰役單位 */
export interface CampaignUnit {
  readonly id: string;
  readonly factionId: FactionId;
  readonly type: RecruitableUnitType;
  readonly hp: number;
  readonly maxHp: number;
  /** 目前所屬據點 ID（相鄰據點行軍當日抵達，單位日終一律位於某據點內） */
  readonly locationNodeId: string;
  /** 若當日已被編入某支行軍隊伍則指向該 MarchOrder.id，否則為 null */
  readonly activeOrderId: string | null;
  readonly battlesFought: number;
  readonly kills: number;
}

/** 派遣行軍隊伍指令（於規劃階段建立、可改道或取消；同日同步推進 1 跳） */
export interface MarchOrder {
  readonly id: string;
  readonly factionId: FactionId;
  readonly unitIds: readonly string[];
  readonly fromNodeId: string;
  /** 今日推進之相鄰目標據點 */
  readonly nextNodeId: string;
  /** 經由友方據點之多日後續路徑（不含 nextNodeId） */
  readonly remainingRoute: readonly string[];
  readonly roadId: string;
  readonly issuedOnDay: number;
}

/** 兩勢力外交關係紀錄（key 正規化為較小 ID 搭配較大 ID） */
export interface DiplomacyRelation {
  readonly factionA: FactionId;
  readonly factionB: FactionId;
  readonly status: DiplomacyStatus;
  readonly declaredBy: FactionId | null;
  readonly declaredOnDay: number | null;
  /** 正式可發動進攻之起始日（declaredOnDay + 1） */
  readonly warStartsOnDay: number | null;
}

/** 勢力即時狀態 */
export interface FactionState {
  readonly id: FactionId;
  readonly name: string;
  readonly color: string;
  readonly isPlayer: boolean;
  readonly isNeutral: boolean;
  readonly capitalNodeId: string;
  readonly gold: number;
  /** 戰役聲望／戰績評價（0..100，勝局提升，慘敗或折損免費旗手扣減，影響金援） */
  readonly reputationScore: number;
  readonly talentProfile: TalentProfile;
  readonly eliminated: boolean;
}

/** 當日待結算之戰術戰鬥項目 */
export interface PendingBattle {
  readonly id: string;
  readonly kind: 'stronghold_assault' | 'road_encounter';
  readonly day: number;
  readonly locationNodeId: string | null;
  readonly roadId: string | null;
  readonly title: string;
  readonly attackerFactionId: FactionId;
  readonly defenderFactionId: FactionId;
  readonly attackerOriginNodeId: string;
  readonly defenderOriginNodeId: string;
  readonly attackerUnitIds: readonly string[];
  readonly defenderUnitIds: readonly string[];
  readonly canDefenderPreRetreat: boolean;
  readonly defenderRetreatOptions: readonly string[];
  readonly battleSetup: TacticalBattleSetup;
  /** 依敵對勢力 talentProfile 與確定性種子抽樣出之本場 AI 難度 */
  readonly assignedAiDifficulty: AiDifficulty;
}

/** 每日透明金援拆解明細 */
export interface FundingBreakdown {
  readonly baseCrisisAid: number;
  readonly performanceModifier: number;
  readonly supplyAndDiplomacyModifier: number;
  readonly totalAid: number;
  readonly notes: readonly string[];
}

/** 每日結算財務與戰報紀錄 */
export interface DailyLedgerEntry {
  readonly day: number;
  readonly factionId: FactionId;
  readonly industryIncome: number;
  readonly funding: FundingBreakdown;
  readonly battleSpoils: number;
  readonly expenses: number;
  readonly endingGold: number;
  readonly healedUnitCount: number;
  readonly events: readonly string[];
}

export type CampaignPhase = 'planning' | 'resolving_battles' | 'game_over';

/** 規劃階段玩家與戰略 AI 共用之立即內政與調度指令 */
export type CampaignAction =
  | { readonly type: 'upgrade_economy'; readonly nodeId: string }
  | { readonly type: 'build_facility'; readonly nodeId: string; readonly facility: FacilityType }
  | { readonly type: 'recruit_unit'; readonly nodeId: string; readonly unitType: RecruitableUnitType }
  | { readonly type: 'declare_war'; readonly targetFactionId: FactionId }
  | {
      readonly type: 'dispatch_march';
      readonly fromNodeId: string;
      /** 完整目標路徑（從下一個相鄰據點起算，長度 >= 1） */
      readonly routeNodeIds: readonly string[];
      readonly unitIds: readonly string[];
    }
  | {
      readonly type: 'cancel_or_reroute_march';
      readonly orderId: string;
      /** 傳入 null 代表取消行軍歸隊；傳入新路徑代表改道 */
      readonly newRouteNodeIds: readonly string[] | null;
    };

/** 大地圖劇本靜態定義（支援未來多劇本、多勢力、多地圖擴充） */
export interface CampaignScenarioDefinition {
  readonly id: string;
  readonly name: string;
  readonly subtitle: string;
  readonly description: string;
  readonly initialSeed: RngSeed;
  readonly factions: readonly FactionState[];
  readonly strongholds: readonly StrongholdNode[];
  readonly roads: readonly RoadCorridor[];
  readonly initialUnits: readonly CampaignUnit[];
  readonly initialDiplomacy: readonly DiplomacyRelation[];
}

/** 完整戰役狀態（純 JSON 可序列化，支援 localStorage 自動存檔與匯出／匯入） */
export interface CampaignState {
  readonly schemaVersion: 2;
  readonly scenarioId: string;
  readonly day: number;
  readonly seed: RngSeed;
  readonly phase: CampaignPhase;
  readonly winnerFactionId: FactionId | null;
  readonly factions: Readonly<Record<FactionId, FactionState>>;
  readonly strongholds: Readonly<Record<string, StrongholdNode>>;
  readonly roads: Readonly<Record<string, RoadCorridor>>;
  readonly units: Readonly<Record<string, CampaignUnit>>;
  readonly marchOrders: Readonly<Record<string, MarchOrder>>;
  readonly diplomacy: readonly DiplomacyRelation[];
  readonly pendingBattles: readonly PendingBattle[];
  readonly ledger: readonly DailyLedgerEntry[];
  readonly nextIdCounter: number;
}

/**
 * 大戰略核心引擎鎖定匯出介面（由角色 B 於 src/core/campaign/index.ts 實作並匯出）
 */
export interface CampaignEngineApi {
  createCampaignState(scenario: CampaignScenarioDefinition, seedOverride?: RngSeed): CampaignState;
  getDiplomacyStatus(state: CampaignState, factionA: FactionId, factionB: FactionId): DiplomacyStatus;
  canAttackFactionToday(state: CampaignState, attacker: FactionId, defender: FactionId): boolean;
  computeFundingPreview(state: CampaignState, factionId: FactionId): FundingBreakdown;
  getVisibleNodeIds(state: CampaignState, factionId: FactionId): readonly string[];
  applyCampaignAction(
    state: CampaignState,
    factionId: FactionId,
    action: CampaignAction
  ): Result<CampaignState>;
  /** 結束規劃階段，推進宣戰狀態、同步執行雙方當日行軍並產生待結算戰鬥清單（若無戰鬥直接進日終結算） */
  advanceDayMarches(state: CampaignState): Result<CampaignState>;
  /** 守方於開戰前選擇直接棄守據點並將守軍撤退至相鄰友方據點 */
  resolvePreBattleRetreat(
    state: CampaignState,
    battleId: string,
    retreatToNodeId: string
  ): Result<CampaignState>;
  /** 將戰術戰場之終局結算寫回大地圖（永久死亡、殘血、佔領、戰利品、旗手折損評價與敗方撤離） */
  applyBattleOutcome(
    state: CampaignState,
    battleId: string,
    outcome: TacticalBattleOutcome,
    defenderRetreatNodeId?: string
  ): Result<CampaignState>;
  serializeCampaign(state: CampaignState): string;
  deserializeCampaign(json: string): Result<CampaignState>;
}
