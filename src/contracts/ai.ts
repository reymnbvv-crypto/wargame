/**
 * 雙層通用型 AI 介面契約（角色 A 定義與鎖定，角色 B 唯讀不可私改）
 *
 * 1. 戰術層 AI（TacticalAiEngine）：僅接收 FogObservation（嚴格迷霧零作弊），
 *    支援 10×10～20×20 任意矩形非對稱地圖、水域、旗手撤退與三檔難度（warrior / general / marshal）。
 * 2. 戰略層 AI（StrategicAiEngine）：負責大地圖每日內政、宣戰、兵力調度與棄守撤退決策。
 */

import type {
  AiDifficulty,
  BattleSide,
  FactionId,
  RngSeed,
  TalentProfile
} from './common.ts';
import type { CampaignAction, CampaignState } from './campaign.ts';
import type {
  FogObservation,
  SideDeploymentPlan,
  TacticalAction,
  TacticalBattleSetup
} from './tactical.ts';

/** 戰術布陣請求 */
export interface TacticalDeploymentAiRequest {
  readonly setup: TacticalBattleSetup;
  readonly side: BattleSide;
  readonly difficulty: AiDifficulty;
  readonly seed: RngSeed;
}

/** 戰術單步決策請求（嚴格僅含迷霧過濾後之 FogObservation） */
export interface TacticalAiRequest {
  readonly observation: FogObservation;
  readonly difficulty: AiDifficulty;
  readonly seed: RngSeed;
  /** 建議思考時間上限（毫秒），用於控制搜尋深度與前端響應節奏 */
  readonly timeBudgetMs: number;
}

/** 戰術 AI 決策輸出 */
export interface TacticalAiDecision {
  readonly action: TacticalAction;
  readonly meta?: {
    readonly difficulty: AiDifficulty;
    readonly elapsedMs: number;
    readonly nodesEvaluated?: number;
    readonly retreatIntent?: boolean;
  };
}

/** 戰術通用 AI 模組鎖定匯出介面（由角色 B 於 src/ai/tactical/index.ts 實作） */
export interface TacticalAiEngine {
  /** 依勢力人才權重與確定性種子抽樣本場戰鬥 AI 難度 */
  sampleDifficulty(profile: TalentProfile, seed: RngSeed): AiDifficulty;
  /** 依戰場寬度、地形與可用兵力產生合法布陣方案 */
  chooseDeployment(request: TacticalDeploymentAiRequest): SideDeploymentPlan;
  /** 嚴格依據迷霧觀測產出合法戰術動作 */
  chooseAction(request: TacticalAiRequest): TacticalAiDecision;
}

/** 戰略 AI 模組鎖定匯出介面（由角色 B 於 src/ai/strategic/index.ts 實作） */
export interface StrategicAiEngine {
  /** 規劃該勢力當日所有內政、外交與派遣行軍動作 */
  planDailyActions(
    state: CampaignState,
    factionId: FactionId,
    seed: RngSeed
  ): readonly CampaignAction[];
  /** 評估身為守方時是否於戰前棄守撤退；若撤退回傳目標相鄰友方據點 ID，迎戰回傳 null */
  decidePreBattleRetreat(
    state: CampaignState,
    battleId: string,
    factionId: FactionId,
    seed: RngSeed
  ): string | null;
}
