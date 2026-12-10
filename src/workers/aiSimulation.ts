import type {
  AiDifficulty,
  BattleSide,
  CampaignState,
  FactionId,
  PendingBattle,
  RngSeed,
  SideDeploymentPlan,
  TacticalBattleState
} from '../contracts/index.ts';
import { strategicAiEngine, tacticalAiEngine } from '../ai/index.ts';
import { campaignEngine } from '../core/campaign/index.ts';
import { tacticalEngine } from '../core/tactical/index.ts';
import {
  capAiVsAiDifficulty,
  type AiVsAiResolution,
  type FactionPlannedActions
} from './aiProtocol.ts';

function deriveSeed(base: number, salt: number): number {
  return (Math.imul(base ^ 0x9e3779b1, 0x85ebca6b) + Math.imul(salt + 1, 0xc2b2ae35)) >>> 0;
}

/**
 * 規劃指定非玩家勢力群當日之大戰略行動（純無頭邏輯，供 Worker 執行）
 */
export function planAiFactionsForDay(
  inputState: CampaignState,
  factionIds: readonly FactionId[],
  seed: RngSeed
): readonly FactionPlannedActions[] {
  let working = inputState;
  const results: FactionPlannedActions[] = [];
  for (let i = 0; i < factionIds.length; i++) {
    const factionId = factionIds[i]!;
    const faction = working.factions[factionId];
    if (!faction || faction.eliminated || faction.isPlayer || faction.isNeutral) continue;
    const actions = strategicAiEngine.planDailyActions(working, factionId, deriveSeed(seed, i));
    const applied: typeof actions[number][] = [];
    for (const action of actions) {
      const res = campaignEngine.applyCampaignAction(working, factionId, action);
      if (res.ok) {
        working = res.value;
        applied.push(action);
      }
    }
    results.push({ factionId, actions: applied });
  }
  return results;
}

function buildFallbackDeployment(
  battleState: TacticalBattleState,
  side: BattleSide
): SideDeploymentPlan {
  const { setup } = battleState;
  const pool = side === 'attacker' ? setup.attackerPool : setup.defenderPool;
  const selected = pool.slice(0, Math.min(setup.combatWidth, pool.length));
  const zone = setup.deploymentZones[side];
  const flagCount = setup.freeFlagCount[side];
  const flagPlacements = Array.from({ length: flagCount }, (_, slotIndex) => {
    const cell = zone[zone.length - 1 - slotIndex] ?? zone[slotIndex]!;
    return { slotIndex, x: cell.x, y: cell.y };
  });
  const used = new Set(flagPlacements.map((f) => `${f.x},${f.y}`));
  const placements = selected.map((unit) => {
    const cell = zone.find((c) => !used.has(`${c.x},${c.y}`))!;
    used.add(`${cell.x},${cell.y}`);
    return { rosterUnitId: unit.rosterUnitId, x: cell.x, y: cell.y };
  });
  return {
    selectedUnitIds: selected.map((u) => u.rosterUnitId),
    placements,
    flagPlacements
  };
}

/**
 * 背景靜默結算單場 AI vs AI 戰鬥：
 * 1. 若守方可戰前棄守，先由戰略 AI 評估是否撤退保兵。
 * 2. 若迎戰，雙方各自依所屬勢力人才權重抽樣難度，並強制上限夾制為「將軍（general）」（不使用元帥），
 *    於無頭戰術引擎中嚴格經由迷霧防火牆（FogObservation）跑完真實戰局。
 */
