import { describe, expect, it } from 'vitest';
import { arenaSetup, playGame, playPair } from '../../tools/ai-arena.ts';
import type { AiDifficulty } from '../../src/contracts/index.ts';

describe('非對稱地圖全局合規', () => {
  it.each([
    [10, 10, 'wilderness_plain'], [10, 16, 'pass_gorge'], [16, 14, 'farm_riverland'], [20, 20, 'town_moat']
  ] as const)('%i × %i 的 %s 上三檔各執攻守一次並跑到終局', (width, height, template) => {
    const setup = arenaSetup(template, { width, height }, 31);
    if (template === 'pass_gorge') expect(setup.map.flat().some(c => c.terrain === 'water')).toBe(true);
    const levels: AiDifficulty[] = ['warrior', 'general', 'marshal'];
    const budget = 40;
    let steps = 0, withinBudget = 0;
    for (const [i, attacker] of levels.entries()) {
      const game = playGame(setup, { attacker, defender: levels[(i + 1) % levels.length]! }, budget);
      expect(game.steps).toBeGreaterThan(0);
      expect(game.turns).toBeLessThanOrEqual(setup.maxTurns);
      expect(game.checks.attacker).toBeGreaterThan(0);
      expect(game.checks.defender).toBeGreaterThan(0);
      expect(game.totalMs / game.steps).toBeLessThan(budget);
      steps += game.steps;
      withinBudget += game.withinBudget;
      // 共用 CI 執行機可能暫停整個 worker；仍須攔截卡住數秒的單步。
      expect(game.maxMs).toBeLessThan(budget * 10);
    }
    expect(withinBudget / steps).toBeGreaterThanOrEqual(0.97);
  }, 60_000);
});

/** 在同一張地圖上交換先手，整組得分相同列為和組。以組為獨立觀測值。 */
function signTest(winning: number, losing: number): number {
  const n = winning + losing;
  let mass = 2 ** -n, probability = 0;
  for (let wins = 0; wins <= n; wins++) {
    if (wins >= winning) probability += mass;
    mass *= (n - wins) / (wins + 1);
  }
  return probability;
}

it('連續 16 個種子攻守互換，元帥對戰士的勝率優勢達到成對符號檢定門檻', () => {
  let wins = 0, losingPairs = 0, winningPairs = 0;
  const pairs = 16;
  for (let seed = 1; seed <= pairs; seed++) {
    const setup = arenaSetup('wilderness_plain', { width: 10, height: 10 }, seed);
    let pairScore = 0;
    for (const game of playPair(setup, 'marshal', 'warrior', 36)) {
      if (game.winner === game.firstSide) { wins++; pairScore++; }
      else if (game.winner !== 'draw') pairScore--;
    }
    if (pairScore > 0) winningPairs++;
    if (pairScore < 0) losingPairs++;
  }
  expect(wins / (pairs * 2)).toBeGreaterThanOrEqual(0.65);
  expect(signTest(winningPairs, losingPairs)).toBeLessThan(0.05);
}, 90_000);
