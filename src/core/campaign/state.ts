import type {
  CampaignScenarioDefinition, CampaignState, CampaignUnit, DiplomacyRelation, DiplomacyStatus,
  FactionState, MarchOrder, PendingBattle, RoadCorridor, StrongholdNode
} from '../../contracts/index.ts';

export interface Arrival {
  factionId: string;
  originId: string;
  targetId: string;
  unitIds: string[];
}

/** 跨戰鬥、讀檔都必須保留的當日紀錄，日終結算後清空。 */
export interface DayActivity {
  busyUnitIds: string[];
  accounts: Record<string, { expenses: number; battleSpoils: number; events: string[] }>;
  waitingArrivals: Arrival[];
}

export type CampaignSnapshot = CampaignState & { readonly dayActivity?: DayActivity };
type Writable<T> = { -readonly [K in keyof T]: T[K] };

/** 每次指令各自持有容器；共用的據點、單位與歷史日報只可透過替換更新。 */
export interface CampaignDraft extends Writable<CampaignState> {
  factions: Record<string, FactionState>;
  strongholds: Record<string, StrongholdNode>;
  units: Record<string, CampaignUnit>;
  marchOrders: Record<string, MarchOrder>;
  diplomacy: DiplomacyRelation[];
  pendingBattles: PendingBattle[];
  dayActivity: DayActivity;
}

function byId<T extends { id: string }>(entries: readonly T[]): Record<string, T> {
  return Object.assign(Object.create(null), Object.fromEntries(entries.map(entry => [entry.id, entry])));
}

export function createCampaignState(scenario: CampaignScenarioDefinition, seedOverride?: number): CampaignState {
  const { factions, strongholds, roads, initialUnits, initialDiplomacy } = structuredClone(scenario);
  const diplomacy = initialDiplomacy.map(relation => relation.factionA < relation.factionB
    ? relation : { ...relation, factionA: relation.factionB, factionB: relation.factionA });
  return {
    schemaVersion: 2, scenarioId: scenario.id, day: 1, seed: seedOverride ?? scenario.initialSeed,
    phase: 'planning', winnerFactionId: null, nextIdCounter: 1,
    factions: byId(factions), strongholds: byId(strongholds), roads: byId(roads), units: byId(initialUnits),
    marchOrders: Object.create(null), pendingBattles: [], diplomacy, ledger: []
  };
}

export function draftOf(state: CampaignSnapshot): CampaignDraft {
  const activity: DayActivity = state.dayActivity ? structuredClone(state.dayActivity)
    : { busyUnitIds: [], accounts: {}, waitingArrivals: [] };
  activity.accounts = Object.assign(Object.create(null), activity.accounts);
  return {
    ...state,
    factions: Object.assign(Object.create(null), state.factions),
    strongholds: Object.assign(Object.create(null), state.strongholds),
    units: Object.assign(Object.create(null), state.units),
    marchOrders: Object.assign(Object.create(null), state.marchOrders),
    diplomacy: [...state.diplomacy], pendingBattles: [...state.pendingBattles],
    dayActivity: activity
  };
}

export function account(state: CampaignDraft, factionId: string) {
  const accounts = state.dayActivity.accounts;
  return accounts[factionId] ??= { expenses: 0, battleSpoils: 0, events: [] };
}

export function markBusy(state: CampaignDraft, unitIds: readonly string[]) {
  state.dayActivity.busyUnitIds = [...new Set([...state.dayActivity.busyUnitIds, ...unitIds])];
}

export function allocateId(state: CampaignDraft, prefix: 'unit' | 'march' | 'battle'): string {
  let id: string;
  do {
    id = prefix + '-' + state.nextIdCounter++;
  } while (Object.hasOwn(state.units, id) || Object.hasOwn(state.marchOrders, id) ||
    state.pendingBattles.some(b => b.id === id));
  return id;
}

