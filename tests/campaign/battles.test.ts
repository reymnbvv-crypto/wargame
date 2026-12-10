import { describe, expect, it } from 'vitest';
import type { TacticalAction, TacticalBattleOutcome, TacticalBattleState } from '../../src/contracts/index.ts';
import { campaignEngine as engine } from '../../src/core/campaign/index.ts';
import { tacticalEngine as tactics } from '../../src/core/tactical/index.ts';
import { advance, atTurnLimit, deploy, faction, freeze, node, reload, road, send, start, troop, value } from './fixtures.ts';

function finishWithSkips(state: TacticalBattleState): TacticalBattleOutcome {
  for (let i = state.turn; i <= state.setup.maxTurns; i++) state = value(tactics.applyAction(state, { type: 'skip' })).state;
  if (!state.outcome) throw new Error('戰棋應已完成結算。');
  return state.outcome;
}

describe('戰棋實戰結果回寫', () => {
  it('走完同一張戰役生成的棋盤，回寫擊破軍旗、永久戰損、受傷與待命名冊', () => {
    const s = start({
      nodes: [node('A', 'blue'), node('B', 'blue'), node('X', 'red', { facilities: ['medical'] }),
        node('Y', 'red', { facilities: ['medical'] }), node('C', 'green'), node('N', 'neutral')],
      troops: [troop('a', 'blue', 'A', 'archer'), troop('ar', 'blue', 'A', 'spear', 6),
        troop('x', 'red', 'X', 'spear', 1), troop('z', 'red', 'X', 'shield', 3), troop('r', 'red', 'X', 'cavalry', 4)]
    });
    const pending = advance(send(s, 'blue', 'A', ['X'], 'a', 'ar'));
    const b = pending.pendingBattles[0]!;
    let field = deploy(b, ['a'], ['x', 'z']);
    const play = (action: TacticalAction) => { field = value(tactics.applyAction(field, action)).state; };
    const skip = () => play({ type: 'skip' });
    const moveTo = (x: number, y: number, targetId?: string) => {
      const obs = tactics.createFogObservation(field, 'attacker');
      const path = tactics.computeReachable(obs, 'A_U1').get([x, y].join(','))!.path;
      play(targetId ? { type: 'move_attack', unitId: 'A_U1', path, targetId } : { type: 'move', unitId: 'A_U1', path });
      if (field.activeSide === 'defender') skip();
    };
    for (const [x, y] of [[2, 8], [2, 6], [2, 5], [2, 4], [2, 3], [2, 2]] as const) moveTo(x, y);
    moveTo(3, 2, 'D_F1');
    for (let i = 0; i < 2; i++) {
      play({ type: 'stand_attack', unitId: 'A_U1', targetId: 'D_F1' });
      skip();
    }
    moveTo(2, 1);
    play({ type: 'stand_attack', unitId: 'A_U1', targetId: 'D_U1' });
    play({ type: 'stand_attack', unitId: 'D_U2', targetId: 'A_U1' });
    const outcome = finishWithSkips(field);
    expect(outcome).toMatchObject({ winner: 'attacker', reason: 'turn_limit_hp', fallenFreeFlags: { defender: 1 },
      fallenRosterUnitIds: { defender: ['x'] } });
    const wounded = outcome.survivingRosterUnits.attacker[0]!.hp;
    expect(wounded).toBeGreaterThan(0);
    expect(wounded).toBeLessThan(s.units.a!.hp);
    expect(outcome.retreatedRosterUnits.defender.map(u => u.rosterUnitId)).toEqual(['z']);
    const done = value(engine.applyBattleOutcome(freeze(reload(pending)), b.id, freeze(outcome), 'Y'));
    expect(done).toMatchObject({ day: 2, phase: 'planning', pendingBattles: [] });
    expect(done.units.x).toBeUndefined();
    expect(Object.values(done.strongholds).some(n => n.garrisonUnitIds.includes('x'))).toBe(false);
    expect(done.strongholds.X).toMatchObject({ ownerFactionId: 'blue', garrisonUnitIds: ['a', 'ar'] });
    expect(done.units.a).toMatchObject({ hp: wounded, battlesFought: 1, locationNodeId: 'X' });
    expect(done.units.ar).toMatchObject({ hp: 6, battlesFought: 0, locationNodeId: 'X' });
    expect(done.units.z).toMatchObject({ hp: 3, battlesFought: 1, locationNodeId: 'Y' });
    expect(done.units.r).toMatchObject({ hp: 4, battlesFought: 0, locationNodeId: 'Y' });
    expect(done.factions.red!.reputationScore).toBe(50 - 5 - 8);
    expect(done.factions.blue!.reputationScore).toBe(56);
    expect(done.ledger.find(l => l.factionId === 'blue')!.battleSpoils).toBe(35 + 2 * 8);
    expect(engine.computeFundingPreview(done, 'red').performanceModifier).toBe(-10);
    expect(engine.computeFundingPreview(done, 'red').totalAid).toBeLessThan(engine.computeFundingPreview({
      ...done, factions: { ...done.factions, red: { ...done.factions.red!, reputationScore: 45 } }
    }, 'red').totalAid);
    expect(engine.applyBattleOutcome(done, b.id, outcome).ok).toBe(false);
    expect(reload(done)).toEqual(done);
  });

  it.each([{ defenderHp: 8, winner: 'defender' }, { defenderHp: 4, winner: 'draw' }])(
    '守方血量 $defenderHp 時由 $winner 結算，守軍留城、攻方全隊返回',
    ({ defenderHp, winner }) => {
      const s = start({ troops: [troop('a', 'blue', 'A', 'spear', 4), troop('ar', 'blue', 'A'),
        troop('d', 'red', 'X', 'spear', defenderHp), troop('dr', 'red', 'X', 'cavalry', 5)] });
      const pending = advance(send(s, 'blue', 'A', ['X'], 'a', 'ar'));
      const b = pending.pendingBattles[0]!;
      const outcome = atTurnLimit(b, ['a'], ['d']);
      expect(outcome.winner).toBe(winner);
      const done = value(engine.applyBattleOutcome(pending, b.id, outcome));
      expect(done.strongholds.X).toMatchObject({ ownerFactionId: 'red', garrisonUnitIds: ['d', 'dr'] });
      expect(done.strongholds.A!.garrisonUnitIds).toEqual(['a', 'ar']);
      expect(done.units.ar!.battlesFought).toBe(0);
      expect(done.units.dr).toMatchObject({ hp: 5, battlesFought: 0 });
      expect(done.factions.red!.reputationScore).toBe(winner === 'draw' ? 50 : 56);
    });

  it.each(['attacker', 'defender'] as const)('獲勝的 %s 也須分開安置局中已撤退單位', side => {
    const s = start({ troops: [troop('a', 'blue', 'A', 'spear', side === 'attacker' ? 9 : 1), troop('ar', 'blue', 'A'),
      troop('d', 'red', 'X', 'spear', side === 'defender' ? 9 : 1), troop('dr', 'red', 'X')] });
    const pending = advance(send(s, 'blue', 'A', ['X'], 'a', 'ar'));
    const b = pending.pendingBattles[0]!;
    let field = deploy(b, side === 'attacker' ? ['a', 'ar'] : ['a'], side === 'defender' ? ['d', 'dr'] : ['d']);
    if (side === 'defender') field = value(tactics.applyAction(field, { type: 'skip' })).state;
    field = value(tactics.applyAction(field, { type: 'retreat', unitId: side === 'attacker' ? 'A_U2' : 'D_U2' })).state;
    const outcome = finishWithSkips(field);
    expect(outcome.winner).toBe(side);
    const done = value(engine.applyBattleOutcome(pending, b.id, outcome));
    expect(done.units[side === 'attacker' ? 'ar' : 'dr']).toMatchObject({
      locationNodeId: side === 'attacker' ? 'A' : 'Y', battlesFought: 1
    });
    expect(done.units[side === 'attacker' ? 'a' : 'd']!.locationNodeId).toBe('X');
  });

  it.each([true, false])('守方無退路時依仍持有的首都安置，是否持有首都為 %s', hasCapital => {
    const nodes = [node('A', 'blue'), node('X', 'red'), ...(hasCapital ? [node('Y', 'red')] : [])];
    const s = start({ nodes, roads: [road('A', 'X')], factions: [faction('blue', 'A'), faction('red', hasCapital ? 'Y' : 'X')],
      troops: [troop('a', 'blue', 'A'), troop('d', 'red', 'X', 'spear', 4)] });
    const pending = advance(send(s, 'blue', 'A', ['X'], 'a'));
    const b = pending.pendingBattles[0]!;
    expect(b.canDefenderPreRetreat).toBe(false);
    const outcome = atTurnLimit(b, ['a'], ['d']);
    expect(engine.applyBattleOutcome(pending, b.id, outcome, 'A').ok).toBe(false);
    const done = value(engine.applyBattleOutcome(pending, b.id, outcome));
    if (hasCapital) {
      expect(done.units.d).toMatchObject({ hp: 4, locationNodeId: 'Y' });
      expect(done.phase).toBe('planning');
    } else {
      expect(done.units.d).toBeUndefined();
      expect(done.factions.red!.eliminated).toBe(true);
      expect(done).toMatchObject({ phase: 'game_over', winnerFactionId: 'blue' });
      expect(engine.advanceDayMarches(done).ok).toBe(false);
    }
    expect(reload(done)).toEqual(done);
  });

  it('拒絕外場名冊、不完整戰損、重複回報與超額旗損', () => {
    const pending = freeze(advance(send(start(), 'blue', 'A', ['X'], 'a')));
    const b = pending.pendingBattles[0]!;
    const outcome = atTurnLimit(b, ['a'], ['x']);
    for (const invalid of [
      { ...outcome, fallenRosterUnitIds: { ...outcome.fallenRosterUnitIds, defender: ['c'] } },
      { ...outcome, retreatedRosterUnits: { attacker: [], defender: [] } },
      { ...outcome, survivingRosterUnits: { ...outcome.survivingRosterUnits, attacker: outcome.retreatedRosterUnits.attacker } },
      { ...outcome, fallenFreeFlags: { attacker: 100, defender: 0 } }
    ]) expect(engine.applyBattleOutcome(pending, b.id, invalid).ok).toBe(false);
    expect(engine.applyBattleOutcome(pending, 'other', outcome).ok).toBe(false);
    expect(pending.units.c!.hp).toBe(10);
    expect(pending.pendingBattles).toHaveLength(1);
  });
});
