import type { CampaignState, DailyLedgerEntry, FundingBreakdown } from '../../contracts/index.ts';
import { ECONOMY_RULES, FACILITY_DEFS, getStrongholdDailyIncome } from '../../data/strongholds.ts';
import { account, reachableNodes, type CampaignDraft } from './state.ts';

export function getVisibleNodeIds(state: CampaignState, factionId: string): string[] {
  const visible = new Set<string>();
  for (const node of Object.values(state.strongholds)) {
    if (node.ownerFactionId !== factionId) continue;
    const radius = 1 + (node.facilities.includes('watchtower') ? FACILITY_DEFS.watchtower.extraScoutHops : 0);
    for (const id of reachableNodes(state, node.id, radius, () => true)) visible.add(id);
  }
  return [...visible].sort();
}

function dailyFunding(state: CampaignState, factionId: string) {
  const faction = state.factions[factionId]!;
  const supplied = reachableNodes(state, faction.capitalNodeId, Infinity,
    id => state.strongholds[id]?.ownerFactionId === factionId);
  let industryIncome = 0;
  let isolated = 0;
  for (const node of Object.values(state.strongholds)) {
    if (node.ownerFactionId !== factionId) continue;
    const income = getStrongholdDailyIncome(node.strongholdType, node.economyLevel);
    if (supplied.has(node.id)) industryIncome += income;
    else {
      isolated++;
      industryIncome += Math.floor(income * ECONOMY_RULES.isolatedStrongholdIncomeMultiplier);
    }
  }
  const atWar = state.diplomacy.some(r =>
    r.status === 'at_war' && (r.factionA === factionId || r.factionB === factionId));
  const baseCrisisAid = Math.round(Math.max(ECONOMY_RULES.baseFundingFloor,
    ECONOMY_RULES.baseFundingCeiling - industryIncome * ECONOMY_RULES.industryOffsetRate));
  const performanceModifier = Math.round((faction.reputationScore - ECONOMY_RULES.neutralReputation) *
    ECONOMY_RULES.reputationAidPerPoint) || 0;
  const diplomacyAid = atWar ? ECONOMY_RULES.atWarDiplomacyAidBonus : 0;
  const capitalPenalty = supplied.has(faction.capitalNodeId) ? 0 : -15;
  const supplyAndDiplomacyModifier = diplomacyAid + capitalPenalty;
  const funding: FundingBreakdown = {
    baseCrisisAid, performanceModifier, supplyAndDiplomacyModifier,
    totalAid: Math.max(0, baseCrisisAid + performanceModifier + supplyAndDiplomacyModifier),
    notes: [
      `產業收入 ${industryIncome} 金，含 ${isolated} 座孤立據點的折減稅收。基礎金援 ${baseCrisisAid} 金。`,
      `聲望 ${faction.reputationScore}，戰績調整 ${performanceModifier} 金。`,
      `戰時加給 ${diplomacyAid} 金，首都補給調整 ${capitalPenalty} 金。`
    ]
  };
  return { industryIncome, funding };
}

export function computeFundingPreview(state: CampaignState, factionId: string): FundingBreakdown {
  if (!Object.hasOwn(state.factions, factionId)) {
    return { baseCrisisAid: 0, performanceModifier: 0, supplyAndDiplomacyModifier: 0, totalAid: 0,
      notes: ['查無此勢力。'] };
  }
  return dailyFunding(state, factionId).funding;
}

export function finishDay(state: CampaignDraft): CampaignState {
  const busy = new Set(state.dayActivity.busyUnitIds);
  const healed = new Map<string, number>();
  for (const node of Object.values(state.strongholds)) {
    if (!node.facilities.includes('medical')) continue;
    for (const id of node.garrisonUnitIds) {
      const unit = state.units[id]!;
      if (unit.factionId !== node.ownerFactionId || busy.has(id) || unit.hp >= unit.maxHp) continue;
      state.units[id] = { ...unit, hp: Math.min(unit.maxHp, unit.hp + FACILITY_DEFS.medical.healPerDay) };
      healed.set(unit.factionId, (healed.get(unit.factionId) ?? 0) + 1);
    }
  }
  const ledger: DailyLedgerEntry[] = [];
  for (const faction of Object.values(state.factions)) {
    if (faction.eliminated) continue;
    const { industryIncome, funding } = dailyFunding(state, faction.id);
    const endingGold = faction.gold + industryIncome + funding.totalAid;
    state.factions[faction.id] = { ...faction, gold: endingGold };
    const { expenses, battleSpoils, events } = account(state, faction.id);
    ledger.push({ day: state.day, factionId: faction.id, industryIncome, funding, expenses, battleSpoils,
      endingGold, healedUnitCount: healed.get(faction.id) ?? 0, events });
  }
  state.ledger = [...state.ledger, ...ledger];
  state.day++;
  state.diplomacy = state.diplomacy.map(r => r.status === 'war_declared' &&
    r.warStartsOnDay !== null && state.day >= r.warStartsOnDay ? { ...r, status: 'at_war' } : r);
  const present = new Set([
    ...Object.values(state.strongholds).map(n => n.ownerFactionId), ...Object.values(state.units).map(u => u.factionId)
  ]);
  for (const f of Object.values(state.factions)) {
    if (!present.has(f.id) && !f.eliminated) state.factions[f.id] = { ...f, eliminated: true };
  }
  const factions = Object.values(state.factions);
  const player = factions.find(f => f.isPlayer);
  const rivals = factions.filter(f => !f.isPlayer && !f.isNeutral && !f.eliminated);
  state.phase = 'planning';
  if (player && (player.eliminated || rivals.length === 0)) {
    state.phase = 'game_over';
    const capitalOwner = state.strongholds[player.capitalNodeId]?.ownerFactionId;
    const victor = rivals.find(f => f.id === capitalOwner) ?? rivals[0] ?? factions.find(f => !f.eliminated);
    state.winnerFactionId = player.eliminated ? victor?.id ?? null : player.id;
  }
  const { dayActivity: _settled, ...next } = state;
  return next;
}
