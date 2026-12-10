import type {
  ApplyTacticalActionOutput, BattleSide, FogObservation, FogSafeBattleEvent, GridCoord,
  Result, TacticalAction, TacticalBattleState, TacticalUnit
} from '../../contracts/index.ts';
import { distance, onField, opponent, position, sameCell } from './board.ts';
import { getValidAttackTargets, resolveCombat } from './combat.ts';
import { validateObservedAction } from './movement.ts';
import { evaluateBattleOutcome } from './outcome.ts';
import { createFogObservation, recordEvents } from './vision.ts';

type SideEvents = Record<BattleSide, FogSafeBattleEvent[]>;

function walk(
  state: TacticalBattleState, view: FogObservation, unit: TacticalUnit, path: readonly GridCoord[], emitted: SideEvents
) {
  const enemies = state.units.filter(u => u.side !== unit.side && onField(u));
  const known = new Set(view.vision.detectedEnemyIds);
  let stop: FogSafeBattleEvent | undefined;
  let dest = position(unit);
  for (const next of path.slice(1)) {
    const occupant = enemies.find(u => sameCell(u, next));
    if (occupant) {
      stop = { kind: 'ambushed_by_unit', unitId: unit.id, stoppedAt: dest,
        revealedEnemyId: occupant.id, enemyPos: position(occupant) };
      break;
    }
    dest = position(next);
    const hiddenShields = enemies.filter(u => u.type === 'shield' && !known.has(u.id) && distance(u, dest) === 1);
    if (hiddenShields.length) {
      stop = { kind: 'stopped_by_hidden_zoc', unitId: unit.id, stoppedAt: dest,
        revealedShieldIds: hiddenShields.map(u => u.id).sort() };
      break;
    }
  }
  const events: FogSafeBattleEvent[] = [];
  if (!sameCell(unit, dest)) {
    events.push({ kind: 'moved', unitId: unit.id, side: unit.side, from: position(unit), to: dest });
  }
  if (stop) events.push(stop);
  const units = state.units.map(u => u.id === unit.id ? { ...u, ...dest } : u);
  return {
    state: recordEvents(state, { ...state, units }, events, emitted),
    stop: stop?.kind, displacement: distance(unit, dest)
  };
}

function attack(
  state: TacticalBattleState, attackerId: string, targetId: string, displacement: number, emitted: SideEvents
): TacticalBattleState {
  const attacker = state.units.find(u => u.id === attackerId)!;
  const target = state.units.find(u => u.id === targetId)!;
  const hit = resolveCombat(state.setup.map, state.units, attacker, target, displacement);
  const events: FogSafeBattleEvent[] = [{
    kind: 'combat', attackerId, attackerSide: attacker.side, attackerPos: position(attacker),
    targetId, targetPos: position(target), damage: hit.damage, counterDamage: hit.counterDamage,
    targetDefeated: !hit.defenderSurvives, attackerDefeated: !hit.attackerSurvives, shattered: hit.isShattered
  }];
  const units = state.units.map(u => {
    if (u.id !== targetId && u.id !== attackerId) return u;
    const hp = Math.max(0, u.hp - (u.id === targetId ? hit.damage : hit.counterDamage));
    if (hp === 0 && u.isFreeFlag) events.push({ kind: 'flag_fallen', unitId: u.id, side: u.side, at: position(u) });
    return { ...u, hp, alive: hp > 0 };
  });
  return recordEvents(state, { ...state, units }, events, emitted);
}

function endTurn(state: TacticalBattleState): TacticalBattleState {
  const next = { ...state, turn: state.turn + 1, activeSide: opponent(state.activeSide), pendingPostMove: null };
  const outcome = evaluateBattleOutcome(next);
  return outcome ? { ...next, phase: 'finished', outcome } : next;
}

export function applyAction(
  state: TacticalBattleState, action: TacticalAction
): Result<ApplyTacticalActionOutput> {
  const side = state.activeSide;
  const view = createFogObservation(state, side);
  const valid = validateObservedAction(view, action);
  if (!valid.ok) return valid;
  const eventsBySide: SideEvents = { attacker: [], defender: [] };
  let next: TacticalBattleState;
  let completesTurn = true;
  switch (action.type) {
    case 'skip':
      next = recordEvents(state, state, [{ kind: 'skipped', side }], eventsBySide);
      break;
    case 'retreat': {
      const unit = state.units.find(u => u.id === action.unitId)!;
      const units = state.units.map(u => u.id === unit.id ? { ...u, retreated: true } : u);
      next = recordEvents(state, { ...state, units }, [{
        kind: 'unit_retreated', unitId: unit.id, side, from: position(unit)
      }], eventsBySide);
      break;
    }
    case 'stand_attack':
      next = attack(state, action.unitId, action.targetId, state.pendingPostMove?.chargeDisplacement ?? 0, eventsBySide);
      break;
    case 'move':
    case 'move_attack': {
      const unit = state.units.find(u => u.id === action.unitId)!;
      const walked = walk(state, view, unit, action.path, eventsBySide);
      next = walked.state;
      if (walked.stop === 'ambushed_by_unit') break;
      if (action.type === 'move' && !walked.stop) break;
      const targets = getValidAttackTargets(createFogObservation(next, side), unit.id);
      if (action.type === 'move_attack' && targets.includes(action.targetId)) {
        next = attack(next, unit.id, action.targetId, walked.displacement, eventsBySide);
      } else if (walked.stop === 'stopped_by_hidden_zoc' && targets.length) {
        completesTurn = false;
        next = { ...next, pendingPostMove: {
          unitId: unit.id, movedFrom: position(unit), chargeDisplacement: walked.displacement
        } };
      }
      break;
    }
  }
  return { ok: true, value: {
    state: completesTurn ? endTurn(next) : next, eventsBySide,
    omniscientEvents: next.eventLog.slice(state.eventLog.length)
  } };
}
