import type { RecruitableUnitType } from '../../contracts/index.ts';
import { UNIT_DEFS } from '../../data/units.ts';

/** 同一枚名冊棋子在布陣及戰役簡報採用相同的血量與兵種量尺。 */
export function fightingStrength(unit: { type: RecruitableUnitType; hp: number; maxHp: number }): number {
  const def = UNIT_DEFS[unit.type];
  return (def.baseAtk + 0.7 * def.baseDef + 0.5 * def.mp) * (0.2 + 0.8 * unit.hp / unit.maxHp);
}
