import type { CampaignAction, CampaignState, MarchOrder, Result } from '../../contracts/index.ts';
import { FACILITY_DEFS, getUpgradeEconomyCost } from '../../data/strongholds.ts';
import { UNIT_DEFS } from '../../data/units.ts';
import {
  account, allocateId, canAttackFactionToday, clearOrder, draftOf, getDiplomacyStatus, roadBetween,
  type CampaignDraft
} from './state.ts';

export function routeError(state: CampaignState, factionId: string, from: string, route: readonly string[]) {
  if (!route.length) return '請選擇行軍目的地。';
  if (state.strongholds[from]?.ownerFactionId !== factionId) return '出發據點須為己方領地。';
  let previous = from;
  for (const [index, id] of route.entries()) {
    const node = state.strongholds[id];
    if (!node || !roadBetween(state, previous, id)) return '行軍路徑的每一段都必須有道路相連。';
    if (node.ownerFactionId !== factionId) {
      if (index < route.length - 1) return '行軍路徑僅能經過己方的中繼據點。';
      if (index === 0 && !canAttackFactionToday(state, factionId, node.ownerFactionId)) {
        return '今日尚未與目的地勢力交戰。';
      }
    }
    previous = id;
  }
  return null;
}

function planMarch(state: CampaignDraft, factionId: string,
  action: Extract<CampaignAction, { type: 'dispatch_march' | 'cancel_or_reroute_march' }>): Result<CampaignState> {
  let order: MarchOrder | undefined;
  let from: string;
  let route: readonly string[];
  let unitIds: readonly string[];
  if (action.type === 'dispatch_march') {
    from = action.fromNodeId;
    route = action.routeNodeIds;
    unitIds = action.unitIds;
    const stationed = new Set(state.strongholds[from]?.garrisonUnitIds);
    if (!unitIds.length || new Set(unitIds).size !== unitIds.length || unitIds.some(id => {
      const unit = state.units[id];
      return !unit || unit.factionId !== factionId || unit.locationNodeId !== from ||
        unit.activeOrderId !== null || !stationed.has(id);
    })) return { ok: false, error: '請選擇本站尚未受命、且互不重複的己方駐軍。' };
  } else {
    order = state.marchOrders[action.orderId];
    if (!order || order.factionId !== factionId) return { ok: false, error: '找不到己方的行軍命令。' };
    if (action.newRouteNodeIds === null) {
      clearOrder(state, order);
      return { ok: true, value: state };
    }
    from = order.fromNodeId;
    route = action.newRouteNodeIds;
    unitIds = order.unitIds;
  }
  const error = routeError(state, factionId, from, route);
  if (error) return { ok: false, error };
  const nextNodeId = route[0]!;
  const id = order?.id ?? allocateId(state, 'march');
  state.marchOrders[id] = {
    id, factionId, unitIds: [...unitIds], fromNodeId: from, nextNodeId, remainingRoute: route.slice(1),
    roadId: roadBetween(state, from, nextNodeId)!.id, issuedOnDay: order?.issuedOnDay ?? state.day
  };
  for (const unitId of unitIds) state.units[unitId] = { ...state.units[unitId]!, activeOrderId: id };
  return { ok: true, value: state };
}

export function applyCampaignAction(input: CampaignState, factionId: string, action: CampaignAction): Result<CampaignState> {
  if (input.phase !== 'planning') return { ok: false, error: '目前並非每日規劃階段。' };
  const state = draftOf(input);
  const faction = state.factions[factionId];
  if (!faction || faction.eliminated) return { ok: false, error: '無法指揮此勢力。' };
  if (action.type === 'dispatch_march' || action.type === 'cancel_or_reroute_march') {
    return planMarch(state, factionId, action);
  }
  if (action.type === 'declare_war') {
    const target = state.factions[action.targetFactionId];
    if (!target || target.eliminated || target.id === factionId ||
      getDiplomacyStatus(state, factionId, target.id) !== 'peace') {
      return { ok: false, error: '只能向目前和平的其他存續勢力宣戰。' };
    }
    const [factionA, factionB] = [factionId, target.id].sort() as [string, string];
    state.diplomacy = state.diplomacy.filter(r => r.factionA !== factionA || r.factionB !== factionB);
    state.diplomacy.push({ factionA, factionB, status: 'war_declared', declaredBy: factionId,
      declaredOnDay: state.day, warStartsOnDay: state.day + 1 });
    account(state, factionId).events.push(`向${target.name}宣戰，隔日起可進攻。`);
    account(state, target.id).events.push(`${faction.name}已宣戰，隔日起交戰。`);
    return { ok: true, value: state };
  }
  const node = state.strongholds[action.nodeId];
  if (node?.ownerFactionId !== factionId) return { ok: false, error: '只能管理己方據點。' };
  let cost: number;
  let event: string;
  switch (action.type) {
    case 'upgrade_economy': {
      const price = getUpgradeEconomyCost(node.strongholdType, node.economyLevel);
      if (price === null) return { ok: false, error: '據點產業已達最高等級。' };
      cost = price;
      event = `${node.name}產業升至 ${node.economyLevel + 1} 級。`;
      state.strongholds[node.id] = { ...node, economyLevel: node.economyLevel + 1 };
      break;
    }
    case 'build_facility': {
      if (!Object.hasOwn(FACILITY_DEFS, action.facility) || node.facilities.includes(action.facility) ||
        node.facilities.length >= node.facilitySlots) return { ok: false, error: '設施重複、無效或槽位已滿。' };
      const facility = FACILITY_DEFS[action.facility];
      cost = facility.buildCost;
      event = `${node.name}建成${facility.name}。`;
      state.strongholds[node.id] = { ...node, facilities: [...node.facilities, action.facility] };
      break;
    }
    case 'recruit_unit': {
      if (!node.facilities.includes('barracks')) return { ok: false, error: '此據點須先建造徵兵所。' };
      const unit = UNIT_DEFS[action.unitType];
      if (!unit || unit.recruitCost == null) return { ok: false, error: '無法招募此兵種。' };
      cost = unit.recruitCost;
      event = `${node.name}招募${unit.name}。`;
      const id = allocateId(state, 'unit');
      state.units[id] = { id, factionId, type: action.unitType, hp: unit.maxHp, maxHp: unit.maxHp,
        locationNodeId: node.id, activeOrderId: null, battlesFought: 0, kills: 0 };
      state.strongholds[node.id] = { ...node, garrisonUnitIds: [...node.garrisonUnitIds, id] };
      break;
    }
  }
  if (faction.gold < cost) return { ok: false, error: '勢力金庫餘額不足。' };
  state.factions[factionId] = { ...faction, gold: faction.gold - cost };
  const today = account(state, factionId);
  today.expenses += cost;
  today.events.push(event);
  return { ok: true, value: state };
}
