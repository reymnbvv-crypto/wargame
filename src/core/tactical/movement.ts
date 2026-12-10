import type {
  BattleSide, FogObservation, GridCoord, ReachableTile, Result, TacticalAction, TacticalBattleState, TacticalUnit
} from '../../contracts/index.ts';
import { TERRAIN_DEFS } from '../../data/terrains.ts';
import { UNIT_DEFS } from '../../data/units.ts';
import { distance, inBounds, key, onField, position, sameCell } from './board.ts';
import { targetsFrom } from './combat.ts';
import { createFogObservation } from './vision.ts';

function neighbors({ x, y }: GridCoord): GridCoord[] {
  return [{ x: x + 1, y }, { x: x - 1, y }, { x, y: y + 1 }, { x, y: y - 1 }];
}

/** 搜尋及手寫路徑驗證共用同一份玩家已知的佔格、ZoC 與移動成本。 */
function movementRules(observation: FogObservation, unit: TacticalUnit) {
  const { map, dimensions, visibleUnits } = observation;
  const occupied = new Map(visibleUnits.map(u => [key(u), u]));
  const zoc = new Set<string>();
  for (const u of visibleUnits) {
    if (u.side !== unit.side && u.type === 'shield') {
      for (const p of neighbors(u)) zoc.add(key(p));
    }
  }
  const startsInZoc = zoc.has(key(unit));
  function step(from: GridCoord, to: GridCoord, first: boolean) {
    if (!inBounds(to, dimensions) || distance(from, to) !== 1) return null;
    const cellKey = key(to);
    const occupant = occupied.get(cellKey);
    if (occupant && occupant.side !== unit.side) return null;
    const cell = map[to.y]![to.x]!;
    const cost = cell.terrain === 'hill' && map[from.y]![from.x]!.elev === cell.elev
      ? 1 : TERRAIN_DEFS[cell.terrain].enterMpCost;
    return { cost: cost + (first && startsInZoc ? 1 : 0), entersZoc: zoc.has(cellKey) };
  }
  return { step, occupied, budget: UNIT_DEFS[unit.type].mp };
}

export function computeReachable(observation: FogObservation, unitId: string): ReadonlyMap<string, ReachableTile> {
  const best = new Map<string, ReachableTile>();
  const unit = observation.visibleUnits.find(u => u.id === unitId && u.side === observation.perspective);
  if (!unit || observation.phase !== 'battle' || observation.pendingPostMove) return best;
  const rules = movementRules(observation, unit);
  const start = { ...position(unit), cost: 0, steps: 0, entersZoc: false, path: [position(unit)] };
  best.set(key(start), start);
  const open: ReachableTile[] = [start];
  while (open.length) {
    open.sort((a, b) => a.cost - b.cost || a.steps - b.steps);
    const current = open.shift()!;
    if (current.entersZoc || best.get(key(current)) !== current) continue;
    for (const next of neighbors(current)) {
      const step = rules.step(current, next, current.steps === 0);
      if (!step) continue;
      const cost = current.cost + step.cost;
      const steps = current.steps + 1;
      const dest = key(next);
      const prior = best.get(dest);
      if (cost > rules.budget || (prior && (prior.cost < cost || (prior.cost === cost && prior.steps <= steps)))) continue;
      const tile = { ...next, cost, steps, entersZoc: step.entersZoc, path: [...current.path, next] };
      best.set(dest, tile);
      open.push(tile);
    }
  }
  for (const cell of rules.occupied.keys()) best.delete(cell);
  return best;
}

