import { describe, expect, it } from 'vitest';
import { campaignEngine as engine } from '../../src/core/campaign/index.ts';
import { computeFloatingTurnLimit, computeFreeFlagCount } from '../../src/core/tactical/index.ts';
import { generateBattleMap } from '../../src/data/battleMaps.ts';
import { act, advance, atTurnLimit, faction, freeze, node, reload, road, send, start, troop, value } from './fixtures.ts';

describe('同步抵達與攻城', () => {
  it('兩路合流打同一城，先到的友方增援納入守軍，只產生一場戰棋', () => {
    let s = send(start(), 'blue', 'B', ['X'], 'b');
    s = send(s, 'blue', 'A', ['X'], 'a');
    s = send(s, 'red', 'Y', ['X'], 'y');
    const pending = advance(freeze(s));
    expect(advance(s)).toEqual(pending);
    expect(pending).toMatchObject({ day: 1, phase: 'resolving_battles', marchOrders: {}, ledger: [] });
    expect(pending.pendingBattles).toHaveLength(1);
    const b = pending.pendingBattles[0]!;
    expect(b).toMatchObject({ attackerOriginNodeId: 'A', locationNodeId: 'X', attackerUnitIds: ['a', 'b'],
      defenderUnitIds: ['x', 'y'], kind: 'stronghold_assault', day: 1, assignedAiDifficulty: 'marshal',
      canDefenderPreRetreat: true, defenderRetreatOptions: ['Y'] });
    expect(b.battleSetup.attackerPool.map(u => u.rosterUnitId)).toEqual(['a', 'b']);
    expect(b.battleSetup.defenderPool.map(u => u.rosterUnitId)).toEqual(['x', 'y']);
    expect(pending.strongholds.A!.garrisonUnitIds).toEqual([]);
    expect(pending.strongholds.B!.garrisonUnitIds).toEqual([]);
    expect(engine.resolvePreBattleRetreat(pending, b.id, 'A').ok).toBe(false);
    const next = value(engine.resolvePreBattleRetreat(reload(pending), b.id, 'Y'));
    expect(next.strongholds.X).toMatchObject({ ownerFactionId: 'blue', garrisonUnitIds: ['a', 'b'] });
    expect(next.strongholds.Y!.garrisonUnitIds).toEqual(['x', 'y']);
    expect(next.units.y).toMatchObject({ locationNodeId: 'Y', hp: 10, battlesFought: 0 });
    expect(next).toMatchObject({ phase: 'planning', day: 2, pendingBattles: [] });
    expect(engine.resolvePreBattleRetreat(next, b.id, 'Y').ok).toBe(false);
    expect(reload(next)).toEqual(next);
  });

  it('守軍同日調往後方，進城時守備為零就直接佔領', () => {
    let s = send(start(), 'blue', 'A', ['X'], 'a');
    s = send(s, 'red', 'X', ['Y'], 'x');
    const next = advance(s);
    expect(next).toMatchObject({ day: 2, phase: 'planning', pendingBattles: [] });
    expect(next.strongholds.X).toMatchObject({ ownerFactionId: 'blue', garrisonUnitIds: ['a'] });
    expect(next.units.x!.locationNodeId).toBe('Y');
    expect(next.units.a!.battlesFought).toBe(0);
    expect(next.ledger.find(l => l.factionId === 'blue')!.battleSpoils).toBe(0);
  });

  it('最後一條退路在同日失守，包圍中的守軍無法戰前棄守', () => {
    let s = start({ troops: [troop('a', 'blue', 'A'), troop('x', 'red', 'X'), troop('c', 'green', 'C')] });
    s = send(s, 'blue', 'A', ['X'], 'a');
    s = send(s, 'green', 'C', ['Y'], 'c');
    const pending = advance(s);
    expect(pending.strongholds.Y!.ownerFactionId).toBe('green');
    const b = pending.pendingBattles[0]!;
    expect(b).toMatchObject({ canDefenderPreRetreat: false, defenderRetreatOptions: [] });
    expect(engine.resolvePreBattleRetreat(pending, b.id, 'Y').ok).toBe(false);
  });

  it('兩個敵對攻方同日抵達，後一場沿用先前結算的新守軍和領地', () => {
    let s = send(start(), 'green', 'C', ['X'], 'c');
    s = send(s, 'blue', 'A', ['X'], 'a');
    const first = advance(s);
    const initial = first.pendingBattles[0]!;
    expect(first.pendingBattles).toHaveLength(1);
    expect(initial.attackerFactionId).toBe('blue');
    const second = value(engine.resolvePreBattleRetreat(reload(first), initial.id, 'Y'));
    expect(second.day).toBe(1);
    expect(second.pendingBattles).toHaveLength(1);
    const follow = second.pendingBattles[0]!;
    expect(follow).toMatchObject({ attackerFactionId: 'green', defenderFactionId: 'blue', defenderUnitIds: ['a'] });
    const done = value(engine.resolvePreBattleRetreat(reload(second), follow.id, 'A'));
    expect(done).toMatchObject({ phase: 'planning', day: 2 });
    expect(done.strongholds.X).toMatchObject({ ownerFactionId: 'green', garrisonUnitIds: ['c'] });
    expect(done.units.a!.locationNodeId).toBe('A');
    expect(done.units.x!.locationNodeId).toBe('Y');
    expect(done.ledger).toHaveLength(4);
  });
});

