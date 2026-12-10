import type { TacticalEngineApi } from '../../contracts/tactical.ts';
import { applyAction } from './actions.ts';
import { getValidAttackTargets, previewCombat } from './combat.ts';
import {
  computeFloatingTurnLimit, computeFreeFlagCount, createBattleState, submitDeployment, validateDeployment
} from './deployment.ts';
import { canUnitRetreat, computeReachable, generateLegalActions, validateAction } from './movement.ts';
import { evaluateBattleOutcome } from './outcome.ts';
import { computeVision, createFogObservation } from './vision.ts';

export {
  computeFloatingTurnLimit, computeFreeFlagCount, createBattleState, validateDeployment, submitDeployment,
  computeVision, createFogObservation, computeReachable, getValidAttackTargets, previewCombat,
  canUnitRetreat, generateLegalActions, validateAction, applyAction, evaluateBattleOutcome
};

export const tacticalEngine: TacticalEngineApi = {
  computeFloatingTurnLimit, computeFreeFlagCount, createBattleState, validateDeployment, submitDeployment,
  computeVision, createFogObservation, computeReachable, getValidAttackTargets, previewCombat,
  canUnitRetreat, generateLegalActions, validateAction, applyAction, evaluateBattleOutcome
};
