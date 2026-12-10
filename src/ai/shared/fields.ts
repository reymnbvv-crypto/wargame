import type { FogObservation, GridCoord, TacticalUnit } from '../../contracts/index.ts';
import { distance, opponent } from '../../core/tactical/board.ts';
import { computeReachable } from '../../core/tactical/movement.ts';
import { TERRAIN_DEFS } from '../../data/terrains.ts';
import { UNIT_DEFS } from '../../data/units.ts';

/** 從目標反向逐成本展開，入水、入林與上坡的代價都取自遊戲地形。 */
export function distanceField(obs: FogObservation, goals: readonly GridCoord[]): Float64Array {
  const { dimensions: { width, height }, map } = obs;
  const cost = new Float64Array(width * height).fill(Infinity);
  const buckets: number[][] = [[]];
  for (const p of goals) {
    const index = p.y * width + p.x;
    if (cost[index] === 0) continue;
    cost[index] = 0;
    buckets[0]!.push(index);
  }
  for (let d = 0; d < buckets.length; d++) {
    for (const here of buckets[d] ?? []) {
      if (cost[here] !== d) continue;
      const x = here % width, y = Math.floor(here / width);
      const cell = map[y]![x]!;
      function visit(nx: number, ny: number) {
        const n = ny * width + nx;
        const step = cell.terrain === 'hill' && map[ny]![nx]!.elev === 1 ? 1 : TERRAIN_DEFS[cell.terrain].enterMpCost;
        const next = d + step;
        if (next >= cost[n]!) return;
        cost[n] = next;
        (buckets[next] ??= []).push(n);
      }
      if (x > 0) visit(x - 1, y);
      if (x + 1 < width) visit(x + 1, y);
      if (y > 0) visit(x, y - 1);
      if (y + 1 < height) visit(x, y + 1);
    }
  }
  return cost;
}

export function nearest(p: GridCoord, goals: readonly GridCoord[]): number {
  let best = Infinity;
  for (const target of goals) best = Math.min(best, distance(p, target));
  return best;
}

export function buildFields(obs: FogObservation, advanced: boolean, withdrawing: boolean) {
  const { width, height } = obs.dimensions;
  const enemy = opponent(obs.perspective);
  const foes = obs.visibleUnits.filter(u => u.side === enemy);
  const targets: GridCoord[] = [...foes];
  if (!targets.length) {
    // 只追已目擊且尚未重新探明的舊位置。無線索時才往對方公開部署區探索。
    for (const event of obs.recentEvents.slice(-8).reverse()) {
      const p = event.kind === 'moved' && event.side === enemy ? event.to :
        event.kind === 'combat' && event.attackerSide === enemy ? event.attackerPos : null;
      if (p && !obs.vision.tileVisible[p.y]![p.x]) { targets.push(p); break; }
    }
  }
  if (!targets.length) targets.push(...obs.deploymentZones[enemy]);
  const approach = advanced ? distanceField(obs, targets) : null;
  const home = withdrawing ? distanceField(obs, obs.deploymentZones[obs.perspective]) : null;
  const danger = new Float32Array(width * height);
  const charge = new Uint8Array(width * height);
  const fog = new Float32Array(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    let risk = obs.vision.tileVisible[y]![x] ? 0 : 0.25;
    if (advanced) {
      for (let ny = Math.max(0, y - 1); ny <= Math.min(height - 1, y + 1); ny++) {
        for (let nx = Math.max(0, x - 1); nx <= Math.min(width - 1, x + 1); nx++) {
          if (Math.abs(nx - x) + Math.abs(ny - y) <= 1 && obs.map[ny]![nx]!.terrain === 'forest' &&
            !obs.vision.forestReveal[ny]![nx]) risk += 0.5;
        }
      }
    }
    fog[y * width + x] = risk;
  }
  // 以雙方已知棋子估算走得到的攻擊起點，包含地形耗點、阻擋及重盾控制區。
  const enemyMoves = { ...obs, perspective: enemy, activeSide: enemy, pendingPostMove: null };
  for (const foe of foes) {
    const def = UNIT_DEFS[foe.type];
    const pressure = new Float32Array(width * height);
    const origins: GridCoord[] = [foe];
    if (advanced) origins.push(...computeReachable(enemyMoves, foe.id).values());
    for (const at of origins) {
      const cell = obs.map[at.y]![at.x]!;
      const range = foe.type === 'archer' ? 3 + cell.elev : foe.type === 'spear' ? 2 : 1;
      const charged = foe.type === 'cavalry' && distance(at, foe) >= 3 && !TERRAIN_DEFS[cell.terrain].forbidsCavalryCharge;
      for (let y = Math.max(at.y - range, 0); y <= Math.min(at.y + range, height - 1); y++) {
        for (let x = Math.max(at.x - range, 0); x <= Math.min(at.x + range, width - 1); x++) {
          const d = Math.abs(x - at.x) + Math.abs(y - at.y);
          if (!d || d > range || (foe.type === 'archer' && d === 1)) continue;
          if (foe.type === 'spear' && d === 2 && (x !== at.x && y !== at.y ||
            obs.map[(y + at.y) / 2]![(x + at.x) / 2]!.elev || cell.elev < obs.map[y]![x]!.elev)) continue;
          const i = y * width + x;
          const strength = (def.baseAtk + (charged ? 2 : 0)) * (at === foe ? 1 : 0.75);
          pressure[i] = Math.max(pressure[i]!, strength);
          if (charged) charge[i] = 1;
        }
      }
    }
    for (let i = 0; i < pressure.length; i++) {
      if (pressure[i]) danger[i] = Math.max(danger[i]!, pressure[i]!) + Math.min(danger[i]!, pressure[i]!) * 0.12;
    }
  }
  return { approach, home, targets, danger, charge, fog };
}

export function wantsRetreat(own: readonly TacticalUnit[], foes: readonly TacticalUnit[]): boolean {
  const regulars = own.filter(u => !u.isFreeFlag);
  const enemies = foes.filter(u => !u.isFreeFlag);
  if (!regulars.length || !enemies.length) return false;
  const hp = regulars.reduce((n, u) => n + u.hp, 0);
  const strength = enemies.reduce((n, u) => n + u.hp, 0);
  const maximum = regulars.reduce((n, u) => n + u.maxHp, 0);
  const overwhelmed = enemies.length >= 3 * regulars.length && strength >= hp * 3.5;
  return overwhelmed || (hp <= maximum * 0.55 && strength >= hp * 2.8 &&
    (enemies.length > regulars.length || hp <= maximum * 0.28));
}
