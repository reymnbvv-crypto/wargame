import type {
  BattleSide, RosterUnitSnapshot, TacticalBattleOutcome, TacticalBattleState, TacticalVictoryReason
} from '../../contracts/index.ts';
import { onField, opponent, poolFor, sides } from './board.ts';

type Verdict = Pick<TacticalBattleOutcome, 'winner' | 'reason'>;

function verdict(state: TacticalBattleState): Verdict | null {
  const field = state.units.filter(onField);
  const hasForce = (side: BattleSide) => field.some(u => u.side === side && !u.isFreeFlag);
  const attacker = hasForce('attacker');
  const defender = hasForce('defender');
  if (!attacker && !defender) return { winner: 'draw', reason: 'annihilation' };
  if (!attacker || !defender) {
    const loser = attacker ? 'defender' : 'attacker';
    const withdrew = state.units.some(u => u.side === loser && !u.isFreeFlag && u.retreated);
    return { winner: opponent(loser), reason: withdrew ? 'retreat' : 'annihilation' };
  }
  if (state.turn <= state.setup.maxTurns) return null;
  const hp = { attacker: 0, defender: 0 };
  const hills = { attacker: 0, defender: 0 };
  for (const u of field) {
    hp[u.side] += u.hp;
    hills[u.side] += state.setup.map[u.y]![u.x]!.elev;
  }
  if (hp.attacker !== hp.defender) {
    return { winner: hp.attacker > hp.defender ? 'attacker' : 'defender', reason: 'turn_limit_hp' };
  }
  if (hills.attacker !== hills.defender) {
    return { winner: hills.attacker > hills.defender ? 'attacker' : 'defender', reason: 'turn_limit_hills' };
  }
  return { winner: 'draw', reason: 'turn_limit_draw' };
}

const reasons: Record<TacticalVictoryReason, string> = {
  annihilation: '場上常規兵力耗盡', retreat: '部隊撤離戰場',
  turn_limit_hp: '回合屆滿，比較剩餘總血量', turn_limit_hills: '總血量相同，比較佔領高地數',
  turn_limit_draw: '回合屆滿，總血量與高地數皆相同'
};

export function evaluateBattleOutcome(state: TacticalBattleState): TacticalBattleOutcome | null {
  if (state.phase === 'deployment') return null;
  if (state.outcome) return state.outcome;
  const result = verdict(state);
  if (!result) return null;
  const { winner, reason } = result;
  const stayingSide = winner === 'draw' ? 'defender' : winner;
  const bySide = <T>(): Record<BattleSide, T[]> => ({ attacker: [], defender: [] });
  const survivingRosterUnits = bySide<RosterUnitSnapshot>();
  const retreatedRosterUnits = bySide<RosterUnitSnapshot>();
  const reserveRosterUnits = bySide<RosterUnitSnapshot>();
  const fallenRosterUnitIds = bySide<string>();
  const fallenFreeFlags = { attacker: 0, defender: 0 };
  for (const side of sides) {
    const deployed = new Set(state.selectedRosterIds[side]);
    reserveRosterUnits[side] = poolFor(state.setup, side).filter(u => !deployed.has(u.rosterUnitId));
  }
  for (const unit of state.units) {
    const { side, rosterUnitId, type, hp, maxHp } = unit;
    if (unit.isFreeFlag || type === 'flag' || rosterUnitId === null) {
      if (unit.isFreeFlag && !unit.alive) fallenFreeFlags[side]++;
      continue;
    }
    if (!unit.alive) fallenRosterUnitIds[side].push(rosterUnitId);
    else {
      const roster = unit.retreated || side !== stayingSide ? retreatedRosterUnits : survivingRosterUnits;
      roster[side].push({ rosterUnitId, type, hp, maxHp });
    }
  }
  const victor = winner === 'draw' ? '平手' : winner === 'attacker' ? '攻方獲勝' : '守方獲勝';
  return {
    ...result, turnsElapsed: Math.min(state.setup.maxTurns, Math.max(0, state.turn - 1)),
    survivingRosterUnits, retreatedRosterUnits, reserveRosterUnits, fallenRosterUnitIds, fallenFreeFlags,
    summaryText: `${victor}（${reasons[reason]}）`
  };
}
