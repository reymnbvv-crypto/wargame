import type {
  AiDifficulty, GridCoord, SideDeploymentPlan, TacticalDeploymentAiRequest, TalentProfile, UnitType
} from '../../contracts/index.ts';
import { createSeededRng } from '../../core/rng.ts';
import { inBounds, key } from '../../core/tactical/board.ts';
import { fightingStrength } from '../shared/strength.ts';

export function sampleDifficulty(profile: TalentProfile, seed: number): AiDifficulty {
  const total = profile.warrior + profile.general + profile.marshal;
  if (total <= 0) return 'warrior';
  const roll = createSeededRng(seed)() * total;
  if (roll < profile.warrior) return 'warrior';
  return roll < profile.warrior + profile.general ? 'general' : 'marshal';
}

function center(cells: readonly GridCoord[]): GridCoord {
  return {
    x: cells.reduce((n, p) => n + p.x, 0) / cells.length,
    y: cells.reduce((n, p) => n + p.y, 0) / cells.length
  };
}

export function chooseDeployment({ setup, side, seed }: TacticalDeploymentAiRequest): SideDeploymentPlan {
  const rng = createSeededRng(seed);
  const pool = side === 'attacker' ? setup.attackerPool : setup.defenderPool;
  const flags = setup.freeFlagCount[side];
  const cells = [...new Map(setup.deploymentZones[side].filter(p => inBounds(p, setup.dimensions)).map(p => [key(p), p])).values()];
  const count = Math.min(setup.combatWidth, pool.length, cells.length - flags);
  if (count < 1) throw new RangeError('部署區或名冊不足以排入一名戰兵與配發的旗手。');
  const choices = pool.map(unit => ({ unit, quality: fightingStrength(unit) + 3 * unit.hp / unit.maxHp + rng() * 0.12 }));
  const selected: typeof pool[number][] = [];
  const counts = new Map<UnitType, number>();
  while (selected.length < count) {
    const score = (p: typeof choices[number]) => p.quality - 2.8 * (counts.get(p.unit.type) ?? 0);
    choices.sort((a, b) => score(b) - score(a));
    const { unit } = choices.shift()!;
    selected.push(unit);
    counts.set(unit.type, (counts.get(unit.type) ?? 0) + 1);
  }
  const home = center(cells);
  const away = center(setup.deploymentZones[side === 'attacker' ? 'defender' : 'attacker']);
  const length = Math.hypot(away.x - home.x, away.y - home.y) || 1;
  const dx = (away.x - home.x) / length;
  const dy = (away.y - home.y) / length;
  const spots = cells.map(p => ({
    p, front: (p.x - home.x) * dx + (p.y - home.y) * dy,
    flank: Math.abs((p.x - home.x) * dy - (p.y - home.y) * dx), tie: rng() * 0.05
  }));
  function place(type: UnitType, rearFlag = false): GridCoord {
    const frontWeight = type === 'archer' || rearFlag ? -1.3 : 1.4;
    const flankWeight = type === 'cavalry' ? 0.7 : -0.8;
    function score(s: typeof spots[number]) {
      const cell = setup.map[s.p.y]![s.p.x]!;
      return frontWeight * s.front + flankWeight * s.flank + s.tie +
        cell.elev * (type === 'archer' ? 5 : 1.5) - (cell.terrain === 'water' ? 50 : 0);
    }
    spots.sort((a, b) => score(b) - score(a));
    return spots.shift()!.p;
  }
  const rangedSpots = new Map<string, GridCoord>();
  for (const unit of selected) {
    if (unit.type === 'archer' && spots.some(s => setup.map[s.p.y]![s.p.x]!.elev === 1)) {
      rangedSpots.set(unit.rosterUnitId, place('archer'));
    }
  }
  const flagPlacements = Array.from({ length: flags }, (_, slotIndex) => ({ slotIndex, ...place('flag', slotIndex === 0) }));
  return { selectedUnitIds: selected.map(u => u.rosterUnitId),
    placements: selected.map(u => ({ rosterUnitId: u.rosterUnitId, ...(rangedSpots.get(u.rosterUnitId) ?? place(u.type)) })), flagPlacements };
}
