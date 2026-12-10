import type {
  BattleSide, CampaignState, PendingBattle, Result, TacticalBattleOutcome
} from '../../contracts/index.ts';
import { ECONOMY_RULES } from '../../data/strongholds.ts';
import { resolveArrivals } from './marches.ts';
import { account, draftOf, friendlyDestination, markBusy, station, type CampaignDraft } from './state.ts';

const sides = ['attacker', 'defender'] as const;

function findBattle(state: CampaignState, id: string) {
  return state.phase === 'resolving_battles' ? state.pendingBattles.find(b => b.id === id) : undefined;
}

function finishBattle(state: CampaignDraft, battle: PendingBattle): Result<CampaignState> {
  state.pendingBattles = state.pendingBattles.filter(b => b.id !== battle.id);
  return { ok: true, value: resolveArrivals(state) };
}

export function resolvePreBattleRetreat(
  input: CampaignState, battleId: string, retreatToNodeId: string
): Result<CampaignState> {
  const battle = findBattle(input, battleId);
  if (!battle?.canDefenderPreRetreat || battle.locationNodeId === null ||
    !battle.defenderRetreatOptions.includes(retreatToNodeId) ||
    input.strongholds[retreatToNodeId]?.ownerFactionId !== battle.defenderFactionId) {
    return { ok: false, error: '此戰無法棄守至指定據點。' };
  }
  const state = draftOf(input);
  const target = state.strongholds[battle.locationNodeId]!;
  markBusy(state, target.garrisonUnitIds);
  for (const id of target.garrisonUnitIds) station(state, id, retreatToNodeId);
  state.strongholds[target.id] = { ...state.strongholds[target.id]!, ownerFactionId: battle.attackerFactionId };
  for (const id of battle.attackerUnitIds) station(state, id, target.id);
  for (const factionId of [battle.attackerFactionId, battle.defenderFactionId]) {
    account(state, factionId).events.push(`${target.name}守軍棄守，撤往${state.strongholds[retreatToNodeId]!.name}。`);
  }
  return finishBattle(state, battle);
}

/** 戰損表必須恰好切分本場兩方的兵力池，避免錯場回報影響其他據點。 */
function validRoster(battle: PendingBattle, outcome: TacticalBattleOutcome, side: BattleSide) {
  const pool = side === 'attacker' ? battle.battleSetup.attackerPool : battle.battleSetup.defenderPool;
  const remaining = new Map(pool.map(unit => [unit.rosterUnitId, unit]));
  for (const group of ['survivingRosterUnits', 'retreatedRosterUnits', 'reserveRosterUnits'] as const) {
    for (const unit of outcome[group][side]) {
      const original = remaining.get(unit.rosterUnitId);
      if (!original || original.type !== unit.type || original.maxHp !== unit.maxHp ||
        !Number.isInteger(unit.hp) || unit.hp < 1 || unit.hp > original.hp ||
        (group === 'reserveRosterUnits' && unit.hp !== original.hp)) return false;
      remaining.delete(unit.rosterUnitId);
    }
  }
  for (const id of outcome.fallenRosterUnitIds[side]) if (!remaining.delete(id)) return false;
  const flags = outcome.fallenFreeFlags[side];
  return remaining.size === 0 && Number.isInteger(flags) && flags >= 0 && flags <= battle.battleSetup.freeFlagCount[side];
}

function awardBattle(state: CampaignDraft, battle: PendingBattle, outcome: TacticalBattleOutcome) {
  for (const side of sides) {
    const factionId = side === 'attacker' ? battle.attackerFactionId : battle.defenderFactionId;
    const faction = state.factions[factionId]!;
    const enemy = side === 'attacker' ? 'defender' : 'attacker';
    const enemyIds = side === 'attacker' ? battle.defenderUnitIds : battle.attackerUnitIds;
    const enemyCount = enemyIds.length - outcome.reserveRosterUnits[enemy].length;
    const spoils = outcome.winner === side
      ? ECONOMY_RULES.winSpoilsBase + enemyCount * ECONOMY_RULES.winSpoilsPerEnemyUnit : 0;
    let reputation = faction.reputationScore - outcome.fallenFreeFlags[side] * ECONOMY_RULES.fallenFreeFlagReputationPenalty;
    if (outcome.winner === side) reputation += ECONOMY_RULES.winReputationGain;
    if (outcome.winner === enemy) reputation -= ECONOMY_RULES.lossReputationPenalty;
    state.factions[factionId] = { ...faction, gold: faction.gold + spoils, reputationScore: Math.max(0, Math.min(100, reputation)) };
    const today = account(state, factionId);
    today.battleSpoils += spoils;
    today.events.push(`${battle.title}，${outcome.summaryText}。`);
  }
}

export function applyBattleOutcome(
  input: CampaignState, battleId: string, outcome: TacticalBattleOutcome, defenderRetreatNodeId?: string
): Result<CampaignState> {
  const battle = findBattle(input, battleId);
  if (!battle) return { ok: false, error: '找不到待結算的戰鬥。' };
  if (defenderRetreatNodeId !== undefined && !battle.defenderRetreatOptions.includes(defenderRetreatNodeId)) {
    return { ok: false, error: '這不是合法的守方退路。' };
  }
  if (!['attacker', 'defender', 'draw'].includes(outcome.winner) || !sides.every(side => validRoster(battle, outcome, side))) {
    return { ok: false, error: '戰損、血量或旗手數與本場名冊不符。' };
  }
  const state = draftOf(input);
  const target = battle.locationNodeId;
  const captured = target !== null && outcome.winner === 'attacker';
  if (captured) state.strongholds[target] = { ...state.strongholds[target]!, ownerFactionId: battle.attackerFactionId };
  const attackerHome = friendlyDestination(state, battle.attackerFactionId, battle.attackerOriginNodeId);
  const retreatOption = defenderRetreatNodeId ?? battle.defenderRetreatOptions[0];
  const defenderHome = friendlyDestination(state, battle.defenderFactionId,
    target === null ? battle.defenderOriginNodeId : retreatOption ?? (captured ? undefined : target));
  for (const side of sides) {
    const home = side === 'attacker' ? attackerHome : defenderHome;
    const holdsTarget = target !== null && (side === 'attacker' ? captured : !captured);
    for (const id of outcome.fallenRosterUnitIds[side]) station(state, id, null);
    for (const group of ['survivingRosterUnits', 'retreatedRosterUnits', 'reserveRosterUnits'] as const) {
      const destination = holdsTarget && group !== 'retreatedRosterUnits' ? target : home;
      for (const snapshot of outcome[group][side]) {
        const id = snapshot.rosterUnitId;
        const unit = state.units[id]!;
        if (group !== 'reserveRosterUnits') {
          state.units[id] = { ...unit, hp: snapshot.hp, battlesFought: unit.battlesFought + 1 };
          markBusy(state, [id]);
        } else if (destination !== unit.locationNodeId) markBusy(state, [id]);
        station(state, id, destination);
      }
    }
  }
  if (captured) {
    // 已排定戰場之後，其他戰場也可能有友軍退入此城；失守時一併後撤。
    for (const id of state.strongholds[target]!.garrisonUnitIds) {
      if (state.units[id]!.factionId === battle.defenderFactionId) {
        markBusy(state, [id]);
        station(state, id, defenderHome);
      }
    }
  }
  awardBattle(state, battle, outcome);
  return finishBattle(state, battle);
}
