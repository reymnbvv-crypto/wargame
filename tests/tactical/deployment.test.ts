import { describe, expect, it } from 'vitest';
import type { SideDeploymentPlan } from '../../src/contracts/index.ts';
import { generateBattleMap } from '../../src/data/battleMaps.ts';
import { UNIT_DEFS } from '../../src/data/units.ts';
import { createSeededRng } from '../../src/core/rng.ts';
import { tacticalEngine as e } from '../../src/core/tactical/index.ts';
import { battle, p, scenario, troop, unit, value } from './fixtures.ts';

describe('矩形戰場與布陣', () => {
  it.each([[10, 10, 120], [10, 16, 136], [16, 14, 152], [20, 20, 200]])(
    '%i×%i 正式地圖可在邊界布陣、搜尋與移動，回合上限 %i', (width, height, limit) => {
      const board = generateBattleMap('farm_riverland', { width, height }, 71);
      const state = battle([troop('runner', 'cavalry', width - 1, height - 1)],
        [troop('guard', 'spear', 0, 0)], { board });
      expect(state.setup.maxTurns).toBe(limit);
      const view = e.createFogObservation(state, 'attacker');
      expect(view.vision.tileVisible).toHaveLength(height);
      expect(view.vision.forestReveal.every(row => row.length === width)).toBe(true);
      const id = unit(state, 'runner').id;
      const reach = e.computeReachable(view, id);
      expect(reach.size).toBeGreaterThan(0);
      for (const [cell, tile] of reach) {
        expect(cell).toBe(`${tile.x},${tile.y}`);
        expect(tile.path[0]).toEqual(p(width - 1, height - 1));
        expect(tile.steps).toBe(tile.path.length - 1);
        for (const step of tile.path) {
          expect(step.x).toBeGreaterThanOrEqual(0);
          expect(step.x).toBeLessThan(width);
          expect(step.y).toBeGreaterThanOrEqual(0);
          expect(step.y).toBeLessThan(height);
        }
        expect(e.validateAction(state, 'attacker', { type: 'move', unitId: id, path: tile.path }).ok).toBe(true);
      }
      const path = reach.get(`${width - 1},${height - 2}`)!.path;
      const after = value(e.applyAction(state, { type: 'move', unitId: id, path })).state;
      expect(unit(after, 'runner')).toMatchObject(p(width - 1, height - 2));
      expect(after).toMatchObject({ activeSide: 'defender', turn: 2 });
    }
  );

  it('合法寬高的上限皆為偶數，旗手依寬度 8／9 的邊界配發', () => {
    for (let width = 10; width <= 20; width++) {
      for (let height = 10; height <= 20; height++) {
        const n = e.computeFloatingTurnLimit({ width, height });
        expect(n % 2).toBe(0);
        expect(n).toBeGreaterThanOrEqual(120);
        expect(n).toBeLessThanOrEqual(200);
      }
    }
    expect([8, 9].map(e.computeFreeFlagCount)).toEqual([1, 2]);
  });

  const s = scenario([troop('wounded', 'spear', 1, 8, 3, 12), troop('horse', 'cavalry', 2, 8)],
    [troop('enemy', 'archer', 1, 1)], { combatWidth: 9, attackerReserves: [troop('reserve', 'archer', 0, 0, 4)] });
  const start = e.createBattleState(s.setup);
  it('可先提交守方；雙方就緒後保留殘血、名冊上限及待命兵，免費旗手滿血', () => {
    expect(start).toMatchObject({ phase: 'deployment', turn: 0, activeSide: 'attacker' });
    expect(e.evaluateBattleOutcome(start)).toBeNull();
    const one = value(e.submitDeployment(start, 'defender', s.defender));
    expect(one.phase).toBe('deployment');
    expect(e.submitDeployment(one, 'defender', s.defender).ok).toBe(false);
    expect(e.createFogObservation(one, 'attacker').visibleUnits).toEqual([]);
    const ready = value(e.submitDeployment(one, 'attacker', s.attacker));
    const attackerFirst = value(e.submitDeployment(start, 'attacker', s.attacker));
    expect(value(e.submitDeployment(attackerFirst, 'defender', s.defender))).toEqual(ready);
    expect(ready).toMatchObject({ phase: 'battle', turn: 1, activeSide: 'attacker' });
    expect(unit(ready, 'wounded')).toMatchObject({ hp: 3, maxHp: 12 });
    const flags = ready.units.filter(u => u.isFreeFlag);
    expect(flags).toHaveLength(4);
    for (const f of flags) expect(f).toMatchObject({ rosterUnitId: null, hp: UNIT_DEFS.flag.maxHp, maxHp: UNIT_DEFS.flag.maxHp });
    expect(new Set(ready.units.map(u => u.id)).size).toBe(ready.units.length);
    expect(e.createFogObservation(ready, 'attacker').ownReserveCount).toBe(1);
    expect(e.submitDeployment(ready, 'attacker', s.attacker).ok).toBe(false);
    expect(start.units).toHaveLength(0);
  });

  const [first, second] = s.attacker.placements;
  const [f0, f1] = s.attacker.flagPlacements;
  const invalid: [string, Partial<SideDeploymentPlan>][] = [
    ['空名單', { selectedUnitIds: [] }],
    ['重複選兵', { selectedUnitIds: ['wounded', 'wounded'] }],
    ['敵方名冊', { selectedUnitIds: ['wounded', 'enemy'] }],
    ['遺漏落點', { placements: [first!] }],
    ['替未選者落點', { placements: [first!, { ...second!, rosterUnitId: 'reserve' }] }],
    ['同一人兩個落點', { placements: [first!, { ...second!, rosterUnitId: 'wounded' }] }],
    ['兵力重疊', { placements: [first!, { ...second!, x: first!.x, y: first!.y }] }],
    ['落於區外', { placements: [{ ...first!, x: 5 }, second!] }],
    ['旗手不足', { flagPlacements: [f0!] }],
    ['重複旗手槽', { flagPlacements: [f0!, { ...f1!, slotIndex: 0 }] }],
    ['越界旗手槽', { flagPlacements: [f0!, { ...f1!, slotIndex: 2 }] }],
    ['旗手落於區外', { flagPlacements: [f0!, { ...f1!, y: 5 }] }],
    ['旗兵重疊', { flagPlacements: [{ ...f0!, x: first!.x, y: first!.y }, f1!] }]
  ];
  it.each(invalid)('%s 時拒絕整份部署', (_, patch) => {
    const plan = { ...s.attacker, ...patch };
    expect(e.validateDeployment(start, 'attacker', plan).ok).toBe(false);
    expect(e.submitDeployment(start, 'attacker', plan).ok).toBe(false);
    expect(start.deploymentSubmitted.attacker).toBe(false);
  });
  it('有足夠兵力但超出戰場寬度時拒絕布陣', () => {
    const narrow = e.createBattleState({ ...s.setup, combatWidth: 1, freeFlagCount: { attacker: 1, defender: 1 } });
    expect(e.submitDeployment(narrow, 'attacker', { ...s.attacker, flagPlacements: [f0!] }).ok).toBe(false);
  });
  it('錯誤地圖尺寸在建局時被拒絕', () => {
    expect(() => e.createBattleState({ ...s.setup, dimensions: { width: 9, height: 10 } })).toThrow(RangeError);
    expect(() => e.createBattleState({ ...s.setup, map: s.setup.map.slice(1) })).toThrow(RangeError);
  });
  it('相同種子的亂數可重播，交錯使用的產生器互相獨立', () => {
    const a = createSeededRng(0), b = createSeededRng(0), other = createSeededRng(1);
    expect(a()).toBe(b());
    expect(other()).not.toBe(a());
    b();
    for (let i = 0; i < 16; i++) {
      const n = a();
      expect(n).toBe(b());
      expect(n).toBeGreaterThanOrEqual(0);
      expect(n).toBeLessThan(1);
    }
  });
});
