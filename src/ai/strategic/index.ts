import type {
  CampaignAction, CampaignState, CampaignUnit, FacilityType, FactionId, StrategicAiEngine, StrongholdNode
} from '../../contracts/index.ts';
import { campaignEngine } from '../../core/campaign/index.ts';
import { neighbors as adjacentIds } from '../../core/campaign/state.ts';
import { createSeededRng } from '../../core/rng.ts';
import { FACILITY_DEFS, getUpgradeEconomyCost, STRONGHOLD_DEFS } from '../../data/strongholds.ts';
import { RECRUITABLE_UNIT_TYPES, UNIT_DEFS } from '../../data/units.ts';
import { fightingStrength } from '../shared/strength.ts';

/** 只依可見據點索引讀取名冊。模擬內政、派遣時也使用這份偵察結果。 */
function scoutedState(state: CampaignState, factionId: string): CampaignState {
  const visible = new Set(campaignEngine.getVisibleNodeIds(state, factionId));
  const nodes = [...visible].map(id => state.strongholds[id]!);
  const units = nodes.flatMap(n => n.garrisonUnitIds.map(id => state.units[id]!));
  const orders = units.filter(u => u.factionId === factionId && u.activeOrderId !== null)
    .map(u => state.marchOrders[u.activeOrderId!]!);
  const roads = Object.values(state.roads).filter(r => visible.has(r.fromNodeId) && visible.has(r.toNodeId));
  return {
    schemaVersion: state.schemaVersion, scenarioId: state.scenarioId, seed: state.seed, day: state.day,
    phase: state.phase, winnerFactionId: state.winnerFactionId, nextIdCounter: state.nextIdCounter,
    factions: state.factions, strongholds: Object.fromEntries(nodes.map(n => [n.id, n])),
    roads: Object.fromEntries(roads.map(r => [r.id, r])), units: Object.fromEntries(units.map(u => [u.id, u])),
    marchOrders: Object.fromEntries(orders.map(o => [o.id, o])), diplomacy: state.diplomacy, pendingBattles: [], ledger: []
  };
}

function neighbors(state: CampaignState, id: string): StrongholdNode[] {
  return adjacentIds(state, id).map(neighbor => state.strongholds[neighbor]!);
}

function routesFrom(state: CampaignState, start: StrongholdNode): Map<string, string[]> {
  const routes = new Map<string, string[]>([[start.id, []]]);
  for (const [from, path] of routes) {
    for (const n of neighbors(state, from)) {
      if (n.ownerFactionId === start.ownerFactionId && !routes.has(n.id)) routes.set(n.id, [...path, n.id]);
    }
  }
  return routes;
}

function power(units: readonly Pick<CampaignUnit, 'type' | 'hp' | 'maxHp'>[], width: number): number {
  return units.map(fightingStrength).sort((a, b) => b - a).slice(0, width).reduce((sum, n) => sum + n, 0);
}

type Issue = (action: CampaignAction) => boolean;

