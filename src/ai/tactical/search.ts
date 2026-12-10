import type { AiDifficulty, BattleSide, CombatPreview, FogObservation, GridCoord, TacticalAction, TacticalUnit } from '../../contracts/index.ts';
import { distance, opponent, sameCell } from '../../core/tactical/board.ts';
import { previewCombat, targetsFrom } from '../../core/tactical/combat.ts';
import { canUnitRetreat, computeReachable } from '../../core/tactical/movement.ts';
import { hasLineOfSight } from '../../core/tactical/vision.ts';
import { TERRAIN_DEFS } from '../../data/terrains.ts';
import { UNIT_DEFS } from '../../data/units.ts';
import { buildFields, nearest } from '../shared/fields.ts';

type Fields = ReturnType<typeof buildFields>;
type Strike = Pick<CombatPreview, 'damage' | 'counterDamage'>;
interface Candidate {
  action: TacticalAction;
  gain: number;
  order: number;
  hit?: Strike;
}
interface SearchContext {
  difficulty: AiDifficulty;
  nodes: number;
  random: () => number;
}

/** 想定局面的棋子全來自起始觀測。換手時依新位置重算視線，不會補入任何真實暗子。 */
function projectedView(base: FogObservation, units: TacticalUnit[], side: BattleSide): FogObservation {
  const { width, height } = base.dimensions;
  const grid = () => Array.from({ length: height }, () => Array<boolean>(width).fill(false));
  const tileVisible = grid(), forestReveal = grid();
  const own = units.filter(u => u.side === side);
  for (const u of own) {
    const r = UNIT_DEFS[u.type].vision + base.map[u.y]![u.x]!.elev;
    for (let y = Math.max(0, u.y - r); y <= Math.min(height - 1, u.y + r); y++) {
      for (let x = Math.max(0, u.x - r); x <= Math.min(width - 1, u.x + r); x++) {
        const squared = (x - u.x) ** 2 + (y - u.y) ** 2;
        if (squared > (r + 0.5) ** 2 || !hasLineOfSight(base.map, u, { x, y })) continue;
        tileVisible[y]![x] = true;
        if (squared <= 2.05 ** 2) forestReveal[y]![x] = true;
      }
    }
  }
  const visibleUnits = units.filter(u => u.side === side ||
    (TERRAIN_DEFS[base.map[u.y]![u.x]!.terrain].grantsForestConcealment ? forestReveal : tileVisible)[u.y]![u.x]);
  return { ...base, turn: base.turn + 1, perspective: side, activeSide: side, visibleUnits, pendingPostMove: null,
    vision: { width, height, tileVisible, forestReveal, detectedEnemyIds: visibleUnits.filter(u => u.side !== side).map(u => u.id).sort() },
    canRetreatNow: own.some(u => u.isFreeFlag && base.deploymentZones[side].some(p => sameCell(u, p))),
    recentEvents: [], ownRetreatedCount: 0, ownReserveCount: 0 };
}

function material(unit: TacticalUnit, damage: number, advanced: boolean, late: boolean): number {
  const lost = Math.min(unit.hp, damage);
  const value = advanced && !late ? (unit.type === 'archer' ? 1.3 : unit.isFreeFlag ? 0.85 : 1.1) : 1;
  const knockout = unit.hp <= damage ? (unit.isFreeFlag ? 5 : 11) : 0;
  return (late ? 4.5 : 3.5) * lost * value + knockout;
}

