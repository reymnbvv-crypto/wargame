import type {
  BattleSide, BoardDimensions, GridCoord, TacticalBattleSetup, TacticalUnit
} from '../../contracts/index.ts';

export const sides = ['attacker', 'defender'] as const;

export function opponent(side: BattleSide): BattleSide {
  return side === 'attacker' ? 'defender' : 'attacker';
}

export function poolFor(setup: TacticalBattleSetup, side: BattleSide) {
  return side === 'attacker' ? setup.attackerPool : setup.defenderPool;
}

export function onField(unit: TacticalUnit): boolean {
  return unit.alive && !unit.retreated;
}

/** 只複製座標，避免將 TacticalUnit 的其餘欄位帶入路徑或迷霧事件。 */
export function position({ x, y }: GridCoord): GridCoord {
  return { x, y };
}

export function key({ x, y }: GridCoord): string {
  return `${x},${y}`;
}

export function sameCell(a: GridCoord, b: GridCoord): boolean {
  return a.x === b.x && a.y === b.y;
}

export function distance(a: GridCoord, b: GridCoord): number {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

export function inBounds(p: GridCoord, size: BoardDimensions): boolean {
  return Number.isInteger(p.x) && Number.isInteger(p.y) &&
    p.x >= 0 && p.x < size.width && p.y >= 0 && p.y < size.height;
}
