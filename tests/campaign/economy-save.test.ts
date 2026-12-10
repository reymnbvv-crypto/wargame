import { describe, expect, it } from 'vitest';
import { campaignEngine as engine } from '../../src/core/campaign/index.ts';
import { act, advance, faction, freeze, node, reload, road, send, start, troop, value } from './fixtures.ts';

describe('日終醫療、財政與勝負', () => {
  it('日終只治療靜駐的傷兵，保留行軍、撤離與滿血例外，次日重新計算資格', () => {
    const s = start({ nodes: [node('A', 'blue'), node('B', 'blue', { facilities: ['medical'] }),
      node('X', 'red'), node('Y', 'red', { facilities: ['medical'] }), node('C', 'green'), node('N', 'neutral')],
      troops: [troop('mover', 'blue', 'A', 'shield', 2), troop('marcher', 'blue', 'B'), troop('stay', 'blue', 'B', 'spear', 4),
        troop('x', 'red', 'X', 'shield', 4), troop('rest', 'red', 'Y', 'spear', 9), troop('full', 'red', 'Y')] });
    const orders = send(send(s, 'blue', 'A', ['B'], 'mover'), 'blue', 'B', ['X'], 'marcher');
    const pending = advance(orders);
    expect(pending.units.stay!.hp).toBe(4);
    const b = pending.pendingBattles[0]!;
    const settle = (input: typeof pending) => value(engine.resolvePreBattleRetreat(input, b.id, 'Y'));
    const done = settle(reload(pending));
    expect(done).toEqual(settle(freeze(pending)));
    expect(done.units.mover!.hp).toBe(2);
    expect(done.units.stay!.hp).toBe(7);
    expect(done.units.x).toMatchObject({ locationNodeId: 'Y', hp: 4 });
    expect(done.units.rest!.hp).toBe(10);
    expect(done.units.full!.hp).toBe(10);
    expect(done.ledger.find(l => l.factionId === 'blue')!.healedUnitCount).toBe(1);
    expect(done.ledger.find(l => l.factionId === 'red')!.healedUnitCount).toBe(1);
    const next = advance(reload(done));
    expect(next.units.mover!.hp).toBe(5);
    expect(next.units.x!.hp).toBe(7);
  });

  it('首都供應線只穿越己方領地，孤立稅收逐城取整，金援隨產業、聲望與外交而變', () => {
    const map = (bridge: string, capital: string, peace: boolean) => start({
      nodes: [node('A', capital, { strongholdType: 'farm' }), node('B', bridge, { strongholdType: 'pass' }),
        node('C', 'blue'), node('R', 'red')],
      roads: [road('A', 'B'), road('B', 'C'), road('B', 'R')], troops: [], peace,
      factions: [faction('blue', 'A'), faction('red', 'R')]
    });
    const cut = map('red', 'blue', true);
    const connected = map('blue', 'blue', true);
    const lost = map('red', 'red', true);
    const forecast = engine.computeFundingPreview(cut, 'blue');
    expect(forecast).toMatchObject({ baseCrisisAid: 57, performanceModifier: 0, supplyAndDiplomacyModifier: 0, totalAid: 57 });
    expect(forecast.notes.join('')).toContain('孤立');
    const entry = (s: typeof cut) => advance(s).ledger.find(l => l.factionId === 'blue')!;
    expect(entry(cut)).toMatchObject({ industryIncome: 52, funding: forecast, endingGold: 2000 + 52 + 57 });
    expect(entry(connected).industryIncome).toBe(30 + 10 + 45);
    expect(engine.computeFundingPreview(connected, 'blue').baseCrisisAid).toBeLessThan(forecast.baseCrisisAid);
    expect(entry(lost)).toMatchObject({ industryIncome: 22, funding: { baseCrisisAid: 65, supplyAndDiplomacyModifier: -15 } });
    const atWar = map('red', 'blue', false);
    expect(engine.computeFundingPreview(atWar, 'blue').totalAid).toBe(57 + 15);
    const upgraded = act(cut, 'blue', { type: 'upgrade_economy', nodeId: 'A' });
    expect(engine.computeFundingPreview(upgraded, 'blue').baseCrisisAid).toBeLessThan(57);
  });

  it('玩家滅亡即結束，當日日報保留，尚存的中立勢力不阻礙主要勢力獲勝', () => {
    const s = start({ nodes: [node('A', 'blue'), node('R', 'red'), node('N', 'neutral')],
      roads: [road('A', 'R'), road('R', 'N')], troops: [troop('r', 'red', 'R')],
      factions: [faction('blue', 'A'), faction('red', 'R'), faction('neutral', 'N')] });
    const result = advance(send(s, 'red', 'R', ['A'], 'r'));
    expect(result).toMatchObject({ day: 2, phase: 'game_over', winnerFactionId: 'red' });
    expect(result.factions.blue!.eliminated).toBe(true);
    expect(result.factions.neutral!.eliminated).toBe(false);
    expect(result.ledger.filter(l => l.factionId === 'blue')).toHaveLength(1);
    expect(engine.applyCampaignAction(result, 'red', { type: 'upgrade_economy', nodeId: 'R' }).ok).toBe(false);
    expect(reload(result)).toEqual(result);
  });

  it('多個主要勢力仍存時，玩家最後的首都易主可判給實際佔領者', () => {
    let s = start({ nodes: [node('A', 'blue'), node('R', 'red'), node('C', 'green')], roads: [road('C', 'A')],
      troops: [troop('c', 'green', 'C')], factions: [faction('blue', 'A'), faction('red', 'R'), faction('green', 'C')] });
    s = advance(send(s, 'green', 'C', ['A'], 'c'));
    expect(s).toMatchObject({ phase: 'game_over', winnerFactionId: 'green' });
    expect(s.factions.red!.eliminated).toBe(false);
  });
});

