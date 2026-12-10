import type {
  AiDifficulty,
  CampaignAction,
  CampaignState,
  FactionId,
  RngSeed,
  SideDeploymentPlan,
  TacticalAiDecision,
  TacticalAiRequest,
  TacticalBattleOutcome,
  TacticalDeploymentAiRequest
} from '../contracts/index.ts';

/**
 * 戰術 AI 思考預算檔位（核心硬上限為 500ms）
 */
export type AiBudgetPreset = 'fast' | 'standard' | 'deep';

export const AI_BUDGET_PRESET_LABELS: Readonly<Record<AiBudgetPreset, string>> = Object.freeze({
  fast: '快速',
  standard: '標準',
  deep: '深思'
});

export const AI_BUDGET_TABLE: Readonly<
  Record<AiBudgetPreset, Readonly<Record<AiDifficulty, number>>>
> = Object.freeze({
  fast: Object.freeze({ warrior: 15, general: 45, marshal: 120 }),
  standard: Object.freeze({ warrior: 30, general: 90, marshal: 240 }),
  deep: Object.freeze({ warrior: 60, general: 180, marshal: 500 })
});

export function getTacticalTimeBudgetMs(
  difficulty: AiDifficulty,
  preset: AiBudgetPreset = 'standard'
): number {
  return AI_BUDGET_TABLE[preset][difficulty];
}

/**
 * 背景 AI vs AI 戰鬥難度上限夾制（最高將軍級，不使用元帥級以維持過日流暢度）
 */
export function capAiVsAiDifficulty(difficulty: AiDifficulty): Exclude<AiDifficulty, 'marshal'> {
  return difficulty === 'marshal' ? 'general' : difficulty;
}

/** 單場背景 AI vs AI 靜默結算輸出 */
export type AiVsAiResolution =
  | {
      readonly kind: 'pre_retreat';
      readonly battleId: string;
      readonly retreatToNodeId: string;
    }
  | {
      readonly kind: 'fought';
      readonly battleId: string;
      readonly attackerDifficulty: Exclude<AiDifficulty, 'marshal'>;
      readonly defenderDifficulty: Exclude<AiDifficulty, 'marshal'>;
      readonly outcome: TacticalBattleOutcome;
      readonly defenderRetreatNodeId?: string;
    };

/** 戰略 AI 單日多勢力規劃結果 */
export interface FactionPlannedActions {
  readonly factionId: FactionId;
  readonly actions: readonly CampaignAction[];
}

export type AiWorkerPayload =
  | {
      readonly type: 'tactical_deploy';
      readonly request: TacticalDeploymentAiRequest;
    }
  | {
      readonly type: 'tactical_action';
      readonly request: TacticalAiRequest;
    }
  | {
      readonly type: 'strategic_plan_day';
      readonly state: CampaignState;
      readonly factionIds: readonly FactionId[];
      readonly seed: RngSeed;
    }
  | {
      readonly type: 'strategic_pre_retreat';
      readonly state: CampaignState;
      readonly battleId: string;
      readonly factionId: FactionId;
      readonly seed: RngSeed;
    }
  | {
      readonly type: 'resolve_ai_battle';
      readonly state: CampaignState;
      readonly battleId: string;
      readonly seed: RngSeed;
      readonly stepBudgetMs?: number;
    };

export type AiWorkerRequestMessage = AiWorkerPayload & { readonly requestId: number };

export interface AiWorkerResultMap {
  readonly tactical_deploy: SideDeploymentPlan;
  readonly tactical_action: TacticalAiDecision;
  readonly strategic_plan_day: readonly FactionPlannedActions[];
  readonly strategic_pre_retreat: string | null;
  readonly resolve_ai_battle: AiVsAiResolution;
}

export type AiWorkerResponseMessage =
  | {
      readonly requestId: number;
      readonly ok: true;
      readonly result: AiWorkerResultMap[keyof AiWorkerResultMap];
    }
  | {
      readonly requestId: number;
      readonly ok: false;
      readonly error: string;
    };
