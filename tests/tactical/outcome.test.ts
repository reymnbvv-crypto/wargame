import { describe, expect, it } from 'vitest';
import type { TacticalBattleState } from '../../src/contracts/index.ts';
import { generateBattleMap } from '../../src/data/battleMaps.ts';
import { tacticalEngine as e } from '../../src/core/tactical/index.ts';
import { battle, flag, p, troop, unit, value, type ScenarioOptions } from './fixtures.ts';

function playToLimit(state: TacticalBattleState) {
  for (let turn = state.turn; turn <= state.setup.maxTurns; turn++) {
    expect(state.phase).toBe('battle');
    expect(e.evaluateBattleOutcome(state)).toBeNull();
    state = value(e.applyAction(state, { type: 'skip' })).state;
  }
  expect(state.phase).toBe('finished');
  expect(state.turn).toBe(state.setup.maxTurns + 1);
  expect(state.outcome!.turnsElapsed).toBe(state.setup.maxTurns);
  expect(e.evaluateBattleOutcome(state)).toEqual(state.outcome);
  expect(e.generateLegalActions(e.createFogObservation(state, state.activeSide))).toEqual([]);
  expect(e.applyAction(state, { type: 'skip' }).ok).toBe(false);
  return state.outcome!;
}

describe('部署區撤退與旗手陣亡', () => {
  it('旗手離區使撤退失效，回到部署區後最後一名非旗手可帶殘血撤離', () => {
    const original = battle([troop('wounded', 'spear', 1, 8, 3)], [troop('enemy', 'spear', 8, 1)]);
    const f = flag(original, 'attacker'), u = unit(original, 'wounded');
    const retreat = { type: 'retreat', unitId: u.id } as const;
    expect(e.canUnitRetreat(e.createFogObservation(original, 'attacker'), f.id)).toBe(false);
    expect(e.validateAction(original, 'attacker', { type: 'retreat', unitId: f.id }).ok).toBe(false);
    const away = value(e.applyAction(original, { type: 'move', unitId: f.id, path: [p(0, 9), p(0, 8)] })).state;
    const noCover = value(e.applyAction(away, { type: 'skip' })).state;
    const view = e.createFogObservation(noCover, 'attacker');
    expect(view.canRetreatNow).toBe(false);
    expect(e.canUnitRetreat(view, u.id)).toBe(false);
    expect(e.validateAction(noCover, 'attacker', retreat).ok).toBe(false);
    const returned = value(e.applyAction(noCover, { type: 'move', unitId: f.id, path: [p(0, 8), p(0, 9)] })).state;
    const canLeave = value(e.applyAction(returned, { type: 'skip' })).state;
    expect(e.canUnitRetreat(e.createFogObservation(canLeave, 'attacker'), u.id)).toBe(true);
    const result = value(e.applyAction(canLeave, retreat));
    expect(result.eventsBySide.attacker).toContainEqual({ kind: 'unit_retreated', unitId: u.id, side: 'attacker', from: p(1, 8) });
    expect(result.state).toMatchObject({ phase: 'finished', activeSide: 'defender', outcome: {
      reason: 'retreat', winner: 'defender', turnsElapsed: 5, survivingRosterUnits: { attacker: [] },
      retreatedRosterUnits: { attacker: [{ rosterUnitId: 'wounded', type: 'spear', hp: 3, maxHp: 10 }] }
    } });
    expect(unit(result.state, 'wounded')).toMatchObject({ alive: true, retreated: true, hp: 3 });
    const finished = e.createFogObservation(result.state, 'attacker');
    expect(finished.ownRetreatedCount).toBe(1);
    expect(finished.visibleUnits.filter(piece => piece.side === 'attacker')).toEqual([flag(result.state, 'attacker')]);
    expect(unit(original, 'wounded').retreated).toBe(false);
  });

  it('兩旗有一名留守即可掩護，已離開部署區的士兵仍不可撤退', () => {
    let state = battle([troop('one', 'spear', 2, 8), troop('two', 'spear', 3, 8)], [troop('enemy', 'shield', 6, 1)], { combatWidth: 9 });
    const firstFlag = flag(state, 'attacker');
    state = value(e.applyAction(state, { type: 'move', unitId: firstFlag.id, path: [p(0, 9), p(0, 8)] })).state;
    state = value(e.applyAction(state, { type: 'skip' })).state;
    const one = unit(state, 'one'), two = unit(state, 'two');
    expect(e.canUnitRetreat(e.createFogObservation(state, 'attacker'), one.id)).toBe(true);
    state = value(e.applyAction(state, { type: 'move', unitId: one.id, path: [p(2, 8), p(2, 7)] })).state;
    state = value(e.applyAction(state, { type: 'skip' })).state;
    const view = e.createFogObservation(state, 'attacker');
    expect(view.canRetreatNow).toBe(true);
    expect(e.canUnitRetreat(view, one.id)).toBe(false);
    expect(e.canUnitRetreat(view, two.id)).toBe(true);
    const left = value(e.applyAction(state, { type: 'retreat', unitId: two.id })).state;
    expect(left).toMatchObject({ phase: 'battle', activeSide: 'defender', outcome: null });
  });

  it('射倒免費旗手會關閉撤退通道並記入戰損；仍有常規兵力時繼續對局', () => {
    let state = battle([troop('bow', 'archer', 4, 4)], [troop('guard', 'spear', 8, 7)], {
      defenderFlags: [p(4, 1)], terrain: [[4, 4, 'hill'], [4, 1, 'water']]
    });
    const targetId = flag(state, 'defender').id, guard = unit(state, 'guard');
    const attack = { type: 'stand_attack', unitId: unit(state, 'bow').id, targetId } as const;
    state = value(e.applyAction(state, attack)).state;
    expect(e.canUnitRetreat(e.createFogObservation(state, 'defender'), guard.id)).toBe(true);
    state = value(e.applyAction(state, { type: 'skip' })).state;
    const kill = value(e.applyAction(state, attack));
    expect(kill.omniscientEvents).toContainEqual({ kind: 'flag_fallen', unitId: targetId, side: 'defender', at: p(4, 1) });
    expect(kill.state).toMatchObject({ phase: 'battle', activeSide: 'defender', outcome: null });
    expect(e.validateAction(kill.state, 'defender', { type: 'retreat', unitId: guard.id }).ok).toBe(false);
    const outcome = playToLimit(kill.state);
    expect(outcome.fallenFreeFlags).toEqual({ attacker: 0, defender: 1 });
    expect(outcome.fallenRosterUnitIds.defender).toEqual([]);
    expect(outcome.retreatedRosterUnits.defender.map(u => u.rosterUnitId)).toEqual(['guard']);
  });
});

