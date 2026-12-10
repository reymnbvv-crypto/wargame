import { describe, expect, it } from 'vitest';
import type { CampaignState } from '../../src/contracts/index.ts';
import { campaignEngine } from '../../src/core/campaign/index.ts';
import { DEFAULT_CAMPAIGN_SCENARIO } from '../../src/data/index.ts';
import {
  capAiVsAiDifficulty,
  getTacticalTimeBudgetMs
} from '../../src/workers/aiProtocol.ts';
import {
  planAiFactionsForDay,
  resolveAiVsAiBattle
} from '../../src/workers/aiSimulation.ts';

function buildCrimsonVsNeutralBattleState(): CampaignState {
  // 讓赤鐵帝國與自由領地直接進入交戰並發動攻城，且將雙方人才權重設為 100% 元帥以驗證上限夾制
  let state = campaignEngine.createCampaignState(DEFAULT_CAMPAIGN_SCENARIO, 4242);
  const decl = campaignEngine.applyCampaignAction(state, 'crimson', {
    type: 'declare_war',
    targetFactionId: 'neutral'
  });
  expect(decl.ok).toBe(true);
  if (!decl.ok) throw new Error(decl.error);
  state = decl.value;

  const day2 = campaignEngine.advanceDayMarches(state);
  expect(day2.ok).toBe(true);
  if (!day2.ok) throw new Error(day2.error);
  state = day2.value;

  // 把雙方 talentProfile 改為 100% marshal 以嚴格驗證背景 AI 互打必定降為 general
  state = {
    ...state,
    factions: {
      ...state.factions,
      crimson: {
        ...state.factions['crimson']!,
        talentProfile: { warrior: 0, general: 0, marshal: 1 }
      },
      neutral: {
        ...state.factions['neutral']!,
        talentProfile: { warrior: 0, general: 0, marshal: 1 }
      }
    }
  };

  // 赤鐵自黑岩礦場（2 兵）進攻自由領地十字商鎮（3 兵），勢均力敵不會戰前棄守
  const northMine = state.strongholds['n_north_mine']!;
  const dispatch = campaignEngine.applyCampaignAction(state, 'crimson', {
    type: 'dispatch_march',
    fromNodeId: 'n_north_mine',
    routeNodeIds: ['n_cross_town'],
    unitIds: [...northMine.garrisonUnitIds]
  });
  expect(dispatch.ok).toBe(true);
  if (!dispatch.ok) throw new Error(dispatch.error);

  const marched = campaignEngine.advanceDayMarches(dispatch.value);
  expect(marched.ok).toBe(true);
  if (!marched.ok) throw new Error(marched.error);
  expect(marched.value.phase).toBe('resolving_battles');
  expect(marched.value.pendingBattles.length).toBe(1);
  return marched.value;
}

