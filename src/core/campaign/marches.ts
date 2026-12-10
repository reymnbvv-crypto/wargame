import type {
  AiDifficulty, BattleTemplateConfig, CampaignState, MarchOrder, PendingBattle, Result, TalentProfile
} from '../../contracts/index.ts';
import { generateBattleMap } from '../../data/battleMaps.ts';
import { createSeededRng } from '../rng.ts';
import { computeFloatingTurnLimit, computeFreeFlagCount } from '../tactical/index.ts';
import { finishDay } from './economy.ts';
import { routeError } from './planning.ts';
import {
  account, allocateId, canAttackFactionToday, clearOrder, draftOf, friendlyDestination, markBusy,
  neighbors, roadBetween, station, unpost, type Arrival, type CampaignDraft
} from './state.ts';

function sampleDifficulty(profile: TalentProfile, roll: number): AiDifficulty {
  const total = profile.warrior + profile.general + profile.marshal;
  const draw = roll * total;
  if (total === 0 || draw < profile.warrior) return 'warrior';
  return draw < profile.warrior + profile.general ? 'general' : 'marshal';
}

type Contact = Pick<PendingBattle, 'kind' | 'title' | 'locationNodeId' | 'roadId' |
  'attackerOriginNodeId' | 'defenderOriginNodeId' | 'attackerUnitIds' | 'defenderUnitIds'>;

function openBattle(state: CampaignDraft, contact: Contact, config: BattleTemplateConfig) {
  const rng = createSeededRng((state.seed + Math.imul(state.day, 0x9e3779b1) + state.nextIdCounter) >>> 0);
  const seed = Math.floor(rng() * 0x100000000);
  const id = allocateId(state, 'battle');
  const attackerFactionId = state.units[contact.attackerUnitIds[0]!]!.factionId;
  const defenderFactionId = state.units[contact.defenderUnitIds[0]!]!.factionId;
  const enemy = state.factions[defenderFactionId]!.isPlayer ? attackerFactionId : defenderFactionId;
  const flags = computeFreeFlagCount(config.combatWidth);
  const pool = (ids: readonly string[]) => ids.map(rosterUnitId => {
    const { type, hp, maxHp } = state.units[rosterUnitId]!;
    return { rosterUnitId, type, hp, maxHp };
  });
  const board = generateBattleMap(config.mapTemplateId, config.dimensions, seed);
  state.pendingBattles.push({
    ...contact, id, day: state.day, attackerFactionId, defenderFactionId,
    canDefenderPreRetreat: false, defenderRetreatOptions: [],
    assignedAiDifficulty: sampleDifficulty(state.factions[enemy]!.talentProfile, rng()),
    battleSetup: {
      ...board, battleId: id, seed, combatWidth: config.combatWidth,
      maxTurns: computeFloatingTurnLimit(board.dimensions), freeFlagCount: { attacker: flags, defender: flags },
      attackerFactionId, defenderFactionId, attackerPool: pool(contact.attackerUnitIds),
      defenderPool: pool(contact.defenderUnitIds)
    }
  });
}

function registerArrival(state: CampaignDraft, arrival: Arrival) {
  const target = state.strongholds[arrival.targetId]!;
  if (state.pendingBattles.some(b => b.locationNodeId === target.id)) {
    // 戰棋一次只容納兩方；同日另一勢力抵達時，等前一場確定守方再開局。
    state.dayActivity.waitingArrivals.push(arrival);
    return;
  }
  if (target.ownerFactionId === arrival.factionId) {
    for (const id of arrival.unitIds) station(state, id, target.id);
    return;
  }
  if (!canAttackFactionToday(state, arrival.factionId, target.ownerFactionId)) {
    const home = friendlyDestination(state, arrival.factionId, arrival.originId);
    for (const id of arrival.unitIds) station(state, id, home);
    account(state, arrival.factionId).events.push(`${target.name}已易主，取消對和平勢力的進攻。`);
    return;
  }
  if (target.garrisonUnitIds.length === 0) {
    state.strongholds[target.id] = { ...target, ownerFactionId: arrival.factionId };
    for (const id of arrival.unitIds) station(state, id, target.id);
    account(state, arrival.factionId).events.push(`進駐空城${target.name}。`);
    account(state, target.ownerFactionId).events.push(`${target.name}無駐軍，據點失守。`);
    return;
  }
  openBattle(state, {
    kind: 'stronghold_assault', title: `${target.name}攻防戰`, locationNodeId: target.id, roadId: null,
    attackerOriginNodeId: arrival.originId, defenderOriginNodeId: target.id,
    attackerUnitIds: arrival.unitIds, defenderUnitIds: [...target.garrisonUnitIds]
  }, target.battleConfig);
}

