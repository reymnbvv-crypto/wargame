import type {
  BattleSide, FogObservation, FogSafeBattleEvent, GridCoord, TacticalBattleSetup,
  TacticalBattleState, TacticalUnit, VisionData
} from '../../contracts/index.ts';
import { TERRAIN_DEFS } from '../../data/terrains.ts';
import { UNIT_DEFS } from '../../data/units.ts';
import { distance, onField, poolFor, sameCell, sides } from './board.ts';

type TerrainMap = TacticalBattleSetup['map'];

/** 由格心走到格心，射線恰過格角時檢查兩側，端點本身可見。 */
export function hasLineOfSight(map: TerrainMap, from: GridCoord, to: GridCoord): boolean {
  const eye = map[from.y]![from.x]!.elev;
  const target = map[to.y]![to.x]!.elev;
  if (eye < target) return distance(from, to) === 1;

  function blocks(x: number, y: number): boolean {
    const cell = map[y]![x]!;
    return eye === 0 ? cell.elev > 0 || TERRAIN_DEFS[cell.terrain].blocksLowSight
      : cell.elev >= eye && target < eye;
  }
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const sx = Math.sign(dx);
  const sy = Math.sign(dy);
  const stepX = Math.abs(1 / dx);
  const stepY = Math.abs(1 / dy);
  let crossX = stepX / 2;
  let crossY = stepY / 2;
  let { x, y } = from;
  while (x !== to.x || y !== to.y) {
    if (Math.abs(crossX - crossY) < 1e-9) {
      if (blocks(x + sx, y) && blocks(x, y + sy)) return false;
      x += sx;
      y += sy;
      crossX += stepX;
      crossY += stepY;
    } else if (crossX < crossY) {
      x += sx;
      crossX += stepX;
    } else {
      y += sy;
      crossY += stepY;
    }
    if ((x !== to.x || y !== to.y) && blocks(x, y)) return false;
  }
  return true;
}

function sightRadius(map: TerrainMap, unit: TacticalUnit): number {
  return UNIT_DEFS[unit.type].vision + map[unit.y]![unit.x]!.elev;
}

export function canSpot(map: TerrainMap, observer: TacticalUnit, target: GridCoord): boolean {
  const d = Math.hypot(target.x - observer.x, target.y - observer.y);
  const concealed = TERRAIN_DEFS[map[target.y]![target.x]!.terrain].grantsForestConcealment;
  return d <= sightRadius(map, observer) + 0.5 && (!concealed || d <= 2.05) &&
    hasLineOfSight(map, observer, target);
}

function scanned(map: TerrainMap, vision: VisionData, p: GridCoord): boolean {
  const concealed = TERRAIN_DEFS[map[p.y]![p.x]!.terrain].grantsForestConcealment;
  return (concealed ? vision.forestReveal : vision.tileVisible)[p.y]![p.x]!;
}

export function computeVision(state: TacticalBattleState, side: BattleSide): VisionData {
  const { map, dimensions: { width, height } } = state.setup;
  const grid = () => Array.from({ length: height }, () => Array<boolean>(width).fill(false));
  const tileVisible = grid();
  const forestReveal = grid();
  for (const u of state.units) {
    if (u.side !== side || !onField(u)) continue;
    const r = sightRadius(map, u);
    for (let y = Math.max(0, u.y - r); y <= Math.min(height - 1, u.y + r); y++) {
      for (let x = Math.max(0, u.x - r); x <= Math.min(width - 1, u.x + r); x++) {
        const d = Math.hypot(x - u.x, y - u.y);
        if (d > r + 0.5 || !hasLineOfSight(map, u, { x, y })) continue;
        tileVisible[y]![x] = true;
        if (d <= 2.05) forestReveal[y]![x] = true;
      }
    }
  }
  const vision = { width, height, tileVisible, forestReveal, detectedEnemyIds: [] as string[] };
  if (state.phase !== 'deployment') {
    vision.detectedEnemyIds = state.units
      .filter(u => u.side !== side && onField(u) && scanned(map, vision, u))
      .map(u => u.id).sort();
  }
  return vision;
}

type Witness = (id: string, at?: GridCoord) => boolean;
type SideEvents = Record<BattleSide, FogSafeBattleEvent[]>;
// 事件當時的可見欄位隨權威狀態一起序列化，日後的視野不能反向揭露先前的暗箭。
type LoggedState = TacticalBattleState & { readonly witnessedEvents?: Readonly<SideEvents> };

