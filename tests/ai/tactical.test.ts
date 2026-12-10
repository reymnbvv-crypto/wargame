import { describe, expect, it } from 'vitest';
import { tacticalAiEngine as ai } from '../../src/ai/tactical/index.ts';
import type { AiDifficulty, TacticalBattleState } from '../../src/contracts/index.ts';
import { tacticalEngine as engine } from '../../src/core/tactical/index.ts';
import { arenaSetup, changeHiddenWorld } from '../../tools/ai-arena.ts';
import { battle, p, troop, unit, value } from '../tactical/fixtures.ts';

const levels = ['warrior', 'general', 'marshal'] as const;
function decide(state: TacticalBattleState, difficulty: AiDifficulty, budget = 40) {
  const observation = engine.createFogObservation(state, state.activeSide);
  const decision = ai.chooseAction({ observation, difficulty, seed: 73, timeBudgetMs: budget });
  expect(engine.validateAction(state, state.activeSide, decision.action).ok).toBe(true);
  expect(decision.meta).toMatchObject({ difficulty, elapsedMs: expect.any(Number),
    nodesEvaluated: expect.any(Number), retreatIntent: expect.any(Boolean) });
  return decision;
}

describe('人才與布陣', () => {
  it('按種子重現人才分布，零權重永不命中，全零回退至戰士', () => {
    const profile = { warrior: 1, general: 0, marshal: 3 };
    const sample = () => Array.from({ length: 1024 }, (_, seed) => ai.sampleDifficulty(profile, seed));
    const batch = sample();
    expect(sample()).toEqual(batch);
    expect(batch).not.toContain('general');
    expect(batch.filter(v => v === 'marshal').length / batch.length).toBeCloseTo(0.75, 1);
    for (const difficulty of levels) {
      const single = { warrior: 0, general: 0, marshal: 0, [difficulty]: 2 };
      for (let i = 0; i < 20; i++) expect(ai.sampleDifficulty(single, i)).toBe(difficulty);
    }
    expect(ai.sampleDifficulty({ warrior: 0, general: 0, marshal: 0 }, 77)).toBe('warrior');
  });

  it('窄部署區避水、弓手上高地，保留健康且多兵種的名冊及前後雙旗', () => {
    const base = arenaSetup('wilderness_plain', { width: 10, height: 10 }, 81);
    const zone = base.deploymentZones.attacker;
    const map = base.map.map(row => [...row]);
    for (const spot of zone) map[spot.y]![spot.x] = { terrain: 'plain', elev: 0 };
    map[9]![3] = { terrain: 'hill', elev: 1 };
    map[8]![0] = { terrain: 'water', elev: 0 };
    const setup = { ...base, map, combatWidth: 9, freeFlagCount: { attacker: 2, defender: 2 },
      attackerPool: Array.from({ length: 12 }, (_, i) => {
        const u = base.attackerPool[i % 4]!;
        return { ...u, rosterUnitId: 'r' + i, hp: i >= 9 ? 1 : u.maxHp };
      }) };
    const plan = ai.chooseDeployment({ setup, side: 'attacker', difficulty: 'marshal', seed: 7 });
    expect(engine.validateDeployment(engine.createBattleState(setup), 'attacker', plan).ok).toBe(true);
    expect(plan.selectedUnitIds).toHaveLength(9);
    expect(plan.selectedUnitIds.every(id => Number(id.slice(1)) < 9)).toBe(true);
    expect(plan.flagPlacements[0]!.y).toBeGreaterThan(plan.flagPlacements[1]!.y);
    expect([...plan.placements, ...plan.flagPlacements].some(s => map[s.y]![s.x]!.terrain === 'water')).toBe(false);
    expect(plan.placements.some(s => map[s.y]![s.x]!.elev === 1 &&
      setup.attackerPool.find(u => u.rosterUnitId === s.rosterUnitId)!.type === 'archer')).toBe(true);
    const limited = { ...setup, deploymentZones: { ...setup.deploymentZones, attacker: zone.slice(0, 4) } };
    const fewer = ai.chooseDeployment({ side: 'attacker', setup: limited, difficulty: 'general', seed: 0 });
    expect(fewer.selectedUnitIds).toHaveLength(2);
    expect(engine.validateDeployment(engine.createBattleState(limited), 'attacker', fewer).ok).toBe(true);
  });
});

