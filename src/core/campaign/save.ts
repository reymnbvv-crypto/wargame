import { BASE_TURN_LIMIT, TACTICAL_BOARD_LIMITS, type CampaignState, type PendingBattle, type Result } from '../../contracts/index.ts';
import { FACILITY_DEFS, STRONGHOLD_DEFS } from '../../data/strongholds.ts';
import { TERRAIN_DEFS } from '../../data/terrains.ts';
import { RECRUITABLE_UNIT_TYPES } from '../../data/units.ts';
import { computeFreeFlagCount } from '../tactical/index.ts';
import { roadBetween, type CampaignSnapshot } from './state.ts';

type Check = (value: unknown) => boolean;
const object = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const string: Check = v => typeof v === 'string';
const id: Check = v => typeof v === 'string' && v.length > 0;
const bool: Check = v => typeof v === 'boolean';
const num: Check = v => typeof v === 'number' && Number.isFinite(v);
const integer = (min: number, max = Number.MAX_SAFE_INTEGER): Check =>
  v => typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
const natural = integer(0);
const positive = integer(1);
const signed = integer(Number.MIN_SAFE_INTEGER);
const seed = integer(0, 0xffffffff);
const oneOf = (...choices: readonly string[]): Check => v => typeof v === 'string' && choices.includes(v);
const nullable = (check: Check): Check => v => v === null || check(v);
const list = (check: Check): Check => v => Array.isArray(v) && v.every(check);
const ids: Check = v => Array.isArray(v) && v.every(id) && new Set(v).size === v.length;
const record = (check: Check): Check => v => object(v) && Object.values(v).every(check);
const shape = (fields: Record<string, Check>): Check => v => object(v) &&
  Object.entries(fields).every(([key, check]) => Object.hasOwn(v, key) && check(v[key]));
const keyed = (check: Check): Check => v => object(v) &&
  Object.entries(v).every(([key, item]) => object(item) && item.id === key && check(item));
const both = (check: Check) => shape({ attacker: check, defender: check });

const dim = TACTICAL_BOARD_LIMITS;
const dimensions = shape({ width: integer(dim.minWidth, dim.maxWidth), height: integer(dim.minHeight, dim.maxHeight) });
const config = shape({ dimensions, combatWidth: positive, mapTemplateId: id });
const coord = shape({ x: natural, y: natural });
const unitType = oneOf(...RECRUITABLE_UNIT_TYPES);
const weight: Check = v => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const faction = shape({ id, name: string, color: string, isPlayer: bool, isNeutral: bool, capitalNodeId: id,
  gold: natural, reputationScore: integer(0, 100), talentProfile: shape({ warrior: weight, general: weight, marshal: weight }),
  eliminated: bool });
const node = shape({ id, name: string, strongholdType: oneOf(...Object.keys(STRONGHOLD_DEFS)),
  pos: shape({ x: num, y: num }), ownerFactionId: id, economyLevel: positive, facilitySlots: natural,
  facilities: list(oneOf(...Object.keys(FACILITY_DEFS))), battleConfig: config, garrisonUnitIds: ids });
const road = shape({ id, fromNodeId: id, toNodeId: id, wildernessName: string,
  wildernessTerrain: oneOf('forest', 'mountain', 'river', 'plain'), encounterBattleConfig: config });
const unit = shape({ id, factionId: id, type: unitType, hp: positive, maxHp: positive,
  locationNodeId: id, activeOrderId: nullable(id), battlesFought: natural, kills: natural });
const order = shape({ id, factionId: id, unitIds: ids, fromNodeId: id, nextNodeId: id,
  remainingRoute: list(id), roadId: id, issuedOnDay: positive });
const relation = shape({ factionA: id, factionB: id, status: oneOf('peace', 'war_declared', 'at_war'),
  declaredBy: nullable(id), declaredOnDay: nullable(natural), warStartsOnDay: nullable(natural) });
const snapshot = shape({ rosterUnitId: id, type: unitType, hp: positive, maxHp: positive });
const battleSetup = shape({ battleId: id, seed, dimensions,
  map: list(list(shape({ terrain: oneOf(...Object.keys(TERRAIN_DEFS)), elev: integer(0, 1) }))),
  combatWidth: positive, maxTurns: integer(BASE_TURN_LIMIT), deploymentZones: both(list(coord)),
  attackerFactionId: id, defenderFactionId: id, attackerPool: list(snapshot), defenderPool: list(snapshot),
  freeFlagCount: both(positive) });
const battle = shape({ id, kind: oneOf('stronghold_assault', 'road_encounter'), day: positive,
  locationNodeId: nullable(id), roadId: nullable(id), title: string, attackerFactionId: id, defenderFactionId: id,
  attackerOriginNodeId: id, defenderOriginNodeId: id, attackerUnitIds: ids, defenderUnitIds: ids,
  canDefenderPreRetreat: bool, defenderRetreatOptions: ids, battleSetup, assignedAiDifficulty: oneOf('warrior', 'general', 'marshal') });