export function resolveAiVsAiBattle(
  state: CampaignState,
  battleId: string,
  seed: RngSeed,
  stepBudgetMs = 20
): AiVsAiResolution {
  const battle: PendingBattle | undefined = state.pendingBattles.find((b) => b.id === battleId);
  if (!battle) {
    throw new Error(`找不到待結算的背景戰鬥：${battleId}`);
  }

  // 1. 守方戰前棄守評估
  if (battle.canDefenderPreRetreat && battle.locationNodeId !== null) {
    const retreatNode = strategicAiEngine.decidePreBattleRetreat(
      state,
      battle.id,
      battle.defenderFactionId,
      deriveSeed(seed, 11)
    );
    if (retreatNode && battle.defenderRetreatOptions.includes(retreatNode)) {
      return {
        kind: 'pre_retreat',
        battleId: battle.id,
        retreatToNodeId: retreatNode
      };
    }
  }

  // 2. 抽樣雙方戰術 AI 難度並強制上限為 general（背景 AI 互打不使用元帥）
  const attackerFaction = state.factions[battle.attackerFactionId];
  const defenderFaction = state.factions[battle.defenderFactionId];
  const rawAttackerDiff: AiDifficulty = attackerFaction
    ? tacticalAiEngine.sampleDifficulty(attackerFaction.talentProfile, deriveSeed(seed, 21))
    : 'warrior';
  const rawDefenderDiff: AiDifficulty = defenderFaction
    ? tacticalAiEngine.sampleDifficulty(defenderFaction.talentProfile, deriveSeed(seed, 29))
    : 'warrior';
  const attackerDifficulty = capAiVsAiDifficulty(rawAttackerDiff);
  const defenderDifficulty = capAiVsAiDifficulty(rawDefenderDiff);

  // 3. 雙方迷霧布陣
  let tState = tacticalEngine.createBattleState(battle.battleSetup);
  for (const side of ['attacker', 'defender'] as const) {
    const diff = side === 'attacker' ? attackerDifficulty : defenderDifficulty;
    const plan = tacticalAiEngine.chooseDeployment({
      setup: battle.battleSetup,
      side,
      difficulty: diff,
      seed: deriveSeed(seed, side === 'attacker' ? 37 : 43)
    });
    const submitted = tacticalEngine.submitDeployment(tState, side, plan);
    if (submitted.ok) {
      tState = submitted.value;
    } else {
      const fallback = tacticalEngine.submitDeployment(
        tState,
        side,
        buildFallbackDeployment(tState, side)
      );
      if (!fallback.ok) {
        throw new Error(`背景戰鬥布陣失敗（${side}）：${fallback.error}`);
      }
      tState = fallback.value;
    }
  }

  // 4. 逐回合嚴格迷霧推演至終局
  const maxSafetySteps = battle.battleSetup.maxTurns * 4 + 24;
  const clampedStepBudget = Math.max(8, Math.min(45, stepBudgetMs));
  for (let step = 0; step < maxSafetySteps && tState.phase === 'battle'; step++) {
    const side = tState.activeSide;
    const diff = side === 'attacker' ? attackerDifficulty : defenderDifficulty;
    const obs = tacticalEngine.createFogObservation(tState, side);
    const decision = tacticalAiEngine.chooseAction({
      observation: obs,
      difficulty: diff,
      seed: deriveSeed(seed, 100 + step),
      timeBudgetMs: clampedStepBudget
    });
    let applied = tacticalEngine.applyAction(tState, decision.action);
    if (!applied.ok) {
      applied = tacticalEngine.applyAction(tState, { type: 'skip' });
    }
    if (!applied.ok) {
      throw new Error(`背景戰鬥步進失敗：${applied.error}`);
    }
    tState = applied.value.state;
  }

  const outcome = tState.outcome ?? tacticalEngine.evaluateBattleOutcome(tState);
  if (!outcome) {
    throw new Error(`背景戰鬥未能在安全步數內產生終局結果：${battle.id}`);
  }

  // 5. 若守方敗陣且有多條退路，優先往有醫療站或第一個相鄰友方據點撤退
  let defenderRetreatNodeId: string | undefined;
  if (battle.defenderRetreatOptions.length > 0) {
    defenderRetreatNodeId =
      battle.defenderRetreatOptions.find((id) =>
        state.strongholds[id]?.facilities.includes('medical')
      ) ?? battle.defenderRetreatOptions[0];
  }

  return {
    kind: 'fought',
    battleId: battle.id,
    attackerDifficulty,
    defenderDifficulty,
    outcome,
    defenderRetreatNodeId
  };
}
