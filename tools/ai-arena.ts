import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import {
  TACTICAL_BOARD_LIMITS, type AiDifficulty, type BattleSide, type BoardDimensions, type FogObservation,
  type Result, type TacticalAction, type TacticalBattleSetup, type TacticalBattleState
} from '../src/contracts/index.ts';
import { tacticalAiEngine as ai } from '../src/ai/tactical/index.ts';
import { tacticalEngine as engine } from '../src/core/tactical/index.ts';
import { BATTLE_MAP_TEMPLATES, generateBattleMap } from '../src/data/battleMaps.ts';
import { RECRUITABLE_UNIT_TYPES, UNIT_DEFS } from '../src/data/units.ts';

function value<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

export function arenaSetup(template: string, dimensions: BoardDimensions, seed: number): TacticalBattleSetup {
  const board = generateBattleMap(template, dimensions, seed);
  const combatWidth = Math.round((dimensions.width + dimensions.height) / 4);
  const flags = engine.computeFreeFlagCount(combatWidth);
  const pool = (prefix: string) => Array.from({ length: combatWidth + 2 }, (_, i) => {
    const type = RECRUITABLE_UNIT_TYPES[i % RECRUITABLE_UNIT_TYPES.length]!;
    const maxHp = UNIT_DEFS[type].maxHp;
    return { rosterUnitId: prefix + i, type, maxHp, hp: i === combatWidth ? Math.ceil(maxHp / 2) : maxHp };
  });
  return { ...board, battleId: 'arena-' + seed, seed, combatWidth, maxTurns: engine.computeFloatingTurnLimit(dimensions),
    freeFlagCount: { attacker: flags, defender: flags }, attackerFactionId: 'blue', defenderFactionId: 'red',
    attackerPool: pool('a'), defenderPool: pool('d') };
}

/** 裁判專用。實際搬動一枚未被偵測的敵棋，並變更血量及兵種。 */
export function changeHiddenWorld(state: TacticalBattleState, view: FogObservation): TacticalBattleState | null {
  const hidden = state.units.find(u => u.side !== view.perspective && u.alive && !u.retreated && !u.isFreeFlag &&
    !view.vision.detectedEnemyIds.includes(u.id));
  if (!hidden) return null;
  const occupied = new Set(state.units.filter(u => u.alive && !u.retreated).map(u => u.y * view.dimensions.width + u.x));
  for (let y = 0; y < view.dimensions.height; y++) for (let x = 0; x < view.dimensions.width; x++) {
    const scanned = view.map[y]![x]!.terrain === 'forest' ? view.vision.forestReveal : view.vision.tileVisible;
    if (scanned[y]![x] || occupied.has(y * view.dimensions.width + x)) continue;
    const type = hidden.type === 'shield' ? 'archer' : 'shield';
    const maxHp = UNIT_DEFS[type].maxHp;
    const hp = hidden.hp === 1 ? maxHp : 1;
    const pool = hidden.side === 'attacker' ? 'attackerPool' : 'defenderPool';
    return { ...state,
      setup: { ...state.setup, [pool]: state.setup[pool].map(u => u.rosterUnitId === hidden.rosterUnitId
        ? { ...u, type, maxHp, hp: maxHp } : u) },
      units: state.units.map(u => u.id === hidden.id ? { ...u, x, y, type, maxHp, hp } : u) };
  }
  return null;
}

function audit(state: TacticalBattleState, view: FogObservation, action: TacticalAction, difficulty: AiDifficulty,
  seed: number, timeBudgetMs: number) {
  const alternate = changeHiddenWorld(state, view);
  if (!alternate) return false;
  const observation = engine.createFogObservation(alternate, view.perspective);
  if (JSON.stringify(view) !== JSON.stringify(observation) ||
    JSON.stringify(ai.chooseAction({ observation, difficulty, seed, timeBudgetMs }).action) !== JSON.stringify(action)) {
    throw new Error('迷霧外棋子改變了觀測或決策。');
  }
  return true;
}

export function playGame(setup: TacticalBattleSetup, levels: Record<BattleSide, AiDifficulty>, timeBudgetMs: number) {
  let state = engine.createBattleState(setup);
  for (const side of ['attacker', 'defender'] as const) {
    const plan = ai.chooseDeployment({ setup, side, difficulty: levels[side], seed: setup.seed });
    value(engine.validateDeployment(state, side, plan));
    state = value(engine.submitDeployment(state, side, plan));
  }
  let steps = 0, totalMs = 0, maxMs = 0, withinBudget = 0;
  const thinking = { attacker: { steps: 0, ms: 0 }, defender: { steps: 0, ms: 0 } };
  const checks = { attacker: 0, defender: 0 };
  while (state.phase === 'battle') {
    if (steps >= 2 * setup.maxTurns) throw new Error('棋局超出回合與追擊次數上限。');
    const side = state.activeSide;
    const observation = engine.createFogObservation(state, side);
    const seed = (setup.seed + Math.imul(steps + 1, 0x9e3779b1)) >>> 0;
    const decision = ai.chooseAction({ observation, seed, difficulty: levels[side], timeBudgetMs });
    const ms = decision.meta!.elapsedMs!;
    maxMs = Math.max(maxMs, ms);
    totalMs += ms;
    if (ms <= timeBudgetMs) withinBudget++;
    thinking[side].steps++;
    thinking[side].ms += ms;
    value(engine.validateAction(state, side, decision.action));
    if ((checks[side] === 0 || steps % 16 < 2) && audit(state, observation, decision.action, levels[side], seed, timeBudgetMs)) checks[side]++;
    state = value(engine.applyAction(state, decision.action)).state;
    steps++;
  }
  if (!state.outcome) throw new Error('棋局缺少終局結算。');
  return { outcome: state.outcome, winner: state.outcome.winner, reason: state.outcome.reason, turns: state.outcome.turnsElapsed,
    steps, totalMs, maxMs, withinBudget, checks, thinking };
}

