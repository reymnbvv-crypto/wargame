import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AiDifficulty,
  BattleSide,
  CombatPreview,
  DeploymentPlacement,
  FogObservation,
  FogSafeBattleEvent,
  FreeFlagPlacement,
  GridCoord,
  RecruitableUnitType,
  SideDeploymentPlan,
  TacticalAction,
  TacticalBattleOutcome,
  TacticalBattleSetup,
  TacticalBattleState,
  TacticalUnit,
  TalentProfile
} from '../contracts/index.ts';
import { TERRAIN_DEFS, UNIT_DEFS } from '../data/index.ts';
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
import {
  createFitCamera25D,
  panCamera25D,
  renderBoard25D,
  rotateCamera25D,
  screenToCell25D,
  zoomCamera25DAt,
  type Board25DCamera
} from '../render/board25d.ts';
import { hd25dAssets } from '../render/board25dAssets.ts';
import {
  AI_BUDGET_PRESET_LABELS,
  getTacticalTimeBudgetMs,
  type AiBudgetPreset
} from '../workers/aiProtocol.ts';
import { sharedAiClient, useThinkingSeconds } from '../workers/aiClient.ts';

export type PerspectiveMode = 'active' | 'attacker' | 'defender' | 'omniscient';
export type BoardViewMode = '25d' | '2d';

const BOARD_VIEW_STORAGE_KEY = 'fog_frontline_board_view_v2';

function loadPreferredBoardView(): BoardViewMode {
  try {
    const saved = window.localStorage.getItem(BOARD_VIEW_STORAGE_KEY);
    if (saved === '2d' || saved === '25d') return saved;
  } catch {
    // 忽略儲存受限環境
  }
  return '25d';
}

export interface TacticalSideDescriptor {
  readonly factionId: string;
  readonly name: string;
  readonly color: string;
  readonly isAi: boolean;
  /** 若為 AI 勢力，顯示於 HUD 的人才分佈（戰役實戰只顯示分佈，不洩漏本場實際抽中難度） */
  readonly talentProfile?: TalentProfile;
  /** 傳遞給 Worker 執行的實際 AI 難度 */
  readonly aiDifficulty?: AiDifficulty;
}

export interface RetreatDestinationOption {
  readonly id: string;
  readonly name: string;
  readonly hasMedical: boolean;
}

