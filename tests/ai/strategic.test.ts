import { describe, expect, it } from 'vitest';
import type { CampaignAction, CampaignState } from '../../src/contracts/index.ts';
import { strategicAiEngine as ai } from '../../src/ai/index.ts';
import { campaignEngine as engine } from '../../src/core/campaign/index.ts';
import { DEFAULT_CAMPAIGN_SCENARIO } from '../../src/data/scenarios/defaultScenario.ts';
import { playGame } from '../../tools/ai-arena.ts';
import { act, advance, faction, freeze, node, reload, road, send, start, troop, value } from '../campaign/fixtures.ts';

function planDay(state: CampaignState, id: string, seed = state.day) {
  const actions = ai.planDailyActions(freeze(state), id, seed);
  for (const action of actions) state = value(engine.applyCampaignAction(state, id, action));
  return { actions, state };
}

describe('戰役規劃', () => {
  it('邊境裂隙八日輪流規劃，接壤後才宣戰、隔日進攻並逐場結算', () => {
    let state = engine.createCampaignState(DEFAULT_CAMPAIGN_SCENARIO);
    // 玩家開啟中立走廊；第三日起由雙方 AI 接手真實的相鄰邊境。
    state = act(state, 'player', { type: 'declare_war', targetFactionId: 'neutral' });
    let declared = 0, firstAttack = 0, battles = 0, played = 0;
    const economy = new Set<string>();
    for (let day = 1; day <= 8; day++) {
      expect(state.day).toBe(day);
      if (day === 2) state = send(state, 'player', 'n_west_pass', ['n_amber_mine'], 'U_P7');
      expect(ai.planDailyActions(state, 'neutral', day)).toEqual([]);
      for (const id of (day >= 3 ? ['crimson', 'player'] : ['crimson'])) {
        const before = state;
        const plan = planDay(state, id, day);
        for (const action of plan.actions) {
          economy.add(action.type);
          if (action.type === 'declare_war') {
            expect(before.factions[action.targetFactionId]!.isNeutral).toBe(false);
            if (id === 'crimson' && action.targetFactionId === 'player') declared = day;
          }
          if (id === 'crimson' && action.type === 'dispatch_march' &&
            before.strongholds[action.routeNodeIds[0]!]!.ownerFactionId === 'player') firstAttack ||= day;
        }
        state = plan.state;
      }
      state = advance(state);
      while (state.phase === 'resolving_battles') {
        expect(ai.planDailyActions(state, 'crimson', day)).toEqual([]);
        const b = state.pendingBattles[0]!;
        const retreat = day === 2 && b.locationNodeId === 'n_amber_mine' ? b.defenderRetreatOptions[0] :
          ai.decidePreBattleRetreat(state, b.id, b.defenderFactionId, day);
        if (retreat) state = value(engine.resolvePreBattleRetreat(state, b.id, retreat));
        else {
          const { outcome } = playGame(b.battleSetup, {
            attacker: state.factions[b.attackerFactionId]!.isPlayer ? 'general' : b.assignedAiDifficulty,
            defender: state.factions[b.defenderFactionId]!.isPlayer ? 'general' : b.assignedAiDifficulty
          }, 24);
          state = value(engine.applyBattleOutcome(state, b.id, outcome));
          played++;
        }
        battles++;
      }
      state = reload(state);
    }
    expect(declared).toBeGreaterThan(0);
    expect(firstAttack).toBe(declared + 1);
    expect(battles).toBeGreaterThan(1);
    expect(played).toBeGreaterThan(0);
    for (const type of ['upgrade_economy', 'build_facility', 'recruit_unit', 'dispatch_march']) expect(economy.has(type)).toBe(true);
  });

  it('重傷後送至己方醫療站，原前線留守且已受命單位不重複出發', () => {
    const state = start({ nodes: [node('A', 'blue', { facilities: ['medical'] }), node('B', 'blue'), node('X', 'red')],
      roads: [road('A', 'B'), road('B', 'X')], troops: [troop('hurt', 'blue', 'B', 'spear', 2),
        troop('guard', 'blue', 'B'), troop('x', 'red', 'X')], factions: [faction('blue', 'A'), faction('red', 'X')] });
    const { state: ordered, actions } = planDay(state, 'blue');
    const marches = actions.filter(a => a.type === 'dispatch_march');
    expect(marches).toContainEqual({ type: 'dispatch_march', fromNodeId: 'B', routeNodeIds: ['A'], unitIds: ['hurt'] });
    expect(ordered.units.guard!.activeOrderId).toBeNull();
    const tomorrow = advance(ordered);
    expect(tomorrow.units.hurt).toMatchObject({ locationNodeId: 'A', hp: 2 });
    expect(advance(planDay(tomorrow, 'blue').state).units.hurt!.hp).toBe(5);
    const capital = start({ nodes: [node('A', 'blue'), node('B', 'blue', { facilities: ['medical'] }), node('X', 'red')],
      roads: [road('A', 'B'), road('B', 'X')], troops: [troop('last', 'blue', 'A', 'spear', 2), troop('x', 'red', 'X')],
      factions: [faction('blue', 'A'), faction('red', 'X')] });
    expect(planDay(capital, 'blue').state.units.last!.activeOrderId).toBeNull();
  });

  it('依既有金庫建設缺少的三種設施、均衡招募、投資礦區，資金為零時仍依序合法', () => {
    const options = {
      nodes: [node('A', 'blue', { strongholdType: 'mine' }), node('B', 'blue'), node('X', 'red')],
      roads: [road('A', 'B'), road('B', 'X')], troops: [troop('a', 'blue', 'A', 'shield'), troop('b', 'blue', 'B', 'shield', 3)],
      factions: [faction('blue', 'A'), faction('red', 'X')], peace: true
    };
    const result = planDay(start(options), 'blue');
    const built = result.actions.filter(a => a.type === 'build_facility').map(a => a.facility);
    expect(built.sort()).toEqual(['barracks', 'medical', 'watchtower']);
    expect(result.actions).toContainEqual({ type: 'upgrade_economy', nodeId: 'A' });
    const recruit = result.actions.find(a => a.type === 'recruit_unit');
    expect(recruit).toBeDefined();
    expect(recruit!.unitType).not.toBe('shield');
    const broke = start({ ...options, factions: [{ ...options.factions[0]!, gold: 0 }, options.factions[1]!] });
    expect(planDay(broke, 'blue').state.factions.blue!.gold).toBe(0);
  });

  it('後方部隊向交戰前線集結，拒絕指揮已滅亡勢力', () => {
    const s = start({ nodes: [node('A', 'blue'), node('B', 'blue'), node('X', 'red')],
      roads: [road('A', 'B'), road('B', 'X')], troops: [troop('a', 'blue', 'A'), troop('r', 'blue', 'A'),
        troop('b', 'blue', 'B'), troop('x', 'red', 'X')], factions: [faction('blue', 'A'), faction('red', 'X')] });
    const { actions } = planDay(s, 'blue');
    expect(actions).toContainEqual(expect.objectContaining({ type: 'dispatch_march', fromNodeId: 'A', routeNodeIds: ['B'] }));
    expect(ai.planDailyActions({ ...s, factions: { ...s.factions, blue: { ...s.factions.blue!, eliminated: true } } }, 'blue', 1)).toEqual([]);
  });

  it('迷霧外增加或改編駐軍後，整日所有決策保持相同', () => {
    const initial = engine.createCampaignState(DEFAULT_CAMPAIGN_SCENARIO);
    const visible = new Set(engine.getVisibleNodeIds(initial, 'crimson'));
    const hidden = Object.values(initial.strongholds).find(n => !visible.has(n.id) && n.garrisonUnitIds.length)!;
    const old = initial.units[hidden.garrisonUnitIds[0]!]!;
    const alternate = reload({ ...initial, units: { ...initial.units,
      [old.id]: { ...old, type: 'archer', hp: 1, maxHp: 7 }, extra: { ...old, id: 'extra' } },
      strongholds: { ...initial.strongholds, [hidden.id]: { ...hidden, garrisonUnitIds: [...hidden.garrisonUnitIds, 'extra'] } } });
    const expected = planDay(initial, 'crimson', 2026).actions;
    expect(planDay(alternate, 'crimson', 2026).actions).toEqual(expected);
    const sealed = { ...hidden, get garrisonUnitIds(): readonly string[] { throw new Error('讀取未探明守軍'); } };
    expect(ai.planDailyActions({ ...initial, strongholds: { ...initial.strongholds, [hidden.id]: sealed } }, 'crimson', 2026)).toEqual(expected);
  });
});