export function playPair(setup: TacticalBattleSetup, first: AiDifficulty, second: AiDifficulty, budget: number) {
  return (['attacker', 'defender'] as const).map(firstSide => {
    const levels = firstSide === 'attacker' ? { attacker: first, defender: second } : { attacker: second, defender: first };
    return { ...playGame(setup, levels, budget), firstSide };
  });
}

function level(text: string): AiDifficulty {
  if (text === 'warrior' || text === 'general' || text === 'marshal') return text;
  throw new Error('難度請選擇 warrior、general 或 marshal。');
}

function numberOption(value: string, minimum: number, maximum = Number.MAX_SAFE_INTEGER) {
  const n = Number(value);
  if (!value.trim() || !Number.isSafeInteger(n) || n < minimum || n > maximum) throw new Error('數值選項超出範圍。');
  return n;
}

function main() {
  const { values } = parseArgs({ options: {
    first: { type: 'string', default: 'marshal' }, second: { type: 'string', default: 'warrior' },
    template: { type: 'string', default: 'wilderness_plain' }, size: { type: 'string', default: '10x10' },
    pairs: { type: 'string', default: '1' }, seed: { type: 'string', default: '1' },
    budget: { type: 'string', default: '32' }, help: { type: 'boolean', short: 'h' }
  } });
  if (values.help) {
    console.log('npx tsx tools/ai-arena.ts --first marshal --second warrior --template wilderness_plain --size 10x10 --pairs 1 --seed 1 --budget 32');
    return;
  }
  const [first, second] = [level(values.first), level(values.second)];
  const size = /^(\d+)[x×](\d+)$/.exec(values.size);
  if (!size || !Object.hasOwn(BATTLE_MAP_TEMPLATES, values.template)) throw new Error('尺寸或地形模板無效，請使用 --help 查詢。');
  const limits = TACTICAL_BOARD_LIMITS;
  const dimensions = { width: numberOption(size[1]!, limits.minWidth, limits.maxWidth),
    height: numberOption(size[2]!, limits.minHeight, limits.maxHeight) };
  const pairs = numberOption(values.pairs, 1), seed = numberOption(values.seed, 0, 0xffffffff);
  const budget = numberOption(values.budget, 1);
  let wins = 0, draws = 0, turns = 0, steps = 0, totalMs = 0, maxMs = 0;
  let winningPairs = 0, losingPairs = 0, firstMs = 0, firstSteps = 0, withinBudget = 0;
  const checks = { attacker: 0, defender: 0 };
  const reasons = new Map<string, number>();
  for (let i = 0; i < pairs; i++) {
    const setup = arenaSetup(values.template, dimensions, (seed + i) >>> 0);
    let pairScore = 0;
    for (const game of playPair(setup, first, second, budget)) {
      wins += Number(game.firstSide === game.winner);
      draws += Number(game.winner === 'draw');
      if (game.winner !== 'draw') pairScore += game.winner === game.firstSide ? 1 : -1;
      firstMs += game.thinking[game.firstSide].ms;
      firstSteps += game.thinking[game.firstSide].steps;
      turns += game.turns;
      steps += game.steps;
      totalMs += game.totalMs;
      withinBudget += game.withinBudget;
      maxMs = Math.max(maxMs, game.maxMs);
      checks.attacker += game.checks.attacker;
      checks.defender += game.checks.defender;
      reasons.set(game.reason, (reasons.get(game.reason) ?? 0) + 1);
    }
    winningPairs += Number(pairScore > 0);
    losingPairs += Number(pairScore < 0);
  }
  const games = pairs * 2;
  console.log(`${first} 對 ${second}，${values.template} ${values.size}，起始種子 ${seed}，${pairs} 組攻守互換`);
  console.log(`${first} ${wins} 勝 ${draws} 和 ${games - wins - draws} 敗，勝率 ${(100 * wins / games).toFixed(1)}%`);
  console.log(`按種子計 ${winningPairs} 組勝、${pairs - winningPairs - losingPairs} 組平、${losingPairs} 組負`);
  console.log(`平均 ${(turns / games).toFixed(1)} 回合，終局 ${[...reasons].map(([k, n]) => k + ' ' + n).join('、')}`);
  console.log(`平均每步 ${(totalMs / steps).toFixed(2)} ms，最慢 ${maxMs.toFixed(2)} ms，${budget} ms 預算內 ${withinBudget}/${steps} 步`);
  console.log(`分檔平均 ${first} ${(firstMs / firstSteps).toFixed(2)} ms、${second} ${((totalMs - firstMs) / (steps - firstSteps)).toFixed(2)} ms`);
  console.log(`合法布陣 ${games * 2}/${games * 2}，合法動作 ${steps}/${steps}，迷霧竄改比對通過攻方 ${checks.attacker} 次、守方 ${checks.defender} 次`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { main(); } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