export interface TacticalBattleViewProps {
  /** 'campaign' 鎖定玩家嚴格迷霧視角並隱藏實戰 AI 難度徽章；'sandbox' 開放視角切換與顯示自選 AI 難度 */
  readonly mode: 'campaign' | 'sandbox';
  readonly title: string;
  readonly subtitle?: string;
  readonly setup: TacticalBattleSetup;
  readonly attacker: TacticalSideDescriptor;
  readonly defender: TacticalSideDescriptor;
  /** 戰役模式中若玩家為守方且戰敗，提供可選撤退據點清單 */
  readonly defenderRetreatOptions?: readonly RetreatDestinationOption[];
  /** 沙盒模式專屬：允許父層控制視角／換邊遮罩 */
  readonly perspectiveMode?: PerspectiveMode;
  readonly hotseatPrivacy?: boolean;
  /** 終局確認按鈕文字與回呼 */
  readonly completeButtonLabel?: string;
  readonly onComplete?: (outcome: TacticalBattleOutcome, defenderRetreatNodeId?: string) => void;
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

const DIFFICULTY_LABELS: Readonly<Record<AiDifficulty, string>> = Object.freeze({
  warrior: '戰士',
  general: '將軍',
  marshal: '元帥'
});

function formatTalentProfile(profile: TalentProfile): string {
  const total = profile.warrior + profile.general + profile.marshal;
  if (total <= 0) return '標準編制';
  const pct = (n: number) => `${Math.round((n / total) * 100)}%`;
  const parts: string[] = [];
  if (profile.warrior > 0) parts.push(`戰士 ${pct(profile.warrior)}`);
  if (profile.general > 0) parts.push(`將軍 ${pct(profile.general)}`);
  if (profile.marshal > 0) parts.push(`元帥 ${pct(profile.marshal)}`);
  return parts.join(' · ');
}

function buildAutoDeployment(
  state: TacticalBattleState,
  side: BattleSide
): SideDeploymentPlan {
  const { setup } = state;
  const pool = side === 'attacker' ? setup.attackerPool : setup.defenderPool;
  const count = Math.min(setup.combatWidth, pool.length);
  // 優先挑選血量較健康、高戰力兵種上場
  const selected = [...pool]
    .sort((a, b) => b.hp / b.maxHp - a.hp / a.maxHp)
    .slice(0, count);
  const zone = [...setup.deploymentZones[side]];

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

function deriveActionSeed(baseSeed: number, turn: number, stepCounter: number): number {
  return (
    (baseSeed ^ Math.imul(turn + 1, 0x9e3779b1) ^ Math.imul(stepCounter + 7, 0x85ebca6b)) >>> 0
  );
}

export function TacticalBattleView({
  mode,
  title,
  subtitle,
  setup,
  attacker,
  defender,
  defenderRetreatOptions = [],
  perspectiveMode = 'active',
  hotseatPrivacy = false,
  completeButtonLabel,
  onComplete
}: TacticalBattleViewProps) {
  const [battleState, setBattleState] = useState<TacticalBattleState>(() =>
    tacticalEngine.createBattleState(setup)
  );
  const [stepCounter, setStepCounter] = useState(0);
  const [budgetPreset, setBudgetPreset] = useState<AiBudgetPreset>('standard');
  const [aiThinking, setAiThinking] = useState(false);
  const [aiThinkingLabel, setAiThinkingLabel] = useState('AI 推演中');
  const [postBattleRevealAll, setPostBattleRevealAll] = useState(false);

  const thinkingSeconds = useThinkingSeconds(aiThinking, 3);

  // 切換至全新戰鬥 setup 時重置完整戰場狀態
  useEffect(() => {
    sharedAiClient.reset();
    setBattleState(tacticalEngine.createBattleState(setup));
    setStepCounter(0);
    setAiThinking(false);
    setPostBattleRevealAll(false);
    setSelectedUnitId(null);
    setStagedMove(null);
    setHoveredCell(null);
    setPrivacyGateSide(null);
    setDeployDraft({});
    setStatusNotice(
      `已展開 ${setup.dimensions.width}×${setup.dimensions.height} 戰場（寬度 ${setup.combatWidth} · 免費旗手 ${setup.freeFlagCount.attacker} 名 · 回合上限 ${setup.maxTurns}）`
    );
  }, [setup.battleId, setup]);

  const sideDesc = useCallback(
    (side: BattleSide): TacticalSideDescriptor => (side === 'attacker' ? attacker : defender),
    [attacker, defender]
  );

  const sideLabel = useCallback(
    (side: BattleSide): string => {
      const desc = sideDesc(side);
      const role = side === 'attacker' ? '攻方' : '守方';
      return `${desc.name}（${role}）`;
    },
    [sideDesc]
  );

  // 判斷哪一側由玩家操控（若為人機對戰，固定鎖定該側為玩家迷霧視角）
  const humanSide: BattleSide | null = useMemo(() => {
    if (!attacker.isAi && defender.isAi) return 'attacker';
    if (attacker.isAi && !defender.isAi) return 'defender';
    return null;
  }, [attacker.isAi, defender.isAi]);

  const aiSide: BattleSide | null = useMemo(() => {
    if (attacker.isAi && !defender.isAi) return 'attacker';
    if (!attacker.isAi && defender.isAi) return 'defender';
    return null;
  }, [attacker.isAi, defender.isAi]);

  // 目前等待「人類」布陣的側別（AI 側會在背景自動透過 Worker 提交布陣）
  const humanDeploymentSide: BattleSide | null = useMemo(() => {
    if (battleState.phase !== 'deployment') return null;
    if (!attacker.isAi && !battleState.deploymentSubmitted.attacker) return 'attacker';
    if (!defender.isAi && !battleState.deploymentSubmitted.defender) return 'defender';
    return null;
  }, [battleState.phase, battleState.deploymentSubmitted, attacker.isAi, defender.isAi]);

  // 戰敗守方退路選擇（預設優先醫療站）
  const [chosenRetreatId, setChosenRetreatId] = useState<string | undefined>(() => {
    return (
      defenderRetreatOptions.find((o) => o.hasMedical)?.id ?? defenderRetreatOptions[0]?.id
    );
  });

  useEffect(() => {
    setChosenRetreatId(
      defenderRetreatOptions.find((o) => o.hasMedical)?.id ?? defenderRetreatOptions[0]?.id
    );
  }, [setup.battleId, defenderRetreatOptions]);

  // 布陣草稿
  const [deployDraft, setDeployDraft] = useState<Record<string, GridCoord>>({});
  const [selectedDeployKey, setSelectedDeployKey] = useState<string | null>(null);

  // 戰場互動狀態
  const [privacyGateSide, setPrivacyGateSide] = useState<BattleSide | null>(null);
  const [selectedUnitId, setSelectedUnitId] = useState<string | null>(null);
  const [stagedMove, setStagedMove] = useState<StagedMoveOverlay | null>(null);
  const [hoveredCell, setHoveredCell] = useState<GridCoord | null>(null);
  const [showGridCoords, setShowGridCoords] = useState<boolean>(true);
  const [statusNotice, setStatusNotice] = useState<string>('');

  // 畫布與雙鏡頭狀態（2.5D 高清圖 ↔ 2D 戰術圖即時切換，保留戰局與互動狀態）
  const [boardViewMode, setBoardViewMode] = useState<BoardViewMode>(loadPreferredBoardView);
  const [assetTick, setAssetTick] = useState(0);
  const canvasWrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [viewport, setViewport] = useState<ViewportSize>({ width: 760, height: 560 });
  const [camera, setCamera] = useState<Board2DCamera>(() =>
    createFitCamera(setup.dimensions, { width: 760, height: 560 })
  );
  const cameraRef = useRef(camera);
  cameraRef.current = camera;

  const [camera25d, setCamera25d] = useState<Board25DCamera>(() => createFitCamera25D(0));
  const camera25dRef = useRef(camera25d);
  camera25dRef.current = camera25d;

  const handleSetBoardViewMode = useCallback((next: BoardViewMode) => {
    setBoardViewMode(next);
    try {
      window.localStorage.setItem(BOARD_VIEW_STORAGE_KEY, next);
    } catch {
      // 忽略受限儲存
    }
  }, []);

  useEffect(() => {
    hd25dAssets.preload();
    return hd25dAssets.subscribe(() => setAssetTick((t) => t + 1));
  }, []);

  const dragRef = useRef<{
    active: boolean;
    button: number;
    rotateMode: boolean;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    moved: boolean;
  }>({
    active: false,
    button: -1,
    rotateMode: false,
    startX: 0,
    startY: 0,
    lastX: 0,
    lastY: 0,
    moved: false
  });
  const pinchRef = useRef<{ dist: number; midX: number; midY: number } | null>(null);
  const [isPanning, setIsPanning] = useState(false);

  // AI 自動布陣（Worker 非同步執行；不影響人類玩家同時排兵布陣）
  useEffect(() => {
    if (battleState.phase !== 'deployment') return;
    const targetAiSide: BattleSide | null =
      attacker.isAi && !battleState.deploymentSubmitted.attacker
        ? 'attacker'
        : defender.isAi && !battleState.deploymentSubmitted.defender
          ? 'defender'
          : null;
    if (!targetAiSide) return;

    let cancelled = false;
    const desc = targetAiSide === 'attacker' ? attacker : defender;
    const difficulty: AiDifficulty = desc.aiDifficulty ?? 'general';
    setAiThinking(true);
    setAiThinkingLabel(`${desc.name}正在佈置陣形`);

    sharedAiClient
      .chooseDeployment({
        setup: battleState.setup,
        side: targetAiSide,
        difficulty,
        seed: deriveActionSeed(battleState.setup.seed, 0, targetAiSide === 'attacker' ? 1 : 2)
      })
      .then((plan) => {
        if (cancelled) return;
        setBattleState((prev) => {
          if (prev.phase !== 'deployment' || prev.deploymentSubmitted[targetAiSide]) return prev;
          const res = tacticalEngine.submitDeployment(prev, targetAiSide, plan);
          if (res.ok) return res.value;
          const fallback = tacticalEngine.submitDeployment(
            prev,
            targetAiSide,
            buildAutoDeployment(prev, targetAiSide)
          );
          return fallback.ok ? fallback.value : prev;
        });
      })
      .catch(() => {
        if (cancelled) return;
        setBattleState((prev) => {
          if (prev.phase !== 'deployment' || prev.deploymentSubmitted[targetAiSide]) return prev;
          const fallback = tacticalEngine.submitDeployment(
            prev,
            targetAiSide,
            buildAutoDeployment(prev, targetAiSide)
          );
          return fallback.ok ? fallback.value : prev;
        });
      })
      .finally(() => {
        if (!cancelled) setAiThinking(false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    battleState.phase,
    battleState.deploymentSubmitted.attacker,
    battleState.deploymentSubmitted.defender,
    battleState.setup,
    attacker,
    defender
  ]);

  // AI 戰鬥回合推演（嚴格只透過 createFogObservation 傳遞合法視野給 Worker）
  useEffect(() => {
    if (battleState.phase !== 'battle') return;
    const currentSide = battleState.activeSide;
    const desc = currentSide === 'attacker' ? attacker : defender;
    if (!desc.isAi) return;

    let cancelled = false;
    const difficulty: AiDifficulty = desc.aiDifficulty ?? 'general';
    const timeBudgetMs = getTacticalTimeBudgetMs(difficulty, budgetPreset);
    const observation = tacticalEngine.createFogObservation(battleState, currentSide);
    const startedAt = performance.now();

    setAiThinking(true);
    setAiThinkingLabel(`${desc.name}指揮推演中`);

    sharedAiClient
      .chooseAction({
        observation,
        difficulty,
        seed: deriveActionSeed(battleState.setup.seed, battleState.turn, stepCounter),
        timeBudgetMs
      })
      .then(async (decision) => {
        // 保留短暫視覺節奏，讓玩家看清楚敵軍步調
        const elapsed = performance.now() - startedAt;
        const minVisualDelay = budgetPreset === 'fast' ? 160 : 280;
        if (elapsed < minVisualDelay) {
          await new Promise((r) => window.setTimeout(r, minVisualDelay - elapsed));
        }
        if (cancelled) return;

        let res = tacticalEngine.applyAction(battleState, decision.action);
        if (!res.ok) {
          res = tacticalEngine.applyAction(battleState, { type: 'skip' });
        }
        if (res.ok) {
          const next = res.value.state;
          setBattleState(next);
          if (next.phase === 'finished' && next.outcome) {
            setStatusNotice(next.outcome.summaryText);
          } else if (next.activeSide !== currentSide) {
            setStatusNotice(`輪到 ${sideLabel(next.activeSide)} 行動（第 ${next.turn} 回合）`);
          }
        }
        setStepCounter((c) => c + 1);
        setStagedMove(null);
      })
      .catch(() => {
        if (cancelled) return;
        const res = tacticalEngine.applyAction(battleState, { type: 'skip' });
        if (res.ok) {
          const next = res.value.state;
          setBattleState(next);
          if (next.activeSide !== currentSide) {
            setStatusNotice(`輪到 ${sideLabel(next.activeSide)} 行動（第 ${next.turn} 回合）`);
          }
        }
        setStepCounter((c) => c + 1);
      })
      .finally(() => {
        if (!cancelled) setAiThinking(false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    battleState.phase,
    battleState.activeSide,
    battleState.turn,
    battleState.pendingPostMove,
    battleState.setup.battleId,
    stepCounter,
    attacker,
    defender,
    budgetPreset,
    sideLabel
  ]);

  // 當前觀測視角（戰役模式嚴格鎖定玩家迷霧視角，絕不洩露隱藏敵軍）
  const effectivePerspective: BattleSide | 'omniscient' = useMemo(() => {
    if (battleState.phase === 'deployment') return humanDeploymentSide ?? humanSide ?? 'attacker';
    if (battleState.phase === 'finished') {
      if (mode === 'campaign') {
        return postBattleRevealAll ? 'omniscient' : (humanSide ?? 'attacker');
      }
      return perspectiveMode === 'active' ? 'omniscient' : perspectiveMode;
    }
    if (mode === 'campaign' && humanSide) {
      return humanSide;
    }
    if (humanSide && perspectiveMode === 'active') {
      return humanSide;
    }
    if (perspectiveMode === 'active') return battleState.activeSide;
    return perspectiveMode;
  }, [
    battleState.phase,
    battleState.activeSide,
    humanDeploymentSide,
    humanSide,
    mode,
    perspectiveMode,
    postBattleRevealAll
  ]);

  const activeObservation: FogObservation | null = useMemo(() => {
    if (battleState.phase === 'deployment') return null;
    return tacticalEngine.createFogObservation(battleState, battleState.activeSide);
  }, [battleState]);

  const displayObservation: FogObservation | null = useMemo(() => {
    if (effectivePerspective === 'omniscient') return null;
    return tacticalEngine.createFogObservation(battleState, effectivePerspective);
  }, [battleState, effectivePerspective]);

  useEffect(() => {
    if (
      activeObservation?.pendingPostMove &&
      !sideDesc(battleState.activeSide).isAi
    ) {
      setSelectedUnitId(activeObservation.pendingPostMove.unitId);
      setStagedMove(null);
    }
  }, [activeObservation?.pendingPostMove, battleState.activeSide, sideDesc]);

  const resetCameraToFit = useCallback(
    (dims = battleState.setup.dimensions, vp = viewport) => {
      setCamera(createFitCamera(dims, vp));
      setCamera25d(createFitCamera25D(0));
    },
    [battleState.setup.dimensions, viewport]
  );

  useEffect(() => {
    const el = canvasWrapRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      const nextW = Math.max(300, Math.floor(rect.width));
      const nextH = Math.max(260, Math.floor(rect.height));
      setViewport((prev) =>
        prev.width === nextW && prev.height === nextH ? prev : { width: nextW, height: nextH }
      );
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    setCamera(createFitCamera(battleState.setup.dimensions, viewport));
    setCamera25d(createFitCamera25D(0));
  }, [battleState.setup.battleId, viewport.width, viewport.height]);

  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.target instanceof HTMLInputElement || ev.target instanceof HTMLSelectElement) return;
      if (ev.key === 'r' || ev.key === 'R') {
        resetCameraToFit();
      } else if (boardViewMode === '25d' && (ev.key === 'q' || ev.key === 'Q')) {
        setCamera25d((prev) => rotateCamera25D(prev, -Math.PI / 4, viewport));
      } else if (boardViewMode === '25d' && (ev.key === 'e' || ev.key === 'E')) {
        setCamera25d((prev) => rotateCamera25D(prev, Math.PI / 4, viewport));
      } else if (ev.key === 'Escape') {
        setStagedMove(null);
        if (!activeObservation?.pendingPostMove) setSelectedUnitId(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [resetCameraToFit, boardViewMode, viewport, activeObservation?.pendingPostMove]);

  const deployTokens: readonly DeployToken[] = useMemo(() => {
    if (!humanDeploymentSide) return [];
    const pool =
      humanDeploymentSide === 'attacker'
        ? battleState.setup.attackerPool
        : battleState.setup.defenderPool;
    const flags: DeployToken[] = Array.from(
      { length: battleState.setup.freeFlagCount[humanDeploymentSide] },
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
  }, [battleState.setup, humanDeploymentSide]);

  useEffect(() => {
    if (humanDeploymentSide) {
      setDeployDraft({});
      setSelectedDeployKey('flag:0');
    } else {
      setSelectedDeployKey(null);
    }
  }, [humanDeploymentSide, battleState.setup.battleId]);

  const placedRosterCount = useMemo(
    () => Object.keys(deployDraft).filter((k) => k.startsWith('roster:')).length,
    [deployDraft]
  );
  const placedFlagCount = useMemo(
    () => Object.keys(deployDraft).filter((k) => k.startsWith('flag:')).length,
    [deployDraft]
  );

  const isActiveSideHuman = !sideDesc(battleState.activeSide).isAi;
  const canControlActiveSide =
    battleState.phase === 'battle' &&
    isActiveSideHuman &&
    !aiThinking &&
    privacyGateSide === null &&
    (effectivePerspective === battleState.activeSide || effectivePerspective === 'omniscient');

  const reachableMap = useMemo(() => {
    if (!canControlActiveSide || !activeObservation || !selectedUnitId || stagedMove) {
      return new Map<
        string,
        ReturnType<typeof tacticalEngine.computeReachable> extends ReadonlyMap<string, infer V>
          ? V
          : never
      >();
    }
    return tacticalEngine.computeReachable(activeObservation, selectedUnitId);
  }, [canControlActiveSide, activeObservation, selectedUnitId, stagedMove]);

  const validAttackTargetIds = useMemo(() => {
    if (!canControlActiveSide || !activeObservation || !selectedUnitId) return new Set<string>();
    if (stagedMove) return new Set(stagedMove.validTargetIds);
    return new Set(tacticalEngine.getValidAttackTargets(activeObservation, selectedUnitId));
  }, [canControlActiveSide, activeObservation, selectedUnitId, stagedMove]);

  // 嚴格迷霧零洩密：布陣時僅顯示己方草稿；戰鬥時非 omniscient 只取 displayObservation.visibleUnits
  const visibleUnitsForCanvas: readonly TacticalUnit[] = useMemo(() => {
    if (battleState.phase === 'deployment' && humanDeploymentSide) {
      const draftUnits: TacticalUnit[] = [];
      for (const token of deployTokens) {
        const coord = deployDraft[token.key];
        if (!coord) continue;
        draftUnits.push({
          id: token.kind === 'flag' ? `DRAFT_F${(token.slotIndex ?? 0) + 1}` : token.rosterUnitId!,
          rosterUnitId: token.kind === 'flag' ? null : token.rosterUnitId!,
          side: humanDeploymentSide,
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
    humanDeploymentSide,
    deployTokens,
    deployDraft,
    effectivePerspective,
    displayObservation
  ]);

  const canRetreatUnitIds = useMemo(() => {
    const set = new Set<string>();
    if (!canControlActiveSide || !activeObservation || battleState.phase !== 'battle') return set;
    for (const u of activeObservation.visibleUnits) {
      if (tacticalEngine.canUnitRetreat(activeObservation, u.id)) {
        set.add(u.id);
      }
    }
    return set;
  }, [canControlActiveSide, activeObservation, battleState.phase]);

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
      const movedObs = createMovedObservation(
        activeObservation,
        stagedMove.unitId,
        stagedMove.dest
      );
      return tacticalEngine.previewCombat(movedObs, stagedMove.unitId, hoveredUnit.id, disp);
    }
    return tacticalEngine.previewCombat(activeObservation, selectedUnitId, hoveredUnit.id);
  }, [
    canControlActiveSide,
    activeObservation,
    selectedUnitId,
    hoveredUnit,
    validAttackTargetIds,
    stagedMove
  ]);

  const combatTooltip: HoverCombatTooltip | null = useMemo(() => {
    if (!combatPreview || !hoveredUnit) return null;
    return { targetCoord: { x: hoveredUnit.x, y: hoveredUnit.y }, preview: combatPreview };
  }, [combatPreview, hoveredUnit]);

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
      setStepCounter((c) => c + 1);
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
          if (
            mode === 'sandbox' &&
            !attacker.isAi &&
            !defender.isAi &&
            hotseatPrivacy &&
            perspectiveMode === 'active'
          ) {
            setPrivacyGateSide(nextState.activeSide);
          }
        }
      }
    },
    [battleState, sideLabel, mode, attacker.isAi, defender.isAi, hotseatPrivacy, perspectiveMode]
  );

  const submitCurrentDeployment = useCallback(
    (overridePlan?: SideDeploymentPlan) => {
      if (!humanDeploymentSide) return;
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
            flagPlacements.push({
              slotIndex: Number(k.slice('flag:'.length)),
              x: coord.x,
              y: coord.y
            });
          }
        }
        plan = {
          selectedUnitIds: placements.map((p) => p.rosterUnitId),
          placements,
          flagPlacements
        };
      }

      const res = tacticalEngine.submitDeployment(battleState, humanDeploymentSide, plan);
      if (!res.ok) {
        setStatusNotice(`布陣未通過：${res.error}`);
        return;
      }
      setBattleState(res.value);
      setDeployDraft({});
      if (res.value.phase === 'battle') {
        setStatusNotice(`雙方布陣完成，戰局正式開始！輪到 ${sideLabel(res.value.activeSide)} 先手行動。`);
        if (
          mode === 'sandbox' &&
          !attacker.isAi &&
          !defender.isAi &&
          hotseatPrivacy &&
          perspectiveMode === 'active'
        ) {
          setPrivacyGateSide('attacker');
        }
      } else {
        setStatusNotice(`${sideLabel(humanDeploymentSide)}布陣完成！等待另一方完成部署。`);
      }
    },
    [
      battleState,
      humanDeploymentSide,
      deployDraft,
      sideLabel,
      mode,
      attacker.isAi,
      defender.isAi,
      hotseatPrivacy,
      perspectiveMode
    ]
  );

  const handleAutoDeployFill = useCallback(() => {
    if (!humanDeploymentSide) return;
    const plan = buildAutoDeployment(battleState, humanDeploymentSide);
    const nextDraft: Record<string, GridCoord> = {};
    for (const f of plan.flagPlacements) nextDraft[`flag:${f.slotIndex}`] = { x: f.x, y: f.y };
    for (const u of plan.placements) nextDraft[`roster:${u.rosterUnitId}`] = { x: u.x, y: u.y };
    setDeployDraft(nextDraft);
    setSelectedDeployKey(null);
    setStatusNotice(`已自動填入${sideLabel(humanDeploymentSide)}建議陣形（可點擊棋盤微調或直接確認布陣）`);
  }, [battleState, humanDeploymentSide, sideLabel]);

  const handleCellClick = useCallback(
    (cell: GridCoord) => {
      if (battleState.phase === 'deployment' && humanDeploymentSide) {
        const zone = battleState.setup.deploymentZones[humanDeploymentSide];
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
          setStatusNotice(
            `已達本場戰場寬度上限（${battleState.setup.combatWidth} 支），請先移除其他單位。`
          );
          return;
        }
        const nextDraft = { ...deployDraft, [selectedDeployKey]: cell };
        setDeployDraft(nextDraft);
        const nextUnplaced = deployTokens.find((t) => {
          if (t.key in nextDraft) return false;
          if (t.kind === 'flag') return true;
          const nextRosterCount = Object.keys(nextDraft).filter((k) =>
            k.startsWith('roster:')
          ).length;
          return nextRosterCount < battleState.setup.combatWidth;
        });
        setSelectedDeployKey(nextUnplaced?.key ?? null);
        return;
      }

      if (!canControlActiveSide || !activeObservation) return;

      const clickedUnit = activeObservation.visibleUnits.find(
        (u) => u.alive && !u.retreated && u.x === cell.x && u.y === cell.y
      );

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

      if (selectedUnitId && clickedUnit && validAttackTargetIds.has(clickedUnit.id)) {
        commitAction({
          type: 'stand_attack',
          unitId: selectedUnitId,
          targetId: clickedUnit.id
        });
        return;
      }

      if (clickedUnit && clickedUnit.side === battleState.activeSide) {
        setSelectedUnitId((prev) => (prev === clickedUnit.id ? null : clickedUnit.id));
        return;
      }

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
      humanDeploymentSide,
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

  // Canvas 繪製循環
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
    deploymentActiveSide: humanDeploymentSide,
    showGridCoords,
    animationTimeMs: 0
  };

  const pickCellAt = useCallback(
    (localX: number, localY: number): GridCoord | null => {
      if (boardViewMode === '25d') {
        return screenToCell25D(
          localX,
          localY,
          battleState.setup.map,
          battleState.setup.dimensions,
          viewport,
          camera25dRef.current
        );
      }
      return screenToCell(localX, localY, cameraRef.current, battleState.setup.dimensions);
    },
    [boardViewMode, battleState.setup.map, battleState.setup.dimensions, viewport]
  );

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
          const timedScene = {
            ...scene,
            animationTimeMs: reducedMotion ? 0 : now
          };
          if (boardViewMode === '25d') {
            renderBoard25D(ctx, camera25dRef.current, viewport, timedScene);
          } else {
            renderBoard2D(ctx, cameraRef.current, viewport, timedScene);
          }
        }
      }
      if (!reducedMotion) {
        rafId = window.requestAnimationFrame(drawFrame);
      }
    };
    rafId = window.requestAnimationFrame(drawFrame);
    return () => window.cancelAnimationFrame(rafId);
  }, [
    boardViewMode,
    assetTick,
    viewport,
    camera,
    camera25d,
    battleState,
    effectivePerspective,
    selectedUnitId,
    hoveredCell,
    stagedMove,
    deployDraft,
    showGridCoords
  ]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (ev: WheelEvent) => {
      ev.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const factor = Math.exp(-ev.deltaY * 0.0014);
      const ax = ev.clientX - rect.left;
      const ay = ev.clientY - rect.top;
      if (boardViewMode === '25d') {
        setCamera25d((prev) => zoomCamera25DAt(prev, prev.zoom * factor, ax, ay, viewport));
      } else {
        setCamera((prev) =>
          zoomCameraAt(prev, prev.zoom * factor, ax, ay, battleState.setup.dimensions, viewport)
        );
      }
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }, [boardViewMode, battleState.setup.dimensions, viewport]);

  const handleMouseDown = (ev: React.MouseEvent<HTMLCanvasElement>) => {
    if (ev.button === 2 || ev.button === 1) {
      ev.preventDefault();
      dragRef.current = {
        active: true,
        button: ev.button,
        rotateMode: boardViewMode === '25d' && ev.shiftKey,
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
      if (boardViewMode === '25d') {
        if (dragRef.current.rotateMode) {
          setCamera25d((prev) => rotateCamera25D(prev, dx * 0.0085, viewport));
        } else {
          setCamera25d((prev) => panCamera25D(prev, dx, dy, viewport));
        }
      } else {
        setCamera((prev) => panCamera(prev, dx, dy, battleState.setup.dimensions, viewport));
      }
      return;
    }
    const cell = pickCellAt(ev.clientX - rect.left, ev.clientY - rect.top);
    setHoveredCell((prev) => (prev?.x === cell?.x && prev?.y === cell?.y ? prev : cell));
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
      const cell = pickCellAt(ev.clientX - rect.left, ev.clientY - rect.top);
      if (cell) handleCellClick(cell);
    }
  };

  const handleTouchStart = (ev: React.TouchEvent<HTMLCanvasElement>) => {
    if (ev.touches.length === 1) {
      const t = ev.touches[0]!;
      dragRef.current = {
        active: true,
        button: 0,
        rotateMode: false,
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
      if (boardViewMode === '25d') {
        setCamera25d((prev) =>
          zoomCamera25DAt(prev, prev.zoom * ratio, midX - rect.left, midY - rect.top, viewport)
        );
      } else {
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
      }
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
        if (boardViewMode === '25d') {
          setCamera25d((prev) => panCamera25D(prev, dx, dy, viewport));
        } else {
          setCamera((prev) => panCamera(prev, dx, dy, battleState.setup.dimensions, viewport));
        }
      }
    }
  };

  const handleTouchEnd = (ev: React.TouchEvent<HTMLCanvasElement>) => {
    if (ev.touches.length === 0 && dragRef.current.active && !dragRef.current.moved) {
      const canvas = canvasRef.current;
      if (canvas) {
        const rect = canvas.getBoundingClientRect();
        const cell = pickCellAt(
          dragRef.current.lastX - rect.left,
          dragRef.current.lastY - rect.top
        );
        if (cell) handleCellClick(cell);
      }
    }
    dragRef.current.active = false;
    pinchRef.current = null;
  };

  const formatEventLine = useCallback(
    (ev: FogSafeBattleEvent): string => {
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
          return `軍旗折損！${sideLabel(ev.side)} 免費旗手 ${ev.unitId} 於 (${ev.at.x},${ev.at.y}) 陣亡（聲望／金援扣分）`;
        case 'skipped':
          return `${sideLabel(ev.side)} 跳過回合`;
      }
    },
    [sideLabel]
  );

  const selectedUnit = useMemo(
    () => visibleUnitsForCanvas.find((u) => u.id === selectedUnitId) ?? null,
    [visibleUnitsForCanvas, selectedUnitId]
  );
  const selectedCanRetreat = Boolean(
    canControlActiveSide &&
      activeObservation &&
      selectedUnitId &&
      tacticalEngine.canUnitRetreat(activeObservation, selectedUnitId)
  );

  const inspectedCoord =
    hoveredCell ?? (selectedUnit ? { x: selectedUnit.x, y: selectedUnit.y } : null);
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

  const ownSideForHud: BattleSide = humanSide ?? battleState.activeSide;
  const ownObservationForHud: FogObservation | null = useMemo(() => {
    if (battleState.phase === 'deployment') return null;
    return tacticalEngine.createFogObservation(battleState, ownSideForHud);
  }, [battleState, ownSideForHud]);

  const ownFlagCount = battleState.units.filter(
    (u) => u.side === ownSideForHud && u.isFreeFlag && u.alive
  ).length;

  const enemyAiDesc = aiSide ? sideDesc(aiSide) : null;
  const needsDefenderRetreatPick =
    mode === 'campaign' &&
    battleState.phase === 'finished' &&
    battleState.outcome?.winner === 'attacker' &&
    humanSide === 'defender' &&
    defenderRetreatOptions.length > 1;

  return (
    <div className="space-y-2.5">
      {/* 戰場資訊與思考預算抬頭列 */}
      <section className="command-panel rounded-xl px-4 py-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-bold text-slate-100 sm:text-base">{title}</h2>
              {subtitle && (
                <span className="rounded bg-slate-800/90 px-2 py-0.5 text-[11px] text-slate-300">
                  {subtitle}
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2.5 text-xs text-slate-400">
              <span className="flex items-center gap-1.5">
                <span
                  className="inline-block h-2.5 w-2.5 rounded-full"
                  style={{ backgroundColor: attacker.color }}
                />
                <span className="text-slate-200">{attacker.name}（攻）</span>
              </span>
              <span>vs</span>
              <span className="flex items-center gap-1.5">
                <span
                  className="inline-block h-2.5 w-2.5 rounded-full"
                  style={{ backgroundColor: defender.color }}
                />
                <span className="text-slate-200">{defender.name}（守）</span>
              </span>
              {enemyAiDesc && (
                <span className="rounded border border-slate-700/80 bg-slate-900/70 px-2 py-0.5 text-[11px] text-slate-300">
                  {mode === 'campaign'
                    ? `敵方人才分佈：${
                        enemyAiDesc.talentProfile
                          ? formatTalentProfile(enemyAiDesc.talentProfile)
                          : '未知編制'
                      }`
                    : `AI 難度：${DIFFICULTY_LABELS[enemyAiDesc.aiDifficulty ?? 'general']}`}
                </span>
              )}
            </div>
          </div>

          {enemyAiDesc && (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="text-slate-400">AI 思考預算</span>
              <div
                className="inline-flex rounded-lg border border-slate-700/80 bg-slate-950/70 p-0.5"
                role="group"
                aria-label="AI 思考預算切換"
              >
                {(['fast', 'standard', 'deep'] as const).map((preset) => (
                  <button
                    key={preset}
                    id={`ai-budget-${preset}`}
                    type="button"
                    onClick={() => setBudgetPreset(preset)}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium transition ${
                      budgetPreset === preset
                        ? 'bg-amber-500/20 text-amber-200'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {AI_BUDGET_PRESET_LABELS[preset]}
                  </button>
                ))}
              </div>
              {aiThinking && (
                <span
                  id="tactical-ai-thinking-indicator"
                  className="rounded-md border border-amber-400/40 bg-amber-500/15 px-2.5 py-1 text-xs font-semibold text-amber-200"
                >
                  {aiThinkingLabel}
                  {thinkingSeconds !== null ? `（${thinkingSeconds}s）` : '…'}
                </span>
              )}
            </div>
          )}
        </div>
      </section>

      {/* 主戰場區 */}
      <div className="grid gap-4 lg:grid-cols-12">
        <section className="command-panel flex flex-col rounded-xl p-3 lg:col-span-8">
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
                  ? humanDeploymentSide
                    ? `布陣階段：${sideLabel(humanDeploymentSide)}`
                    : '等待敵軍完成布陣…'
                  : battleState.phase === 'finished'
                    ? '戰局已結算'
                    : `第 ${battleState.turn} / ${battleState.setup.maxTurns} 回合 · ${sideLabel(battleState.activeSide)}`}
              </span>
              <span className="text-slate-400">
                {battleState.setup.dimensions.width}×{battleState.setup.dimensions.height} · 寬度{' '}
                {battleState.setup.combatWidth}
              </span>
              {battleState.phase === 'battle' && ownObservationForHud && (
                <span
                  className={`rounded-md border px-2 py-0.5 ${
                    ownObservationForHud.canRetreatNow
                      ? 'border-amber-400/50 bg-amber-500/10 text-amber-200'
                      : 'border-slate-700 bg-slate-900/70 text-slate-400'
                  }`}
                >
                  撤退通道：{ownObservationForHud.canRetreatNow ? '開啟（旗手駐守部署區）' : '關閉'}
                  {` · 存活旗手 ${ownFlagCount}`}
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              {/* 2.5D 高清圖 ↔ 2D 戰術圖即時切換 */}
              <div
                className="inline-flex rounded-md border border-slate-700/90 bg-slate-950/80 p-0.5"
                role="group"
                aria-label="戰場渲染模式切換"
              >
                <button
                  id="view-mode-25d"
                  type="button"
                  onClick={() => handleSetBoardViewMode('25d')}
                  className={`rounded px-2 py-0.5 text-[11px] font-semibold transition ${
                    boardViewMode === '25d'
                      ? 'bg-amber-500/25 text-amber-200'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  2.5D 高清
                </button>
                <button
                  id="view-mode-2d"
                  type="button"
                  onClick={() => handleSetBoardViewMode('2d')}
                  className={`rounded px-2 py-0.5 text-[11px] font-semibold transition ${
                    boardViewMode === '2d'
                      ? 'bg-sky-500/25 text-sky-200'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  2D 戰術
                </button>
              </div>

              {boardViewMode === '25d' && (
                <>
                  <button
                    id="rotate-left-btn"
                    type="button"
                    onClick={() =>
                      setCamera25d((prev) => rotateCamera25D(prev, -Math.PI / 4, viewport))
                    }
                    className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-slate-200 hover:border-amber-400/60"
                    title="向左旋轉 45°（快捷鍵 Q）"
                  >
                    ↺
                  </button>
                  <button
                    id="rotate-right-btn"
                    type="button"
                    onClick={() =>
                      setCamera25d((prev) => rotateCamera25D(prev, Math.PI / 4, viewport))
                    }
                    className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-slate-200 hover:border-amber-400/60"
                    title="向右旋轉 45°（快捷鍵 E）"
                  >
                    ↻
                  </button>
                </>
              )}

              <button
                id="zoom-out-btn"
                type="button"
                onClick={() => {
                  if (boardViewMode === '25d') {
                    setCamera25d((prev) =>
                      zoomCamera25DAt(
                        prev,
                        prev.zoom / 1.18,
                        viewport.width / 2,
                        viewport.height / 2,
                        viewport
                      )
                    );
                  } else {
                    setCamera((prev) =>
                      zoomCameraAt(
                        prev,
                        prev.zoom / 1.18,
                        viewport.width / 2,
                        viewport.height / 2,
                        battleState.setup.dimensions,
                        viewport
                      )
                    );
                  }
                }}
                className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-slate-200 hover:border-slate-500"
                title="縮小"
              >
                −
              </button>
              <span className="w-11 text-center font-mono text-slate-300">
                {Math.round((boardViewMode === '25d' ? camera25d.zoom : camera.zoom) * 100)}%
              </span>
              <button
                id="zoom-in-btn"
                type="button"
                onClick={() => {
                  if (boardViewMode === '25d') {
                    setCamera25d((prev) =>
                      zoomCamera25DAt(
                        prev,
                        prev.zoom * 1.18,
                        viewport.width / 2,
                        viewport.height / 2,
                        viewport
                      )
                    );
                  } else {
                    setCamera((prev) =>
                      zoomCameraAt(
                        prev,
                        prev.zoom * 1.18,
                        viewport.width / 2,
                        viewport.height / 2,
                        battleState.setup.dimensions,
                        viewport
                      )
                    );
                  }
                }}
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

          <div
            ref={canvasWrapRef}
            className={`relative w-full overflow-hidden rounded-lg border border-slate-800 bg-[#090e15] ${
              mode === 'sandbox'
                ? 'h-[350px] lg:h-[calc(100vh-385px)] lg:min-h-[280px] lg:max-h-[500px]'
                : 'h-[440px] lg:h-[calc(100vh-205px)] lg:min-h-[380px] lg:max-h-[590px]'
            }`}
          >
            <canvas
              id="tactical-board-2d"
              data-view-mode={boardViewMode}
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

            <div className="pointer-events-none absolute right-2.5 bottom-2.5 hidden rounded-md border border-slate-700/70 bg-slate-950/85 px-2.5 py-1 text-[11px] text-slate-300 sm:block">
              {boardViewMode === '25d'
                ? '右鍵拖曳平移 · Shift+右鍵或 Q/E 旋轉 · 滾輪縮放 · R 重置'
                : '右鍵拖曳移動棋盤 · 滾輪縮放 · R 重置'}
            </div>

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

          <div className="mt-2.5 flex min-h-[46px] flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800/80 bg-slate-950/60 px-3 py-2 text-xs">
            <div className="text-slate-300">
              {aiThinking
                ? `${aiThinkingLabel}${thinkingSeconds !== null ? `（已思考 ${thinkingSeconds} 秒）` : '…'}`
                : statusNotice ||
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

        {/* 右側固定高度互動欄 */}
        <aside className="flex flex-col gap-4 lg:col-span-4">
          {battleState.phase === 'deployment' && humanDeploymentSide ? (
            <div className="command-panel flex h-[320px] flex-col rounded-xl p-4">
              <div className="flex items-center justify-between border-b border-slate-800 pb-2.5">
                <div>
                  <h3 className="text-sm font-bold text-amber-300">
                    {sideLabel(humanDeploymentSide)} 挑兵布陣
                  </h3>
                  <p className="text-[11px] text-slate-400">
                    免費旗手 {placedFlagCount}/{battleState.setup.freeFlagCount[humanDeploymentSide]}{' '}
                    · 上場兵力 {placedRosterCount}/{battleState.setup.combatWidth}（名冊共{' '}
                    {(humanDeploymentSide === 'attacker'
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
                  一鍵建議陣形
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
                              : humanDeploymentSide === 'attacker'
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
                  確認布陣並開戰
                </button>
              </div>
            </div>
          ) : battleState.phase === 'finished' && battleState.outcome ? (
            <div className="command-panel flex h-[320px] flex-col rounded-xl p-4">
              <div className="flex items-start justify-between gap-2 border-b border-slate-800 pb-2.5">
                <div>
                  <div className="text-xs font-semibold text-amber-300">終局戰報與名冊結算</div>
                  <h3 className="mt-0.5 text-base font-bold text-slate-100">
                    {battleState.outcome.summaryText}
                  </h3>
                  <p className="mt-0.5 text-xs text-slate-400">
                    歷時 {battleState.outcome.turnsElapsed} 回合 · 折損免費旗手：攻{' '}
                    {battleState.outcome.fallenFreeFlags.attacker} / 守{' '}
                    {battleState.outcome.fallenFreeFlags.defender}
                  </p>
                </div>
                {mode === 'campaign' && (
                  <button
                    type="button"
                    onClick={() => setPostBattleRevealAll((v) => !v)}
                    className="shrink-0 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-300 hover:border-amber-400/60"
                  >
                    {postBattleRevealAll ? '我方視野' : '全圖覆盤'}
                  </button>
                )}
              </div>

              <div className="thin-scroll mt-2.5 flex-1 space-y-2 overflow-y-auto pr-1 text-xs">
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
                        撤離退保：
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
                          ? `${battleState.outcome!.fallenRosterUnitIds[side].length} 支`
                          : '0 陣亡'}
                      </div>
                    </div>
                  </div>
                ))}

                {needsDefenderRetreatPick && (
                  <div className="rounded-lg border border-amber-400/40 bg-amber-500/10 p-2.5">
                    <div className="font-semibold text-amber-200">選擇殘軍撤退目標據點</div>
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      {defenderRetreatOptions.map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setChosenRetreatId(opt.id)}
                          className={`rounded border px-2 py-1 text-[11px] font-medium ${
                            chosenRetreatId === opt.id
                              ? 'border-amber-300 bg-amber-400/25 text-amber-100'
                              : 'border-slate-700 bg-slate-900 text-slate-300 hover:border-slate-500'
                          }`}
                        >
                          {opt.name}
                          {opt.hasMedical ? '（醫療站）' : ''}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {onComplete && (
                <button
                  id="complete-battle-btn"
                  type="button"
                  onClick={() => onComplete(battleState.outcome!, chosenRetreatId)}
                  className="mt-3 w-full rounded-lg bg-amber-500 py-2 text-xs font-bold text-slate-950 transition hover:bg-amber-400"
                >
                  {completeButtonLabel ?? '確認戰果並返回大地圖'}
                </button>
              )}
            </div>
          ) : (
            <div className="command-panel flex h-[320px] flex-col rounded-xl p-4">
              {combatPreview && hoveredUnit ? (
                <>
                  <div className="flex items-center justify-between border-b border-rose-500/30 pb-2">
                    <h3 className="text-sm font-bold text-rose-300">
                      即時戰鬥預測（距 {combatPreview.dist} 格）
                    </h3>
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
                    <h3 className="text-sm font-bold text-amber-300">單位與地形檢視</h3>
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
                            {sideLabel(inspectedUnit.side)} · {UNIT_DEFS[inspectedUnit.type].name}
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
          <div className="command-panel flex h-[200px] flex-col rounded-xl p-4">
            <div className="flex items-center justify-between border-b border-slate-800 pb-2">
              <h3 className="text-sm font-bold text-amber-300">
                戰報日誌（
                {effectivePerspective === 'omniscient'
                  ? '全圖視角'
                  : `${sideLabel(effectivePerspective)}視野`}
                ）
              </h3>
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