/** 每日建設與徵兵分開計價。金額和名冊均取自上一筆成功指令之後的草稿。 */
function domestic(get: () => CampaignState, factionId: string, ids: string[], issue: Issue) {
  const owned = () => ids.map(id => get().strongholds[id]!);
  const gold = () => get().factions[factionId]!.gold;
  const front = (n: StrongholdNode) => neighbors(get(), n.id).some(a => a.ownerFactionId !== factionId);
  const army = Object.values(get().units).filter(u => u.factionId === factionId);
  const wounded = army.filter(u => u.hp < u.maxHp * 0.7).length;
  function build(type: FacilityType, eligible: (n: StrongholdNode) => boolean) {
    if (gold() < FACILITY_DEFS[type].buildCost) return;
    const node = owned().find(n => !n.facilities.includes(type) && n.facilities.length < n.facilitySlots && eligible(n));
    if (node) issue({ type: 'build_facility', nodeId: node.id, facility: type });
  }
  if (!owned().some(n => n.facilities.includes('barracks'))) build('barracks', () => true);
  if (!owned().some(n => n.facilities.includes('medical')) && (wounded || gold() >= 190)) build('medical', () => true);
  const training = owned().filter(n => n.facilities.includes('barracks'));
  const counts = new Map(RECRUITABLE_UNIT_TYPES.map(t => [t, army.filter(u => u.type === t).length]));
  const war = get().diplomacy.some(r => r.status !== 'peace' && (r.factionA === factionId || r.factionB === factionId));
  if (training.length && (army.length < ids.length * (war ? 4 : 3) || gold() >= 280)) {
    const types = [...RECRUITABLE_UNIT_TYPES].sort((a, b) => counts.get(a)! - counts.get(b)!);
    const type = types.find(t => UNIT_DEFS[t].recruitCost! <= gold());
    training.sort((a, b) => Number(front(b)) - Number(front(a)) || a.garrisonUnitIds.length - b.garrisonUnitIds.length);
    if (type) issue({ type: 'recruit_unit', nodeId: training[0]!.id, unitType: type });
  }
  if (!owned().some(n => front(n) && n.facilities.includes('watchtower'))) build('watchtower', front);
  const upgrades = owned().map(n => ({ n, cost: getUpgradeEconomyCost(n.strongholdType, n.economyLevel) }))
    .filter((u): u is { n: StrongholdNode; cost: number } => u.cost !== null && u.cost <= gold());
  const yieldPerGold = (u: typeof upgrades[number]) => STRONGHOLD_DEFS[u.n.strongholdType].incomePerLevel / u.cost;
  upgrades.sort((a, b) => yieldPerGold(b) - yieldPerGold(a));
  if (upgrades[0]) issue({ type: 'upgrade_economy', nodeId: upgrades[0].n.id });
}

export function planDailyActions(input: CampaignState, factionId: FactionId, seed: number): CampaignAction[] {
  const faction = input.factions[factionId];
  if (input.phase !== 'planning' || !faction || faction.eliminated || faction.isNeutral) return [];
  const capitalId = faction.capitalNodeId;
  let state = scoutedState(input, factionId);
  const random = createSeededRng(seed);
  const owned = Object.values(state.strongholds).filter(n => n.ownerFactionId === factionId)
    .map(n => ({ id: n.id, tie: random() })).sort((a, b) => a.tie - b.tie).map(n => n.id);
  const actions: CampaignAction[] = [];
  const issue: Issue = action => {
    const result = campaignEngine.applyCampaignAction(state, factionId, action);
    if (!result.ok) return false;
    state = result.value;
    actions.push(action);
    return true;
  };
  const idle = (id: string) => state.strongholds[id]!.garrisonUnitIds.map(u => state.units[u]!)
    .filter(u => u.activeOrderId === null);
  const borders = (id: string) => neighbors(state, id).filter(n => n.ownerFactionId !== factionId);
  // 首都與前線在後送傷兵及調動主力時都要留下守軍。
  const guardsNeeded = (id: string) => Number(id === capitalId || borders(id).length > 0);
  const dispatch = (id: string, route: string[], troops: CampaignUnit[]) => issue({
    type: 'dispatch_march', fromNodeId: id, routeNodeIds: route, unitIds: troops.map(u => u.id)
  });
  for (const id of owned) {
    const n = state.strongholds[id]!, stationed = idle(id);
    if (n.facilities.includes('medical')) continue;
    const injured = stationed.filter(u => u.hp <= u.maxHp * 0.5)
      .sort((a, b) => a.hp / a.maxHp - b.hp / b.maxHp).slice(0, Math.max(0, stationed.length - guardsNeeded(id)));
    if (!injured.length) continue;
    const hospital = [...routesFrom(state, n)].find(([to]) => state.strongholds[to]!.facilities.includes('medical'));
    if (hospital) dispatch(id, hospital[1], injured);
  }
  function mobile(id: string) {
    const troops = idle(id);
    const healthy = troops.filter(u => u.hp > u.maxHp * 0.5).sort((a, b) => fightingStrength(b) - fightingStrength(a));
    return healthy.slice(0, Math.max(0, troops.length - guardsNeeded(id)));
  }
  const contacts = new Map<string, string[]>();
  for (const id of owned) for (const target of borders(id)) {
    const sources = contacts.get(target.id) ?? [];
    sources.push(id);
    contacts.set(target.id, sources);
  }
  const targets = [...contacts].map(([id, sources]) => {
    const n = state.strongholds[id]!;
    const width = n.battleConfig.combatWidth;
    const defenders = power(n.garrisonUnitIds.map(u => state.units[u]!), width);
    const available = power(sources.flatMap(mobile), width);
    const score = available / (4 + defenders) + STRONGHOLD_DEFS[n.strongholdType].baseIncome / 170 + random() * 0.03;
    return { n, sources, width, defenders, score };
  }).sort((a, b) => b.score - a.score);
  let committed = state.diplomacy.some(r => r.status !== 'peace' && (r.factionA === factionId || r.factionB === factionId));
  for (const { n, sources, width, defenders } of targets) {
    const available = sources.flatMap(mobile);
    if (!available.length || power(available, width) < defenders * 1.12) continue;
    const status = campaignEngine.getDiplomacyStatus(state, factionId, n.ownerFactionId);
    if (status === 'at_war') {
      for (const id of sources) {
        const troops = mobile(id);
        if (troops.length) dispatch(id, [n.id], troops);
      }
    } else if (!committed && status === 'peace' && !state.factions[n.ownerFactionId]!.isNeutral) {
      committed = issue({ type: 'declare_war', targetFactionId: n.ownerFactionId });
    }
  }
  function urgency(id: string) {
    return borders(id).reduce((highest, n) => {
      const status = campaignEngine.getDiplomacyStatus(state, factionId, n.ownerFactionId);
      return Math.max(highest, status === 'peace' ? (state.factions[n.ownerFactionId]!.isNeutral ? 1 : 2) : 4);
    }, 0);
  }
  for (const id of owned) {
    const troops = mobile(id);
    if (!troops.length) continue;
    const current = urgency(id);
    const routes = [...routesFrom(state, state.strongholds[id]!)].filter(([to, path]) => path.length && urgency(to) > current);
    const priority = ([to, path]: [string, string[]]) => urgency(to) * 4 - path.length - idle(to).length * 0.25;
    routes.sort((a, b) => priority(b) - priority(a));
    if (routes[0]) dispatch(id, routes[0][1], troops);
  }
  domestic(() => state, factionId, owned, issue);
  return actions;
}

