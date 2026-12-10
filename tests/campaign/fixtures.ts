import type {
  CampaignAction, CampaignScenarioDefinition, CampaignState, CampaignUnit, DiplomacyRelation,
  FactionState, PendingBattle, RecruitableUnitType, Result, RoadCorridor, StrongholdNode, TacticalBattleState
} from '../../src/contracts/index.ts';
import { campaignEngine as engine } from '../../src/core/campaign/index.ts';
import { tacticalEngine } from '../../src/core/tactical/index.ts';
import { UNIT_DEFS } from '../../src/data/units.ts';

export function value<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

export function freeze<T>(input: T): T {
  if (input && typeof input === 'object' && !Object.isFrozen(input)) {
    Object.freeze(input);
    for (const part of Object.values(input)) freeze(part);
  }
  return input;
}

export function node(id: string, ownerFactionId: string, options: Partial<StrongholdNode> = {}): StrongholdNode {
  return { id, name: id, ownerFactionId, strongholdType: 'town', pos: { x: 0, y: 0 }, economyLevel: 1,
    facilitySlots: 3, facilities: [], garrisonUnitIds: [],
    battleConfig: { dimensions: { width: 10, height: 10 }, combatWidth: 6, mapTemplateId: 'wilderness_plain' }, ...options };
}

export function road(from: string, to: string): RoadCorridor {
  return { id: [from, to].join('-'), fromNodeId: from, toNodeId: to, wildernessName: '河道', wildernessTerrain: 'river',
    encounterBattleConfig: { dimensions: { width: 10, height: 16 }, combatWidth: 9, mapTemplateId: 'wilderness_river' } };
}

export function troop(id: string, factionId: string, locationNodeId: string,
  type: RecruitableUnitType = 'spear', hp = UNIT_DEFS[type].maxHp): CampaignUnit {
  return { id, factionId, locationNodeId, type, hp, maxHp: UNIT_DEFS[type].maxHp, battlesFought: 0, kills: 0, activeOrderId: null };
}

export function faction(id: string, capitalNodeId: string): FactionState {
  return { id, capitalNodeId, name: id, color: '#123456', isPlayer: id === 'blue', isNeutral: id === 'neutral',
    gold: 2000, reputationScore: 50, talentProfile: { warrior: 0, general: 0, marshal: 1 }, eliminated: false };
}

export function scenario(options: {
  nodes?: StrongholdNode[]; roads?: RoadCorridor[]; troops?: CampaignUnit[]; factions?: FactionState[]; peace?: boolean
} = {}): CampaignScenarioDefinition {
  const nodes = options.nodes ?? [node('A', 'blue'), node('B', 'blue'), node('X', 'red'), node('Y', 'red'),
    node('C', 'green'), node('N', 'neutral')];
  const roads = options.roads ?? [road('A', 'B'), road('A', 'X'), road('B', 'X'), road('X', 'Y'),
    road('C', 'X'), road('Y', 'C'), road('C', 'N')];
  const troops = options.troops ?? [troop('a', 'blue', 'A'), troop('b', 'blue', 'B'), troop('x', 'red', 'X'),
    troop('y', 'red', 'Y'), troop('c', 'green', 'C')];
  const factions = options.factions ?? [faction('blue', 'A'), faction('red', 'Y'), faction('green', 'C'), faction('neutral', 'N')];
  const diplomacy: DiplomacyRelation[] = [];
  for (const [i, first] of factions.entries()) {
    for (const second of factions.slice(i + 1)) {
      // 刻意傳入反序，建局時須轉成契約指定的配對順序。
      const pair = [first.id, second.id].sort().reverse();
      diplomacy.push({ factionA: pair[0]!, factionB: pair[1]!, status: options.peace ? 'peace' : 'at_war',
        declaredBy: null, declaredOnDay: null, warStartsOnDay: null });
    }
  }
  return { id: 'test', name: '測試戰役', description: '', subtitle: '', initialSeed: 31, factions,
    roads, strongholds: nodes.map(n => ({ ...n, garrisonUnitIds: troops.filter(u => u.locationNodeId === n.id).map(u => u.id) })),
    initialUnits: troops, initialDiplomacy: diplomacy };
}

export const act = (s: CampaignState, f: string, a: CampaignAction) => value(engine.applyCampaignAction(s, f, a));
export const send = (s: CampaignState, f: string, from: string, route: string[], ...ids: string[]) =>
  act(s, f, { type: 'dispatch_march', fromNodeId: from, routeNodeIds: route, unitIds: ids });
export const advance = (s: CampaignState) => value(engine.advanceDayMarches(s));
export const reload = (s: CampaignState) => value(engine.deserializeCampaign(engine.serializeCampaign(s)));
export const start = (options?: Parameters<typeof scenario>[0]) => engine.createCampaignState(scenario(options));

export function deploy(battle: PendingBattle, attackers: string[], defenders: string[]): TacticalBattleState {
  let state = tacticalEngine.createBattleState(battle.battleSetup);
  for (const side of ['attacker', 'defender'] as const) {
    const zone = battle.battleSetup.deploymentZones[side];
    const selected = side === 'attacker' ? attackers : defenders;
    const edge = side === 'attacker' ? Math.min(...zone.map(p => p.y)) : Math.max(...zone.map(p => p.y));
    const front = zone.filter(p => p.y === edge);
    state = value(tacticalEngine.submitDeployment(state, side, {
      selectedUnitIds: selected, placements: selected.map((rosterUnitId, i) => ({ ...front[i]!, rosterUnitId })),
      flagPlacements: Array.from({ length: battle.battleSetup.freeFlagCount[side] }, (_, slotIndex) =>
        ({ ...front[selected.length + slotIndex]!, slotIndex }))
    }));
  }
  return state;
}

export function atTurnLimit(battle: PendingBattle, attackers: string[], defenders: string[]) {
  let state = deploy(battle, attackers, defenders);
  for (let i = 0; i < battle.battleSetup.maxTurns; i++) {
    state = value(tacticalEngine.applyAction(state, { type: 'skip' })).state;
  }
  if (!state.outcome) throw new Error('棋局應已達回合上限。');
  return state.outcome;
}