/** 有戰鬥就停在本日；最後一場和所有同日抵達部隊處理完，才結算金援與醫療。 */
export function resolveArrivals(state: CampaignDraft): CampaignState {
  const arrivals = state.dayActivity.waitingArrivals;
  state.dayActivity.waitingArrivals = [];
  for (const arrival of arrivals) registerArrival(state, arrival);
  if (state.pendingBattles.length === 0) return finishDay(state);
  state.phase = 'resolving_battles';
  state.pendingBattles = state.pendingBattles.map(battle => {
    if (battle.locationNodeId === null) return battle;
    const options = neighbors(state, battle.locationNodeId)
      .filter(id => state.strongholds[id]!.ownerFactionId === battle.defenderFactionId);
    return { ...battle, defenderRetreatOptions: options, canDefenderPreRetreat: options.length > 0 };
  });
  return state;
}

function resolveRoadEncounters(state: CampaignDraft, orders: MarchOrder[]): MarchOrder[] {
  const engaged = new Set<string>();
  for (const roadId of [...new Set(orders.map(o => o.roadId))].sort()) {
    const road = state.roads[roadId]!;
    const onRoad = orders.filter(order => order.roadId === roadId);
    const forward = onRoad.filter(order => order.fromNodeId === road.fromNodeId);
    const reverse = onRoad.filter(order => order.fromNodeId === road.toNodeId);
    if (!forward.length || !reverse.length ||
      !canAttackFactionToday(state, forward[0]!.factionId, reverse[0]!.factionId)) continue;
    openBattle(state, {
      kind: 'road_encounter', title: `${road.wildernessName}遭遇戰`, locationNodeId: null, roadId,
      attackerOriginNodeId: road.fromNodeId, defenderOriginNodeId: road.toNodeId,
      attackerUnitIds: forward.flatMap(o => o.unitIds).sort(), defenderUnitIds: reverse.flatMap(o => o.unitIds).sort()
    }, road.encounterBattleConfig);
    for (const order of onRoad) engaged.add(order.id);
  }
  return orders.filter(order => !engaged.has(order.id));
}

function reinforce(state: CampaignDraft, order: MarchOrder) {
  for (const id of order.unitIds) station(state, id, order.nextNodeId);
  account(state, order.factionId).events.push(`${order.unitIds.length} 名部隊抵達${state.strongholds[order.nextNodeId]!.name}。`);
  if (!order.remainingRoute.length) return;
  const [nextNodeId, ...remainingRoute] = order.remainingRoute;
  const road = roadBetween(state, order.nextNodeId, nextNodeId!)!;
  state.marchOrders[order.id] = { ...order, fromNodeId: order.nextNodeId, nextNodeId: nextNodeId!,
    remainingRoute, roadId: road.id };
  for (const id of order.unitIds) state.units[id] = { ...state.units[id]!, activeOrderId: order.id };
}

export function advanceDayMarches(input: CampaignState): Result<CampaignState> {
  if (input.phase !== 'planning') return { ok: false, error: '只能在規劃階段推進行軍。' };
  const state = draftOf(input);
  const departures: MarchOrder[] = [];
  for (const order of Object.values(input.marchOrders)) {
    clearOrder(state, order);
    const error = routeError(input, order.factionId, order.fromNodeId, [order.nextNodeId, ...order.remainingRoute]);
    if (error) {
      account(state, order.factionId).events.push(`行軍中止。${error}`);
      continue;
    }
    departures.push(order);
    // 所有人先離開起點，再算增援和攻城，避免同一棋子既在道路又在城內守備。
    for (const id of order.unitIds) unpost(state, state.units[id]!);
    markBusy(state, order.unitIds);
  }
  const inbound = resolveRoadEncounters(state, departures);
  const assaults = new Map<string, Map<string, Arrival>>();
  for (const order of inbound) {
    if (input.strongholds[order.nextNodeId]!.ownerFactionId === order.factionId) {
      reinforce(state, order);
      continue;
    }
    const groups = assaults.get(order.nextNodeId) ?? new Map<string, Arrival>();
    const arrival = groups.get(order.factionId) ?? { factionId: order.factionId, originId: order.fromNodeId,
      targetId: order.nextNodeId, unitIds: [] };
    if (order.fromNodeId < arrival.originId) arrival.originId = order.fromNodeId;
    arrival.unitIds.push(...order.unitIds);
    groups.set(order.factionId, arrival);
    assaults.set(order.nextNodeId, groups);
  }
  for (const target of [...assaults.keys()].sort()) {
    const groups = assaults.get(target)!;
    for (const faction of [...groups.keys()].sort()) {
      const arrival = groups.get(faction)!;
      arrival.unitIds.sort();
      state.dayActivity.waitingArrivals.push(arrival);
    }
  }
  return { ok: true, value: resolveArrivals(state) };
}
