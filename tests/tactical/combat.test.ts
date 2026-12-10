import { describe, expect, it } from 'vitest';
import type { TerrainType } from '../../src/contracts/index.ts';
import { tacticalEngine as e } from '../../src/core/tactical/index.ts';
import { battle, p, troop, unit, value, type ScenarioOptions } from './fixtures.ts';

describe('攻防預測與實際交戰', () => {
  it.each([['plain', 4], ['water', 5]] as const)('防守者站在 %s 時實際受傷 %i', (terrain, damage) => {
    const s = battle([troop('bow', 'archer', 2, 4)], [troop('target', 'spear', 4, 4)], { terrain: [[4, 4, terrain]] });
    const attacker = unit(s, 'bow'), target = unit(s, 'target');
    const preview = e.previewCombat(e.createFogObservation(s, 'attacker'), attacker.id, target.id)!;
    expect(preview).toMatchObject({ damage, canCounter: false, counterDamage: 0, defenderSurvives: true });
    const hit = value(e.applyAction(s, { type: 'stand_attack', unitId: attacker.id, targetId: target.id }));
    expect(unit(hit.state, 'target').hp).toBe(target.hp - damage);
  });

  it('兩枚軍旗同時覆蓋仍只加一次攻防，也適用反擊公式', () => {
    const s = battle([troop('a', 'spear', 4, 4), troop('spotter', 'cavalry', 6, 6)], [troop('d', 'spear', 5, 4)], {
      combatWidth: 9, attackerFlags: [p(2, 4), p(4, 2)], defenderFlags: [p(7, 4), p(5, 6)]
    });
    const a = unit(s, 'a'), d = unit(s, 'd');
    const hit = value(e.applyAction(s, { type: 'stand_attack', unitId: a.id, targetId: d.id }));
    expect(unit(hit.state, 'a').hp).toBe(8);
    expect(unit(hit.state, 'd').hp).toBe(7);
    const view = e.createFogObservation(s, 'attacker');
    expect(view.visibleUnits.filter(u => u.side === 'defender' && u.isFreeFlag)).toHaveLength(2);
    const preview = e.previewCombat(view, a.id, d.id)!;
    expect(preview.atkBreakdown.total).toBe(7);
    expect(preview.defBreakdown.total).toBe(4);
    expect(preview.counterAtkBreakdown?.total).toBe(7);
    expect(preview.atkBreakdown.items.filter(i => i.label === '軍旗激勵')).toEqual([{ label: '軍旗激勵', value: 1 }]);
    expect(preview.counterDefBreakdown?.total).toBe(4);
    expect(e.previewCombat(e.createFogObservation(s, 'defender'), d.id, a.id)?.atkBreakdown.total).toBe(7);
  });

  it('預測不讀取隱藏敵旗的防禦加成，實際交戰依權威盤面計算', () => {
    const s = battle([troop('bow', 'archer', 3, 4)], [troop('target', 'spear', 6, 4)],
      { defenderFlags: [p(5, 3)], terrain: [[5, 3, 'forest']] });
    const unitId = unit(s, 'bow').id, targetId = unit(s, 'target').id;
    const view = e.createFogObservation(s, 'attacker');
    expect(view.vision.detectedEnemyIds).toEqual([targetId]);
    expect(e.previewCombat(view, unitId, targetId)?.damage).toBe(4);
    const result = value(e.applyAction(s, { type: 'stand_attack', unitId, targetId }));
    expect(result.eventsBySide.attacker[0]).toMatchObject({ kind: 'combat', damage: 3 });
    expect(unit(result.state, 'target').hp).toBe(7);
  });

  it('距二直刺可越友軍並對輕騎加攻；斜刺、隔敵、隔高地與平地刺高地皆不合法', () => {
    const spear = troop('lance', 'spear', 2, 4), target = troop('target', 'cavalry', 4, 4);
    const friendly = troop('ally', 'archer', 3, 4);
    const open = battle([spear, friendly], [target]);
    const unitId = unit(open, 'lance').id, targetId = unit(open, 'target').id;
    const preview = e.previewCombat(e.createFogObservation(open, 'attacker'), unitId, targetId)!;
    expect(preview).toMatchObject({ dist: 2, atkBreakdown: { total: 7 }, canCounter: false });
    const blocked = [
      battle([spear], [{ ...target, x: 3, y: 5 }]),
      battle([spear], [target, troop('block', 'archer', 3, 4)]),
      battle([spear, friendly], [target], { terrain: [[4, 4, 'hill']] }),
      battle([spear, friendly], [target], { terrain: [[3, 4, 'hill']] }),
      battle([spear, friendly], [target], { terrain: [[2, 4, 'hill'], [3, 4, 'hill']] })
    ];
    for (const state of blocked) {
      const view = e.createFogObservation(state, 'attacker');
      expect(view.vision.detectedEnemyIds).toContain(targetId);
      expect(e.getValidAttackTargets(view, unitId)).not.toContain(targetId);
      expect(e.previewCombat(view, unitId, targetId)).toBeNull();
    }
  });

  it('弓手藉共享視野隔林曲射，近身禁射，高地增加射程並修正高低差', () => {
    function shot(x: number, terrain: ScenarioOptions['terrain']) {
      const s = battle([troop('bow', 'archer', 2, 4), troop('scout', 'cavalry', 5, 6)], [troop('target', 'spear', x, 4)], { terrain });
      return e.previewCombat(e.createFogObservation(s, 'attacker'), unit(s, 'bow').id, unit(s, 'target').id);
    }
    expect(shot(5, [[3, 4, 'forest']])).toMatchObject({ dist: 3, damage: 4 });
    expect(shot(3, [])).toBeNull();
    expect(shot(6, [])).toBeNull();
    expect(shot(6, [[2, 4, 'hill']])).toMatchObject({ dist: 4, atkBreakdown: { total: 8 } });
    const slope = battle([troop('lance', 'spear', 4, 4)], [troop('bow', 'archer', 5, 4)], { terrain: [[5, 4, 'hill']] });
    expect(e.previewCombat(e.createFogObservation(slope, 'attacker'), unit(slope, 'lance').id, unit(slope, 'bow').id))
      .toMatchObject({ atkBreakdown: { total: 5 }, canCounter: false });
  });

  it('樹林遠防與重盾格擋相加，鄰接援護上限為二，仍至少造成一點傷害', () => {
    const s = battle([troop('bow', 'archer', 3, 4), troop('scout', 'cavalry', 6, 6)],
      [troop('shield', 'shield', 5, 4), troop('one', 'spear', 5, 3),
        troop('two', 'spear', 6, 4), troop('three', 'spear', 5, 5)], { terrain: [[5, 4, 'forest']] });
    const preview = e.previewCombat(e.createFogObservation(s, 'attacker'), unit(s, 'bow').id, unit(s, 'shield').id)!;
    expect(preview).toMatchObject({ defBreakdown: { total: 11 }, damage: 1, counterDamage: 0 });
    expect(preview.defBreakdown.items).toContainEqual({ label: '鄰接援護', value: 2 });
  });

  it('夾擊扣防並封鎖反擊，單挑則可反擊並造成攻方陣亡', () => {
    const a = troop('a', 'spear', 4, 4, 1), d = troop('d', 'spear', 5, 4);
    const flanked = battle([a, troop('flanker', 'spear', 5, 5)], [d]);
    const action = { type: 'stand_attack', unitId: unit(flanked, 'a').id, targetId: unit(flanked, 'd').id } as const;
    const preview = e.previewCombat(e.createFogObservation(flanked, 'attacker'), action.unitId, action.targetId)!;
    expect(preview).toMatchObject({ isFlanked: true, canCounter: false, defBreakdown: { total: 1 }, damage: 5 });
    const duel = value(e.applyAction(battle([a], [d]), action));
    expect(duel.omniscientEvents[0]).toMatchObject({ counterDamage: 2, attackerDefeated: true });
    expect(duel.state.outcome).toMatchObject({ winner: 'defender', reason: 'annihilation', fallenRosterUnitIds: { attacker: ['a'] } });
  });

  const charges: [TerrainType, boolean, number][] = [['plain', true, 4], ['water', false, 1], ['forest', false, 1]];
  it.each(charges)('輕騎位移三格停於 %s，破盾為 %s、實際傷害 %i', (terrain, shattered, damage) => {
    const s = battle([troop('horse', 'cavalry', 1, 4), troop('spotter', 'spear', 5, 6)],
      [troop('shield', 'shield', 5, 4), troop('support', 'spear', 6, 4)], { terrain: [[4, 4, terrain]] });
    const hit = value(e.applyAction(s, {
      type: 'move_attack', unitId: unit(s, 'horse').id, targetId: unit(s, 'shield').id,
      path: [p(1, 4), p(2, 4), p(3, 4), p(4, 4)]
    }));
    expect(hit.omniscientEvents.at(-1)).toMatchObject({ kind: 'combat', shattered, damage });
    if (shattered) expect(hit.omniscientEvents.at(-1)).toMatchObject({ counterDamage: 0 });
    expect(unit(hit.state, 'shield').hp).toBe(10 - damage);
  });

  it('輕騎繞路三步但起終點僅差一格時沒有衝鋒', () => {
    const s = battle([troop('horse', 'cavalry', 1, 4)], [troop('shield', 'shield', 3, 4)]);
    const hit = value(e.applyAction(s, { type: 'move_attack', unitId: unit(s, 'horse').id, targetId: unit(s, 'shield').id,
      path: [p(1, 4), p(1, 3), p(2, 3), p(2, 4)] }));
    expect(hit.omniscientEvents.at(-1)).toMatchObject({ kind: 'combat', shattered: false, damage: 1 });
  });
});