export function decidePreBattleRetreat(input: CampaignState, battleId: string, factionId: FactionId, seed: number): string | null {
  const battle = input.pendingBattles.find(b => b.id === battleId);
  if (input.phase !== 'resolving_battles' || !battle || battle.defenderFactionId !== factionId ||
    !battle.canDefenderPreRetreat || battle.locationNodeId === null) return null;
  const state = scoutedState(input, factionId);
  const origin = state.strongholds[battle.locationNodeId];
  if (!origin || origin.ownerFactionId !== factionId) return null;
  const { combatWidth, attackerPool, defenderPool } = battle.battleSetup;
  if (power(attackerPool, combatWidth) <= power(defenderPool, combatWidth) * (combatWidth <= 6 ? 2.1 : 1.65)) return null;
  const capital = state.strongholds[state.factions[factionId]!.capitalNodeId];
  const paths = capital?.ownerFactionId === factionId ? routesFrom(state, capital) : new Map<string, string[]>();
  const adjacent = new Set(neighbors(state, origin.id).map(n => n.id));
  const random = createSeededRng(seed);
  const exits = battle.defenderRetreatOptions.filter(id => adjacent.has(id) && state.strongholds[id]?.ownerFactionId === factionId)
    .map(id => {
      const n = state.strongholds[id]!;
      const exposure = neighbors(state, id).filter(other => campaignEngine.canAttackFactionToday(state, other.ownerFactionId, factionId)).length;
      const score = (n.facilities.includes('medical') ? 8 : 0) - (paths.get(id)?.length ?? 12) - exposure * 1.5 + random() * 0.05;
      return { id, score };
    }).sort((a, b) => b.score - a.score);
  return exits[0]?.id ?? null;
}

export const strategicAiEngine: StrategicAiEngine = { planDailyActions, decidePreBattleRetreat };
