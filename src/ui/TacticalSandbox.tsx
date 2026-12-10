import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  BattleSide,
  CombatPreview,
  DeploymentPlacement,
  FogObservation,
  FogSafeBattleEvent,
  FreeFlagPlacement,
  GridCoord,
  RecruitableUnitType,
  RosterUnitSnapshot,
  SideDeploymentPlan,
  TacticalAction,
  TacticalBattleSetup,
  TacticalBattleState,
  TacticalUnit
} from '../contracts/index.ts';
import {
  BATTLE_MAP_TEMPLATES,
  TERRAIN_DEFS,
  UNIT_DEFS,
  generateBattleMap,
  type BattleMapTemplateId
} from '../data/index.ts';
import { tacticalEngine } from '../core/tactical/index.ts';
import {
  createFitCamera,
  panCamera,
  renderBoard2D,
  screenToCell,
  zoomCameraAt,
  type Board2DCamera,
  type Board2DRenderScene,
  type HoverCombatTooltip,
  type StagedMoveOverlay,
  type ViewportSize
} from '../render/board2d.ts';

interface SandboxPreset {
  readonly id: string;
  readonly label: string;
  readonly templateId: BattleMapTemplateId;
  readonly width: number;
  readonly height: number;
  readonly combatWidth: number;
  readonly seed: number;
}

const SANDBOX_PRESETS: readonly SandboxPreset[] = [
  {
    id: 'pass',
    label: '關隘河谷 10×16（寬度 6 · 1 旗）',
    templateId: 'pass_gorge',
    width: 10,
    height: 16,
    combatWidth: 6,
    seed: 2026
  },
  {
    id: 'farm',
    label: '農莊河渠 16×14（寬度 10 · 2 旗）',
    templateId: 'farm_riverland',
    width: 16,
    height: 14,
    combatWidth: 10,
    seed: 3141
  },
  {
    id: 'mine',
    label: '礦區岩脊 14×14（寬度 9 · 2 旗）',
    templateId: 'mine_highlands',
    width: 14,
    height: 14,
    combatWidth: 9,
    seed: 5512
  },
  {
    id: 'grand',
    label: '大城戰場 20×20（寬度 12 · 2 旗）',
    templateId: 'town_moat',
    width: 20,
    height: 20,
    combatWidth: 12,
    seed: 8842
  },
  {
    id: 'classic',
    label: '標準尺度 10×10（寬度 8 · 1 旗）',
    templateId: 'wilderness_river',
    width: 10,
    height: 10,
    combatWidth: 8,
    seed: 1010
  }
];

type PerspectiveMode = 'active' | 'attacker' | 'defender' | 'omniscient';

interface ConfigState {
  templateId: BattleMapTemplateId;
  width: number;
  height: number;
  combatWidth: number;
  seed: number;
  includeWounded: boolean;
}

interface DeployToken {
  readonly key: string;
  readonly kind: 'roster' | 'flag';
  readonly rosterUnitId?: string;
  readonly slotIndex?: number;
  readonly type: RecruitableUnitType | 'flag';
  readonly hp: number;
  readonly maxHp: number;
}

function buildSandboxPool(
  side: BattleSide,
  count: number,
  includeWounded: boolean
): RosterUnitSnapshot[] {
  const pattern: readonly RecruitableUnitType[] = [
    'shield',
    'spear',
    'cavalry',
    'archer',
    'shield',
    'spear',
    'cavalry',
    'archer',
    'spear',
    'shield',
    'cavalry',
    'archer',
    'shield',
    'spear',
    'cavalry',
    'archer'
  ];
  const prefix = side === 'attacker' ? 'ATK' : 'DEF';
  const result: RosterUnitSnapshot[] = [];
  for (let i = 0; i < count; i++) {
    const type = pattern[i % pattern.length]!;
    const maxHp = UNIT_DEFS[type].maxHp;
    const hp = includeWounded && i % 3 === 1 ? Math.max(3, maxHp - 4) : maxHp;
    result.push({ rosterUnitId: `${prefix}_${i + 1}`, type, hp, maxHp });
  }
  return result;
}

function createSandboxBattle(cfg: ConfigState): TacticalBattleState {
  const generated = generateBattleMap(
    cfg.templateId,
    { width: cfg.width, height: cfg.height },
    cfg.seed
  );
  const poolSize = Math.min(16, cfg.combatWidth + 3);
  const freeFlags = tacticalEngine.computeFreeFlagCount(cfg.combatWidth);
  const maxTurns = tacticalEngine.computeFloatingTurnLimit(generated.dimensions);

  const setup: TacticalBattleSetup = {
    battleId: `sandbox_${cfg.templateId}_${cfg.width}x${cfg.height}_${cfg.seed}`,
    seed: cfg.seed,
    dimensions: generated.dimensions,
    map: generated.map,
    combatWidth: cfg.combatWidth,
    maxTurns,
    deploymentZones: generated.deploymentZones,
    attackerFactionId: 'player',
    defenderFactionId: 'crimson',
    attackerPool: buildSandboxPool('attacker', poolSize, cfg.includeWounded),
    defenderPool: buildSandboxPool('defender', poolSize, cfg.includeWounded),
    freeFlagCount: { attacker: freeFlags, defender: freeFlags }
  };
  return tacticalEngine.createBattleState(setup);
}

function buildAutoDeployment(
  state: TacticalBattleState,
  side: BattleSide
): SideDeploymentPlan {
  const { setup } = state;
  const pool = side === 'attacker' ? setup.attackerPool : setup.defenderPool;
  const count = Math.min(setup.combatWidth, pool.length);
  const selected = pool.slice(0, count);
  const zone = [...setup.deploymentZones[side]];

  // 讓前排靠近戰場中央、免費旗手預設放於後排部署區便於開啟撤退通道
  const sortedFrontToBack = [...zone].sort((a, b) => {
    const rowDiff = side === 'attacker' ? a.y - b.y : b.y - a.y;
    if (rowDiff !== 0) return rowDiff;
    const midX = (setup.dimensions.width - 1) / 2;
    return Math.abs(a.x - midX) - Math.abs(b.x - midX);
  });
  const sortedBackToFront = [...sortedFrontToBack].reverse();

  const used = new Set<string>();
  const flagPlacements: FreeFlagPlacement[] = [];
  const flagCount = setup.freeFlagCount[side];
  for (let slot = 0; slot < flagCount; slot++) {
    const cell = sortedBackToFront.find((c) => !used.has(`${c.x},${c.y}`))!;
    used.add(`${cell.x},${cell.y}`);
    flagPlacements.push({ slotIndex: slot, x: cell.x, y: cell.y });
  }

  const placements: DeploymentPlacement[] = [];
  for (const unit of selected) {
    const cell = sortedFrontToBack.find((c) => !used.has(`${c.x},${c.y}`))!;
    used.add(`${cell.x},${cell.y}`);
    placements.push({ rosterUnitId: unit.rosterUnitId, x: cell.x, y: cell.y });
  }

  return {
    selectedUnitIds: selected.map((u) => u.rosterUnitId),
    placements,
    flagPlacements
  };
}

function sideLabel(side: BattleSide): string {
  return side === 'attacker' ? '攻方（藍）' : '守方（紅）';
}

function formatEventLine(ev: FogSafeBattleEvent): string {
  switch (ev.kind) {
    case 'moved':
      return `${sideLabel(ev.side)} ${ev.unitId} 移動 (${ev.from.x},${ev.from.y}) → (${ev.to.x},${ev.to.y})`;
    case 'ambushed_by_unit':
      return `伏擊！${ev.unitId} 於 (${ev.stoppedAt.x},${ev.stoppedAt.y}) 撞上隱藏敵軍 ${ev.revealedEnemyId} (${ev.enemyPos.x},${ev.enemyPos.y})，強制結束回合`;
    case 'stopped_by_hidden_zoc':
      return `攔截！${ev.unitId} 於 (${ev.stoppedAt.x},${ev.stoppedAt.y}) 踏入隱藏重盾 ${ev.revealedShieldIds.join('、')} 控制區`;
    case 'combat': {
      const atkText =
        ev.attackerId && ev.attackerPos
          ? `${sideLabel(ev.attackerSide)} ${ev.attackerId} (${ev.attackerPos.x},${ev.attackerPos.y})`
          : `${sideLabel(ev.attackerSide)} 迷霧暗箭`;
      const parts = [
        `${atkText} 攻擊 ${ev.targetId} (${ev.targetPos.x},${ev.targetPos.y}) 造成 ${ev.damage} 傷`
      ];
      if (ev.shattered) parts.push('破盾衝散');
      if (ev.targetDefeated) parts.push('目標陣亡');
      if (ev.counterDamage > 0) parts.push(`反擊 ${ev.counterDamage} 傷`);
      if (ev.attackerDefeated) parts.push('攻方陣亡');
      return parts.join(' · ');
    }
    case 'unit_retreated':
      return `${sideLabel(ev.side)} ${ev.unitId} 自部署區 (${ev.from.x},${ev.from.y}) 安全撤離戰場`;
    case 'flag_fallen':
      return `軍旗折損！${sideLabel(ev.side)} 免費旗手 ${ev.unitId} 於 (${ev.at.x},${ev.at.y}) 陣亡（戰役聲望／金援扣分）`;
    case 'skipped':
      return `${sideLabel(ev.side)} 跳過回合`;
  }
}