function siege(width: number, attackers: number, defenders: number, isolated = false) {
  const target = node('X', 'red');
  const state = start({ nodes: [node('A', 'blue'), { ...target, battleConfig: { ...target.battleConfig, combatWidth: width } },
    node('Y', 'red', { facilities: ['medical'] }), node('Z', 'red')], roads: isolated ? [road('A', 'X')] :
    [road('A', 'X'), road('X', 'Y'), road('X', 'Z'), road('Y', 'Z')], factions: [faction('blue', 'A'), faction('red', 'Z')],
    troops: [...Array.from({ length: attackers }, (_, i) => troop('a' + i, 'blue', 'A')),
      ...Array.from({ length: defenders }, (_, i) => troop('d' + i, 'red', 'X'))] });
  const order: CampaignAction = { type: 'dispatch_march', fromNodeId: 'A', routeNodeIds: ['X'], unitIds: state.strongholds.A!.garrisonUnitIds };
  return advance(act(state, 'blue', order));
}

describe('戰前棄守', () => {
  it('同樣二比一的兵力，寬戰場撤往醫療站，窄關隘選擇留守', () => {
    const open = siege(9, 4, 2);
    const b = open.pendingBattles[0]!;
    expect(ai.decidePreBattleRetreat(open, b.id, 'blue', 4)).toBeNull();
    expect(ai.decidePreBattleRetreat(open, b.id, 'red', 4)).toBe('Y');
    expect(value(engine.resolvePreBattleRetreat(open, b.id, 'Y')).units.d0!.locationNodeId).toBe('Y');
    const narrow = siege(6, 4, 2);
    expect(ai.decidePreBattleRetreat(narrow, narrow.pendingBattles[0]!.id, 'red', 4)).toBeNull();
  });

  it('無路可退即留守；同安全、無醫療站時優先首都', () => {
    const isolated = siege(9, 5, 1, true);
    expect(ai.decidePreBattleRetreat(isolated, isolated.pendingBattles[0]!.id, 'red', 4)).toBeNull();
    const s = siege(9, 5, 1);
    const state = { ...s, strongholds: { ...s.strongholds, Y: { ...s.strongholds.Y!, facilities: [] } } };
    expect(ai.decidePreBattleRetreat(state, state.pendingBattles[0]!.id, 'red', 4)).toBe('Z');
    expect(ai.decidePreBattleRetreat(state, 'unknown', 'red', 4)).toBeNull();
  });
});