describe('只從觀測決定落子', () => {
  it.each(levels)('%s 的攻守視角在真實暗子移位、改血量與換兵種後皆相同', difficulty => {
    const initial = battle([troop('a', 'shield', 4, 5), troop('rear-a', 'archer', 0, 9)],
      [troop('d', 'spear', 5, 5), troop('rear-d', 'cavalry', 9, 0)],
      { attackerFlags: [p(1, 9)], defenderFlags: [p(8, 0)] });
    for (const state of [initial, value(engine.applyAction(initial, { type: 'skip' })).state]) {
      const obs = engine.createFogObservation(state, state.activeSide);
      expect(obs.vision.detectedEnemyIds.length).toBeGreaterThan(0);
      const alternate = changeHiddenWorld(state, obs)!;
      expect(alternate).not.toBeNull();
      const before = state.units.find(u => u.side !== state.activeSide && !u.isFreeFlag && !obs.vision.detectedEnemyIds.includes(u.id))!;
      const after = alternate.units.find(u => u.id === before.id)!;
      expect([after.x, after.y]).not.toEqual([before.x, before.y]);
      expect(after.hp).not.toBe(before.hp);
      expect(after.type).not.toBe(before.type);
      expect(engine.createFogObservation(alternate, state.activeSide)).toEqual(obs);
      expect(decide(state, difficulty).action).toEqual(decide(alternate, difficulty).action);
    }
  });

  it.each(levels)('%s 的追擊只會選受阻棋子的合法攻擊或跳過', difficulty => {
    const initial = battle([troop('runner', 'cavalry', 1, 4)], [troop('hidden', 'shield', 4, 5),
      troop('target', 'archer', 5, 3)], { terrain: [[4, 5, 'forest']] });
    const unitId = unit(initial, 'runner').id;
    const state = value(engine.applyAction(initial, { type: 'move', unitId,
      path: [p(1, 4), p(2, 4), p(3, 4), p(4, 4), p(5, 4)] })).state;
    expect(state.pendingPostMove?.unitId).toBe(unitId);
    const decision = decide(state, difficulty);
    expect(decision.action.type === 'skip' || decision.action.type === 'stand_attack' && decision.action.unitId === unitId).toBe(true);
  });

  it.each(levels)('%s 選擇水中低防目標，並替輕騎保留乾地衝鋒', difficulty => {
    const archery = battle([troop('bow', 'archer', 4, 5)],
      [troop('wet', 'spear', 2, 5), troop('dry', 'spear', 6, 5)], { terrain: [[2, 5, 'water']] });
    expect(decide(archery, difficulty).action).toMatchObject({ targetId: unit(archery, 'wet').id });
    const charge = battle([troop('horse', 'cavalry', 2, 2)], [troop('shield', 'shield', 4, 4)],
      { terrain: [[3, 4, 'water']] });
    const action = decide(charge, difficulty).action;
    expect(action.type).toBe('move_attack');
    if (action.type !== 'move_attack') throw new Error('此棋局有可用的破盾衝鋒。');
    const end = action.path[action.path.length - 1]!;
    expect(charge.setup.map[end.y]![end.x]!.terrain).toBe('plain');
    expect(value(engine.applyAction(charge, action)).omniscientEvents).toContainEqual(
      expect.objectContaining({ kind: 'combat', shattered: true }));
  });

  it.each(['general', 'marshal'] as const)('%s 遇到必敗局面會把殘兵撤出並保留血量', difficulty => {
    const state = battle([troop('wounded', 'spear', 4, 5, 1)], [troop('d1', 'shield', 4, 4),
      troop('d2', 'spear', 5, 5), troop('d3', 'archer', 6, 5)], { attackerFlags: [p(3, 5)] });
    const decision = decide(state, difficulty);
    expect(decision.action).toEqual({ type: 'retreat', unitId: unit(state, 'wounded').id });
    expect(decision.meta?.retreatIntent).toBe(true);
    expect(value(engine.applyAction(state, decision.action)).state.outcome?.retreatedRosterUnits.attacker[0]?.hp).toBe(1);
  });

  it('預算為零仍能合法換手，增加預算後元帥確實多搜尋後續棋步', () => {
    const state = battle([troop('horse', 'cavalry', 4, 4), troop('bow', 'archer', 2, 4)],
      [troop('shield', 'shield', 4, 6), troop('spear', 'spear', 5, 4)]);
    expect(decide(state, 'marshal', 0).action).toEqual({ type: 'skip' });
    expect(decide(state, 'marshal', 1).meta!.nodesEvaluated).toBe(1);
    const quick = decide(state, 'marshal', 4);
    const deep = decide(state, 'marshal', 70);
    expect(deep.meta!.nodesEvaluated!).toBeGreaterThan(quick.meta!.nodesEvaluated!);
  });

  it('元帥引導區外殘兵回到旗手駐守的部署區，再選擇撤離', () => {
    let state = battle([troop('hurt', 'spear', 3, 8, 2)], [troop('d1', 'shield', 4, 5), troop('d2', 'shield', 2, 5),
      troop('d3', 'archer', 6, 4)], { attackerFlags: [p(1, 7)] });
    const unitId = unit(state, 'hurt').id;
    state = value(engine.applyAction(state, { type: 'move', unitId, path: [p(3, 8), p(3, 7), p(3, 6)] })).state;
    state = value(engine.applyAction(state, { type: 'skip' })).state;
    const fallback = decide(state, 'marshal');
    expect(fallback.meta?.retreatIntent).toBe(true);
    state = value(engine.applyAction(state, fallback.action)).state;
    expect(unit(state, 'hurt')).toMatchObject(p(3, 8));
    state = value(engine.applyAction(state, { type: 'skip' })).state;
    expect(decide(state, 'marshal').action).toEqual({ type: 'retreat', unitId });
  });

  it('滿血孤軍面對已探明的四倍兵力也會保全主力', () => {
    const state = battle([troop('last', 'spear', 4, 5)], [troop('d1', 'shield', 4, 4),
      troop('d2', 'spear', 5, 5), troop('d3', 'shield', 6, 5), troop('d4', 'spear', 4, 6)],
    { attackerFlags: [p(3, 5)] });
    const decision = decide(state, 'marshal');
    expect(decision.action).toEqual({ type: 'retreat', unitId: unit(state, 'last').id });
    expect(decision.meta?.retreatIntent).toBe(true);
  });

  it('雙方同血時元帥在最後一手登高，觸發實際高地決勝', () => {
    let state = battle([troop('a', 'spear', 1, 8)], [troop('d', 'spear', 8, 1)], { terrain: [[7, 1, 'hill']] });
    while (state.turn < state.setup.maxTurns) state = value(engine.applyAction(state, { type: 'skip' })).state;
    const final = value(engine.applyAction(state, decide(state, 'marshal').action)).state;
    expect(final.outcome).toMatchObject({ winner: 'defender', reason: 'turn_limit_hills' });
  });
});
