import type {
  CombatModifierItem, CombatPreview, CombatStatBreakdown, FogObservation,
  TacticalBattleSetup, TacticalUnit
} from '../../contracts/index.ts';
import { TERRAIN_DEFS } from '../../data/terrains.ts';
import { UNIT_DEFS } from '../../data/units.ts';
import { distance, onField, sameCell } from './board.ts';
import { canSpot } from './vision.ts';

type TerrainMap = TacticalBattleSetup['map'];

function inAttackRange(
  map: TerrainMap, units: readonly TacticalUnit[], attacker: TacticalUnit, target: TacticalUnit
): boolean {
  const dist = distance(attacker, target);
  const elev = map[attacker.y]![attacker.x]!.elev;
  if (attacker.type === 'archer') return dist >= 2 && dist <= 3 + elev;
  if (dist === 1) return true;
  if (attacker.type !== 'spear' || dist !== 2 || (attacker.x !== target.x && attacker.y !== target.y)) return false;
  const mid = { x: (attacker.x + target.x) / 2, y: (attacker.y + target.y) / 2 };
  return elev >= map[target.y]![target.x]!.elev && elev >= map[mid.y]![mid.x]!.elev &&
    !units.some(u => onField(u) && u.side !== attacker.side && sameCell(u, mid));
}

/** 移動攻擊只能指定目前已偵測、且移動後仍在共享視野內的目標。 */
export function targetsFrom(observation: FogObservation, attacker: TacticalUnit): readonly string[] {
  const { visibleUnits, map, vision } = observation;
  const original = visibleUnits.find(u => u.id === attacker.id);
  if (!original || attacker.side !== observation.perspective || !onField(attacker)) return [];
  const moved = !sameCell(original, attacker);
  return visibleUnits.filter(target =>
    target.side !== attacker.side && onField(target) && vision.detectedEnemyIds.includes(target.id) &&
    inAttackRange(map, visibleUnits, attacker, target) &&
    (!moved || visibleUnits.some(ally => ally.side === attacker.side &&
      canSpot(map, ally.id === attacker.id ? attacker : ally, target)))
  ).map(target => target.id);
}

export function getValidAttackTargets(observation: FogObservation, unitId: string): readonly string[] {
  const unit = observation.visibleUnits.find(u => u.id === unitId);
  return unit ? targetsFrom(observation, unit) : [];
}

function flagAura(unit: TacticalUnit, units: readonly TacticalUnit[]): boolean {
  return unit.type !== 'flag' && units.some(u => {
    if (u.side !== unit.side || u.type !== 'flag' || !onField(u)) return false;
    const d = distance(unit, u);
    return d >= 1 && d <= 2;
  });
}

function breakdown(items: CombatModifierItem[]): CombatStatBreakdown {
  return { items, total: items.reduce((sum, item) => sum + item.value, 0) };
}

function attackStat(
  map: TerrainMap, units: readonly TacticalUnit[], attacker: TacticalUnit, target: TacticalUnit,
  dist: number, charged: boolean
): CombatStatBreakdown {
  const items = [{ label: '基礎攻擊', value: UNIT_DEFS[attacker.type].baseAtk }];
  const height = map[attacker.y]![attacker.x]!.elev - map[target.y]![target.x]!.elev;
  if (height) items.push({ label: height > 0 ? '高打低' : '低打高', value: height });
  if (flagAura(attacker, units)) items.push({ label: '軍旗激勵', value: 1 });
  if (attacker.type === 'spear' && dist === 2) items.push({ label: '長柄突刺', value: -1 });
  if (attacker.type === 'spear' && target.type === 'cavalry') items.push({ label: '反騎槍陣', value: 2 });
  if (charged) items.push({ label: '輕騎衝鋒', value: 2 });
  return breakdown(items);
}