function positionValue(
  obs: FogObservation, unit: TacticalUnit, at: GridCoord, allies: readonly TacticalUnit[], foes: readonly TacticalUnit[],
  fields: Fields | undefined, advanced: boolean, withdraw: boolean, hpLead: number
) {
  const cell = obs.map[at.y]![at.x]!;
  const index = at.y * obs.dimensions.width + at.x;
  const late = obs.maxTurns - obs.turn <= 10;
  // 最後一手以血量交換與高地數直接決勝。未見敵軍的血量不宜當作確定領先。
  if (advanced && obs.turn === obs.maxTurns && !withdraw) return cell.elev - (fields?.fog[index] ?? 0) * 0.04;
  const enemyGoals = foes.length ? foes : obs.deploymentZones[opponent(unit.side)];
  const approach = fields?.approach?.[index] ?? nearest(at, fields?.targets ?? enemyGoals);
  let score = cell.elev * (late && hpLead === 0 ? 7 : late ? 3 : unit.type === 'archer' ? 3.4 : 1.9);
  score += TERRAIN_DEFS[cell.terrain].defenseModifier * (cell.terrain === 'water' ? 3 : 1.2);
  score -= approach * (unit.isFreeFlag ? 0.22 : late && foes.length ? (hpLead < 0 ? 1.8 : 0.25) : foes.length ? 0.8 : 1.35);
  let adjacent = 0, aura = false, nearby = 0;
  for (const ally of allies) {
    const d = distance(at, ally);
    if (d === 1) adjacent++;
    if (d <= 2) {
      nearby++;
      if (ally.isFreeFlag) aura = true;
    }
  }
  if (advanced) score += Math.min(2, adjacent) * 1.5 + (aura && !unit.isFreeFlag ? 1.8 : 0);
  if (unit.isFreeFlag) {
    score += Math.min(3, nearby) * (advanced ? 1.5 : 0.6);
    if (obs.deploymentZones[unit.side].some(p => sameCell(p, at))) score += withdraw ? 25 : 2.4;
  }
  if (fields) {
    const threat = Math.max(0, fields.danger[index]! - UNIT_DEFS[unit.type].baseDef * 0.6);
    score -= threat * (advanced ? (unit.isFreeFlag || unit.hp <= 4 ? 1.9 : 1.05) : 0.26);
    if (advanced && late && hpLead >= 0) score -= threat * 0.8;
    if (advanced && unit.type === 'shield') score -= fields.charge[index]! * 2.5;
    if (advanced) score -= fields.fog[index]! * (unit.type === 'cavalry' ? 1.6 : 0.65);
    if (withdraw && fields.home) {
      score -= fields.home[index]! * (unit.isFreeFlag ? 16 : 22);
      if (!unit.isFreeFlag && obs.canRetreatNow && fields.home[index] === 0) score += 4;
    }
  }
  return score;
}

/** 只由規則引擎提供的可達路徑與合法目標組合候選；估價絕不改動觀測。 */
export function rankActions(
  obs: FogObservation, ctx: SearchContext, unitLimit: number, fields?: Fields, withdraw = false
): Candidate[] {
  const advanced = ctx.difficulty !== 'warrior';
  const late = obs.maxTurns - obs.turn <= 10;
  const candidates: Candidate[] = [];
  function add(action: TacticalAction, gain: number, hit?: Strike) {
    ctx.nodes++;
    candidates.push({ action, gain, order: gain + ctx.random() * 0.018, hit });
  }
  add({ type: 'skip' }, obs.pendingPostMove || late ? 0 : -0.55);
  const own = obs.visibleUnits.filter(u => u.side === obs.perspective &&
    (!obs.pendingPostMove || u.id === obs.pendingPostMove.unitId));
  const foes = obs.visibleUnits.filter(u => u.side !== obs.perspective);
  const hpLead = obs.visibleUnits.reduce((sum, u) => sum + (u.side === obs.perspective ? u.hp : -u.hp), 0);
  const recent = fields && advanced ? obs.recentEvents.slice(-6) : [];
  const goals = foes.length ? foes : obs.deploymentZones[opponent(obs.perspective)];
  if (own.length > unitLimit) {
    const priority = new Map(own.map(u => [u.id, nearest(u, goals) - UNIT_DEFS[u.type].mp -
      (u.type === 'archer' ? 2 : 0) - (withdraw && canUnitRetreat(obs, u.id) ? 100 : 0)]));
    own.sort((a, b) => priority.get(a.id)! - priority.get(b.id)!);
  }
  for (const unit of own.slice(0, unitLimit)) {
    const unitId = unit.id;
    if (withdraw && canUnitRetreat(obs, unitId)) add({ type: 'retreat', unitId }, 150 + unit.maxHp - unit.hp);
    const allies = obs.visibleUnits.filter(u => u.side === unit.side && u.id !== unitId);
    const initial = positionValue(obs, unit, unit, allies, foes, fields, advanced, withdraw, hpLead);
    function strikes(from: TacticalUnit, movement: number, path?: readonly GridCoord[]) {
      const targets = targetsFrom(obs, from);
      if (!targets.length) return;
      const displaced = path ? distance(unit, from) : obs.pendingPostMove?.chargeDisplacement ?? 0;
      const view = path ? { ...obs, visibleUnits: obs.visibleUnits.map(u => u.id === unitId ? from : u) } : obs;
      for (const targetId of targets) {
        const hit = previewCombat(view, unitId, targetId, displaced);
        if (!hit) continue;
        const target = foes.find(u => u.id === targetId)!;
        const exchange = advanced && obs.turn === obs.maxTurns
          ? (Math.min(target.hp, hit.damage) - Math.min(unit.hp, hit.counterDamage)) * 8 +
            (hit.defenderSurvives ? 0 : obs.map[target.y]![target.x]!.elev) - (hit.attackerSurvives ? 0 : obs.map[from.y]![from.x]!.elev)
          : material(target, hit.damage, advanced, late) - material(unit, hit.counterDamage, advanced, late);
        const terrainBonus = view.map[target.y]![target.x]!.terrain === 'water' ? 0.45 : 0;
        const gain = movement + exchange + terrainBonus;
        add(path ? { type: 'move_attack', unitId, targetId, path } : { type: 'stand_attack', unitId, targetId }, gain,
          { damage: hit.damage, counterDamage: hit.counterDamage });
      }
    }
    strikes(unit, 0);
    if (obs.pendingPostMove) continue;
    for (const tile of computeReachable(obs, unitId).values()) {
      const moved = { ...unit, x: tile.x, y: tile.y };
      let gain = positionValue(obs, unit, tile, allies, foes, fields, advanced, withdraw, hpLead) - initial;
      if (fields && !foes.length && !obs.vision.tileVisible[tile.y]![tile.x]) gain += 0.7;
      if (recent.some(e => e.kind === 'moved' && e.unitId === unitId && sameCell(e.from, tile))) gain -= 1.8;
      add({ type: 'move', unitId, path: tile.path }, gain);
      strikes(moved, gain, tile.path);
    }
  }
  return candidates.sort((a, b) => b.order - a.order);
}