function validatePath(observation: FogObservation, unit: TacticalUnit, path: readonly GridCoord[]): string | null {
  if (!Array.isArray(path) || path.length < 2 || !path[0] || !sameCell(path[0], unit)) {
    return '路徑須從單位所在格起步，至少走一步';
  }
  const rules = movementRules(observation, unit);
  let spent = 0;
  for (let i = 1; i < path.length; i++) {
    const next = path[i]!;
    const step = next && rules.step(path[i - 1]!, next, i === 1);
    if (!step) return '路徑只能走向場內四鄰格，並避開可見敵軍';
    spent += step.cost;
    if (spent > rules.budget) return '移動點數不足';
    if (step.entersZoc && i < path.length - 1) return '進入可見重盾控制區必須停步';
  }
  if (rules.occupied.has(key(path[path.length - 1]!))) return '終點須為空格';
  return null;
}

export function canUnitRetreat(observation: FogObservation, unitId: string): boolean {
  const { activeSide, perspective, pendingPostMove } = observation;
  if (observation.phase !== 'battle' || activeSide !== perspective || pendingPostMove || !observation.canRetreatNow) return false;
  const unit = observation.visibleUnits.find(u => u.id === unitId);
  return !!unit && unit.side === perspective && onField(unit) && !unit.isFreeFlag &&
    observation.deploymentZones[perspective].some(p => sameCell(unit, p));
}

export function generateLegalActions(observation: FogObservation): readonly TacticalAction[] {
  if (observation.phase !== 'battle' || observation.activeSide !== observation.perspective) return [];
  const actions: TacticalAction[] = [];
  for (const unit of observation.visibleUnits) {
    const unitId = unit.id;
    if (unit.side !== observation.perspective || (observation.pendingPostMove && observation.pendingPostMove.unitId !== unitId)) continue;
    for (const targetId of targetsFrom(observation, unit)) actions.push({ type: 'stand_attack', unitId, targetId });
    if (observation.pendingPostMove) continue;
    if (canUnitRetreat(observation, unitId)) actions.push({ type: 'retreat', unitId });
    for (const tile of computeReachable(observation, unitId).values()) {
      actions.push({ type: 'move', unitId, path: tile.path });
      for (const targetId of targetsFrom(observation, { ...unit, ...position(tile) })) {
        actions.push({ type: 'move_attack', unitId, path: tile.path, targetId });
      }
    }
  }
  actions.push({ type: 'skip' });
  return actions;
}

export function validateObservedAction(obs: FogObservation, action: TacticalAction): Result<TacticalAction> {
  if (obs.phase !== 'battle' || obs.activeSide !== obs.perspective) return { ok: false, error: '目前非己方行動回合' };
  if (!action || typeof action !== 'object') return { ok: false, error: '動作格式不合法' };
  if (action.type === 'skip') return { ok: true, value: action };
  const unit = obs.visibleUnits.find(u => u.id === action.unitId && u.side === obs.perspective);
  if (!unit) return { ok: false, error: '請選擇己方場上單位' };
  if (obs.pendingPostMove && (action.type !== 'stand_attack' || action.unitId !== obs.pendingPostMove.unitId)) {
    return { ok: false, error: '停步後僅能由該單位追擊或跳過回合' };
  }
  switch (action.type) {
    case 'stand_attack':
      if (!targetsFrom(obs, unit).includes(action.targetId)) return { ok: false, error: '無法攻擊此目標' };
      break;
    case 'retreat':
      if (!canUnitRetreat(obs, unit.id)) return { ok: false, error: '尚未滿足部署區撤退條件' };
      break;
    case 'move':
    case 'move_attack': {
      const error = validatePath(obs, unit, action.path);
      if (error) return { ok: false, error };
      const dest = action.path[action.path.length - 1]!;
      if (action.type === 'move_attack' && !targetsFrom(obs, { ...unit, ...position(dest) }).includes(action.targetId)) {
        return { ok: false, error: '無法從終點攻擊此目標' };
      }
      break;
    }
    default: return { ok: false, error: '未知的戰術動作' };
  }
  return { ok: true, value: action };
}

export function validateAction(
  state: TacticalBattleState, side: BattleSide, action: TacticalAction
): Result<TacticalAction> {
  return validateObservedAction(createFogObservation(state, side), action);
}
