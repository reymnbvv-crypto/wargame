import { describe, expect, it } from 'vitest';
import type { BattleSide, TacticalBattleState } from '../../src/contracts/index.ts';
import { tacticalEngine as e } from '../../src/core/tactical/index.ts';
import { battle, flag, p, troop, unit, value, type ScenarioOptions } from './fixtures.ts';

describe('共享視野及 DDA', () => {
  function vision(terrain: ScenarioOptions['terrain']) {
    return e.computeVision(battle([troop('scout', 'cavalry', 1, 1)], [troop('guard', 'spear', 8, 8)],
      { terrain }), 'attacker');
  }
  it('低地只可相鄰仰望；高地延伸視野且可越低林，另一座高地會遮住後方低地', () => {
    expect(vision([[2, 1, 'hill'], [3, 1, 'hill']]).tileVisible[1]!.slice(2, 5)).toEqual([true, false, false]);
    expect(vision([[1, 1, 'hill'], [2, 1, 'forest'], [3, 1, 'water']]).tileVisible[1]![6]).toBe(true);
    expect(vision([[2, 1, 'water']]).tileVisible[1]![6]).toBe(false);
    const ridge = vision([[1, 1, 'hill'], [3, 1, 'hill'], [5, 1, 'hill']]);
    expect(ridge.tileVisible[1]!.slice(3, 6)).toEqual([true, false, true]);
  });
  it('正好經過格角時雙側都阻擋才封縫，斜線後續經過的格角也適用', () => {
    expect(vision([[2, 1, 'forest'], [1, 2, 'hill']]).tileVisible[2]![2]).toBe(false);
    expect(vision([[2, 1, 'forest'], [1, 2, 'water']]).tileVisible[2]![2]).toBe(true);
    expect(vision([[3, 2, 'forest'], [2, 3, 'forest']]).tileVisible[3]![3]).toBe(false);
  });
  it('水面不擋低地射線，水中敵軍可見；遠林看得到地格但藏得住棋子', () => {
    function at(x: number, y: number, terrain: 'water' | 'forest') {
      const state = battle([troop('scout', 'cavalry', 1, 1)], [troop('enemy', 'spear', x, y)],
        { terrain: [[2, 1, 'water'], [x, y, terrain]] });
      return { view: e.createFogObservation(state, 'attacker'), enemy: unit(state, 'enemy').id };
    }
    const water = at(4, 1, 'water');
    expect(water.view.vision.tileVisible[1]![4]).toBe(true);
    expect(water.view.vision.forestReveal[1]![4]).toBe(false);
    expect(water.view.vision.detectedEnemyIds).toContain(water.enemy);
    const near = at(3, 1, 'forest'), far = at(3, 2, 'forest');
    expect(near.view.vision.forestReveal[1]![3]).toBe(true);
    expect(near.view.vision.detectedEnemyIds).toContain(near.enemy);
    expect(far.view.vision.tileVisible[2]![3]).toBe(true);
    expect(far.view.vision.detectedEnemyIds).not.toContain(far.enemy);
    expect(far.view.visibleUnits.map(u => u.id)).not.toContain(far.enemy);
  });
});

describe('雙向迷霧事件', () => {
  it.each<BattleSide>(['attacker', 'defender'])('%s 無法從觀測、動作或驗證結果區分迷霧外的兩種盤面', side => {
    let state = battle([troop('a', 'cavalry', 1, 8)], [troop('d', 'spear', 8, 1)]);
    // 先讓敵方在迷霧中走一步，再比較其餘條件相同的兩個隱藏世界。
    if (side === 'attacker') state = value(e.applyAction(state, { type: 'skip' })).state;
    const enemy = unit(state, side === 'attacker' ? 'd' : 'a');
    const own = unit(state, side === 'attacker' ? 'a' : 'd');
    const path = [p(enemy.x, enemy.y), p(enemy.x, enemy.y + (side === 'attacker' ? 1 : -1))];
    const move = value(e.applyAction(state, { type: 'move', unitId: enemy.id, path }));
    expect(move.eventsBySide[side]).toEqual([]);
    const changed = { ...move.state, units: move.state.units.map(u =>
      u.id === enemy.id ? { ...u, x: 5, hp: 1, type: 'archer' as const } : u) };
    const before = e.createFogObservation(move.state, side);
    const after = e.createFogObservation(changed, side);
    expect(before.vision.detectedEnemyIds).toEqual([]);
    expect(after).toEqual(before);
    expect(e.generateLegalActions(after)).toEqual(e.generateLegalActions(before));
    const guess = { type: 'stand_attack', unitId: own.id, targetId: enemy.id } as const;
    const rejected = e.validateAction(changed, side, guess);
    expect(rejected.ok).toBe(false);
    expect(rejected).toEqual(e.validateAction(move.state, side, { ...guess, targetId: 'absent' }));
  });

  it('暗箭保留傷害，遮蔽攻方 ID 與座標；存讀檔及之後探明該格也不會回填舊事件', () => {
    const state = battle([troop('bow', 'archer', 3, 4)], [troop('victim', 'spear', 6, 4)],
      { terrain: [[3, 4, 'forest']] });
    const bow = unit(state, 'bow'), victim = unit(state, 'victim');
    const action = { type: 'stand_attack', unitId: bow.id, targetId: victim.id } as const;
    const hit = value(e.applyAction(state, action));
    const hidden = { kind: 'combat', attackerId: null, attackerPos: null, targetId: victim.id, damage: 4 };
    expect(hit.eventsBySide.defender).toHaveLength(1);
    expect(hit.eventsBySide.defender[0]).toMatchObject(hidden);
    expect(hit.omniscientEvents[0]).toMatchObject({ attackerId: bow.id, attackerPos: p(3, 4) });
    expect(e.createFogObservation(hit.state, 'defender').recentEvents[0]).toMatchObject(hidden);
    const loaded: TacticalBattleState = JSON.parse(JSON.stringify(hit.state));
    const scout = value(e.applyAction(loaded, { type: 'move', unitId: victim.id, path: [p(6, 4), p(5, 4)] }));
    const view = e.createFogObservation(scout.state, 'defender');
    expect(view.vision.detectedEnemyIds).toContain(bow.id);
    expect(view.recentEvents[0]).toMatchObject(hidden);
    const legacy: TacticalBattleState = JSON.parse(JSON.stringify(scout.state,
      (key, field) => key === 'witnessedEvents' ? undefined : field));
    expect(e.createFogObservation(legacy, 'defender').recentEvents).toEqual(view.recentEvents);
  });

  it('敵軍從迷霧進入可見格，觀測不會帶出上一格的敵軍座標', () => {
    const state = battle([troop('runner', 'cavalry', 1, 4)], [troop('guard', 'spear', 5, 4)]);
    const runner = unit(state, 'runner');
    const result = value(e.applyAction(state, {
      type: 'move', unitId: runner.id, path: [p(1, 4), p(2, 4), p(3, 4)]
    }));
    expect(e.createFogObservation(result.state, 'defender').vision.detectedEnemyIds).toContain(runner.id);
    expect(result.omniscientEvents).toHaveLength(1);
    expect(result.eventsBySide.defender).toEqual([]);
    expect(e.createFogObservation(result.state, 'defender').recentEvents).toEqual([]);
  });
});

