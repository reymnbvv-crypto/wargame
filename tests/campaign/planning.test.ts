import { describe, expect, it } from 'vitest';
import type { CampaignAction, CampaignState, StrongholdType } from '../../src/contracts/index.ts';
import { campaignEngine as engine } from '../../src/core/campaign/index.ts';
import { DEFAULT_CAMPAIGN_SCENARIO } from '../../src/data/scenarios/defaultScenario.ts';
import { FACILITY_DEFS, getStrongholdDailyIncome, getUpgradeEconomyCost, STRONGHOLD_DEFS } from '../../src/data/strongholds.ts';
import { UNIT_DEFS } from '../../src/data/units.ts';
import { act, advance, faction, freeze, node, reload, road, scenario, send, start, troop } from './fixtures.ts';

const rejected = (state: CampaignState, action: CampaignAction, factionId = 'blue') =>
  expect(engine.applyCampaignAction(state, factionId, action).ok).toBe(false);

describe('開局、外交與指揮權', () => {
  it('可從凍結的邊境裂隙建局，棋子、道路設定與設施皆為獨立快照', () => {
    const original = freeze(structuredClone(DEFAULT_CAMPAIGN_SCENARIO));
    const s = engine.createCampaignState(original, 0);
    expect(s).toMatchObject({ scenarioId: original.id, schemaVersion: 2, seed: 0, day: 1, phase: 'planning',
      winnerFactionId: null, nextIdCounter: 1, pendingBattles: [], marchOrders: {}, ledger: [] });
    expect(Object.keys(s.strongholds)).toHaveLength(12);
    expect(Object.keys(s.roads)).toHaveLength(19);
    expect(Object.keys(s.factions)).toHaveLength(3);
    expect(s.factions.player!.talentProfile).not.toBe(original.factions[0]!.talentProfile);
    expect(s.strongholds.n_silver_town!.facilities).not.toBe(original.strongholds[0]!.facilities);
    expect(s.roads.r_01!.encounterBattleConfig.dimensions).not.toBe(original.roads[0]!.encounterBattleConfig.dimensions);
    expect(s.units.U_P1).not.toBe(original.initialUnits[0]);
    const tomorrow = advance(freeze(s));
    expect(tomorrow.ledger).toHaveLength(3);
    expect(s.factions.player!.gold).toBe(180);
    expect(reload(tomorrow)).toEqual(tomorrow);
  });

  it('四勢力配對互不干涉，宣戰與進攻間須經一次日終結算', () => {
    const s = start({ peace: true });
    const attack: CampaignAction = { type: 'dispatch_march', fromNodeId: 'A', routeNodeIds: ['X'], unitIds: ['a'] };
    rejected(s, attack);
    const declared = act(freeze(s), 'blue', { type: 'declare_war', targetFactionId: 'red' });
    expect(engine.getDiplomacyStatus(declared, 'red', 'blue')).toBe('war_declared');
    expect(declared.diplomacy.find(r => r.declaredBy)).toEqual({ factionA: 'blue', factionB: 'red',
      status: 'war_declared', declaredBy: 'blue', declaredOnDay: 1, warStartsOnDay: 2 });
    expect(engine.canAttackFactionToday(declared, 'blue', 'red')).toBe(false);
    rejected(declared, attack);
    rejected(declared, { type: 'declare_war', targetFactionId: 'red' });
    rejected(s, { type: 'declare_war', targetFactionId: 'blue' });
    const day2 = advance(reload(declared));
    expect(day2.diplomacy.every(r => r.factionA < r.factionB)).toBe(true);
    expect(engine.getDiplomacyStatus(day2, 'blue', 'blue')).toBe('peace');
    expect(engine.canAttackFactionToday(day2, 'red', 'blue')).toBe(true);
    expect(engine.canAttackFactionToday(day2, 'green', 'blue')).toBe(false);
    expect(day2.ledger).toHaveLength(4);
    expect(day2.ledger.find(l => l.factionId === 'blue')!.funding.supplyAndDiplomacyModifier).toBe(0);
    expect(engine.computeFundingPreview(day2, 'blue').supplyAndDiplomacyModifier).toBe(15);
    const pending = advance(act(day2, 'blue', attack));
    expect(pending.pendingBattles[0]).toMatchObject({ kind: 'stronghold_assault', day: 2, locationNodeId: 'X' });
    expect(engine.advanceDayMarches(pending).ok).toBe(false);
    rejected(pending, { type: 'upgrade_economy', nodeId: 'A' });
  });
  it('劇本可省略和平配對，首次宣戰時才建立資料', () => {
    const s = engine.createCampaignState({ ...scenario(), initialDiplomacy: [] });
    expect(engine.getDiplomacyStatus(s, 'green', 'red')).toBe('peace');
    const next = act(s, 'red', { type: 'declare_war', targetFactionId: 'green' });
    expect(next.diplomacy).toHaveLength(1);
    expect(next.diplomacy[0]).toMatchObject({ factionA: 'green', factionB: 'red', declaredBy: 'red' });
  });
});

