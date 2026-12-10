import type {
  BattleSide, GridCoord, RecruitableUnitType, Result, RosterUnitSnapshot, SideDeploymentPlan,
  TacticalBattleSetup, TacticalBattleState, TerrainCell, TerrainType
} from '../../src/contracts/index.ts';
import { generateBattleMap, type GeneratedBattleMap } from '../../src/data/battleMaps.ts';
import { TERRAIN_DEFS } from '../../src/data/terrains.ts';
import { UNIT_DEFS } from '../../src/data/units.ts';
import { tacticalEngine as engine } from '../../src/core/tactical/index.ts';

export const p = (x: number, y: number): GridCoord => ({ x, y });
type Piece = RosterUnitSnapshot & GridCoord;

export function troop(
  rosterUnitId: string, type: RecruitableUnitType, x: number, y: number,
  hp = UNIT_DEFS[type].maxHp, maxHp = UNIT_DEFS[type].maxHp
): Piece {
  return { rosterUnitId, type, x, y, hp, maxHp };
}

export function value<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

export interface ScenarioOptions {
  board?: GeneratedBattleMap;
  terrain?: readonly (readonly [x: number, y: number, terrain: TerrainType])[];
  combatWidth?: number;
  attackerFlags?: readonly GridCoord[];
  defenderFlags?: readonly GridCoord[];
  attackerReserves?: readonly RosterUnitSnapshot[];
  defenderReserves?: readonly RosterUnitSnapshot[];
}

/** 每個指定盤面皆經正式布陣 API 進場。可傳入正式地圖生成器的地形與部署區。 */
export function scenario(attacker: Piece[], defender: Piece[], options: ScenarioOptions = {}) {
  const generated = options.board ?? generateBattleMap('farm_riverland', { width: 10, height: 10 }, 71);
  const { width, height } = generated.dimensions;
  const map: TerrainCell[][] = generated.map.map(row => row.map(cell =>
    options.board ? cell : { terrain: 'plain', elev: 0 }
  ));
  for (const [x, y, terrain] of options.terrain ?? []) map[y]![x] = { terrain, elev: TERRAIN_DEFS[terrain].elev };
  const combatWidth = options.combatWidth ?? 8;
  const flags = engine.computeFreeFlagCount(combatWidth);
  const attackerFlags = options.attackerFlags ?? [p(0, height - 1), p(1, height - 1)].slice(0, flags);
  const defenderFlags = options.defenderFlags ?? [p(width - 1, 0), p(width - 2, 0)].slice(0, flags);
  function plan(pieces: Piece[], flagCells: readonly GridCoord[]): SideDeploymentPlan {
    return {
      selectedUnitIds: pieces.map(u => u.rosterUnitId),
      placements: pieces.map(({ rosterUnitId, x, y }) => ({ rosterUnitId, x, y })),
      flagPlacements: flagCells.map(({ x, y }, slotIndex) => ({ slotIndex, x, y }))
    };
  }
  const snapshot = ({ rosterUnitId, type, hp, maxHp }: RosterUnitSnapshot) => ({ rosterUnitId, type, hp, maxHp });
  const setup: TacticalBattleSetup = {
    battleId: 'tactical-test', seed: 71, dimensions: { width, height }, map, combatWidth,
    maxTurns: engine.computeFloatingTurnLimit(generated.dimensions),
    attackerPool: [...attacker, ...options.attackerReserves ?? []].map(snapshot),
    defenderPool: [...defender, ...options.defenderReserves ?? []].map(snapshot),
    attackerFactionId: 'blue', defenderFactionId: 'red', freeFlagCount: { attacker: flags, defender: flags },
    deploymentZones: options.board?.deploymentZones ?? {
      attacker: [...attacker, ...attackerFlags].map(c => p(c.x, c.y)),
      defender: [...defender, ...defenderFlags].map(c => p(c.x, c.y))
    }
  };
  return { setup, attacker: plan(attacker, attackerFlags), defender: plan(defender, defenderFlags) };
}

export function battle(attacker: Piece[], defender: Piece[], options?: ScenarioOptions): TacticalBattleState {
  const s = scenario(attacker, defender, options);
  const first = value(engine.submitDeployment(engine.createBattleState(s.setup), 'attacker', s.attacker));
  return value(engine.submitDeployment(first, 'defender', s.defender));
}

export function unit(state: TacticalBattleState, rosterUnitId: string) {
  const found = state.units.find(u => u.rosterUnitId === rosterUnitId);
  if (!found) throw new Error(`Missing roster unit ${rosterUnitId}`);
  return found;
}

export function flag(state: TacticalBattleState, side: BattleSide) {
  return state.units.find(u => u.side === side && u.isFreeFlag)!;
}