function project(units: readonly TacticalUnit[], candidate: Candidate): TacticalUnit[] {
  const { action, hit } = candidate;
  if (action.type === 'skip') return [...units];
  const destination = 'path' in action ? action.path[action.path.length - 1] : undefined;
  const result: TacticalUnit[] = [];
  for (const u of units) {
    if (u.id === action.unitId) {
      const hp = u.hp - (hit?.counterDamage ?? 0);
      if (hp > 0 && action.type !== 'retreat') result.push({ ...u, x: destination?.x ?? u.x, y: destination?.y ?? u.y, hp });
    } else if ('targetId' in action && u.id === action.targetId) {
      const hp = u.hp - (hit?.damage ?? 0);
      if (hp > 0) result.push({ ...u, hp });
    } else result.push(u);
  }
  return result;
}

function beam(candidates: Candidate[], width: number) {
  const result: Candidate[] = [];
  const counts = new Map<string, number>();
  for (const c of candidates) {
    const a = c.action;
    const family = a.type === 'skip' ? 'skip' : [a.unitId, 'targetId' in a ? a.targetId : a.type].join('/');
    const count = counts.get(family) ?? 0;
    if (count >= Math.max(2, Math.ceil(width / 2))) continue;
    result.push(c);
    counts.set(family, count + 1);
    if (result.length === width) break;
  }
  return result;
}

/** 有限寬度的交替搜尋。每一層先嘗試最高交換價的走法。 */
function searchReplies(
  obs: FogObservation, known: readonly TacticalUnit[], play: Candidate, depth: number,
  width: number, unitLimit: number, ctx: SearchContext
): number {
  if (depth <= 1 || obs.turn >= obs.maxTurns || play.action.type === 'retreat') return play.gain;
  const units = project(known, play);
  const side = opponent(obs.perspective);
  if (!units.some(u => u.side === side && !u.isFreeFlag)) return play.gain;
  const replyView = projectedView(obs, units, side);
  const replies = rankActions(replyView, ctx, unitLimit);
  // 每多推一手，迷霧中有新棋子現形的機會越高，折減後續推測的交換收益。
  const discount = 0.8;
  if (depth === 2) return play.gain - discount * replies[0]!.gain;
  let best = -Infinity;
  for (const response of beam(replies, width)) {
    best = Math.max(best, searchReplies(replyView, units, response, depth - 1, width, unitLimit, ctx));
  }
  return play.gain - discount * best;
}

export function selectMove(
  obs: FogObservation, ranked: Candidate[], depth: number, width: number, units: number, ctx: SearchContext
): Candidate {
  if (depth === 1 || ranked[0]!.action.type === 'retreat') return ranked[0]!;
  let best = ranked[0]!, score = -Infinity;
  for (const play of beam(ranked, width)) {
    const value = searchReplies(obs, obs.visibleUnits, play, depth, Math.min(width, 2), units, ctx);
    if (value > score) { score = value; best = play; }
  }
  return best;
}