export function getDiplomacyStatus(state: CampaignState, first: string, second: string): DiplomacyStatus {
  if (first === second) return 'peace';
  const [a, b] = first < second ? [first, second] : [second, first];
  return state.diplomacy.find(r => r.factionA === a && r.factionB === b)?.status ?? 'peace';
}

export function canAttackFactionToday(state: CampaignState, attacker: string, defender: string): boolean {
  return getDiplomacyStatus(state, attacker, defender) === 'at_war';
}

export function roadBetween(state: CampaignState, from: string, to: string): RoadCorridor | undefined {
  return Object.values(state.roads).find(r =>
    (r.fromNodeId === from && r.toNodeId === to) || (r.fromNodeId === to && r.toNodeId === from));
}

export function neighbors(state: CampaignState, nodeId: string): string[] {
  const found = new Set<string>();
  for (const road of Object.values(state.roads)) {
    if (road.fromNodeId === nodeId) found.add(road.toNodeId);
    if (road.toNodeId === nodeId) found.add(road.fromNodeId);
  }
  return [...found].sort();
}

export function reachableNodes(
  state: CampaignState, start: string, radius: number, allowed: (id: string) => boolean
): Set<string> {
  const seen = new Set<string>();
  if (!allowed(start)) return seen;
  let frontier = [start];
  seen.add(start);
  for (let depth = 0; depth < radius && frontier.length; depth++) {
    const next: string[] = [];
    for (const id of frontier) {
      for (const neighbor of neighbors(state, id)) {
        if (seen.has(neighbor) || !allowed(neighbor)) continue;
        seen.add(neighbor);
        next.push(neighbor);
      }
    }
    frontier = next;
  }
  return seen;
}

export function clearOrder(state: CampaignDraft, order: MarchOrder) {
  for (const id of order.unitIds) {
    state.units[id] = { ...state.units[id]!, activeOrderId: null };
  }
  delete state.marchOrders[order.id];
}

export function unpost(state: CampaignDraft, unit: CampaignUnit) {
  const node = state.strongholds[unit.locationNodeId]!;
  if (node.garrisonUnitIds.includes(unit.id)) {
    state.strongholds[node.id] = { ...node, garrisonUnitIds: node.garrisonUnitIds.filter(id => id !== unit.id) };
  }
}

/** 撤離或陣亡時，同步移除原駐軍與尚未走完的訂單；留在原地的守軍可於次日續行。 */
export function station(state: CampaignDraft, id: string, destination: string | null) {
  const unit = state.units[id]!;
  if (unit.locationNodeId !== destination) {
    unpost(state, unit);
    if (unit.activeOrderId !== null) {
      const order = state.marchOrders[unit.activeOrderId]!;
      const unitIds = order.unitIds.filter(unitId => unitId !== id);
      if (unitIds.length) state.marchOrders[order.id] = { ...order, unitIds };
      else delete state.marchOrders[order.id];
    }
  }
  if (destination === null) {
    delete state.units[id];
    return;
  }
  const node = state.strongholds[destination]!;
  if (!node.garrisonUnitIds.includes(id)) {
    state.strongholds[destination] = { ...node, garrisonUnitIds: [...node.garrisonUnitIds, id] };
  }
  if (unit.locationNodeId !== destination) {
    state.units[id] = { ...unit, locationNodeId: destination, activeOrderId: null };
  }
}

/** 首選退路同日失守時，依序查找首都與仍持有的據點。 */
export function friendlyDestination(state: CampaignState, factionId: string, preferred?: string): string | null {
  if (preferred && state.strongholds[preferred]?.ownerFactionId === factionId) return preferred;
  const capital = state.factions[factionId]!.capitalNodeId;
  if (state.strongholds[capital]?.ownerFactionId === factionId) return capital;
  return Object.keys(state.strongholds).sort().find(id => state.strongholds[id]!.ownerFactionId === factionId) ?? null;
}