describe('戰役存檔與重播', () => {
  it('包含當日支出、外交倒數、多日訂單、日報與待決棋盤的存檔可逐步重播', () => {
    let s = act(start({ peace: true }), 'blue', { type: 'build_facility', nodeId: 'A', facility: 'medical' });
    s = act(s, 'blue', { type: 'declare_war', targetFactionId: 'red' });
    s = send(s, 'blue', 'A', ['B', 'X'], 'a');
    const planned = engine.serializeCampaign(s);
    expect(JSON.parse(planned)).toEqual(s);
    expect(reload(s)).toEqual(s);
    const day2 = advance(reload(s));
    expect(day2).toEqual(advance(s));
    expect(day2.ledger.find(l => l.factionId === 'blue')!.expenses).toBe(90);
    expect(Object.values(day2.marchOrders)[0]).toMatchObject({ fromNodeId: 'B', nextNodeId: 'X' });
    expect(engine.getDiplomacyStatus(day2, 'red', 'blue')).toBe('at_war');
    expect(engine.serializeCampaign(reload(day2))).toBe(engine.serializeCampaign(day2));
    const pending = advance(reload(day2));
    expect(pending).toEqual(advance(day2));
    const b = pending.pendingBattles[0]!;
    const end = value(engine.resolvePreBattleRetreat(pending, b.id, 'Y'));
    expect(value(engine.resolvePreBattleRetreat(reload(pending), b.id, 'Y'))).toEqual(end);
    expect(reload(end)).toEqual(end);
    expect(engine.serializeCampaign(s)).toBe(planned);
  });

  it.each(['{', 'null', '[]', '{}', 'false', '{"schemaVersion":1}', '{"schemaVersion":2}'])(
    '無效 JSON 或缺少必要欄位時回傳錯誤（%s）', json => {
      expect(engine.deserializeCampaign(json)).toMatchObject({ ok: false, error: expect.any(String) });
    });

  it('拒絕損壞的索引、非整數血量、缺欄位日報與無效的待決戰場', () => {
    const s = start();
    const day = advance(s);
    const ordered = send(s, 'blue', 'A', ['X'], 'a');
    const pending = advance(ordered);
    const b = pending.pendingBattles[0]!;
    for (const bad of [
      { ...s, schemaVersion: 1 }, { ...s, ledger: undefined }, { ...s, strongholds: [] },
      { ...s, factions: { blue: { ...s.factions.blue, talentProfile: { warrior: -1 } } } },
      { ...s, units: { ...s.units, a: { ...s.units.a, hp: 3.5 } } },
      { ...s, strongholds: { ...s.strongholds, A: { ...s.strongholds.A, garrisonUnitIds: ['x'] } } },
      { ...s, roads: { bad: { ...s.roads['A-X'], id: 'bad', toNodeId: 'unknown' } } },
      { ...day, ledger: [{ ...day.ledger[0], funding: {} }] },
      { ...ordered, marchOrders: {} }, { ...ordered, dayActivity: { accounts: null } },
      { ...pending, phase: 'planning' }, { ...pending, pendingBattles: [] },
      { ...pending, pendingBattles: [{ ...b, attackerUnitIds: ['y'] }] },
      { ...pending, pendingBattles: [{ ...b, battleSetup: { ...b.battleSetup, map: [] } }] },
      { ...pending, pendingBattles: [{ ...b, battleSetup: { ...b.battleSetup, maxTurns: 3 } }] },
      { ...pending, pendingBattles: [{ ...b, battleSetup: { ...b.battleSetup, freeFlagCount: { attacker: 2, defender: 1 } } }] },
      { ...pending, pendingBattles: [{ ...b, defenderRetreatOptions: ['N'] }] }
    ]) expect(engine.deserializeCampaign(JSON.stringify(bad))).toMatchObject({ ok: false, error: expect.any(String) });
  });
});