describe('立即內政與偵察', () => {
  it.each<StrongholdType>(['farm', 'mine', 'town', 'pass'])('%s 升級即時扣款、增產，到頂拒絕', type => {
    let s = start({ nodes: [node('A', 'blue', { strongholdType: type }), node('X', 'red')],
      roads: [road('A', 'X')], troops: [], factions: [faction('blue', 'A'), faction('red', 'X')] });
    let expenses = 0;
    while (s.strongholds.A!.economyLevel < STRONGHOLD_DEFS[type].maxEconomyLevel) {
      const level = s.strongholds.A!.economyLevel;
      expenses += getUpgradeEconomyCost(type, level)!;
      s = act(freeze(s), 'blue', { type: 'upgrade_economy', nodeId: 'A' });
      expect(s.strongholds.A!.economyLevel).toBe(level + 1);
      expect(s.factions.blue!.gold).toBe(2000 - expenses);
    }
    rejected(s, { type: 'upgrade_economy', nodeId: 'A' });
    const day = advance(s).ledger.find(l => l.factionId === 'blue')!;
    expect(day.expenses).toBe(expenses);
    expect(day.industryIncome).toBe(getStrongholdDailyIncome(type, STRONGHOLD_DEFS[type].maxEconomyLevel));
    expect(day.endingGold).toBe(2000 - expenses + day.industryIncome + day.funding.totalAid);
  });

  it('醫療站、徵兵所與瞭望哨各占一槽，招募使用唯一名冊編號', () => {
    let s = start({ troops: [troop('unit-1', 'blue', 'A')] });
    const recruit: CampaignAction = { type: 'recruit_unit', nodeId: 'A', unitType: 'cavalry' };
    rejected(s, recruit);
    rejected(s, { type: 'build_facility', nodeId: 'X', facility: 'medical' });
    for (const facility of ['barracks', 'medical', 'watchtower'] as const) {
      s = act(freeze(s), 'blue', { type: 'build_facility', facility, nodeId: 'A' });
      rejected(s, { type: 'build_facility', facility, nodeId: 'A' });
    }
    s = act(s, 'blue', recruit);
    const r = Object.values(s.units).find(u => u.id !== 'unit-1')!;
    expect(r).toMatchObject({ type: 'cavalry', hp: UNIT_DEFS.cavalry.maxHp, maxHp: UNIT_DEFS.cavalry.maxHp,
      factionId: 'blue', locationNodeId: 'A', activeOrderId: null, battlesFought: 0 });
    expect(s.strongholds.A!.garrisonUnitIds).toEqual(['unit-1', r.id]);
    expect(s.factions.blue!.gold).toBe(2000 - FACILITY_DEFS.barracks.buildCost - FACILITY_DEFS.medical.buildCost -
      FACILITY_DEFS.watchtower.buildCost - UNIT_DEFS.cavalry.recruitCost!);
    const tiny = start({ nodes: [node('A', 'blue', { facilitySlots: 1, facilities: ['medical'] })], roads: [], troops: [],
      factions: [faction('blue', 'A')] });
    rejected(tiny, { type: 'build_facility', nodeId: 'A', facility: 'watchtower' });
  });

  it('經費不足的指令均不改動名冊、金庫、計數器與設施', () => {
    const s = freeze(start({ nodes: [node('A', 'blue', { facilities: ['barracks'] })], roads: [], troops: [],
      factions: [{ ...faction('blue', 'A'), gold: 0 }] }));
    const before = JSON.stringify(s);
    rejected(s, { type: 'upgrade_economy', nodeId: 'A' });
    rejected(s, { type: 'build_facility', nodeId: 'A', facility: 'medical' });
    rejected(s, { type: 'recruit_unit', nodeId: 'A', unitType: 'archer' });
    expect(JSON.stringify(s)).toBe(before);
  });

  it('瞭望哨把視野從一跳擴至兩跳，相連道路與多個觀測點不會重複計數', () => {
    const s = start();
    expect(engine.getVisibleNodeIds(s, 'blue')).toEqual(['A', 'B', 'X']);
    const tower = act(s, 'blue', { type: 'build_facility', nodeId: 'A', facility: 'watchtower' });
    expect(engine.getVisibleNodeIds(tower, 'blue')).toEqual(['A', 'B', 'C', 'X', 'Y']);
    expect(engine.getVisibleNodeIds(tower, 'neutral')).toEqual(['C', 'N']);
  });
});