function createMovedObservation(
  obs: FogObservation,
  unitId: string,
  dest: GridCoord
): FogObservation {
  return {
    ...obs,
    visibleUnits: obs.visibleUnits.map((u) =>
      u.id === unitId ? { ...u, x: dest.x, y: dest.y } : u
    )
  };
}

export function TacticalSandbox() {
  const [config, setConfig] = useState<ConfigState>({
    templateId: SANDBOX_PRESETS[0]!.templateId,
    width: SANDBOX_PRESETS[0]!.width,
    height: SANDBOX_PRESETS[0]!.height,
    combatWidth: SANDBOX_PRESETS[0]!.combatWidth,
    seed: SANDBOX_PRESETS[0]!.seed,
    includeWounded: true
  });

  const [battleState, setBattleState] = useState<TacticalBattleState>(() =>
    createSandboxBattle({
      templateId: SANDBOX_PRESETS[0]!.templateId,
      width: SANDBOX_PRESETS[0]!.width,
      height: SANDBOX_PRESETS[0]!.height,
      combatWidth: SANDBOX_PRESETS[0]!.combatWidth,
      seed: SANDBOX_PRESETS[0]!.seed,
      includeWounded: true
    })
  );

  // 布陣草稿（僅於 deployment 階段有效）
  const deploymentSide: BattleSide | null = useMemo(() => {
    if (battleState.phase !== 'deployment') return null;
    if (!battleState.deploymentSubmitted.attacker) return 'attacker';
    if (!battleState.deploymentSubmitted.defender) return 'defender';
    return null;
  }, [battleState.phase, battleState.deploymentSubmitted]);

  const [deployDraft, setDeployDraft] = useState<Record<string, GridCoord>>({});
  const [selectedDeployKey, setSelectedDeployKey] = useState<string | null>(null);

  // 戰場互動狀態
  const [perspectiveMode, setPerspectiveMode] = useState<PerspectiveMode>('active');
  const [hotseatPrivacy, setHotseatPrivacy] = useState<boolean>(false);
  const [privacyGateSide, setPrivacyGateSide] = useState<BattleSide | null>(null);
  const [selectedUnitId, setSelectedUnitId] = useState<string | null>(null);
  const [stagedMove, setStagedMove] = useState<StagedMoveOverlay | null>(null);
  const [hoveredCell, setHoveredCell] = useState<GridCoord | null>(null);
  const [showGridCoords, setShowGridCoords] = useState<boolean>(true);
  const [statusNotice, setStatusNotice] = useState<string>('');
  const [showConfigDrawer, setShowConfigDrawer] = useState<boolean>(false);

  // 畫布與鏡頭狀態
  const canvasWrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [viewport, setViewport] = useState<ViewportSize>({ width: 760, height: 560 });
  const [camera, setCamera] = useState<Board2DCamera>(() =>
    createFitCamera(battleState.setup.dimensions, { width: 760, height: 560 })
  );
  const cameraRef = useRef(camera);
  cameraRef.current = camera;

  // 拖曳與觸控手勢 ref
  const dragRef = useRef<{
    active: boolean;
    button: number;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    moved: boolean;
  }>({ active: false, button: -1, startX: 0, startY: 0, lastX: 0, lastY: 0, moved: false });
  const pinchRef = useRef<{ dist: number; midX: number; midY: number } | null>(null);
  const [isPanning, setIsPanning] = useState(false);

  // 當前觀測視角（嚴格遵守迷霧邊界）
  const effectivePerspective: BattleSide | 'omniscient' = useMemo(() => {
    if (battleState.phase === 'deployment') return deploymentSide ?? 'attacker';
    if (battleState.phase === 'finished') {
      return perspectiveMode === 'active' ? 'omniscient' : perspectiveMode;
    }
    if (perspectiveMode === 'active') return battleState.activeSide;
    return perspectiveMode;
  }, [battleState.phase, battleState.activeSide, deploymentSide, perspectiveMode]);

  const activeObservation: FogObservation | null = useMemo(() => {
    if (battleState.phase === 'deployment') return null;
    return tacticalEngine.createFogObservation(battleState, battleState.activeSide);
  }, [battleState]);

  const displayObservation: FogObservation | null = useMemo(() => {
    if (effectivePerspective === 'omniscient') return null;
    return tacticalEngine.createFogObservation(battleState, effectivePerspective);
  }, [battleState, effectivePerspective]);

  // 若處於隱藏重盾 ZoC 追擊狀態，自動鎖定該單位
  useEffect(() => {
    if (activeObservation?.pendingPostMove) {
      setSelectedUnitId(activeObservation.pendingPostMove.unitId);
      setStagedMove(null);
    }
  }, [activeObservation?.pendingPostMove]);

  // 切換新戰局時自動重設鏡頭至置中適配
  const resetCameraToFit = useCallback(
    (dims = battleState.setup.dimensions, vp = viewport) => {
      setCamera(createFitCamera(dims, vp));
    },
    [battleState.setup.dimensions, viewport]
  );

  // 監聽畫布容器尺寸變化
  useEffect(() => {
    const el = canvasWrapRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      const nextW = Math.max(320, Math.floor(rect.width));
      const nextH = Math.max(380, Math.floor(rect.height));
      setViewport((prev) => {
        if (prev.width === nextW && prev.height === nextH) return prev;
        return { width: nextW, height: nextH };
      });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // 尺寸變更或開新局時置中鏡頭
  useEffect(() => {
    setCamera(createFitCamera(battleState.setup.dimensions, viewport));
  }, [battleState.setup.battleId, viewport.width, viewport.height]);

  // 鍵盤快捷鍵（R 重置鏡頭、Esc 取消暫存移動或選取）
  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.target instanceof HTMLInputElement || ev.target instanceof HTMLSelectElement) return;
      if (ev.key === 'r' || ev.key === 'R') {
        resetCameraToFit();
      } else if (ev.key === 'Escape') {
        setStagedMove(null);
        if (!activeObservation?.pendingPostMove) setSelectedUnitId(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [resetCameraToFit, activeObservation?.pendingPostMove]);

  // 布陣待放清單
  const deployTokens: readonly DeployToken[] = useMemo(() => {
    if (!deploymentSide) return [];
    const pool =
      deploymentSide === 'attacker'
        ? battleState.setup.attackerPool
        : battleState.setup.defenderPool;
    const flags: DeployToken[] = Array.from(
      { length: battleState.setup.freeFlagCount[deploymentSide] },
      (_, idx) => ({
        key: `flag:${idx}`,
        kind: 'flag',
        slotIndex: idx,
        type: 'flag',
        hp: UNIT_DEFS.flag.maxHp,
        maxHp: UNIT_DEFS.flag.maxHp
      })
    );
    const units: DeployToken[] = pool.map((u) => ({
      key: `roster:${u.rosterUnitId}`,
      kind: 'roster',
      rosterUnitId: u.rosterUnitId,
      type: u.type,
      hp: u.hp,
      maxHp: u.maxHp
    }));
    return [...flags, ...units];
  }, [battleState.setup, deploymentSide]);

  // 布陣階段切換側別時自動選取第一個旗手
  useEffect(() => {
    if (deploymentSide) {
      setDeployDraft({});
      setSelectedDeployKey('flag:0');
    } else {
      setSelectedDeployKey(null);
    }
  }, [deploymentSide, battleState.setup.battleId]);

  const placedRosterCount = useMemo(
    () => Object.keys(deployDraft).filter((k) => k.startsWith('roster:')).length,
    [deployDraft]
  );
  const placedFlagCount = useMemo(
    () => Object.keys(deployDraft).filter((k) => k.startsWith('flag:')).length,
    [deployDraft]
  );

  // 啟動新戰局
  const startNewBattle = useCallback((nextCfg: ConfigState) => {
    const fresh = createSandboxBattle(nextCfg);
    setConfig(nextCfg);
    setBattleState(fresh);
    setSelectedUnitId(null);
    setStagedMove(null);
    setHoveredCell(null);
    setPrivacyGateSide(null);
    setStatusNotice(
      `已建立 ${fresh.setup.dimensions.width}×${fresh.setup.dimensions.height} 戰場（寬度 ${fresh.setup.combatWidth} · 免費旗手 ${fresh.setup.freeFlagCount.attacker} 名 · 回合上限 ${fresh.setup.maxTurns}）`
    );
  }, []);

  // 可操控性：僅於戰鬥期且非換邊遮罩、且觀測視角允許操作當前行動方時開放操作
  const canControlActiveSide =
    battleState.phase === 'battle' &&
    privacyGateSide === null &&
    (effectivePerspective === battleState.activeSide || effectivePerspective === 'omniscient');

  // 計算當前選中單位的可達格與攻擊目標（嚴格只吃 activeObservation）
  const reachableMap = useMemo(() => {
    if (!canControlActiveSide || !activeObservation || !selectedUnitId || stagedMove) {
      return new Map<string, ReturnType<typeof tacticalEngine.computeReachable> extends ReadonlyMap<string, infer V> ? V : never>();
    }
    return tacticalEngine.computeReachable(activeObservation, selectedUnitId);
  }, [canControlActiveSide, activeObservation, selectedUnitId, stagedMove]);

  const validAttackTargetIds = useMemo(() => {
    if (!canControlActiveSide || !activeObservation || !selectedUnitId) return new Set<string>();
    if (stagedMove) return new Set(stagedMove.validTargetIds);
    return new Set(tacticalEngine.getValidAttackTargets(activeObservation, selectedUnitId));
  }, [canControlActiveSide, activeObservation, selectedUnitId, stagedMove]);

  // 畫布要顯示的單位（嚴格迷霧零洩密：非 omniscient 時只取 displayObservation.visibleUnits）
  const visibleUnitsForCanvas: readonly TacticalUnit[] = useMemo(() => {
    if (battleState.phase === 'deployment' && deploymentSide) {
      const draftUnits: TacticalUnit[] = [];
      for (const token of deployTokens) {
        const coord = deployDraft[token.key];
        if (!coord) continue;
        draftUnits.push({
          id: token.kind === 'flag' ? `DRAFT_F${(token.slotIndex ?? 0) + 1}` : token.rosterUnitId!,
          rosterUnitId: token.kind === 'flag' ? null : token.rosterUnitId!,
          side: deploymentSide,
          type: token.type,
          isFreeFlag: token.kind === 'flag',
          x: coord.x,
          y: coord.y,
          hp: token.hp,
          maxHp: token.maxHp,
          alive: true,
          retreated: false
        });
      }
      return draftUnits;
    }
    if (effectivePerspective === 'omniscient') {
      return battleState.units.filter((u) => u.alive && !u.retreated);
    }
    return displayObservation?.visibleUnits ?? [];
  }, [
    battleState.phase,
    battleState.units,
    deploymentSide,
    deployTokens,
    deployDraft,
    effectivePerspective,
    displayObservation
  ]);

  // 標記畫布上當前可撤退的單位集合（給「撤」小徽章）
  const canRetreatUnitIds = useMemo(() => {
    const set = new Set<string>();
    if (!activeObservation || battleState.phase !== 'battle') return set;
    for (const u of activeObservation.visibleUnits) {
      if (tacticalEngine.canUnitRetreat(activeObservation, u.id)) {
        set.add(u.id);
      }
    }
    return set;
  }, [activeObservation, battleState.phase]);

  // 懸停路徑與戰鬥預測（嚴格迷霧合規）
  const hoveredUnit = useMemo(() => {
    if (!hoveredCell) return null;
    return (
      visibleUnitsForCanvas.find(
        (u) => u.alive && !u.retreated && u.x === hoveredCell.x && u.y === hoveredCell.y
      ) ?? null
    );
  }, [hoveredCell, visibleUnitsForCanvas]);

  const hoverReachTile = useMemo(() => {
    if (!hoveredCell || stagedMove) return null;
    return reachableMap.get(`${hoveredCell.x},${hoveredCell.y}`) ?? null;
  }, [hoveredCell, reachableMap, stagedMove]);

  const hoverPathCharge = useMemo(() => {
    if (!hoverReachTile || !selectedUnitId || !activeObservation) return false;
    const unit = activeObservation.visibleUnits.find((u) => u.id === selectedUnitId);
    if (!unit || unit.type !== 'cavalry') return false;
    const disp = Math.abs(hoverReachTile.x - unit.x) + Math.abs(hoverReachTile.y - unit.y);
    const destTerrain = activeObservation.map[hoverReachTile.y]?.[hoverReachTile.x]?.terrain;
    return disp >= 3 && !!destTerrain && !TERRAIN_DEFS[destTerrain].forbidsCavalryCharge;
  }, [hoverReachTile, selectedUnitId, activeObservation]);

  const combatPreview: CombatPreview | null = useMemo(() => {
    if (!canControlActiveSide || !activeObservation || !selectedUnitId || !hoveredUnit) return null;
    if (!validAttackTargetIds.has(hoveredUnit.id)) return null;

    if (stagedMove) {
      const movingUnit = activeObservation.visibleUnits.find((u) => u.id === stagedMove.unitId);
      if (!movingUnit) return null;
      const disp =
        Math.abs(stagedMove.dest.x - movingUnit.x) + Math.abs(stagedMove.dest.y - movingUnit.y);
      const movedObs = createMovedObservation(activeObservation, stagedMove.unitId, stagedMove.dest);
      return tacticalEngine.previewCombat(movedObs, stagedMove.unitId, hoveredUnit.id, disp);
    }
    return tacticalEngine.previewCombat(activeObservation, selectedUnitId, hoveredUnit.id);
  }, [canControlActiveSide, activeObservation, selectedUnitId, hoveredUnit, validAttackTargetIds, stagedMove]);

  const combatTooltip: HoverCombatTooltip | null = useMemo(() => {
    if (!combatPreview || !hoveredUnit) return null;
    return {
      targetCoord: { x: hoveredUnit.x, y: hoveredUnit.y },
      preview: combatPreview
    };
  }, [combatPreview, hoveredUnit]);

  // 動作提交核心
  const commitAction = useCallback(
    (action: TacticalAction) => {
      const res = tacticalEngine.applyAction(battleState, action);
      if (!res.ok) {
        setStatusNotice(`動作無效：${res.error}`);
        return;
      }
      const prevSide = battleState.activeSide;
      const nextState = res.value.state;
      setBattleState(nextState);
      setStagedMove(null);

      if (nextState.pendingPostMove) {
        setSelectedUnitId(nextState.pendingPostMove.unitId);
        setStatusNotice(
          `踏入隱藏重盾控制區停步！可點選紅色目標追擊（保留位移 ${nextState.pendingPostMove.chargeDisplacement}）或按「放棄追擊」。`
        );
      } else {
        setSelectedUnitId(null);
        if (nextState.phase === 'finished' && nextState.outcome) {
          setStatusNotice(nextState.outcome.summaryText);
        } else if (nextState.activeSide !== prevSide) {
          setStatusNotice(`輪到 ${sideLabel(nextState.activeSide)} 行動（第 ${nextState.turn} 回合）`);
          if (hotseatPrivacy && perspectiveMode === 'active') {
            setPrivacyGateSide(nextState.activeSide);
          }
        }
      }
    },
    [battleState, hotseatPrivacy, perspectiveMode]
  );

  // 布陣提交
  const submitCurrentDeployment = useCallback(
    (overridePlan?: SideDeploymentPlan) => {
      if (!deploymentSide) return;
      let plan: SideDeploymentPlan;
      if (overridePlan) {
        plan = overridePlan;
      } else {
        const placements: DeploymentPlacement[] = [];
        const flagPlacements: FreeFlagPlacement[] = [];
        for (const [k, coord] of Object.entries(deployDraft)) {
          if (k.startsWith('roster:')) {
            placements.push({ rosterUnitId: k.slice('roster:'.length), x: coord.x, y: coord.y });
          } else if (k.startsWith('flag:')) {
            flagPlacements.push({ slotIndex: Number(k.slice('flag:'.length)), x: coord.x, y: coord.y });
          }
        }
        plan = {
          selectedUnitIds: placements.map((p) => p.rosterUnitId),
          placements,
          flagPlacements
        };
      }

      const res = tacticalEngine.submitDeployment(battleState, deploymentSide, plan);
      if (!res.ok) {
        setStatusNotice(`布陣未通過：${res.error}`);
        return;
      }
      setBattleState(res.value);
      setDeployDraft({});
      if (res.value.phase === 'battle') {
        setStatusNotice('雙方布陣完成，戰局正式開始！輪到攻方（藍）先手行動。');
        if (hotseatPrivacy && perspectiveMode === 'active') {
          setPrivacyGateSide('attacker');
        }
      } else {
        setStatusNotice(`${sideLabel(deploymentSide)}布陣完成！請交由守方（紅）於迷霧中排兵布陣。`);
      }
    },
    [battleState, deploymentSide, deployDraft, hotseatPrivacy, perspectiveMode]
  );

  const handleAutoDeployFill = useCallback(() => {
    if (!deploymentSide) return;
    const plan = buildAutoDeployment(battleState, deploymentSide);
    const nextDraft: Record<string, GridCoord> = {};
    for (const f of plan.flagPlacements) nextDraft[`flag:${f.slotIndex}`] = { x: f.x, y: f.y };
    for (const u of plan.placements) nextDraft[`roster:${u.rosterUnitId}`] = { x: u.x, y: u.y };
    setDeployDraft(nextDraft);
    setSelectedDeployKey(null);
    setStatusNotice(`已自動填入${sideLabel(deploymentSide)}建議陣形（可點擊棋盤微調或直接確認布陣）`);
  }, [battleState, deploymentSide]);

  // 畫布左鍵點擊邏輯（布陣點格 / 戰術選兵、移動、移動攻擊、原地攻擊）
  const handleCellClick = useCallback(
    (cell: GridCoord) => {
      if (battleState.phase === 'deployment' && deploymentSide) {
        const zone = battleState.setup.deploymentZones[deploymentSide];
        const inZone = zone.some((c) => c.x === cell.x && c.y === cell.y);
        if (!inZone) {
          setStatusNotice('請點擊高亮顯示的己方部署區域格子。');
          return;
        }
        const existingEntry = Object.entries(deployDraft).find(
          ([, c]) => c.x === cell.x && c.y === cell.y
        );
        if (existingEntry) {
          const [existingKey] = existingEntry;
          setDeployDraft((prev) => {
            const copy = { ...prev };
            delete copy[existingKey];
            return copy;
          });
          setSelectedDeployKey(existingKey);
          return;
        }
        if (!selectedDeployKey) {
          setStatusNotice('請先從右側名單點選欲擺放的旗手或兵力。');
          return;
        }
        const isRoster = selectedDeployKey.startsWith('roster:');
        const alreadyPlaced = selectedDeployKey in deployDraft;
        if (isRoster && !alreadyPlaced && placedRosterCount >= battleState.setup.combatWidth) {
          setStatusNotice(`已達本場戰場寬度上限（${battleState.setup.combatWidth} 支），請先移除其他單位。`);
          return;
        }
        const nextDraft = { ...deployDraft, [selectedDeployKey]: cell };
        setDeployDraft(nextDraft);
        // 自動跳選下一個尚未放置的旗手或單位
        const nextUnplaced = deployTokens.find((t) => {
          if (t.key in nextDraft) return false;
          if (t.kind === 'flag') return true;
          const nextRosterCount = Object.keys(nextDraft).filter((k) => k.startsWith('roster:')).length;
          return nextRosterCount < battleState.setup.combatWidth;
        });
        setSelectedDeployKey(nextUnplaced?.key ?? null);
        return;
      }

      if (!canControlActiveSide || !activeObservation) return;

      const clickedUnit = activeObservation.visibleUnits.find(
        (u) => u.alive && !u.retreated && u.x === cell.x && u.y === cell.y
      );

      // 若已暫存移動（等待選擇攻擊目標或確認純移動）
      if (stagedMove) {
        if (clickedUnit && stagedMove.validTargetIds.includes(clickedUnit.id)) {
          commitAction({
            type: 'move_attack',
            unitId: stagedMove.unitId,
            path: stagedMove.path,
            targetId: clickedUnit.id
          });
          return;
        }
        if (cell.x === stagedMove.dest.x && cell.y === stagedMove.dest.y) {
          commitAction({
            type: 'move',
            unitId: stagedMove.unitId,
            path: stagedMove.path
          });
          return;
        }
        setStagedMove(null);
        return;
      }

      // 若處於隱藏重盾 ZoC 追擊狀態
      if (activeObservation.pendingPostMove) {
        if (clickedUnit && validAttackTargetIds.has(clickedUnit.id)) {
          commitAction({
            type: 'stand_attack',
            unitId: activeObservation.pendingPostMove.unitId,
            targetId: clickedUnit.id
          });
        }
        return;
      }

      // 選中單位下點擊可攻敵軍 -> 原地攻擊
      if (selectedUnitId && clickedUnit && validAttackTargetIds.has(clickedUnit.id)) {
        commitAction({
          type: 'stand_attack',
          unitId: selectedUnitId,
          targetId: clickedUnit.id
        });
        return;
      }

      // 點擊己方單位 -> 切換選取
      if (clickedUnit && clickedUnit.side === battleState.activeSide) {
        setSelectedUnitId((prev) => (prev === clickedUnit.id ? null : clickedUnit.id));
        return;
      }

      // 選中單位下點擊可達移動格 -> 若落點有可攻目標先暫存，否則直接移動
      if (selectedUnitId) {
        const tile = reachableMap.get(`${cell.x},${cell.y}`);
        if (tile) {
          const movedObs = createMovedObservation(activeObservation, selectedUnitId, {
            x: tile.x,
            y: tile.y
          });
          const targetsAfterMove = tacticalEngine.getValidAttackTargets(movedObs, selectedUnitId);
          if (targetsAfterMove.length > 0) {
            const movingUnit = activeObservation.visibleUnits.find((u) => u.id === selectedUnitId);
            const disp = movingUnit
              ? Math.abs(tile.x - movingUnit.x) + Math.abs(tile.y - movingUnit.y)
              : 0;
            const destTerrain = activeObservation.map[tile.y]?.[tile.x]?.terrain;
            const isChargeReady =
              movingUnit?.type === 'cavalry' &&
              disp >= 3 &&
              !!destTerrain &&
              !TERRAIN_DEFS[destTerrain].forbidsCavalryCharge;
            setStagedMove({
              unitId: selectedUnitId,
              path: tile.path,
              dest: { x: tile.x, y: tile.y },
              validTargetIds: targetsAfterMove,
              isChargeReady
            });
            setStatusNotice('已預選落點：點選紅色目標發動移動攻擊，或再點一次落點／按確認移動結束。');
          } else {
            commitAction({ type: 'move', unitId: selectedUnitId, path: tile.path });
          }
          return;
        }
      }

      setSelectedUnitId(null);
    },
    [
      battleState.phase,
      battleState.activeSide,
      battleState.setup,
      deploymentSide,
      deployDraft,
      selectedDeployKey,
      placedRosterCount,
      deployTokens,
      canControlActiveSide,
      activeObservation,
      stagedMove,
      validAttackTargetIds,
      selectedUnitId,
      reachableMap,
      commitAction
    ]
  );

  // Canvas 繪製循環（水域微動水波，支援 prefers-reduced-motion 靜態繪製）
  const sceneRef = useRef<Board2DRenderScene | null>(null);
  sceneRef.current = {
    dimensions: battleState.setup.dimensions,
    map: battleState.setup.map,
    deploymentZones: battleState.setup.deploymentZones,
    phase: battleState.phase,
    perspective: effectivePerspective,
    activeSide: battleState.activeSide,
    vision: displayObservation?.vision ?? null,
    units: visibleUnitsForCanvas,
    selectedUnitId,
    hoveredCell,
    reachable: reachableMap,
    validAttackTargetIds,
    stagedMove,
    hoverPath: hoverReachTile?.path ?? null,
    hoverPathCost: hoverReachTile?.cost ?? null,
    hoverPathCharge,
    combatTooltip,
    canRetreatUnitIds,
    deploymentActiveSide: deploymentSide,
    showGridCoords,
    animationTimeMs: 0
  };

  useEffect(() => {
    let rafId = 0;
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const drawFrame = (now: number) => {
      const canvas = canvasRef.current;
      const scene = sceneRef.current;
      if (canvas && scene) {
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const targetW = Math.round(viewport.width * dpr);
        const targetH = Math.round(viewport.height * dpr);
        if (canvas.width !== targetW || canvas.height !== targetH) {
          canvas.width = targetW;
          canvas.height = targetH;
        }
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          renderBoard2D(ctx, cameraRef.current, viewport, {
            ...scene,
            animationTimeMs: reducedMotion ? 0 : now
          });
        }
      }
      if (!reducedMotion) {
        rafId = window.requestAnimationFrame(drawFrame);
      }
    };
    rafId = window.requestAnimationFrame(drawFrame);
    return () => window.cancelAnimationFrame(rafId);
  }, [
    viewport,
    camera,
    battleState,
    effectivePerspective,
    selectedUnitId,
    hoveredCell,
    stagedMove,
    deployDraft,
    showGridCoords
  ]);

  // 滑鼠滾輪（游標中心縮放，阻止外層捲動）
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (ev: WheelEvent) => {
      ev.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const anchorX = ev.clientX - rect.left;
      const anchorY = ev.clientY - rect.top;
      const factor = Math.exp(-ev.deltaY * 0.0014);
      setCamera((prev) =>
        zoomCameraAt(
          prev,
          prev.zoom * factor,
          anchorX,
          anchorY,
          battleState.setup.dimensions,
          viewport
        )
      );
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }, [battleState.setup.dimensions, viewport]);

  // 滑鼠指標事件：右鍵／中鍵拖曳平移，左鍵點擊選格
  const handleMouseDown = (ev: React.MouseEvent<HTMLCanvasElement>) => {
    if (ev.button === 2 || ev.button === 1) {
      ev.preventDefault();
      dragRef.current = {
        active: true,
        button: ev.button,
        startX: ev.clientX,
        startY: ev.clientY,
        lastX: ev.clientX,
        lastY: ev.clientY,
        moved: false
      };
      setIsPanning(true);
    }
  };

  const handleMouseMove = (ev: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();

    if (dragRef.current.active) {
      const dx = ev.clientX - dragRef.current.lastX;
      const dy = ev.clientY - dragRef.current.lastY;
      dragRef.current.lastX = ev.clientX;
      dragRef.current.lastY = ev.clientY;
      if (Math.hypot(ev.clientX - dragRef.current.startX, ev.clientY - dragRef.current.startY) > 4) {
        dragRef.current.moved = true;
      }
      setCamera((prev) => panCamera(prev, dx, dy, battleState.setup.dimensions, viewport));
      return;
    }

    const cell = screenToCell(
      ev.clientX - rect.left,
      ev.clientY - rect.top,
      cameraRef.current,
      battleState.setup.dimensions
    );
    setHoveredCell((prev) =>
      prev?.x === cell?.x && prev?.y === cell?.y ? prev : cell
    );
  };

  const handleMouseUp = (ev: React.MouseEvent<HTMLCanvasElement>) => {
    if (dragRef.current.active && ev.button === dragRef.current.button) {
      dragRef.current.active = false;
      setIsPanning(false);
      return;
    }
    if (ev.button === 0 && !dragRef.current.active) {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      const cell = screenToCell(
        ev.clientX - rect.left,
        ev.clientY - rect.top,
        cameraRef.current,
        battleState.setup.dimensions
      );
      if (cell) handleCellClick(cell);
    }
  };

  // 手機觸控單指平移與雙指捏合縮放
  const handleTouchStart = (ev: React.TouchEvent<HTMLCanvasElement>) => {
    if (ev.touches.length === 1) {
      const t = ev.touches[0]!;
      dragRef.current = {
        active: true,
        button: 0,
        startX: t.clientX,
        startY: t.clientY,
        lastX: t.clientX,
        lastY: t.clientY,
        moved: false
      };
      pinchRef.current = null;
    } else if (ev.touches.length === 2) {
      const [a, b] = [ev.touches[0]!, ev.touches[1]!];
      pinchRef.current = {
        dist: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
        midX: (a.clientX + b.clientX) / 2,
        midY: (a.clientY + b.clientY) / 2
      };
      dragRef.current.active = false;
    }
  };

  const handleTouchMove = (ev: React.TouchEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (ev.touches.length === 2 && pinchRef.current) {
      const [a, b] = [ev.touches[0]!, ev.touches[1]!];
      const dist = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
      const midX = (a.clientX + b.clientX) / 2;
      const midY = (a.clientY + b.clientY) / 2;
      const ratio = dist / Math.max(10, pinchRef.current.dist);
      pinchRef.current = { dist, midX, midY };
      setCamera((prev) =>
        zoomCameraAt(
          prev,
          prev.zoom * ratio,
          midX - rect.left,
          midY - rect.top,
          battleState.setup.dimensions,
          viewport
        )
      );
      return;
    }
    if (ev.touches.length === 1 && dragRef.current.active) {
      const t = ev.touches[0]!;
      const dx = t.clientX - dragRef.current.lastX;
      const dy = t.clientY - dragRef.current.lastY;
      dragRef.current.lastX = t.clientX;
      dragRef.current.lastY = t.clientY;
      if (Math.hypot(t.clientX - dragRef.current.startX, t.clientY - dragRef.current.startY) > 8) {
        dragRef.current.moved = true;
        setCamera((prev) => panCamera(prev, dx, dy, battleState.setup.dimensions, viewport));
      }
    }
  };

  const handleTouchEnd = (ev: React.TouchEvent<HTMLCanvasElement>) => {
    if (ev.touches.length === 0 && dragRef.current.active && !dragRef.current.moved) {
      const canvas = canvasRef.current;
      if (canvas) {
        const rect = canvas.getBoundingClientRect();
        const cell = screenToCell(
          dragRef.current.lastX - rect.left,
          dragRef.current.lastY - rect.top,
          cameraRef.current,
          battleState.setup.dimensions
        );
        if (cell) handleCellClick(cell);
      }
    }
    dragRef.current.active = false;
    pinchRef.current = null;
  };

  const selectedUnit = useMemo(
    () => visibleUnitsForCanvas.find((u) => u.id === selectedUnitId) ?? null,
    [visibleUnitsForCanvas, selectedUnitId]
  );

  const selectedCanRetreat = Boolean(
    activeObservation &&
      selectedUnitId &&
      tacticalEngine.canUnitRetreat(activeObservation, selectedUnitId)
  );

  const inspectedCoord = hoveredCell ?? (selectedUnit ? { x: selectedUnit.x, y: selectedUnit.y } : null);
  const inspectedTerrain = inspectedCoord
    ? battleState.setup.map[inspectedCoord.y]?.[inspectedCoord.x] ?? null
    : null;
  const inspectedUnrevealedForest = Boolean(
    inspectedCoord &&
      inspectedTerrain?.terrain === 'forest' &&
      effectivePerspective !== 'omniscient' &&
      displayObservation &&
      !(displayObservation.vision.forestReveal[inspectedCoord.y]?.[inspectedCoord.x] ?? false)
  );
  const inspectedUnit = hoveredUnit ?? selectedUnit;

  const displayedEvents: readonly FogSafeBattleEvent[] = useMemo(() => {
    if (effectivePerspective === 'omniscient') return battleState.eventLog;
    return displayObservation?.recentEvents ?? [];
  }, [effectivePerspective, battleState.eventLog, displayObservation]);

  const activeFlagCount = battleState.units.filter(
    (u) => u.side === battleState.activeSide && u.isFreeFlag && u.alive
  ).length;

  return (
    <div className="mx-auto max-w-[1440px] space-y-4 px-4 py-4">
      {/* 頂部戰場控制與快速預設列 */}
      <section className="command-panel rounded-xl px-4 py-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            {SANDBOX_PRESETS.map((preset) => {
              const isCurrent =
                config.templateId === preset.templateId &&
                config.width === preset.width &&
                config.height === preset.height &&
                config.combatWidth === preset.combatWidth;
              return (
                <button
                  key={preset.id}
                  id={`preset-${preset.id}`}
                  type="button"
                  onClick={() =>
                    startNewBattle({
                      ...config,
                      templateId: preset.templateId,
                      width: preset.width,
                      height: preset.height,
                      combatWidth: preset.combatWidth,
                      seed: preset.seed
                    })
                  }
                  className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                    isCurrent
                      ? 'border-amber-400/70 bg-amber-500/20 text-amber-200'
                      : 'border-slate-700/80 bg-slate-900/70 text-slate-300 hover:border-slate-500 hover:text-slate-100'
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
            <button
              id="toggle-custom-config"
              type="button"
              onClick={() => setShowConfigDrawer((v) => !v)}
              className="rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1.5 text-xs font-medium text-slate-200 transition hover:border-amber-400/60"
            >
              {showConfigDrawer ? '收合自訂參數' : '自訂尺寸／地形'}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <label className="flex items-center gap-1.5 text-slate-300">
              <span>視角</span>
              <select
                id="perspective-select"
                value={perspectiveMode}
                onChange={(e) => setPerspectiveMode(e.target.value as PerspectiveMode)}
                className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100"
              >
                <option value="active">跟隨行動方（防偷看）</option>
                <option value="attacker">攻方（藍）視野</option>
                <option value="defender">守方（紅）視野</option>
                <option value="omniscient">全圖觀戰</option>
              </select>
            </label>
            <label className="flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-700/80 bg-slate-900/70 px-2 py-1 text-slate-300">
              <input
                type="checkbox"
                checked={hotseatPrivacy}
                onChange={(e) => setHotseatPrivacy(e.target.checked)}
                className="accent-amber-400"
              />
              換邊隱私遮罩
            </label>
          </div>
        </div>

        {showConfigDrawer && (
          <div className="mt-3 grid gap-3 border-t border-slate-800 pt-3 text-xs sm:grid-cols-2 lg:grid-cols-6">
            <label className="flex flex-col gap-1">
              <span className="text-slate-400">地形模板</span>
              <select
                value={config.templateId}
                onChange={(e) =>
                  setConfig((c) => ({ ...c, templateId: e.target.value as BattleMapTemplateId }))
                }
                className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1.5 text-slate-100"
              >
                {Object.values(BATTLE_MAP_TEMPLATES).map((tpl) => (
                  <option key={tpl.id} value={tpl.id}>
                    {tpl.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-slate-400">寬度（{config.width} 格，10～20）</span>
              <input
                type="range"
                min={10}
                max={20}
                value={config.width}
                onChange={(e) => setConfig((c) => ({ ...c, width: Number(e.target.value) }))}
                className="accent-amber-400"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-slate-400">高度（{config.height} 格，10～20）</span>
              <input
                type="range"
                min={10}
                max={20}
                value={config.height}
                onChange={(e) => setConfig((c) => ({ ...c, height: Number(e.target.value) }))}
                className="accent-amber-400"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-slate-400">
                戰場寬度（{config.combatWidth} · 自帶{' '}
                {tacticalEngine.computeFreeFlagCount(config.combatWidth)} 旗）
              </span>
              <input
                type="range"
                min={4}
                max={14}
                value={config.combatWidth}
                onChange={(e) => setConfig((c) => ({ ...c, combatWidth: Number(e.target.value) }))}
                className="accent-amber-400"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-slate-400">亂數種子 / 殘血測試</span>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  value={config.seed}
                  onChange={(e) => setConfig((c) => ({ ...c, seed: Number(e.target.value) || 1 }))}
                  className="w-24 rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-slate-100"
                />
                <label className="flex items-center gap-1 text-slate-300">
                  <input
                    type="checkbox"
                    checked={config.includeWounded}
                    onChange={(e) => setConfig((c) => ({ ...c, includeWounded: e.target.checked }))}
                    className="accent-amber-400"
                  />
                  帶傷兵
                </label>
              </div>
            </label>
            <div className="flex items-end">
              <button
                id="apply-custom-battle"
                type="button"
                onClick={() => startNewBattle(config)}
                className="w-full rounded-lg bg-amber-500 px-3 py-1.5 font-semibold text-slate-950 transition hover:bg-amber-400"
              >
                套用並重新開局（上限 {tacticalEngine.computeFloatingTurnLimit({ width: config.width, height: config.height })} 回合）
              </button>
            </div>
          </div>
        )}
      </section>

      {/* 主戰場區（左：Canvas 2D 可縮放拖曳棋盤；右：固定高度檢視／布陣／戰報欄） */}
      <div className="grid gap-4 lg:grid-cols-12">
        <section className="command-panel flex flex-col rounded-xl p-3 lg:col-span-8">
          {/* 戰局狀態列與鏡頭控制 */}
          <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/90 pb-2.5">
            <div className="flex flex-wrap items-center gap-2.5 text-xs">
              <span
                className={`rounded-md px-2.5 py-1 font-bold ${
                  battleState.phase === 'deployment'
                    ? 'bg-amber-500/20 text-amber-300'
                    : battleState.phase === 'finished'
                      ? 'bg-emerald-500/20 text-emerald-300'
                      : battleState.activeSide === 'attacker'
                        ? 'bg-sky-500/20 text-sky-300'
                        : 'bg-rose-500/20 text-rose-300'
                }`}
              >
                {battleState.phase === 'deployment'
                  ? `布陣階段：${deploymentSide ? sideLabel(deploymentSide) : ''}`
                  : battleState.phase === 'finished'
                    ? '戰局已結算'
                    : `第 ${battleState.turn} / ${battleState.setup.maxTurns} 回合 · ${sideLabel(battleState.activeSide)}`}
              </span>
              <span className="text-slate-400">
                {battleState.setup.dimensions.width}×{battleState.setup.dimensions.height} · 寬度{' '}
                {battleState.setup.combatWidth}
              </span>
              {battleState.phase === 'battle' && activeObservation && (
                <span
                  className={`rounded-md border px-2 py-0.5 ${
                    activeObservation.canRetreatNow
                      ? 'border-amber-400/50 bg-amber-500/10 text-amber-200'
                      : 'border-slate-700 bg-slate-900/70 text-slate-400'
                  }`}
                >
                  撤退通道：{activeObservation.canRetreatNow ? '開啟（旗手駐守部署區）' : '關閉（部署區無己方旗手）'}
                  {` · 存活旗手 ${activeFlagCount}`}
                </span>
              )}
            </div>

            <div className="flex items-center gap-1.5 text-xs">
              <button
                id="zoom-out-btn"
                type="button"
                onClick={() =>
                  setCamera((prev) =>
                    zoomCameraAt(
                      prev,
                      prev.zoom / 1.18,
                      viewport.width / 2,
                      viewport.height / 2,
                      battleState.setup.dimensions,
                      viewport
                    )
                  )
                }
                className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-slate-200 hover:border-slate-500"
                title="縮小"
              >
                −
              </button>
              <span className="w-12 text-center font-mono text-slate-300">
                {Math.round(camera.zoom * 100)}%
              </span>
              <button
                id="zoom-in-btn"
                type="button"
                onClick={() =>
                  setCamera((prev) =>
                    zoomCameraAt(
                      prev,
                      prev.zoom * 1.18,
                      viewport.width / 2,
                      viewport.height / 2,
                      battleState.setup.dimensions,
                      viewport
                    )
                  )
                }
                className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-slate-200 hover:border-slate-500"
                title="放大"
              >
                +
              </button>
              <button
                id="reset-camera-btn"
                type="button"
                onClick={() => resetCameraToFit()}
                className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-slate-200 hover:border-amber-400/60"
              >
                重置鏡頭
              </button>
              <button
                type="button"
                onClick={() => setShowGridCoords((v) => !v)}
                className={`rounded border px-2 py-1 ${
                  showGridCoords
                    ? 'border-amber-400/50 bg-amber-500/10 text-amber-200'
                    : 'border-slate-700 bg-slate-900 text-slate-400'
                }`}
              >
                座標
              </button>
            </div>
          </div>

          {/* 動態 Canvas 2D 戰術棋盤容器 */}
          <div
            ref={canvasWrapRef}
            className="relative h-[540px] w-full overflow-hidden rounded-lg border border-slate-800 bg-[#090e15] sm:h-[600px]"
          >
            <canvas
              id="tactical-board-2d"
              ref={canvasRef}
              onContextMenu={(e) => e.preventDefault()}
              onMouseDown={handleMouseDown}
              onMouseMove={handleMouseMove}
              onMouseUp={handleMouseUp}
              onMouseLeave={() => {
                dragRef.current.active = false;
                setIsPanning(false);
                setHoveredCell(null);
              }}
              onTouchStart={handleTouchStart}
              onTouchMove={handleTouchMove}
              onTouchEnd={handleTouchEnd}
              className={`block h-full w-full touch-none select-none ${
                isPanning ? 'cursor-grabbing' : 'cursor-crosshair'
              }`}
            />

            {/* 右下角鏡頭操作提示 */}
            <div className="pointer-events-none absolute right-2.5 bottom-2.5 rounded-md border border-slate-700/70 bg-slate-950/85 px-2.5 py-1 text-[11px] text-slate-300">
              右鍵拖曳移動棋盤 · 滾輪縮放 · R 重置
            </div>

            {/* 換邊熱座隱私遮罩 */}
            {privacyGateSide && battleState.phase === 'battle' && (
              <div className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-slate-950/95 p-6 text-center backdrop-blur-sm">
                <div className="max-w-sm space-y-3 rounded-xl border border-amber-400/40 bg-slate-900/90 p-6">
                  <div className="text-sm font-medium text-amber-300">熱座戰爭迷霧保護</div>
                  <h3 className="text-xl font-bold text-slate-100">
                    請交給 {sideLabel(privacyGateSide)} 操作
                  </h3>
                  <p className="text-xs text-slate-400">
                    第 {battleState.turn} 回合，確認對手未觀看螢幕後點擊繼續。
                  </p>
                  <button
                    type="button"
                    onClick={() => setPrivacyGateSide(null)}
                    className="mt-2 w-full rounded-lg bg-amber-500 py-2 text-sm font-bold text-slate-950 hover:bg-amber-400"
                  >
                    開始 {sideLabel(privacyGateSide)} 回合
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* 棋盤下方即時行動控制列（固定最小高度防止版面抖動） */}
          <div className="mt-2.5 flex min-h-[46px] flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800/80 bg-slate-950/60 px-3 py-2 text-xs">
            <div className="text-slate-300">
              {statusNotice ||
                (battleState.phase === 'deployment'
                  ? '點選右側兵力後點擊高亮部署區擺陣；亦可一鍵自動布陣。'
                  : '點選己方單位查看可達格與攻擊目標；右鍵拖曳可自由巡覽大戰場。')}
            </div>

            {battleState.phase === 'battle' && canControlActiveSide && (
              <div className="flex flex-wrap items-center gap-2">
                {stagedMove && (
                  <>
                    <button
                      id="confirm-move-btn"
                      type="button"
                      onClick={() =>
                        commitAction({
                          type: 'move',
                          unitId: stagedMove.unitId,
                          path: stagedMove.path
                        })
                      }
                      className="rounded-md bg-sky-500 px-3 py-1.5 font-semibold text-slate-950 hover:bg-sky-400"
                    >
                      確認移動（不攻擊）
                    </button>
                    <button
                      type="button"
                      onClick={() => setStagedMove(null)}
                      className="rounded-md border border-slate-600 bg-slate-800 px-2.5 py-1.5 text-slate-200 hover:bg-slate-700"
                    >
                      取消
                    </button>
                  </>
                )}

                {activeObservation?.pendingPostMove ? (
                  <button
                    id="decline-post-move-btn"
                    type="button"
                    onClick={() => commitAction({ type: 'skip' })}
                    className="rounded-md border border-amber-400/60 bg-amber-500/20 px-3 py-1.5 font-semibold text-amber-200 hover:bg-amber-500/30"
                  >
                    放棄追擊並結束回合
                  </button>
                ) : (
                  <>
                    <button
                      id="retreat-unit-btn"
                      type="button"
                      disabled={!selectedCanRetreat}
                      onClick={() => {
                        if (selectedUnitId && selectedCanRetreat) {
                          commitAction({ type: 'retreat', unitId: selectedUnitId });
                        }
                      }}
                      title={
                        selectedCanRetreat
                          ? '從部署區安全撤離此單位並保留殘血回大地圖'
                          : '須選中位於己方部署區的非旗手單位，且己方部署區內須至少駐守 1 名存活旗手'
                      }
                      className={`rounded-md border px-3 py-1.5 font-semibold transition ${
                        selectedCanRetreat
                          ? 'border-amber-400 bg-amber-500/20 text-amber-200 hover:bg-amber-500/35'
                          : 'cursor-not-allowed border-slate-800 bg-slate-900/50 text-slate-500'
                      }`}
                    >
                      撤離戰場
                    </button>
                    <button
                      id="skip-turn-btn"
                      type="button"
                      onClick={() => commitAction({ type: 'skip' })}
                      className="rounded-md border border-slate-700 bg-slate-800 px-3 py-1.5 font-medium text-slate-200 hover:border-slate-500"
                    >
                      跳過回合
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        </section>

        {/* 右側欄：布陣面板 / 固定高度檢視與戰鬥預測 / 迷霧戰報 */}
        <aside className="flex flex-col gap-4 lg:col-span-4">
          {battleState.phase === 'deployment' && deploymentSide ? (
            <div className="command-panel flex h-[380px] flex-col rounded-xl p-4">
              <div className="flex items-center justify-between border-b border-slate-800 pb-2.5">
                <div>
                  <h2 className="text-sm font-bold text-amber-300">
                    {sideLabel(deploymentSide)} 排兵布陣
                  </h2>
                  <p className="text-[11px] text-slate-400">
                    免費旗手 {placedFlagCount}/{battleState.setup.freeFlagCount[deploymentSide]} ·
                    常規兵力 {placedRosterCount}/{battleState.setup.combatWidth}（名冊共{' '}
                    {(deploymentSide === 'attacker'
                      ? battleState.setup.attackerPool
                      : battleState.setup.defenderPool
                    ).length}{' '}
                    支）
                  </p>
                </div>
                <button
                  id="auto-deploy-btn"
                  type="button"
                  onClick={handleAutoDeployFill}
                  className="rounded-md border border-amber-400/60 bg-amber-500/15 px-2.5 py-1 text-xs font-semibold text-amber-200 hover:bg-amber-500/25"
                >
                  一鍵自動布陣
                </button>
              </div>

              <div className="thin-scroll mt-2.5 flex-1 space-y-1.5 overflow-y-auto pr-1">
                {deployTokens.map((token) => {
                  const placed = deployDraft[token.key];
                  const isSelected = selectedDeployKey === token.key;
                  const def = UNIT_DEFS[token.type];
                  return (
                    <button
                      key={token.key}
                      type="button"
                      onClick={() => setSelectedDeployKey(token.key)}
                      className={`flex w-full items-center justify-between rounded-lg border px-2.5 py-2 text-left text-xs transition ${
                        isSelected
                          ? 'border-amber-400 bg-amber-500/15 text-slate-100'
                          : placed
                            ? 'border-emerald-500/40 bg-emerald-500/10 text-slate-200'
                            : 'border-slate-800 bg-slate-950/60 text-slate-300 hover:border-slate-600'
                      }`}
                    >
                      <div className="flex items-center gap-2">
                        <span
                          className={`inline-flex h-6 w-6 items-center justify-center rounded-full text-[11px] font-bold ${
                            token.kind === 'flag'
                              ? 'border border-amber-400 bg-amber-500/20 text-amber-200'
                              : deploymentSide === 'attacker'
                                ? 'bg-sky-600/80 text-white'
                                : 'bg-rose-600/80 text-white'
                          }`}
                        >
                          {def.shortChar}
                        </span>
                        <div>
                          <div className="font-semibold">
                            {token.kind === 'flag'
                              ? `免費自帶旗手 #${(token.slotIndex ?? 0) + 1}`
                              : `${def.name}（${token.rosterUnitId}）`}
                          </div>
                          <div className="text-[11px] text-slate-400">
                            HP {token.hp}/{token.maxHp} · 攻/防 {def.baseAtk}/{def.baseDef} · MP{' '}
                            {def.mp}
                          </div>
                        </div>
                      </div>
                      <span className="font-mono text-[11px] text-slate-400">
                        {placed ? `(${placed.x},${placed.y})` : '未擺放'}
                      </span>
                    </button>
                  );
                })}
              </div>

              <div className="mt-3 flex gap-2 border-t border-slate-800 pt-3">
                <button
                  type="button"
                  onClick={() => setDeployDraft({})}
                  className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-300 hover:border-slate-500"
                >
                  清空
                </button>
                <button
                  id="submit-deploy-btn"
                  type="button"
                  onClick={() => submitCurrentDeployment()}
                  className="flex-1 rounded-lg bg-amber-500 py-2 text-xs font-bold text-slate-950 transition hover:bg-amber-400"
                >
                  確認 {sideLabel(deploymentSide)} 布陣
                </button>
              </div>
            </div>
          ) : battleState.phase === 'finished' && battleState.outcome ? (
            <div className="command-panel flex h-[380px] flex-col rounded-xl p-4">
              <div className="border-b border-slate-800 pb-2.5">
                <div className="text-xs font-semibold text-amber-300">終局戰報與戰役名冊結算</div>
                <h2 className="mt-1 text-base font-bold text-slate-100">
                  {battleState.outcome.summaryText}
                </h2>
                <p className="mt-0.5 text-xs text-slate-400">
                  歷時 {battleState.outcome.turnsElapsed} 回合 · 折損免費旗手：攻方{' '}
                  {battleState.outcome.fallenFreeFlags.attacker} / 守方{' '}
                  {battleState.outcome.fallenFreeFlags.defender}
                </p>
              </div>

              <div className="thin-scroll mt-3 flex-1 space-y-2.5 overflow-y-auto pr-1 text-xs">
                {(['attacker', 'defender'] as const).map((side) => (
                  <div
                    key={side}
                    className="rounded-lg border border-slate-800 bg-slate-950/60 p-2.5"
                  >
                    <div className="font-bold text-slate-200">{sideLabel(side)}</div>
                    <div className="mt-1 space-y-1 text-slate-300">
                      <div>
                        留守生還：
                        {battleState.outcome!.survivingRosterUnits[side].length
                          ? battleState.outcome!.survivingRosterUnits[side]
                              .map((u) => `${UNIT_DEFS[u.type].shortChar}(${u.hp}/${u.maxHp})`)
                              .join('、')
                          : '無'}
                      </div>
                      <div className="text-amber-200">
                        安全／自動撤離：
                        {battleState.outcome!.retreatedRosterUnits[side].length
                          ? battleState.outcome!.retreatedRosterUnits[side]
                              .map((u) => `${UNIT_DEFS[u.type].shortChar}(${u.hp}/${u.maxHp})`)
                              .join('、')
                          : '無'}
                      </div>
                      <div className="text-slate-400">
                        未上場待命：{battleState.outcome!.reserveRosterUnits[side].length} 支
                      </div>
                      <div className="text-rose-300">
                        永久陣亡：
                        {battleState.outcome!.fallenRosterUnitIds[side].length
                          ? battleState.outcome!.fallenRosterUnitIds[side].join('、')
                          : '0 陣亡'}
                      </div>
                    </div>
                  </div>
                ))}
              </div>

              <button
                type="button"
                onClick={() => startNewBattle({ ...config, seed: config.seed + 1 })}
                className="mt-3 w-full rounded-lg bg-amber-500 py-2 text-xs font-bold text-slate-950 hover:bg-amber-400"
              >
                開啟下一場測試戰局
              </button>
            </div>
          ) : (
            /* 戰鬥階段固定高度 380px 檢視／即時戰鬥預測同區切換卡（零版面抖動） */
            <div className="command-panel flex h-[380px] flex-col rounded-xl p-4">
              {combatPreview && hoveredUnit ? (
                <>
                  <div className="flex items-center justify-between border-b border-rose-500/30 pb-2">
                    <h2 className="text-sm font-bold text-rose-300">
                      即時戰鬥預測（距 {combatPreview.dist} 格）
                    </h2>
                    <span className="rounded bg-rose-500/20 px-2 py-0.5 text-xs font-bold text-rose-200">
                      預計 -{combatPreview.damage} HP
                    </span>
                  </div>
                  <div className="thin-scroll mt-2.5 flex-1 space-y-2.5 overflow-y-auto pr-1 text-xs">
                    <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-2.5">
                      <div className="flex justify-between font-semibold text-sky-300">
                        <span>攻方有效攻擊</span>
                        <span>{combatPreview.atkBreakdown.total}</span>
                      </div>
                      <ul className="mt-1 space-y-0.5 text-slate-300">
                        {combatPreview.atkBreakdown.items.map((it, idx) => (
                          <li key={idx} className="flex justify-between">
                            <span>{it.label}</span>
                            <span className="font-mono">
                              {it.value >= 0 ? `+${it.value}` : it.value}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>

                    <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-2.5">
                      <div className="flex justify-between font-semibold text-amber-300">
                        <span>守方有效防禦（{UNIT_DEFS[hoveredUnit.type].name}）</span>
                        <span>{combatPreview.defBreakdown.total}</span>
                      </div>
                      <ul className="mt-1 space-y-0.5 text-slate-300">
                        {combatPreview.defBreakdown.items.map((it, idx) => (
                          <li key={idx} className="flex justify-between">
                            <span>{it.label}</span>
                            <span className="font-mono">
                              {it.value >= 0 ? `+${it.value}` : it.value}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>

                    <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-2.5">
                      {combatPreview.canCounter ? (
                        <div className="flex justify-between font-semibold text-amber-200">
                          <span>敵方近戰反擊傷害</span>
                          <span>
                            -{combatPreview.counterDamage} HP
                            {combatPreview.attackerSurvives ? '' : '（我方陣亡！）'}
                          </span>
                        </div>
                      ) : (
                        <div className="text-emerald-300">
                          敵方無法反擊：{combatPreview.noCounterReason}
                        </div>
                      )}
                    </div>
                  </div>
                </>
              ) : (
                <>
                  <div className="flex items-center justify-between border-b border-slate-800 pb-2">
                    <h2 className="text-sm font-bold text-amber-300">單位與地形檢視</h2>
                    {inspectedCoord && (
                      <span className="font-mono text-xs text-slate-400">
                        ({inspectedCoord.x}, {inspectedCoord.y})
                      </span>
                    )}
                  </div>

                  <div className="thin-scroll mt-2.5 flex-1 space-y-3 overflow-y-auto pr-1 text-xs">
                    {inspectedTerrain ? (
                      <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3">
                        <div className="flex items-center justify-between">
                          <span className="font-bold text-slate-100">
                            {TERRAIN_DEFS[inspectedTerrain.terrain].name}
                          </span>
                          <span className="text-slate-400">
                            海拔 {inspectedTerrain.elev} · 入格{' '}
                            {TERRAIN_DEFS[inspectedTerrain.terrain].enterMpCost} MP
                          </span>
                        </div>
                        <p className="mt-1 leading-relaxed text-slate-400">
                          {TERRAIN_DEFS[inspectedTerrain.terrain].description}
                        </p>
                        {inspectedUnrevealedForest && (
                          <div className="mt-1.5 rounded bg-slate-800/80 px-2 py-1 text-[11px] text-amber-200">
                            林內未探明：須近距歐距 ≤ 2.05 且有射線方能偵察林內敵軍。
                          </div>
                        )}
                      </div>
                    ) : (
                      <p className="text-slate-400">將游標移至棋盤任一格檢視地形與兵種屬性。</p>
                    )}

                    {inspectedUnit && (
                      <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3">
                        <div className="flex items-center justify-between">
                          <span className="font-bold text-slate-100">
                            {sideLabel(inspectedUnit.side)} · {UNIT_DEFS[inspectedUnit.type].name}（
                            {inspectedUnit.id}）
                          </span>
                          <span className="font-mono font-bold text-emerald-300">
                            HP {inspectedUnit.hp}/{inspectedUnit.maxHp}
                          </span>
                        </div>
                        <div className="mt-2 flex flex-wrap gap-1.5 text-[11px] text-slate-300">
                          <span className="rounded bg-slate-800 px-1.5 py-0.5">
                            攻/防 {UNIT_DEFS[inspectedUnit.type].baseAtk}/
                            {UNIT_DEFS[inspectedUnit.type].baseDef}
                          </span>
                          <span className="rounded bg-slate-800 px-1.5 py-0.5">
                            MP {UNIT_DEFS[inspectedUnit.type].mp}
                          </span>
                          <span className="rounded bg-slate-800 px-1.5 py-0.5">
                            視野 {UNIT_DEFS[inspectedUnit.type].vision}
                          </span>
                          <span className="rounded bg-slate-800 px-1.5 py-0.5">
                            射程 {UNIT_DEFS[inspectedUnit.type].rangeDesc}
                          </span>
                          {inspectedUnit.isFreeFlag && (
                            <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-amber-200">
                              免費自帶旗手
                            </span>
                          )}
                        </div>
                        <p className="mt-2 leading-relaxed text-slate-400">
                          {UNIT_DEFS[inspectedUnit.type].traitDesc}
                        </p>
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>
          )}

          {/* 迷霧過濾戰報區 */}
          <div className="command-panel flex h-[270px] flex-col rounded-xl p-4">
            <div className="flex items-center justify-between border-b border-slate-800 pb-2">
              <h2 className="text-sm font-bold text-amber-300">
                戰報日誌（
                {effectivePerspective === 'omniscient'
                  ? '全圖視角'
                  : `${sideLabel(effectivePerspective)}迷霧視角`}
                ）
              </h2>
              <span className="font-mono text-[11px] text-slate-400">
                {displayedEvents.length} 筆
              </span>
            </div>
            <div className="thin-scroll mt-2 flex-1 space-y-1.5 overflow-y-auto pr-1 text-xs">
              {displayedEvents.length === 0 ? (
                <p className="text-slate-500">尚無可見戰報事件。</p>
              ) : (
                [...displayedEvents].reverse().map((ev, idx) => (
                  <div
                    key={`${displayedEvents.length - idx}_${ev.kind}`}
                    className={`rounded-md border px-2.5 py-1.5 leading-relaxed ${
                      ev.kind === 'flag_fallen'
                        ? 'border-amber-500/40 bg-amber-500/10 text-amber-200'
                        : ev.kind === 'combat'
                          ? 'border-rose-500/25 bg-rose-500/10 text-rose-100'
                          : ev.kind === 'ambushed_by_unit' || ev.kind === 'stopped_by_hidden_zoc'
                            ? 'border-amber-400/35 bg-amber-500/10 text-amber-100'
                            : 'border-slate-800 bg-slate-950/50 text-slate-300'
                    }`}
                  >
                    {formatEventLine(ev)}
                  </div>
                ))
              )}
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
