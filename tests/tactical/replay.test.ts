import { expect, it } from 'vitest';
import type { TacticalAction, TacticalBattleState } from '../../src/contracts/index.ts';
import { createSeededRng } from '../../src/core/rng.ts';
import { tacticalEngine as e } from '../../src/core/tactical/index.ts';
import { generateBattleMap } from '../../src/data/battleMaps.ts';
import { battle, troop, value } from './fixtures.ts';

function freezeSnapshot(object: object): void {
  if (Object.isFrozen(object)) return;
  Object.freeze(object);
  for (const field of Object.values(object)) {
    if (field !== null && typeof field === 'object') freezeSnapshot(field);
  }
}

it('從正式矩形地圖布陣到終局，雙方合法動作均可執行，凍結的舊狀態可逐手重播', () => {
  const board = generateBattleMap('pass_gorge', { width: 10, height: 16 }, 137);
  const start = battle([troop('horse', 'cavalry', 4, 13), troop('bow', 'archer', 5, 13)],
    [troop('shield', 'shield', 4, 2), troop('lance', 'spear', 5, 2)], { board });
  const rng = createSeededRng(start.setup.seed);
  const actions: TacticalAction[] = [];
  let state = start;
  while (state.phase === 'battle') {
    // 每手最多一次伏擊追擊，回合必須持續向前。
    expect(actions.length).toBeLessThan(2 * start.setup.maxTurns);
    freezeSnapshot(state);
    const side = state.activeSide;
    const view = e.createFogObservation(state, side);
    const legal = e.generateLegalActions(view);
    if (state.turn <= 2 || state.pendingPostMove) {
      for (const action of legal) expect(e.validateAction(state, side, action).ok).toBe(true);
    }
    const attacks = legal.filter(a => a.type === 'stand_attack' || a.type === 'move_attack');
    const forward = legal.filter(a => a.type === 'move' &&
      (a.path.at(-1)!.y - a.path[0]!.y) * (side === 'attacker' ? -1 : 1) > 0);
    const choices = attacks.length ? attacks : forward.length ? forward : legal;
    const action = choices[Math.floor(rng() * choices.length)]!;
    actions.push(action);
    state = value(e.applyAction(state, action)).state;
    const living = state.units.filter(u => u.alive && !u.retreated);
    expect(new Set(living.map(u => `${u.x},${u.y}`)).size).toBe(living.length);
    expect(living.every(u => u.hp > 0 && u.hp <= u.maxHp)).toBe(true);
  }
  expect(state.phase).toBe('finished');
  expect(state.eventLog.some(event => event.kind === 'combat')).toBe(true);
  let replay: TacticalBattleState = JSON.parse(JSON.stringify(start));
  for (const action of actions) replay = value(e.applyAction(replay, action)).state;
  expect(replay).toEqual(state);
  for (const side of ['attacker', 'defender'] as const) {
    expect(e.createFogObservation(replay, side)).toEqual(e.createFogObservation(state, side));
  }
});
