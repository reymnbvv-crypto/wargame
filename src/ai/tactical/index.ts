import type { TacticalAiDecision, TacticalAiEngine, TacticalAiRequest } from '../../contracts/ai.ts';
import { createSeededRng } from '../../core/rng.ts';
import { canUnitRetreat, getValidAttackTargets } from '../../core/tactical/index.ts';
import { buildFields, wantsRetreat } from '../shared/fields.ts';
import { chooseDeployment, sampleDifficulty } from './deployment.ts';
import { rankActions, selectMove } from './search.ts';

export { chooseDeployment, sampleDifficulty };

export function chooseAction({ observation: obs, difficulty, seed, timeBudgetMs }: TacticalAiRequest): TacticalAiDecision {
  const start = performance.now();
  const ctx = { difficulty, nodes: 0, random: createSeededRng(seed) };
  const own = obs.visibleUnits.filter(u => u.side === obs.perspective);
  const foes = obs.visibleUnits.filter(u => u.side !== obs.perspective);
  const retreatIntent = difficulty !== 'warrior' && own.some(u => u.isFreeFlag) && wantsRetreat(own, foes);
  const budget = Math.max(0, Math.min(500, timeBudgetMs || 0));
  let action: TacticalAiDecision['action'] = { type: 'skip' };
  // 依棋盤面積、已知編制與毫秒預算換算工作量，避免時鐘抖動改寫同種子決策。
  const load = Math.max(1, (obs.dimensions.width * obs.dimensions.height) / 180, obs.visibleUnits.length / 9);
  const effort = budget / load;
  const active = obs.phase === 'battle' && obs.activeSide === obs.perspective;
  if (active && effort > 0 && effort < 1.5) {
    const unit = obs.pendingPostMove ? own.find(u => u.id === obs.pendingPostMove!.unitId) : own[0];
    if (unit) {
      ctx.nodes++;
      if (retreatIntent && canUnitRetreat(obs, unit.id)) action = { type: 'retreat', unitId: unit.id };
      else {
        const target = getValidAttackTargets(obs, unit.id)[0];
        if (target) action = { type: 'stand_attack', unitId: unit.id, targetId: target };
      }
    }
  } else if (active && effort >= 1.5) {
    const fields = buildFields(obs, difficulty !== 'warrior' && effort >= 3, retreatIntent);
    const breadth = Math.max(1, Math.min(5, Math.floor(effort / 7) + 1));
    const rootUnits = Math.max(1, Math.ceil(effort * 1.6));
    const ranked = rankActions(obs, ctx, rootUnits, fields, retreatIntent);
    let depth = 1;
    if (foes.length && difficulty !== 'warrior' && effort >= 3) depth = 2;
    if (foes.length && difficulty === 'marshal' && effort >= 9) depth = effort >= 65 ? 4 : 3;
    const replyUnits = Math.max(1, Math.min(5, Math.ceil(effort / 8)));
    action = selectMove(obs, ranked, depth, breadth, replyUnits, ctx).action;
  }
  return { action, meta: { difficulty, elapsedMs: performance.now() - start, nodesEvaluated: ctx.nodes, retreatIntent } };
}

export const tacticalAiEngine: TacticalAiEngine = { sampleDifficulty, chooseDeployment, chooseAction };
