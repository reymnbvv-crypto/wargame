import {
  BASE_TURN_LIMIT, FREE_FLAG_WIDTH_THRESHOLD, TACTICAL_BOARD_LIMITS,
  type BattleSide, type BoardDimensions, type Result, type SideDeploymentPlan,
  type TacticalBattleSetup, type TacticalBattleState, type TacticalUnit
} from '../../contracts/index.ts';
import { UNIT_DEFS } from '../../data/units.ts';
import { inBounds, key, opponent, poolFor, position } from './board.ts';

export function computeFloatingTurnLimit({ width, height }: BoardDimensions): number {
  const { minWidth, minHeight, maxWidth, maxHeight } = TACTICAL_BOARD_LIMITS;
  const minArea = minWidth * minHeight;
  const areaRange = maxWidth * maxHeight - minArea;
  return BASE_TURN_LIMIT + 2 * Math.floor(((width * height - minArea) * 40) / areaRange);
}

export function computeFreeFlagCount(combatWidth: number): number {
  return combatWidth <= FREE_FLAG_WIDTH_THRESHOLD ? 1 : 2;
}

export function createBattleState(setup: TacticalBattleSetup): TacticalBattleState {
  const { width, height } = setup.dimensions;
  const { minWidth, minHeight, maxWidth, maxHeight } = TACTICAL_BOARD_LIMITS;
  if (!Number.isInteger(width) || width < minWidth || width > maxWidth ||
      !Number.isInteger(height) || height < minHeight || height > maxHeight ||
      setup.map.length !== height || setup.map.some(row => row.length !== width)) {
    throw new RangeError('戰場尺寸或地形陣列大小不合法');
  }
  return {
    setup, phase: 'deployment', turn: 0, activeSide: 'attacker',
    deploymentSubmitted: { attacker: false, defender: false },
    selectedRosterIds: { attacker: [], defender: [] },
    units: [], pendingPostMove: null, eventLog: [], outcome: null
  };
}

export function validateDeployment(
  state: TacticalBattleState, side: BattleSide, plan: SideDeploymentPlan
): Result<SideDeploymentPlan> {
  if (state.phase !== 'deployment' || state.deploymentSubmitted[side]) {
    return { ok: false, error: '此方目前無法提交布陣' };
  }
  if (!plan || !Array.isArray(plan.selectedUnitIds) || !Array.isArray(plan.placements) ||
      !Array.isArray(plan.flagPlacements)) return { ok: false, error: '布陣資料不完整' };

  const { setup } = state;
  const { selectedUnitIds, placements, flagPlacements } = plan;
  const pool = poolFor(setup, side);
  const count = selectedUnitIds.length;
  const selected = new Set(selectedUnitIds);
  if (count < 1 || count > Math.min(setup.combatWidth, pool.length) || selected.size !== count ||
      selectedUnitIds.some(id => !pool.some(u => u.rosterUnitId === id))) {
    return { ok: false, error: '上場名單含無效或重複單位，或人數不符戰場寬度' };
  }
  if (placements.length !== count || placements.some(p => !p || !selected.delete(p.rosterUnitId))) {
    return { ok: false, error: '每名上場單位須各有一個落點' };
  }
  const flags = setup.freeFlagCount[side];
  if (flagPlacements.length !== flags || flagPlacements.some(p =>
    !p || !Number.isInteger(p.slotIndex) || p.slotIndex < 0 || p.slotIndex >= flags
  ) || new Set(flagPlacements.map(p => p.slotIndex)).size !== flags) {
    return { ok: false, error: '配發的每個旗手槽須各有一個落點' };
  }
  const available = new Set(setup.deploymentZones[side].map(key));
  for (const p of [...placements, ...flagPlacements]) {
    if (!inBounds(p, setup.dimensions) || !available.delete(key(p))) {
      return { ok: false, error: '落點須在己方部署區內且不可重疊' };
    }
  }
  return { ok: true, value: plan };
}

export function submitDeployment(
  state: TacticalBattleState, side: BattleSide, plan: SideDeploymentPlan
): Result<TacticalBattleState> {
  const validated = validateDeployment(state, side, plan);
  if (!validated.ok) return validated;
  const prefix = side === 'attacker' ? 'A' : 'D';
  const pool = poolFor(state.setup, side);
  const common = { side, alive: true, retreated: false };
  const roster: TacticalUnit[] = plan.selectedUnitIds.map((rosterUnitId, index) => {
    const { type, hp, maxHp } = pool.find(u => u.rosterUnitId === rosterUnitId)!;
    const placement = plan.placements.find(p => p.rosterUnitId === rosterUnitId)!;
    return { ...common, ...position(placement), rosterUnitId, type, hp, maxHp,
      id: `${prefix}_U${index + 1}`, isFreeFlag: false };
  });
  const flags: TacticalUnit[] = plan.flagPlacements.map(p => ({
    ...position(p), ...common, id: `${prefix}_F${p.slotIndex + 1}`, rosterUnitId: null,
    type: 'flag', hp: UNIT_DEFS.flag.maxHp, maxHp: UNIT_DEFS.flag.maxHp, isFreeFlag: true
  }));
  const ready = state.deploymentSubmitted[opponent(side)];
  return { ok: true, value: {
    ...state, phase: ready ? 'battle' : 'deployment', turn: ready ? 1 : 0,
    deploymentSubmitted: { ...state.deploymentSubmitted, [side]: true },
    selectedRosterIds: { ...state.selectedRosterIds, [side]: [...plan.selectedUnitIds] },
    units: side === 'attacker' ? [...roster, ...flags, ...state.units] : [...state.units, ...roster, ...flags]
  } };
}