describe('AI Worker 協議與背景模擬', () => {
  it('思考預算檔位與背景難度夾制符合鎖定規格', () => {
    expect(getTacticalTimeBudgetMs('warrior', 'standard')).toBe(30);
    expect(getTacticalTimeBudgetMs('general', 'standard')).toBe(90);
    expect(getTacticalTimeBudgetMs('marshal', 'standard')).toBe(240);
    expect(getTacticalTimeBudgetMs('marshal', 'deep')).toBe(500);
    expect(capAiVsAiDifficulty('warrior')).toBe('warrior');
    expect(capAiVsAiDifficulty('general')).toBe('general');
    expect(capAiVsAiDifficulty('marshal')).toBe('general');
  });

  it('planAiFactionsForDay 僅回傳合法指令且可完整套用於戰役狀態', () => {
    let state = campaignEngine.createCampaignState(DEFAULT_CAMPAIGN_SCENARIO, 777);
    const planned = planAiFactionsForDay(state, ['crimson', 'neutral'], 777);
    expect(planned.length).toBe(1);
    expect(planned[0]!.factionId).toBe('crimson');
    for (const action of planned[0]!.actions) {
      const res = campaignEngine.applyCampaignAction(state, 'crimson', action);
      expect(res.ok).toBe(true);
      if (res.ok) state = res.value;
    }
  });

  it('resolveAiVsAiBattle 強制不使用元帥 AI 並產出可寫回戰役的真實戰果', () => {
    const battleState = buildCrimsonVsNeutralBattleState();
    const battle = battleState.pendingBattles[0]!;
    const resolved = resolveAiVsAiBattle(battleState, battle.id, 9911, 14);
    expect(resolved.kind).toBe('fought');
    if (resolved.kind !== 'fought') return;

    // 即使雙方 talentProfile 都是 100% marshal，背景 AI 互打仍強制夾制為 general
    expect(resolved.attackerDifficulty).toBe('general');
    expect(resolved.defenderDifficulty).toBe('general');

    const applied = campaignEngine.applyBattleOutcome(
      battleState,
      battle.id,
      resolved.outcome,
      resolved.defenderRetreatNodeId
    );
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    expect(applied.value.phase).toBe('planning');
    expect(applied.value.day).toBe(battleState.day + 1);
  });

  it('背景 AI vs AI 守方遇壓倒性優勢且有相鄰退路時會執行戰前棄守', () => {
    let state = campaignEngine.createCampaignState(DEFAULT_CAMPAIGN_SCENARIO, 6060);
    const decl = campaignEngine.applyCampaignAction(state, 'crimson', {
      type: 'declare_war',
      targetFactionId: 'neutral'
    });
    expect(decl.ok).toBe(true);
    if (!decl.ok) throw new Error(decl.error);
    state = decl.value;

    // 讓赤鐵從赤鐵要塞城調集全部 5 兵經紅土農莊打僅有 2 兵的自由領地十字商鎮（或紅土農莊支援黑岩礦場先聚兵）
    const day2 = campaignEngine.advanceDayMarches(state);
    expect(day2.ok).toBe(true);
    if (!day2.ok) throw new Error(day2.error);
    state = day2.value;

    // 讓赤鐵在赤鐵要塞城連徵 2 兵並把黑岩礦場＋紅土農莊合流進攻僅剩 1 兵的淺灘渡關（先把十字商鎮守軍改成只剩 1 兵測試棄守）
    const crossNode = state.strongholds['n_cross_town']!;
    const loneUnitId = crossNode.garrisonUnitIds[0]!;
    const removedIds = crossNode.garrisonUnitIds.slice(1);
    const nextUnits = { ...state.units };
    for (const id of removedIds) delete nextUnits[id];
    state = {
      ...state,
      units: nextUnits,
      strongholds: {
        ...state.strongholds,
        n_cross_town: { ...crossNode, garrisonUnitIds: [loneUnitId] }
      }
    };

    const northMineUnits = [...state.strongholds['n_north_mine']!.garrisonUnitIds];
    const northFarmUnits = [...state.strongholds['n_north_farm']!.garrisonUnitIds];
    const d1 = campaignEngine.applyCampaignAction(state, 'crimson', {
      type: 'dispatch_march',
      fromNodeId: 'n_north_mine',
      routeNodeIds: ['n_cross_town'],
      unitIds: northMineUnits
    });
    expect(d1.ok).toBe(true);
    if (!d1.ok) throw new Error(d1.error);
    const d2 = campaignEngine.applyCampaignAction(d1.value, 'crimson', {
      type: 'dispatch_march',
      fromNodeId: 'n_north_farm',
      routeNodeIds: ['n_cross_town'],
      unitIds: northFarmUnits
    });
    expect(d2.ok).toBe(true);
    if (!d2.ok) throw new Error(d2.error);

    const marched = campaignEngine.advanceDayMarches(d2.value);
    expect(marched.ok).toBe(true);
    if (!marched.ok) throw new Error(marched.error);
    const battle = marched.value.pendingBattles[0]!;
    expect(battle.canDefenderPreRetreat).toBe(true);

    const resolved = resolveAiVsAiBattle(marched.value, battle.id, 1314, 14);
    expect(resolved.kind).toBe('pre_retreat');
    if (resolved.kind !== 'pre_retreat') return;
    const retreated = campaignEngine.resolvePreBattleRetreat(
      marched.value,
      battle.id,
      resolved.retreatToNodeId
    );
    expect(retreated.ok).toBe(true);
    if (!retreated.ok) return;
    expect(retreated.value.strongholds['n_cross_town']!.ownerFactionId).toBe('crimson');
    expect(retreated.value.phase).toBe('planning');
  });
});