describe('回合上限與戰役名冊', () => {
  it('20×20 正式戰場在第 200 手結束後才決算', () => {
    const board = generateBattleMap('wilderness_river', { width: 20, height: 20 }, 19);
    const s = battle([troop('a', 'spear', 2, 19)], [troop('d', 'spear', 2, 0)], { board });
    expect(playToLimit(s)).toMatchObject({ turnsElapsed: 200, reason: 'turn_limit_draw' });
  });
  it('實打到第 120 手後按 HP 裁決，保留傷勢、陣亡、未上場與主動／自動撤離互斥', () => {
    let state = battle([troop('bow', 'archer', 4, 4), troop('guard', 'spear', 1, 8, 9)],
      [troop('dead', 'spear', 4, 2, 1), troop('runner', 'spear', 8, 1, 4), troop('withdraw', 'spear', 6, 1, 3)], {
        attackerReserves: [troop('a-reserve', 'archer', 0, 0, 5)],
        defenderReserves: [troop('d-reserve', 'cavalry', 0, 0, 6)]
      });
    state = value(e.applyAction(state, {
      type: 'stand_attack', unitId: unit(state, 'bow').id, targetId: unit(state, 'dead').id
    })).state;
    state = value(e.applyAction(state, { type: 'retreat', unitId: unit(state, 'withdraw').id })).state;
    const outcome = playToLimit(state);
    expect(outcome).toMatchObject({ winner: 'attacker', reason: 'turn_limit_hp', fallenFreeFlags: { attacker: 0, defender: 0 } });
    expect(outcome.survivingRosterUnits).toEqual({
      attacker: [{ rosterUnitId: 'bow', type: 'archer', hp: 7, maxHp: 7 }, { rosterUnitId: 'guard', type: 'spear', hp: 9, maxHp: 10 }],
      defender: []
    });
    expect(outcome.retreatedRosterUnits).toEqual({ attacker: [], defender: [
      { rosterUnitId: 'runner', type: 'spear', hp: 4, maxHp: 10 }, { rosterUnitId: 'withdraw', type: 'spear', hp: 3, maxHp: 10 }
    ] });
    expect(outcome.fallenRosterUnitIds).toEqual({ attacker: [], defender: ['dead'] });
    expect(outcome.reserveRosterUnits).toEqual({ attacker: [{ rosterUnitId: 'a-reserve', type: 'archer', hp: 5, maxHp: 7 }],
      defender: [{ rosterUnitId: 'd-reserve', type: 'cavalry', hp: 6, maxHp: 9 }] });
  });
  it.each(['attacker', 'defender', 'draw'] as const)('同血量比較高地，結果為 %s，平手由守方留守', winner => {
    const terrain: ScenarioOptions['terrain'] = winner === 'attacker' ? [[0, 9, 'hill']] :
      winner === 'defender' ? [[9, 0, 'hill']] : [];
    const state = battle([troop('a', 'spear', 1, 8)], [troop('d', 'spear', 8, 1)], { terrain });
    const result = playToLimit(state);
    expect(result.winner).toBe(winner);
    expect(result.reason).toBe(winner === 'draw' ? 'turn_limit_draw' : 'turn_limit_hills');
    const stays = winner === 'attacker' ? 'attacker' : 'defender';
    const leaves = stays === 'attacker' ? 'defender' : 'attacker';
    expect(result.survivingRosterUnits[stays]).toEqual(stays === 'attacker' ? state.setup.attackerPool : state.setup.defenderPool);
    expect(result.survivingRosterUnits[leaves]).toEqual([]);
    expect(result.retreatedRosterUnits[stays]).toEqual([]);
    expect(result.retreatedRosterUnits[leaves]).toEqual(leaves === 'attacker' ? state.setup.attackerPool : state.setup.defenderPool);
  });
  it('雙方場上都只剩旗手即全殲平手，優先於回合上限', () => {
    const s = battle([troop('a', 'spear', 1, 8)], [troop('d', 'spear', 8, 1)]);
    const spent = { ...s, turn: s.setup.maxTurns + 1,
      units: s.units.map(u => u.isFreeFlag ? u : { ...u, alive: false, hp: 0 }) };
    expect(e.evaluateBattleOutcome(spent)).toMatchObject({ winner: 'draw', reason: 'annihilation',
      fallenRosterUnitIds: { attacker: ['a'], defender: ['d'] }, fallenFreeFlags: { attacker: 0, defender: 0 } });
  });
});