const funding = shape({ baseCrisisAid: natural, performanceModifier: signed, supplyAndDiplomacyModifier: signed,
  totalAid: natural, notes: list(string) });
const ledger = shape({ day: positive, factionId: id, industryIncome: natural, funding, battleSpoils: natural,
  expenses: natural, endingGold: natural, healedUnitCount: natural, events: list(string) });
const activity = shape({ busyUnitIds: ids,
  accounts: record(shape({ expenses: natural, battleSpoils: natural, events: list(string) })),
  waitingArrivals: list(shape({ factionId: id, originId: id, targetId: id, unitIds: ids })) });
const campaign = shape({ schemaVersion: v => v === 2, scenarioId: id, day: positive, seed,
  phase: oneOf('planning', 'resolving_battles', 'game_over'), winnerFactionId: nullable(id),
  factions: keyed(faction), strongholds: keyed(node), roads: keyed(road), units: keyed(unit),
  marchOrders: keyed(order), diplomacy: list(relation), pendingBattles: list(battle), ledger: list(ledger),
  nextIdCounter: positive });

function validBattle(state: CampaignState, battle: PendingBattle) {
  const setup = battle.battleSetup;
  const { width, height } = setup.dimensions;
  if (battle.day !== state.day || setup.battleId !== battle.id || battle.attackerFactionId === battle.defenderFactionId ||
    setup.attackerFactionId !== battle.attackerFactionId || setup.defenderFactionId !== battle.defenderFactionId ||
    !Object.hasOwn(state.strongholds, battle.attackerOriginNodeId) || !Object.hasOwn(state.strongholds, battle.defenderOriginNodeId) ||
    setup.map.length !== height || setup.map.some(row => row.length !== width ||
      row.some(cell => cell.elev !== TERRAIN_DEFS[cell.terrain].elev))) return false;
  for (const side of ['attacker', 'defender'] as const) {
    const attackers = side === 'attacker';
    const pool = attackers ? setup.attackerPool : setup.defenderPool;
    const ids = attackers ? battle.attackerUnitIds : battle.defenderUnitIds;
    const factionId = attackers ? battle.attackerFactionId : battle.defenderFactionId;
    const zone = setup.deploymentZones[side];
    const zoneKeys = new Set(zone.map(p => p.y * width + p.x));
    if (setup.freeFlagCount[side] !== computeFreeFlagCount(setup.combatWidth) || !ids.length ||
      pool.length !== ids.length || new Set(pool.map(u => u.rosterUnitId)).size !== ids.length ||
      zoneKeys.size !== zone.length || zone.length < 1 + setup.freeFlagCount[side] ||
      zone.some(p => p.x >= width || p.y >= height) || pool.some(u => {
        const current = state.units[u.rosterUnitId];
        return !ids.includes(u.rosterUnitId) || current?.factionId !== factionId || current.type !== u.type ||
          current.hp !== u.hp || current.maxHp !== u.maxHp;
      })) return false;
  }
  if (battle.kind === 'road_encounter') {
    const route = battle.roadId === null ? undefined : state.roads[battle.roadId];
    return !!route && battle.locationNodeId === null &&
      ((route.fromNodeId === battle.attackerOriginNodeId && route.toNodeId === battle.defenderOriginNodeId) ||
       (route.toNodeId === battle.attackerOriginNodeId && route.fromNodeId === battle.defenderOriginNodeId)) &&
      !battle.canDefenderPreRetreat && !battle.defenderRetreatOptions.length;
  }
  const target = battle.locationNodeId === null ? undefined : state.strongholds[battle.locationNodeId];
  return !!target && target.id === battle.defenderOriginNodeId && target.ownerFactionId === battle.defenderFactionId &&
    battle.roadId === null && battle.canDefenderPreRetreat === (battle.defenderRetreatOptions.length > 0) &&
    battle.defenderRetreatOptions.every(id => state.strongholds[id]?.ownerFactionId === battle.defenderFactionId &&
      roadBetween(state, target.id, id));
}