function defenseStat(
  map: TerrainMap, units: readonly TacticalUnit[], defender: TacticalUnit, dist: number, shattered: boolean
) {
  const terrain = TERRAIN_DEFS[map[defender.y]![defender.x]!.terrain];
  const items = [{ label: '基礎防禦', value: UNIT_DEFS[defender.type].baseDef }];
  if (flagAura(defender, units)) items.push({ label: '軍旗激勵', value: 1 });
  if (terrain.defenseModifier) items.push({ label: terrain.name, value: terrain.defenseModifier });
  if (dist >= 2 && terrain.rangedDefenseBonus) items.push({ label: '林內遠程掩護', value: terrain.rangedDefenseBonus });
  if (dist >= 2 && defender.type === 'shield') items.push({ label: '盾牌格擋', value: 2 });
  const adjacent = units.filter(u => onField(u) && distance(u, defender) === 1);
  const allies = adjacent.filter(u => u.side === defender.side).length;
  const flanked = adjacent.length - allies >= 2;
  if (allies) items.push({ label: '鄰接援護', value: Math.min(2, allies) });
  if (flanked) items.push({ label: '夾擊', value: -2 });
  if (shattered) items.push({ label: '破盾衝散', value: -3 });
  return { stat: breakdown(items), flanked };
}

/** 同一套公式用於玩家可見盤面的預測及權威盤面的實際結算。 */
export function resolveCombat(
  map: TerrainMap, units: readonly TacticalUnit[], attacker: TacticalUnit, target: TacticalUnit,
  chargeDisplacement: number
): CombatPreview {
  const dist = distance(attacker, target);
  const terrain = TERRAIN_DEFS[map[attacker.y]![attacker.x]!.terrain];
  const isCharged = attacker.type === 'cavalry' && chargeDisplacement >= 3 && !terrain.forbidsCavalryCharge;
  const isShattered = isCharged && target.type === 'shield';
  const atkBreakdown = attackStat(map, units, attacker, target, dist, isCharged);
  const { stat: defBreakdown, flanked: isFlanked } = defenseStat(map, units, target, dist, isShattered);
  const damage = Math.max(1, atkBreakdown.total - defBreakdown.total);
  const defenderSurvives = target.hp > damage;
  let noCounterReason = '';
  if (!defenderSurvives) noCounterReason = '守方陣亡';
  else if (dist !== 1) noCounterReason = '超出反擊距離';
  else if (isFlanked) noCounterReason = '守方遭夾擊';
  else if (isShattered) noCounterReason = '重盾遭衝散';
  else if (target.type === 'archer') noCounterReason = '弓手無法反擊';
  const canCounter = !noCounterReason;
  const counterAtkBreakdown = canCounter ? attackStat(map, units, target, attacker, 1, false) : null;
  const counterDefBreakdown = canCounter ? defenseStat(map, units, attacker, 1, false).stat : null;
  const counterDamage = counterAtkBreakdown && counterDefBreakdown
    ? Math.max(0, counterAtkBreakdown.total - 1 - counterDefBreakdown.total) : 0;
  return {
    dist, atkBreakdown, defBreakdown, isCharged, isShattered, isFlanked, damage, defenderSurvives,
    canCounter, noCounterReason, counterAtkBreakdown, counterDefBreakdown, counterDamage,
    attackerSurvives: attacker.hp > counterDamage
  };
}

export function previewCombat(
  observation: FogObservation, attackerId: string, targetId: string, chargeDisplacement?: number
): CombatPreview | null {
  const attacker = observation.visibleUnits.find(u => u.id === attackerId);
  const target = observation.visibleUnits.find(u => u.id === targetId);
  if (!attacker || !target || !targetsFrom(observation, attacker).includes(targetId)) return null;
  const pending = observation.pendingPostMove;
  const displacement = chargeDisplacement ?? (pending?.unitId === attackerId ? pending.chargeDisplacement : 0);
  return resolveCombat(observation.map, observation.visibleUnits, attacker, target, displacement);
}
