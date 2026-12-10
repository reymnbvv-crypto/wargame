import { describe, expect, it } from 'vitest';
import type { TacticalAction, TerrainType } from '../../src/contracts/index.ts';
import { tacticalEngine as e } from '../../src/core/tactical/index.ts';
import { battle, flag, p, troop, unit, value } from './fixtures.ts';

describe('路徑、地形成本與重盾控制區', () => {
  const costs: [TerrainType, TerrainType, number][] = [
    ['plain', 'water', 2], ['water', 'water', 2], ['plain', 'forest', 2], ['plain', 'hill', 2],
    ['hill', 'hill', 1], ['hill', 'plain', 1], ['hill', 'water', 2], ['plain', 'plain', 1]
  ];
  it.each(costs)('%s 進入 %s 耗 %i MP', (from, to, cost) => {
    const state = battle([troop('runner', 'cavalry', 1, 4)], [troop('guard', 'spear', 8, 1)],
      { terrain: [[1, 4, from], [2, 4, to]] });
    const tiles = e.computeReachable(e.createFogObservation(state, 'attacker'), unit(state, 'runner').id);
    expect(tiles.get('2,4')).toMatchObject({ cost, steps: 1 });
  });

  it('可穿過友軍、可自選等價路線；拒絕佔用終點、跳格、非整數、超額及敵方單位', () => {
    const state = battle([troop('runner', 'cavalry', 1, 4), troop('ally', 'spear', 2, 4)],
      [troop('enemy', 'cavalry', 3, 3)], { terrain: [[3, 4, 'water']] });
    const id = unit(state, 'runner').id;
    const valid = (path: ReturnType<typeof p>[]) => e.validateAction(state, 'attacker', { type: 'move', unitId: id, path }).ok;
    const reach = e.computeReachable(e.createFogObservation(state, 'attacker'), id);
    expect(reach.has('2,4')).toBe(false);
    expect(reach.get('3,4')?.cost).toBe(3);
    expect(valid([p(1, 4), p(2, 4), p(3, 4)])).toBe(true);
    expect(valid([p(1, 4), p(1, 5), p(2, 5), p(3, 5)])).toBe(true);
    for (const path of [
      [], [p(1, 4)], [p(2, 4), p(3, 4)], [p(1, 4), p(2, 4)], [p(1, 4), p(3, 4)],
      [p(1, 4), p(1.5, 4.5)], [p(1, 4), p(0, 4), p(-1, 4)],
      [p(1, 4), p(1, 3), p(2, 3), p(3, 3)], [p(1, 4), p(2, 4), p(3, 4), p(4, 4), p(5, 4)]
    ]) expect(valid(path)).toBe(false);
    expect(e.validateAction(state, 'defender', { type: 'skip' }).ok).toBe(false);
    expect(e.validateAction(state, 'attacker', { type: 'retreat', unitId: unit(state, 'enemy').id }).ok).toBe(false);
  });

  it('進入可見重盾 ZoC 即停，從 ZoC 起步的第一步額外耗 1 MP', () => {
    const state = battle([troop('runner', 'cavalry', 1, 4)], [troop('shield', 'shield', 3, 5)]);
    const id = unit(state, 'runner').id;
    const path = [p(1, 4), p(2, 4), p(3, 4)];
    const view = e.createFogObservation(state, 'attacker');
    expect(e.computeReachable(view, id).get('3,4')).toMatchObject({ cost: 2, entersZoc: true });
    expect(e.validateAction(state, 'attacker', { type: 'move', unitId: id, path: [...path, p(4, 4)] }).ok).toBe(false);
    const stopped = value(e.applyAction(state, { type: 'move', unitId: id, path })).state;
    const again = value(e.applyAction(stopped, { type: 'skip' })).state;
    const tiles = e.computeReachable(e.createFogObservation(again, 'attacker'), id);
    expect(tiles.get('2,4')!.cost).toBe(2);
    expect(tiles.get('1,4')!.cost).toBe(3);
    expect(e.validateAction(again, 'attacker', { type: 'move', unitId: id,
      path: [p(3, 4), p(3, 3), p(3, 2), p(3, 1), p(3, 0)] }).ok).toBe(false);
  });
});