/** 除了欄位型別，也檢查雙向索引，避免讀入後才在行軍或結算時發現孤兒名冊。 */
function consistent(state: CampaignSnapshot): boolean {
  const { factions, strongholds, units, marchOrders, pendingBattles, dayActivity } = state;
  const hasNode = (id: string) => Object.hasOwn(strongholds, id);
  const hasFaction = (id: string) => Object.hasOwn(factions, id);
  if (!Object.keys(factions).length || !Object.keys(strongholds).length ||
    Object.values(factions).some(f => !hasNode(f.capitalNodeId)) ||
    (state.winnerFactionId !== null && !hasFaction(state.winnerFactionId)) ||
    (state.phase === 'resolving_battles') !== (pendingBattles.length > 0) ||
    (state.phase === 'game_over') !== (state.winnerFactionId !== null) ||
    state.ledger.some(entry => !hasFaction(entry.factionId) || entry.day >= state.day) ||
    Object.values(state.roads).some(r => r.fromNodeId === r.toNodeId || !hasNode(r.fromNodeId) || !hasNode(r.toNodeId))) return false;
  const pairs = new Set<string>();
  for (const r of state.diplomacy) {
    const pair = JSON.stringify([r.factionA, r.factionB]);
    if (!hasFaction(r.factionA) || !hasFaction(r.factionB) || r.factionA >= r.factionB || pairs.has(pair) ||
      (r.declaredBy !== null && r.declaredBy !== r.factionA && r.declaredBy !== r.factionB) ||
      (r.status === 'war_declared' && (r.declaredBy === null || r.declaredOnDay === null ||
        r.warStartsOnDay !== r.declaredOnDay + 1))) return false;
    pairs.add(pair);
  }
  const stationed = new Set<string>();
  for (const n of Object.values(strongholds)) {
    if (!hasFaction(n.ownerFactionId) || n.economyLevel > STRONGHOLD_DEFS[n.strongholdType].maxEconomyLevel ||
      n.facilities.length > n.facilitySlots || new Set(n.facilities).size !== n.facilities.length) return false;
    for (const id of n.garrisonUnitIds) {
      if (stationed.has(id) || units[id]?.locationNodeId !== n.id || units[id]?.factionId !== n.ownerFactionId) return false;
      stationed.add(id);
    }
  }
  for (const o of Object.values(marchOrders)) {
    const path = [o.fromNodeId, o.nextNodeId, ...o.remainingRoute];
    if (strongholds[o.fromNodeId]?.ownerFactionId !== o.factionId || !o.unitIds.length ||
      roadBetween(state, o.fromNodeId, o.nextNodeId)?.id !== o.roadId ||
      path.slice(1).some((id, i) => !roadBetween(state, path[i]!, id)) ||
      o.unitIds.some(id => units[id]?.activeOrderId !== o.id || units[id]?.locationNodeId !== o.fromNodeId ||
        !stationed.has(id))) return false;
  }
  const committed = new Set<string>();
  const inTransit = new Set<string>();
  const battleIds = new Set<string>();
  for (const b of pendingBattles) {
    if (battleIds.has(b.id) || !validBattle(state, b)) return false;
    battleIds.add(b.id);
    for (const id of [...b.attackerUnitIds, ...b.defenderUnitIds]) {
      if (committed.has(id)) return false;
      committed.add(id);
    }
    for (const id of b.attackerUnitIds) inTransit.add(id);
    if (b.kind === 'road_encounter') for (const id of b.defenderUnitIds) inTransit.add(id);
    else if (b.defenderUnitIds.some(id => !strongholds[b.defenderOriginNodeId]!.garrisonUnitIds.includes(id))) return false;
  }
  if (dayActivity) {
    if (Object.keys(dayActivity.accounts).some(id => !hasFaction(id))) return false;
    for (const a of dayActivity.waitingArrivals) {
      if (!pendingBattles.some(b => b.locationNodeId === a.targetId) || !hasFaction(a.factionId) ||
        !hasNode(a.originId) || !a.unitIds.length) return false;
      for (const id of a.unitIds) {
        if (units[id]?.factionId !== a.factionId || committed.has(id)) return false;
        committed.add(id);
        inTransit.add(id);
      }
    }
  }
  return Object.values(units).every(u => hasFaction(u.factionId) && hasNode(u.locationNodeId) && u.hp <= u.maxHp &&
    stationed.has(u.id) !== inTransit.has(u.id) &&
    (u.activeOrderId === null || marchOrders[u.activeOrderId]?.unitIds.includes(u.id)));
}

export function serializeCampaign(state: CampaignState): string {
  return JSON.stringify(state);
}

export function deserializeCampaign(json: string): Result<CampaignState> {
  try {
    const data: unknown = JSON.parse(json);
    if (!object(data) || !campaign(data) || (Object.hasOwn(data, 'dayActivity') && !activity(data.dayActivity))) {
      return { ok: false, error: '戰役存檔版本或資料欄位不符。' };
    }
    const state = data as unknown as CampaignSnapshot;
    if (!consistent(state)) return { ok: false, error: '戰役存檔的地圖、名冊或行軍紀錄不一致。' };
    return { ok: true, value: state };
  } catch {
    return { ok: false, error: '無法解析戰役存檔。' };
  }
}