describe('道路迎頭遭遇戰', () => {
  it('同路雙向多隊合併，使用道路地圖、寬度與敵方人才，戰後雙方回起點', () => {
    let s = start({ troops: [troop('a1', 'blue', 'A'), troop('a2', 'blue', 'A'), troop('x', 'red', 'X', 'spear', 4)] });
    s = send(s, 'red', 'X', ['A'], 'x');
    s = send(s, 'blue', 'A', ['X'], 'a2');
    s = send(s, 'blue', 'A', ['X'], 'a1');
    const pending = advance(s);
    expect(pending.pendingBattles).toHaveLength(1);
    const b = pending.pendingBattles[0]!;
    expect(b).toMatchObject({ kind: 'road_encounter', locationNodeId: null, roadId: 'A-X', attackerOriginNodeId: 'A',
      defenderOriginNodeId: 'X', attackerUnitIds: ['a1', 'a2'], defenderUnitIds: ['x'],
      canDefenderPreRetreat: false, defenderRetreatOptions: [], assignedAiDifficulty: 'marshal' });
    const setup = b.battleSetup;
    const { dimensions, combatWidth, mapTemplateId } = s.roads['A-X']!.encounterBattleConfig;
    expect(setup).toMatchObject({ dimensions, combatWidth, maxTurns: computeFloatingTurnLimit(dimensions),
      freeFlagCount: { attacker: computeFreeFlagCount(combatWidth), defender: computeFreeFlagCount(combatWidth) } });
    expect(setup.map).toEqual(generateBattleMap(mapTemplateId, dimensions, setup.seed).map);
    expect(setup.map.flat().some(c => c.terrain === 'water')).toBe(true);
    expect(engine.resolvePreBattleRetreat(pending, b.id, 'Y').ok).toBe(false);
    const outcome = atTurnLimit(b, ['a1'], ['x']);
    expect(outcome.winner).toBe('attacker');
    const done = value(engine.applyBattleOutcome(reload(pending), b.id, outcome));
    expect(done.strongholds.A).toMatchObject({ ownerFactionId: 'blue', garrisonUnitIds: ['a1', 'a2'] });
    expect(done.strongholds.X).toMatchObject({ ownerFactionId: 'red', garrisonUnitIds: ['x'] });
    expect(done.units.x).toMatchObject({ hp: 4, locationNodeId: 'X', battlesFought: 1 });
    expect(done.factions.blue!.reputationScore).toBe(56);
    expect(done.ledger.find(l => l.factionId === 'blue')!.battleSpoils).toBe(43);
    expect(reload(done)).toEqual(done);
  });

  it('玩家守城時從攻方人才抽樣，同種子可重播，零權重檔位不會被抽中', () => {
    const build = (seed: number) => {
      const s = start({ factions: [
        { ...faction('red', 'Y'), talentProfile: { warrior: 8, general: 2, marshal: 0 } },
        faction('blue', 'A'), faction('green', 'C'), faction('neutral', 'N')
      ] });
      return advance(send({ ...s, seed }, 'red', 'X', ['A'], 'x')).pendingBattles[0]!;
    };
    expect(build(0)).toEqual(build(0));
    const levels = new Set(Array.from({ length: 40 }, (_, seed) => build(seed).assignedAiDifficulty));
    expect(levels).toEqual(new Set(['warrior', 'general']));
  });

  it('道路部隊出城後原據點同日被第三方佔領，存讀後退回己方領地', () => {
    let s = start({ nodes: [node('A', 'blue'), node('B', 'blue'), node('X', 'red'), node('C', 'green')],
      roads: [road('A', 'B'), road('A', 'X'), road('C', 'A')], factions: [faction('blue', 'A'), faction('red', 'X'), faction('green', 'C')],
      troops: [troop('a', 'blue', 'A'), troop('x', 'red', 'X'), troop('c', 'green', 'C')] });
    s = send(s, 'blue', 'A', ['X'], 'a');
    s = send(s, 'red', 'X', ['A'], 'x');
    s = send(s, 'green', 'C', ['A'], 'c');
    const pending = reload(advance(s));
    expect(pending.strongholds.A).toMatchObject({ ownerFactionId: 'green', garrisonUnitIds: ['c'] });
    const b = pending.pendingBattles[0]!;
    const done = value(engine.applyBattleOutcome(pending, b.id, atTurnLimit(b, ['a'], ['x'])));
    expect(done.strongholds.B!.garrisonUnitIds).toEqual(['a']);
    expect(done.units.a!.locationNodeId).toBe('B');
    expect(reload(done)).toEqual(done);
  });

  it('駐軍與行軍訂單在守方撤離時同步改寫', () => {
    const nodes = [node('A', 'blue'), node('X', 'red'), node('Y', 'red'), node('Z', 'red')];
    const roads = [road('A', 'X'), road('X', 'Y'), road('X', 'Z')];
    let s = start({ nodes, roads, troops: [troop('a', 'blue', 'A'), troop('y', 'red', 'Y')],
      factions: [faction('blue', 'A'), faction('red', 'Y')] });
    s = send(s, 'red', 'Y', ['X', 'Z'], 'y');
    s = send(s, 'blue', 'A', ['X'], 'a');
    const pending = advance(s);
    const b = pending.pendingBattles[0]!;
    expect(pending.units.y!.activeOrderId).not.toBeNull();
    const done = value(engine.resolvePreBattleRetreat(reload(pending), b.id, 'Z'));
    expect(done.units.y).toMatchObject({ locationNodeId: 'Z', activeOrderId: null });
    expect(done.marchOrders).toEqual({});
    expect(engine.applyCampaignAction(done, 'red', { type: 'dispatch_march', fromNodeId: 'Z',
      routeNodeIds: ['X'], unitIds: ['y'] }).ok).toBe(true);
    const ordered = act(done, 'red', { type: 'dispatch_march', fromNodeId: 'Z', routeNodeIds: ['X'], unitIds: ['y'] });
    expect(reload(ordered)).toEqual(ordered);
  });
});