describe('實際逐格結算伏擊與追擊', () => {
  it.each(['move', 'move_attack'] as const)('%s 撞上林內伏兵，停在前格並立即換邊', type => {
    const state = battle([troop('runner', 'cavalry', 1, 4)],
      [troop('ambusher', 'spear', 4, 4), troop('target', 'archer', 4, 3)], { terrain: [[4, 4, 'forest']] });
    const unitId = unit(state, 'runner').id, ambusher = unit(state, 'ambusher').id, targetId = unit(state, 'target').id;
    const path = [p(1, 4), p(2, 4), p(3, 4), p(4, 4)];
    expect(e.createFogObservation(state, 'attacker').vision.detectedEnemyIds).not.toContain(ambusher);
    const action: TacticalAction = type === 'move' ? { type, unitId, path } : { type, unitId, targetId, path };
    expect(e.validateAction(state, 'attacker', action).ok).toBe(true);
    const result = value(e.applyAction(state, action));
    expect(result.eventsBySide.attacker).toContainEqual({ kind: 'ambushed_by_unit', unitId,
      stoppedAt: p(3, 4), revealedEnemyId: ambusher, enemyPos: p(4, 4) });
    expect(result.omniscientEvents.map(ev => ev.kind)).toEqual(['moved', 'ambushed_by_unit']);
    expect(unit(result.state, 'runner')).toMatchObject(p(3, 4));
    expect(result.state).toMatchObject({ turn: 2, activeSide: 'defender', pendingPostMove: null });
    expect(e.createFogObservation(result.state, 'attacker').vision.detectedEnemyIds).toContain(ambusher);
  });

  const state = battle([troop('runner', 'cavalry', 1, 4)],
    [troop('hidden', 'shield', 4, 5), troop('target', 'archer', 5, 3)], { terrain: [[4, 5, 'forest']] });
  const unitId = unit(state, 'runner').id, shield = unit(state, 'hidden').id, targetId = unit(state, 'target').id;
  const path = [p(1, 4), p(2, 4), p(3, 4), p(4, 4), p(5, 4)];
  it.each(['move', 'move_attack'] as const)('%s 被隱藏重盾截停後，保留原回合並只允許原棋子追擊或跳過', type => {
    const action: TacticalAction = type === 'move' ? { type, unitId, path } : { type, unitId, targetId, path };
    const result = value(e.applyAction(state, action));
    const pending = result.state;
    expect(result.eventsBySide.attacker).toContainEqual({
      kind: 'stopped_by_hidden_zoc', unitId, stoppedAt: p(4, 4), revealedShieldIds: [shield]
    });
    expect(e.computeVision(state, 'attacker').detectedEnemyIds).not.toContain(shield);
    expect(unit(pending, 'runner')).toMatchObject(p(4, 4));
    expect(pending).toMatchObject({ turn: 1, activeSide: 'attacker',
      pendingPostMove: { unitId, movedFrom: p(1, 4), chargeDisplacement: 3 } });
    const view = e.createFogObservation(pending, 'attacker');
    expect(view.vision.detectedEnemyIds).toContain(shield);
    expect(e.createFogObservation(pending, 'defender').pendingPostMove).toBeNull();
    const hit = { type: 'stand_attack', unitId, targetId: shield } as const;
    expect(e.generateLegalActions(view)).toEqual([hit, { type: 'skip' }]);
    expect(e.validateAction(pending, 'attacker', { ...hit, unitId: flag(state, 'attacker').id }).ok).toBe(false);
    expect(e.validateAction(pending, 'attacker', { type: 'retreat', unitId }).ok).toBe(false);
    expect(e.validateAction(pending, 'attacker', { type: 'move', unitId, path: [p(4, 4), p(5, 4)] }).ok).toBe(false);
    expect(e.previewCombat(view, unitId, shield)?.isCharged).toBe(true);
    const fight = value(e.applyAction(pending, hit));
    expect(fight.omniscientEvents[0]).toMatchObject({ kind: 'combat', shattered: true, counterDamage: 0 });
    expect(fight.state).toMatchObject({ turn: 2, activeSide: 'defender', pendingPostMove: null });
    const skip = value(e.applyAction(pending, { type: 'skip' }));
    expect(skip.state).toMatchObject({ turn: 2, activeSide: 'defender', pendingPostMove: null });
    expect(unit(skip.state, 'hidden').hp).toBe(unit(state, 'hidden').hp);
  });
  it('截停點仍可攻原目標時，立即執行原訂的移動攻擊', () => {
    const s = battle([troop('runner', 'cavalry', 1, 4)],
      [troop('hidden', 'shield', 3, 3), troop('target', 'archer', 4, 4)], { terrain: [[3, 3, 'forest']] });
    const result = value(e.applyAction(s, { type: 'move_attack', unitId: unit(s, 'runner').id,
      targetId: unit(s, 'target').id, path: [p(1, 4), p(2, 4), p(3, 4), p(3, 5), p(4, 5)] }));
    expect(result.omniscientEvents.map(ev => ev.kind)).toEqual(['moved', 'stopped_by_hidden_zoc', 'combat']);
    expect(unit(result.state, 'runner')).toMatchObject(p(3, 4));
    expect(unit(result.state, 'target').hp).toBe(3);
    expect(result.state).toMatchObject({ turn: 2, activeSide: 'defender', pendingPostMove: null });
  });
  it('弓手被截停後只有貼身敵人，沒有合法目標就直接換邊', () => {
    const s = battle([troop('bow', 'archer', 1, 4)], [troop('hidden', 'shield', 3, 5)],
      { terrain: [[3, 5, 'forest']] });
    const result = value(e.applyAction(s, { type: 'move', unitId: unit(s, 'bow').id, path: path.slice(0, 3) }));
    expect(result.omniscientEvents.map(ev => ev.kind)).toEqual(['moved', 'stopped_by_hidden_zoc']);
    expect(result.state).toMatchObject({ turn: 2, activeSide: 'defender', pendingPostMove: null });
  });
});