function witness(state: TacticalBattleState, side: BattleSide, vision: VisionData, live: boolean): Witness {
  const detected = new Set(vision.detectedEnemyIds);
  const units = new Map(state.units.map(u => [u.id, u]));
  return (id, at) => {
    const u = units.get(id);
    if (!u) return false;
    if (u.side === side) return true;
    return detected.has(id) && (!at || (live ? sameCell(u, at) : scanned(state.setup.map, vision, at)));
  };
}

function filterEvent(event: FogSafeBattleEvent, sees: Witness): FogSafeBattleEvent | null {
  switch (event.kind) {
    case 'moved':
      return sees(event.unitId, event.from) && sees(event.unitId, event.to) ? event : null;
    case 'ambushed_by_unit':
      return sees(event.unitId, event.stoppedAt) && sees(event.revealedEnemyId, event.enemyPos) ? event : null;
    case 'stopped_by_hidden_zoc': {
      if (!sees(event.unitId, event.stoppedAt)) return null;
      const revealedShieldIds = event.revealedShieldIds.filter(id => sees(id));
      return revealedShieldIds.length ? { ...event, revealedShieldIds } : null;
    }
    case 'combat':
      if (!sees(event.targetId, event.targetPos)) return null;
      if (event.attackerId && event.attackerPos && sees(event.attackerId, event.attackerPos)) return event;
      return { ...event, attackerId: null, attackerPos: null };
    case 'flag_fallen':
      return sees(event.unitId, event.at) ? event : null;
    case 'unit_retreated':
      return sees(event.unitId, event.from) ? event : null;
    case 'skipped':
      return event;
  }
}

function filtered(events: readonly FogSafeBattleEvent[], sees: Witness): FogSafeBattleEvent[] {
  return events.map(event => filterEvent(event, sees)).filter(event => event !== null);
}

function history(state: LoggedState, side: BattleSide): readonly FogSafeBattleEvent[] {
  if (state.witnessedEvents) return state.witnessedEvents[side];
  // 只有公開契約欄位的快照缺少過往視野，僅能確定己方曾目擊自己的單位。
  const own = new Set(state.units.filter(u => u.side === side).map(u => u.id));
  return filtered(state.eventLog, id => own.has(id));
}

/** 將一次移動或一次交戰分別依其發生前後的視野記錄，全圖事件只留在權威狀態。 */
export function recordEvents(
  before: TacticalBattleState, after: TacticalBattleState, events: FogSafeBattleEvent[], emitted: SideEvents
): TacticalBattleState {
  const witnessedEvents: SideEvents = { attacker: [], defender: [] };
  for (const side of sides) {
    const from = witness(before, side, computeVision(before, side), true);
    const to = witness(after, side, computeVision(after, side), true);
    const seen = filtered(events, (id, at) => from(id, at) || to(id, at));
    emitted[side].push(...seen);
    witnessedEvents[side] = [...history(before, side), ...seen];
  }
  const logged: LoggedState = { ...after, witnessedEvents, eventLog: [...before.eventLog, ...events] };
  return logged;
}

export function createFogObservation(state: TacticalBattleState, side: BattleSide): FogObservation {
  const { setup } = state;
  const vision = computeVision(state, side);
  const detected = new Set(vision.detectedEnemyIds);
  const visibleUnits = state.units.filter(u => onField(u) && (u.side === side || detected.has(u.id)));
  const zone = setup.deploymentZones[side];
  return {
    battleId: setup.battleId, perspective: side, phase: state.phase, turn: state.turn,
    maxTurns: setup.maxTurns, activeSide: state.activeSide, dimensions: setup.dimensions,
    map: setup.map, deploymentZones: setup.deploymentZones, vision, visibleUnits,
    canRetreatNow: visibleUnits.some(u => u.side === side && u.type === 'flag' && zone.some(p => sameCell(p, u))),
    ownRetreatedCount: state.units.filter(u => u.side === side && !u.isFreeFlag && u.retreated).length,
    ownReserveCount: poolFor(setup, side).length - state.selectedRosterIds[side].length,
    pendingPostMove: state.activeSide === side ? state.pendingPostMove : null,
    recentEvents: filtered(history(state, side), witness(state, side, vision, false))
  };
}