describe('目擊事件的戰報', () => {
  it('看見常規單位陣亡後，攻方戰報保留致命一擊', () => {
    const state = battle([troop('bow', 'archer', 3, 4)], [troop('guard', 'spear', 5, 4, 1)]);
    const unitId = unit(state, 'bow').id, targetId = unit(state, 'guard').id;
    const kill = value(e.applyAction(state, { type: 'stand_attack', unitId, targetId }));
    expect(kill.eventsBySide.attacker).toMatchObject([{ kind: 'combat', attackerId: unitId, targetId, targetDefeated: true }]);
    const view = e.createFogObservation(kill.state, 'attacker');
    expect(view.vision.detectedEnemyIds).not.toContain(targetId);
    expect(view.recentEvents).toEqual(kill.eventsBySide.attacker);
  });

  it('看見免費旗手陣亡後，先前命中、最後一擊與倒旗事件仍依序保留', () => {
    const state = battle([troop('bow', 'archer', 4, 4)], [troop('guard', 'spear', 8, 7)], {
      defenderFlags: [p(4, 1)], terrain: [[4, 4, 'hill'], [4, 1, 'water']]
    });
    const targetId = flag(state, 'defender').id;
    const shot = { type: 'stand_attack', unitId: unit(state, 'bow').id, targetId } as const;
    const first = value(e.applyAction(state, shot));
    const skip = value(e.applyAction(first.state, { type: 'skip' }));
    const kill = value(e.applyAction(skip.state, shot));
    expect(kill.eventsBySide.attacker).toMatchObject([
      { kind: 'combat', targetId, targetDefeated: true },
      { kind: 'flag_fallen', unitId: targetId, at: p(4, 1) }
    ]);
    const view = e.createFogObservation(kill.state, 'attacker');
    expect(view.vision.detectedEnemyIds).not.toContain(targetId);
    expect(view.recentEvents).toEqual([...first.eventsBySide.attacker, ...skip.eventsBySide.attacker, ...kill.eventsBySide.attacker]);
  });

  it('守方目擊敵軍撤出部署區後，戰報保留撤離位置', () => {
    const state = battle([troop('runner', 'spear', 4, 4)], [troop('guard', 'spear', 6, 4)]);
    const unitId = unit(state, 'runner').id;
    const retreat = value(e.applyAction(state, { type: 'retreat', unitId }));
    expect(retreat.eventsBySide.defender).toEqual([{ kind: 'unit_retreated', unitId, side: 'attacker', from: p(4, 4) }]);
    const view = e.createFogObservation(retreat.state, 'defender');
    expect(view.vision.detectedEnemyIds).not.toContain(unitId);
    expect(view.recentEvents).toEqual(retreat.eventsBySide.defender);
  });

  it('攻方在交戰後退入迷霧，守方仍記得當時的攻方與位置', () => {
    const state = battle([troop('rider', 'cavalry', 4, 4)], [troop('guard', 'spear', 5, 4)]);
    const unitId = unit(state, 'rider').id, targetId = unit(state, 'guard').id;
    const hit = value(e.applyAction(state, { type: 'stand_attack', unitId, targetId }));
    expect(hit.eventsBySide.defender).toMatchObject([{ kind: 'combat', attackerId: unitId, attackerPos: p(4, 4), targetId }]);
    const skip = value(e.applyAction(hit.state, { type: 'skip' }));
    const away = value(e.applyAction(skip.state, { type: 'move', unitId, path: [p(4, 4), p(3, 4), p(2, 4), p(1, 4)] }));
    expect(away.eventsBySide.defender).toEqual([]);
    const loaded: TacticalBattleState = JSON.parse(JSON.stringify(away.state));
    const view = e.createFogObservation(loaded, 'defender');
    expect(view.vision.detectedEnemyIds).not.toContain(unitId);
    expect(view.recentEvents).toEqual([...hit.eventsBySide.defender, ...skip.eventsBySide.defender]);
  });
});