describe('規劃與多日行軍', () => {
  it('拒絕空隊、重複、外軍、外城、無道路、敵方中繼與重複派遣', () => {
    const s = start();
    for (const [fromNodeId, routeNodeIds, unitIds] of [
      ['A', ['B'], []], ['A', ['B'], ['a', 'a']], ['A', ['B'], ['x']], ['X', ['A'], ['x']],
      ['A', [], ['a']], ['A', ['N'], ['a']], ['A', ['X', 'Y'], ['a']], ['A', ['B'], ['missing']]
    ] as const) rejected(s, { type: 'dispatch_march', fromNodeId, routeNodeIds, unitIds });
    const sent = send(s, 'blue', 'A', ['B'], 'a');
    rejected(sent, { type: 'dispatch_march', fromNodeId: 'A', routeNodeIds: ['B'], unitIds: ['a'] });
    const id = sent.units.a!.activeOrderId!;
    rejected(sent, { type: 'cancel_or_reroute_march', orderId: id, newRouteNodeIds: null }, 'red');
    rejected(sent, { type: 'cancel_or_reroute_march', orderId: id, newRouteNodeIds: ['Y'] });
  });

  it('改道沿用同一命令，每日走一跳，抵達中繼點可取消或折返', () => {
    const sent = send(start(), 'blue', 'A', ['X'], 'a');
    const id = sent.units.a!.activeOrderId!;
    const rerouted = act(sent, 'blue', { type: 'cancel_or_reroute_march', orderId: id, newRouteNodeIds: ['B', 'X'] });
    const midway = advance(reload(rerouted));
    expect(midway).toMatchObject({ phase: 'planning', day: 2 });
    expect(midway.marchOrders[id]).toMatchObject({ fromNodeId: 'B', nextNodeId: 'X', remainingRoute: [], roadId: 'B-X', issuedOnDay: 1 });
    expect(midway.strongholds.B!.garrisonUnitIds).toContain('a');
    expect(midway.strongholds.A!.garrisonUnitIds).not.toContain('a');
    const cancel = act(freeze(midway), 'blue', { type: 'cancel_or_reroute_march', orderId: id, newRouteNodeIds: null });
    expect(cancel.marchOrders).toEqual({});
    expect(cancel.units.a).toMatchObject({ locationNodeId: 'B', activeOrderId: null });
    const home = advance(act(midway, 'blue', { type: 'cancel_or_reroute_march', orderId: id, newRouteNodeIds: ['A'] }));
    expect(home.units.a).toMatchObject({ locationNodeId: 'A', activeOrderId: null });
    expect(advance(midway).pendingBattles[0]!.locationNodeId).toBe('X');
  });

  it('預排遠端目的地仍須於實際跨境當日確認外交，遇和平駐軍就停留', () => {
    const midway = advance(send(start({ peace: true }), 'blue', 'A', ['B', 'X'], 'a'));
    const day3 = advance(midway);
    expect(day3.phase).toBe('planning');
    expect(day3.units.a).toMatchObject({ locationNodeId: 'B', activeOrderId: null });
    expect(day3.strongholds.X!.ownerFactionId).toBe('red');
  });
});
