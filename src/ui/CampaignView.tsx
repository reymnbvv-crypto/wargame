import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  BattleSide,
  CampaignAction,
  CampaignState,
  DiplomacyStatus,
  FacilityType,
  FactionId,
  FactionState,
  MarchOrder,
  PendingBattle,
  RecruitableUnitType,
  StrongholdNode,
  TacticalBattleOutcome,
  TalentProfile
} from '../contracts/index.ts';
import {
  FACILITY_DEFS,
  RECRUITABLE_UNIT_TYPES,
  STRONGHOLD_DEFS,
  UNIT_DEFS,
  getStrongholdDailyIncome,
  getUpgradeEconomyCost
} from '../data/index.ts';
import { campaignEngine } from '../core/campaign/index.ts';
import { sharedAiClient, useThinkingSeconds } from '../workers/aiClient.ts';
import {
  exportCampaignJsonFile,
  parseImportedCampaignJson,
  saveCampaignToStorage
} from './campaignStorage.ts';
import { OverworldMap } from './OverworldMap.tsx';
import {
  TacticalBattleView,
  type RetreatDestinationOption,
  type TacticalSideDescriptor
} from './TacticalBattleView.tsx';

export interface CampaignViewProps {
  readonly initialState: CampaignState;
  readonly onReturnToTitle: () => void;
  readonly onStartNewCampaign: () => void;
}

type SidePanelTab = 'stronghold' | 'marches' | 'economy' | 'diplomacy';

interface RouteDraft {
  readonly mode: 'dispatch' | 'reroute';
  readonly fromNodeId: string;
  readonly orderId?: string;
  readonly unitIds: readonly string[];
  readonly routeNodeIds: readonly string[];
}

const FACILITY_ORDER: readonly FacilityType[] = ['medical', 'barracks', 'watchtower'];

function deriveSeed(base: number, day: number, salt: number): number {
  return (
    (base ^ Math.imul(day + 3, 0x9e3779b1) ^ Math.imul(salt + 17, 0x85ebca6b)) >>> 0
  );
}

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

function diplomacyBadge(status: DiplomacyStatus): { label: string; className: string } {
  switch (status) {
    case 'at_war':
      return {
        label: '全面交戰',
        className: 'border-rose-500/50 bg-rose-500/15 text-rose-200'
      };
    case 'war_declared':
      return {
        label: '宣戰預告（明日開攻）',
        className: 'border-amber-400/50 bg-amber-500/15 text-amber-200'
      };
    case 'peace':
      return {
        label: '和平狀態',
        className: 'border-slate-700 bg-slate-800/80 text-slate-300'
      };
  }
}

function getAdjacentNodeIds(state: CampaignState, nodeId: string): string[] {
  const out: string[] = [];
  for (const road of Object.values(state.roads)) {
    if (road.fromNodeId === nodeId) out.push(road.toNodeId);
    else if (road.toNodeId === nodeId) out.push(road.fromNodeId);
  }
  return out;
}

/** 計算由首都經己方領地保持補給連線之據點集合 */
function computeSuppliedNodes(state: CampaignState, factionId: FactionId): Set<string> {
  const capitalId = state.factions[factionId]?.capitalNodeId;
  const supplied = new Set<string>();
  if (!capitalId || state.strongholds[capitalId]?.ownerFactionId !== factionId) return supplied;
  const queue = [capitalId];
  supplied.add(capitalId);
  while (queue.length > 0) {
    const curr = queue.shift()!;
    for (const next of getAdjacentNodeIds(state, curr)) {
      if (!supplied.has(next) && state.strongholds[next]?.ownerFactionId === factionId) {
        supplied.add(next);
        queue.push(next);
      }
    }
  }
  return supplied;
}

/** 透過己方中繼據點尋找從 fromNodeId 到 targetNodeId 的最短合法路徑（不含起點） */
function findShortestValidRoute(
  state: CampaignState,
  factionId: FactionId,
  fromNodeId: string,
  targetNodeId: string
): string[] | null {
  if (fromNodeId === targetNodeId) return null;
  const target = state.strongholds[targetNodeId];
  if (!target) return null;

  const queue: { id: string; path: string[] }[] = [{ id: fromNodeId, path: [] }];
  const visited = new Set<string>([fromNodeId]);

  while (queue.length > 0) {
    const curr = queue.shift()!;
    for (const nextId of getAdjacentNodeIds(state, curr.id)) {
      if (visited.has(nextId)) continue;
      const nextNode = state.strongholds[nextId];
      if (!nextNode) continue;
      const nextPath = [...curr.path, nextId];

      if (nextId === targetNodeId) {
        // 若第一步即為非己方據點，須當日已開戰
        if (
          nextPath.length === 1 &&
          nextNode.ownerFactionId !== factionId &&
          !campaignEngine.canAttackFactionToday(state, factionId, nextNode.ownerFactionId)
        ) {
          continue;
        }
        return nextPath;
      }

      // 中繼節點必須為己方據點
      if (nextNode.ownerFactionId === factionId) {
        visited.add(nextId);
        queue.push({ id: nextId, path: nextPath });
      }
    }
  }
  return null;
}

export function CampaignView({
  initialState,
  onReturnToTitle,
  onStartNewCampaign
}: CampaignViewProps) {
  const [campaign, setCampaign] = useState<CampaignState>(initialState);
  const playerFaction = useMemo(
    () => Object.values(campaign.factions).find((f) => f.isPlayer) ?? Object.values(campaign.factions)[0]!,
    [campaign.factions]
  );
  const playerFactionId = playerFaction.id;

  const [selectedNodeId, setSelectedNodeId] = useState<string>(playerFaction.capitalNodeId);
  const [sideTab, setSideTab] = useState<SidePanelTab>('stronghold');
  const [selectedUnitIds, setSelectedUnitIds] = useState<readonly string[]>([]);
  const [routeDraft, setRouteDraft] = useState<RouteDraft | null>(null);
  const [highlightedOrderId, setHighlightedOrderId] = useState<string | null>(null);
  const [confirmWarTargetId, setConfirmWarTargetId] = useState<FactionId | null>(null);

  // 過日與背景 AI 推演狀態
  const [isProcessingDay, setIsProcessingDay] = useState(false);
  const [processingLabel, setProcessingLabel] = useState('');
  const processingSeconds = useThinkingSeconds(isProcessingDay, 3);

  // 戰術實戰切換狀態（當玩家點選「進入戰術戰場」時啟動全畫面 2D 戰場）
  const [activeTacticalBattleId, setActiveTacticalBattleId] = useState<string | null>(null);
  const [chosenPreRetreatNodeId, setChosenPreRetreatNodeId] = useState<string>('');
  const checkedEnemyRetreatRef = useRef<Set<string>>(new Set());

  // 戰區快訊與狀態通知
  const [toast, setToast] = useState<{ kind: 'info' | 'error' | 'success'; text: string } | null>(
    null
  );
  const [dayBriefings, setDayBriefings] = useState<readonly string[]>([]);
  const [showBriefingBanner, setShowBriefingBanner] = useState(false);

  const importInputRef = useRef<HTMLInputElement | null>(null);

  // 初始進入時寫入一次有效自動存檔
  useEffect(() => {
    saveCampaignToStorage(initialState);
  }, [initialState]);

  // 嚴格偵察視野集合
  const visibleNodeIds = useMemo(
    () => new Set(campaignEngine.getVisibleNodeIds(campaign, playerFactionId)),
    [campaign, playerFactionId]
  );

  const suppliedNodeIds = useMemo(
    () => computeSuppliedNodes(campaign, playerFactionId),
    [campaign, playerFactionId]
  );

  const fundingPreview = useMemo(
    () => campaignEngine.computeFundingPreview(campaign, playerFactionId),
    [campaign, playerFactionId]
  );

  const expectedIndustryIncome = useMemo(() => {
    let total = 0;
    for (const node of Object.values(campaign.strongholds)) {
      if (node.ownerFactionId !== playerFactionId) continue;
      const base = getStrongholdDailyIncome(node.strongholdType, node.economyLevel);
      total += suppliedNodeIds.has(node.id) ? base : Math.floor(base * 0.5);
    }
    return total;
  }, [campaign.strongholds, playerFactionId, suppliedNodeIds]);

  const playerStrongholds = useMemo(
    () => Object.values(campaign.strongholds).filter((n) => n.ownerFactionId === playerFactionId),
    [campaign.strongholds, playerFactionId]
  );
  const playerUnits = useMemo(
    () => Object.values(campaign.units).filter((u) => u.factionId === playerFactionId),
    [campaign.units, playerFactionId]
  );
  const playerOrders: readonly MarchOrder[] = useMemo(
    () => Object.values(campaign.marchOrders).filter((o) => o.factionId === playerFactionId),
    [campaign.marchOrders, playerFactionId]
  );

  const selectedNode: StrongholdNode | undefined = campaign.strongholds[selectedNodeId];
  const isSelectedVisible = selectedNode ? visibleNodeIds.has(selectedNode.id) : false;
  const isSelectedOwn = selectedNode?.ownerFactionId === playerFactionId;

  // 切換選中據點時清除尚未送出的兵力勾選
  const handleSelectNode = useCallback((nodeId: string) => {
    setSelectedNodeId(nodeId);
    setSelectedUnitIds([]);
    setHighlightedOrderId(null);
    setSideTab('stronghold');
  }, []);

  const showNotice = useCallback((text: string, kind: 'info' | 'error' | 'success' = 'info') => {
    setToast({ kind, text });
  }, []);

  // 執行玩家即時內政／外交／調度指令
  const dispatchPlayerAction = useCallback(
    (action: CampaignAction, successText: string): boolean => {
      const res = campaignEngine.applyCampaignAction(campaign, playerFactionId, action);
      if (!res.ok) {
        showNotice(res.error, 'error');
        return false;
      }
      setCampaign(res.value);
      saveCampaignToStorage(res.value);
      showNotice(successText, 'success');
      return true;
    },
    [campaign, playerFactionId, showNotice]
  );

  // 計算選路模式下可點選的下一步鄰接節點（以及提示合法目標）
  const validNextRouteNodeIds = useMemo(() => {
    const set = new Set<string>();
    if (!routeDraft) return set;
    const tailId =
      routeDraft.routeNodeIds.length > 0
        ? routeDraft.routeNodeIds[routeDraft.routeNodeIds.length - 1]!
        : routeDraft.fromNodeId;
    const tailNode = campaign.strongholds[tailId];
    // 若路線末端已是敵方或中立據點，不能再往前延伸（除非改點回中繼點或重選）
    if (routeDraft.routeNodeIds.length > 0 && tailNode?.ownerFactionId !== playerFactionId) {
      return set;
    }
    for (const adjId of getAdjacentNodeIds(campaign, tailId)) {
      if (adjId === routeDraft.fromNodeId) continue;
      if (routeDraft.routeNodeIds.includes(adjId)) continue;
      const adjNode = campaign.strongholds[adjId];
      if (!adjNode) continue;
      if (
        routeDraft.routeNodeIds.length === 0 &&
        adjNode.ownerFactionId !== playerFactionId &&
        !campaignEngine.canAttackFactionToday(campaign, playerFactionId, adjNode.ownerFactionId)
      ) {
        continue;
      }
      set.add(adjId);
    }
    return set;
  }, [routeDraft, campaign, playerFactionId]);

  const handlePickRouteNode = useCallback(
    (pickedId: string) => {
      if (!routeDraft) return;
      if (pickedId === routeDraft.fromNodeId) {
        setRouteDraft({ ...routeDraft, routeNodeIds: [] });
        return;
      }
      const existingIdx = routeDraft.routeNodeIds.indexOf(pickedId);
      if (existingIdx >= 0) {
        // 點回既有路徑中繼點：截斷至此格
        setRouteDraft({
          ...routeDraft,
          routeNodeIds: routeDraft.routeNodeIds.slice(0, existingIdx + 1)
        });
        return;
      }
      if (validNextRouteNodeIds.has(pickedId)) {
        setRouteDraft({
          ...routeDraft,
          routeNodeIds: [...routeDraft.routeNodeIds, pickedId]
        });
        return;
      }
      // 嘗試自動計算最短合法路徑（經己方據點中繼直達目標）
      const autoPath = findShortestValidRoute(
        campaign,
        playerFactionId,
        routeDraft.fromNodeId,
        pickedId
      );
      if (autoPath) {
        setRouteDraft({ ...routeDraft, routeNodeIds: autoPath });
        showNotice(`已自動規劃 ${autoPath.length} 日行軍路線`, 'info');
      } else {
        const pickedNode = campaign.strongholds[pickedId];
        if (
          pickedNode &&
          pickedNode.ownerFactionId !== playerFactionId &&
          !campaignEngine.canAttackFactionToday(campaign, playerFactionId, pickedNode.ownerFactionId)
        ) {
          showNotice(
            `今日尚未與${campaign.factions[pickedNode.ownerFactionId]?.name ?? '該勢力'}進入交戰狀態，請先於外交面板宣戰（隔日生效）。`,
            'error'
          );
        } else {
          showNotice('無法規劃合法行軍路徑（中繼據點必須為己方領地）。', 'error');
        }
      }
    },
    [routeDraft, validNextRouteNodeIds, campaign, playerFactionId, showNotice]
  );

  const handleConfirmRouteDraft = () => {
    if (!routeDraft || routeDraft.routeNodeIds.length === 0) {
      showNotice('請在地圖上點選至少一個目標據點。', 'error');
      return;
    }
    const destName =
      campaign.strongholds[routeDraft.routeNodeIds[routeDraft.routeNodeIds.length - 1]!]?.name ??
      '目標據點';

    if (routeDraft.mode === 'dispatch') {
      const ok = dispatchPlayerAction(
        {
          type: 'dispatch_march',
          fromNodeId: routeDraft.fromNodeId,
          routeNodeIds: routeDraft.routeNodeIds,
          unitIds: routeDraft.unitIds
        },
        `已派遣 ${routeDraft.unitIds.length} 支單位前往${destName}（${routeDraft.routeNodeIds.length} 日路程）`
      );
      if (ok) {
        setRouteDraft(null);
        setSelectedUnitIds([]);
      }
    } else if (routeDraft.orderId) {
      const ok = dispatchPlayerAction(
        {
          type: 'cancel_or_reroute_march',
          orderId: routeDraft.orderId,
          newRouteNodeIds: routeDraft.routeNodeIds
        },
        `已改道前往${destName}（${routeDraft.routeNodeIds.length} 日路程）`
      );
      if (ok) {
        setRouteDraft(null);
        setHighlightedOrderId(null);
      }
    }
  };

  /**
   * 推進待結算戰鬥佇列：
   * 1. 背景靜默自動結算所有非玩家之 AI vs AI 戰鬥（Worker 內部上限夾制為將軍級，絕不用元帥）。
   * 2. 若輪到玩家進攻 AI 據點且守方有退路，先由戰略 AI 評估敵軍是否戰前棄守撤退。
   * 3. 遇到須玩家處理之戰鬥即停下來呈現戰前簡報；全數清完則自動存檔進入下一日。
   */
  const advanceBattleQueue = useCallback(
    async (startState: CampaignState, accumulatedNotes: string[] = []) => {
      let working = startState;
      const notes = [...accumulatedNotes];
      let stepSalt = 1;

      setIsProcessingDay(true);
      try {
        while (working.phase === 'resolving_battles' && working.pendingBattles.length > 0) {
          // 1. 先靜默處理所有背景 AI vs AI 戰鬥（完全不彈佇列視窗）
          const aiBattle = working.pendingBattles.find(
            (b) => b.attackerFactionId !== playerFactionId && b.defenderFactionId !== playerFactionId
          );
          if (aiBattle) {
            setProcessingLabel('背景戰區交戰快算中');
            const prevVisible = new Set(campaignEngine.getVisibleNodeIds(working, playerFactionId));
            const res = await sharedAiClient.resolveAiBattle(
              working,
              aiBattle.id,
              deriveSeed(working.seed, working.day, 200 + stepSalt++),
              18
            );
            if (res.kind === 'pre_retreat') {
              const applied = campaignEngine.resolvePreBattleRetreat(
                working,
                aiBattle.id,
                res.retreatToNodeId
              );
              if (!applied.ok) break;
              const nodeName = aiBattle.locationNodeId
                ? working.strongholds[aiBattle.locationNodeId]?.name ?? aiBattle.title
                : aiBattle.title;
              const atkName = working.factions[aiBattle.attackerFactionId]?.name ?? '敵軍';
              notes.push(`戰區快訊：${nodeName}守軍戰前撤離，${atkName}進駐該地。`);
              working = applied.value;
            } else {
              const applied = campaignEngine.applyBattleOutcome(
                working,
                aiBattle.id,
                res.outcome,
                res.defenderRetreatNodeId
              );
              if (!applied.ok) break;
              const locVisible =
                aiBattle.locationNodeId !== null && prevVisible.has(aiBattle.locationNodeId);
              if (aiBattle.locationNodeId && res.outcome.winner === 'attacker') {
                const nodeName = working.strongholds[aiBattle.locationNodeId]?.name ?? aiBattle.title;
                const atkName = working.factions[aiBattle.attackerFactionId]?.name ?? '勢力';
                notes.push(`戰區快訊：${nodeName}失守，已由${atkName}佔領。`);
              } else if (locVisible) {
                notes.push(`戰區快訊：${aiBattle.title}已分出勝負（${res.outcome.summaryText}）。`);
              }
              working = applied.value;
            }
            continue;
          }

          // 2. 檢視下一場玩家參與的戰鬥；若敵軍為守方可戰前棄守，先由戰略 AI 評估
          const nextPlayerBattle = working.pendingBattles[0]!;
          const isPlayerAttackingAiStronghold =
            nextPlayerBattle.attackerFactionId === playerFactionId &&
            nextPlayerBattle.defenderFactionId !== playerFactionId &&
            nextPlayerBattle.canDefenderPreRetreat &&
            !checkedEnemyRetreatRef.current.has(nextPlayerBattle.id);

          if (isPlayerAttackingAiStronghold) {
            setProcessingLabel('偵察守軍戰前動向');
            checkedEnemyRetreatRef.current.add(nextPlayerBattle.id);
            const retreatNodeId = await sharedAiClient.decidePreBattleRetreat(
              working,
              nextPlayerBattle.id,
              nextPlayerBattle.defenderFactionId,
              deriveSeed(working.seed, working.day, 400 + stepSalt++)
            );
            if (retreatNodeId && nextPlayerBattle.defenderRetreatOptions.includes(retreatNodeId)) {
              const applied = campaignEngine.resolvePreBattleRetreat(
                working,
                nextPlayerBattle.id,
                retreatNodeId
              );
              if (applied.ok) {
                const targetName = nextPlayerBattle.locationNodeId
                  ? working.strongholds[nextPlayerBattle.locationNodeId]?.name ?? '據點'
                  : '據點';
                const defName = working.factions[nextPlayerBattle.defenderFactionId]?.name ?? '敵軍';
                notes.push(`不戰而克！${defName}見勢不妙棄守${targetName}撤退，我軍順利進駐。`);
                working = applied.value;
                continue;
              }
            }
          }

          // 停下來交由玩家處理這場戰前簡報
          break;
        }

        setCampaign(working);
        saveCampaignToStorage(working);

        if (working.phase === 'resolving_battles' && working.pendingBattles.length > 0) {
          const head = working.pendingBattles[0]!;
          setChosenPreRetreatNodeId(head.defenderRetreatOptions[0] ?? '');
        } else {
          checkedEnemyRetreatRef.current.clear();
          // 彙整昨日玩家日報事件與戰區快訊
          const latestPlayerLedger = [...working.ledger]
            .reverse()
            .find((e) => e.factionId === playerFactionId);
          const mergedBriefing: string[] = [...notes];
          if (latestPlayerLedger) {
            if (latestPlayerLedger.healedUnitCount > 0) {
              mergedBriefing.push(
                `醫療站休整：${latestPlayerLedger.healedUnitCount} 支傷兵完成每日回復。`
              );
            }
            mergedBriefing.push(
              `第 ${latestPlayerLedger.day} 日財務結算：產業 +${latestPlayerLedger.industryIncome} 金、動態金援 +${latestPlayerLedger.funding.totalAid} 金${
                latestPlayerLedger.battleSpoils > 0
                  ? `、戰利品 +${latestPlayerLedger.battleSpoils} 金`
                  : ''
              }（結餘 ${latestPlayerLedger.endingGold} 金）。`
            );
          }
          if (mergedBriefing.length > 0) {
            setDayBriefings(mergedBriefing);
            setShowBriefingBanner(true);
          }
        }
      } catch (err) {
        showNotice(
          `過日推演發生異常：${err instanceof Error ? err.message : String(err)}`,
          'error'
        );
      } finally {
        setIsProcessingDay(false);
        setProcessingLabel('');
      }
    },
    [playerFactionId, showNotice]
  );

  // 按下「結束今日」：AI 勢力規劃 → 同步行軍 → 自動背景快算／玩家簡報
  const handleEndDay = async () => {
    if (campaign.phase !== 'planning' || isProcessingDay) return;
    setRouteDraft(null);
    setConfirmWarTargetId(null);
    setIsProcessingDay(true);
    setProcessingLabel('各勢力制定戰略調度');

    try {
      let working = campaign;
      const aiFactionIds = Object.values(working.factions)
        .filter((f) => !f.isPlayer && !f.isNeutral && !f.eliminated)
        .map((f) => f.id);

      const plannedGroups = await sharedAiClient.planDailyActions(
        working,
        aiFactionIds,
        deriveSeed(working.seed, working.day, 1)
      );

      const notes: string[] = [];
      for (const group of plannedGroups) {
        const fname = working.factions[group.factionId]?.name ?? group.factionId;
        for (const action of group.actions) {
          const res = campaignEngine.applyCampaignAction(working, group.factionId, action);
          if (res.ok) {
            working = res.value;
            if (action.type === 'declare_war' && action.targetFactionId === playerFactionId) {
              notes.push(`外交緊急通報：${fname}已向我方宣戰，明日（第 ${working.day + 1} 日）起將正式交戰！`);
            }
          }
        }
      }

      setProcessingLabel('同步推進全圖行軍');
      const marched = campaignEngine.advanceDayMarches(working);
      if (!marched.ok) {
        showNotice(marched.error, 'error');
        setIsProcessingDay(false);
        setProcessingLabel('');
        return;
      }
      checkedEnemyRetreatRef.current.clear();
      await advanceBattleQueue(marched.value, notes);
    } catch (err) {
      showNotice(
        `結束今日失敗：${err instanceof Error ? err.message : String(err)}`,
        'error'
      );
      setIsProcessingDay(false);
      setProcessingLabel('');
    }
  };

  // 玩家守方戰前棄守撤退
  const handlePlayerPreRetreat = async (battle: PendingBattle) => {
    const dest = chosenPreRetreatNodeId || battle.defenderRetreatOptions[0];
    if (!dest) return;
    const res = campaignEngine.resolvePreBattleRetreat(campaign, battle.id, dest);
    if (!res.ok) {
      showNotice(res.error, 'error');
      return;
    }
    const targetName = battle.locationNodeId
      ? campaign.strongholds[battle.locationNodeId]?.name ?? '據點'
      : '據點';
    const destName = campaign.strongholds[dest]?.name ?? '友方據點';
    await advanceBattleQueue(res.value, [
      `我軍戰前棄守${targetName}，主力全員撤往${destName}保留戰力。`
    ]);
  };

  // 玩家從 2D 戰術戰場回傳終局戰果
  const handleBattleComplete = async (
    battle: PendingBattle,
    outcome: TacticalBattleOutcome,
    defenderRetreatNodeId?: string
  ) => {
    setActiveTacticalBattleId(null);
    const res = campaignEngine.applyBattleOutcome(
      campaign,
      battle.id,
      outcome,
      defenderRetreatNodeId
    );
    if (!res.ok) {
      showNotice(`戰果寫回失敗：${res.error}`, 'error');
      return;
    }
    await advanceBattleQueue(res.value, [`${battle.title}結算：${outcome.summaryText}。`]);
  };

  // 匯入 JSON 存檔
  const handleImportFile = async (ev: React.ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parseImportedCampaignJson(text);
      if (!parsed.ok) {
        showNotice(`匯入存檔失敗：${parsed.error}`, 'error');
        return;
      }
      sharedAiClient.reset();
      checkedEnemyRetreatRef.current.clear();
      setActiveTacticalBattleId(null);
      setRouteDraft(null);
      setCampaign(parsed.value);
      saveCampaignToStorage(parsed.value);
      const loadedPlayer = Object.values(parsed.value.factions).find((f) => f.isPlayer);
      if (loadedPlayer) setSelectedNodeId(loadedPlayer.capitalNodeId);
      showNotice(`已成功載入戰役存檔（第 ${parsed.value.day} 日）`, 'success');
    } catch {
      showNotice('讀取存檔檔案失敗，請確認檔案格式為有效 JSON。', 'error');
    }
  };

  // 正在進行玩家戰術實戰：切換全畫面 2D 戰術戰場
  const activeBattle: PendingBattle | undefined = activeTacticalBattleId
    ? campaign.pendingBattles.find((b) => b.id === activeTacticalBattleId)
    : undefined;

  if (activeBattle) {
    const atkFaction = campaign.factions[activeBattle.attackerFactionId]!;
    const defFaction = campaign.factions[activeBattle.defenderFactionId]!;
    const playerSide: BattleSide =
      activeBattle.attackerFactionId === playerFactionId ? 'attacker' : 'defender';

    const attackerDesc: TacticalSideDescriptor = {
      factionId: atkFaction.id,
      name: atkFaction.name,
      color: atkFaction.color,
      isAi: playerSide !== 'attacker',
      talentProfile: atkFaction.talentProfile,
      aiDifficulty: playerSide !== 'attacker' ? activeBattle.assignedAiDifficulty : undefined
    };
    const defenderDesc: TacticalSideDescriptor = {
      factionId: defFaction.id,
      name: defFaction.name,
      color: defFaction.color,
      isAi: playerSide !== 'defender',
      talentProfile: defFaction.talentProfile,
      aiDifficulty: playerSide !== 'defender' ? activeBattle.assignedAiDifficulty : undefined
    };

    const retreatOpts: RetreatDestinationOption[] = activeBattle.defenderRetreatOptions.map(
      (id) => ({
        id,
        name: campaign.strongholds[id]?.name ?? id,
        hasMedical: campaign.strongholds[id]?.facilities.includes('medical') ?? false
      })
    );

    return (
      <div className="mx-auto max-w-[1440px] px-4 py-4">
        <TacticalBattleView
          mode="campaign"
          title={`第 ${campaign.day} 日 · ${activeBattle.title}`}
          subtitle={
            activeBattle.kind === 'road_encounter' ? '野外道路遭遇戰' : '據點攻防戰'
          }
          setup={activeBattle.battleSetup}
          attacker={attackerDesc}
          defender={defenderDesc}
          defenderRetreatOptions={retreatOpts}
          completeButtonLabel="確認戰果並返回大地圖"
          onComplete={(outcome, retreatId) =>
            void handleBattleComplete(activeBattle, outcome, retreatId)
          }
        />
      </div>
    );
  }

  // 待玩家確認的戰前簡報項目（背景 AI vs AI 皆已靜默結算）
  const nextPlayerBattle: PendingBattle | null =
    !isProcessingDay &&
    campaign.phase === 'resolving_battles' &&
    campaign.pendingBattles.length > 0
      ? campaign.pendingBattles.find(
          (b) => b.attackerFactionId === playerFactionId || b.defenderFactionId === playerFactionId
        ) ?? null
      : null;

  const idleUnitsAtSelected =
    selectedNode && isSelectedOwn
      ? selectedNode.garrisonUnitIds
          .map((id) => campaign.units[id]!)
          .filter((u) => u && u.activeOrderId === null)
      : [];
  const ordersFromSelected =
    selectedNode && isSelectedOwn
      ? playerOrders.filter((o) => o.fromNodeId === selectedNode.id)
      : [];

  const playerLedgerDesc = [...campaign.ledger]
    .filter((e) => e.factionId === playerFactionId)
    .reverse();

  const otherFactions: readonly FactionState[] = Object.values(campaign.factions).filter(
    (f) => f.id !== playerFactionId
  );

  return (
    <div className="mx-auto max-w-[1460px] space-y-3 px-4 py-3">
      {/* 隱藏存檔匯入檔案選擇器 */}
      <input
        ref={importInputRef}
        type="file"
        accept="application/json,.json"
        className="hidden"
        onChange={(e) => void handleImportFile(e)}
      />

      {/* 頂部戰役指揮欄 */}
      <header className="command-panel rounded-xl px-4 py-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-4">
            <div>
              <div className="flex items-center gap-2">
                <span className="rounded bg-amber-500/20 px-2 py-0.5 font-mono text-xs font-bold text-amber-200">
                  第 {campaign.day} 日
                </span>
                <h1 className="text-base font-bold text-slate-100">
                  邊境裂隙 — {playerFaction.name}
                </h1>
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-3 text-xs text-slate-300">
                <span>
                  金庫{' '}
                  <strong className="font-mono text-amber-300">{playerFaction.gold}</strong> 金
                  <span className="ml-1 text-emerald-300">
                    （明日估 +{expectedIndustryIncome + fundingPreview.totalAid}）
                  </span>
                </span>
                <span className="text-slate-600">|</span>
                <span>
                  聲望 <strong className="font-mono text-sky-300">{playerFaction.reputationScore}</strong>
                  /100
                </span>
                <span className="text-slate-600">|</span>
                <span>
                  據點{' '}
                  <strong className="font-mono text-slate-100">
                    {playerStrongholds.length}/{Object.keys(campaign.strongholds).length}
                  </strong>
                </span>
                <span className="text-slate-600">|</span>
                <span>
                  總兵力 <strong className="font-mono text-slate-100">{playerUnits.length}</strong>{' '}
                  支
                </span>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <button
              id="btn-export-save"
              type="button"
              onClick={() => {
                exportCampaignJsonFile(campaign);
                showNotice('已匯出戰役存檔（.json）', 'success');
              }}
              className="rounded-lg border border-slate-700 bg-slate-900/80 px-2.5 py-1.5 text-slate-200 hover:border-slate-500"
            >
              匯出存檔
            </button>
            <button
              id="btn-import-save"
              type="button"
              onClick={() => importInputRef.current?.click()}
              className="rounded-lg border border-slate-700 bg-slate-900/80 px-2.5 py-1.5 text-slate-200 hover:border-slate-500"
            >
              匯入存檔
            </button>
            <button
              id="btn-back-title"
              type="button"
              onClick={onReturnToTitle}
              className="rounded-lg border border-slate-700 bg-slate-900/80 px-2.5 py-1.5 text-slate-300 hover:border-amber-400/60 hover:text-amber-200"
            >
              標題頁
            </button>
            <button
              id="btn-end-day"
              type="button"
              disabled={campaign.phase !== 'planning' || isProcessingDay}
              onClick={() => void handleEndDay()}
              className={`rounded-lg px-4 py-2 text-xs font-bold transition ${
                campaign.phase === 'planning' && !isProcessingDay
                  ? 'bg-amber-500 text-slate-950 shadow hover:bg-amber-400'
                  : 'cursor-not-allowed bg-slate-800 text-slate-500'
              }`}
            >
              {isProcessingDay
                ? `${processingLabel || '推演中'}${processingSeconds !== null ? `（${processingSeconds}s）` : '…'}`
                : `結束第 ${campaign.day} 日（同步行軍）`}
            </button>
          </div>
        </div>

        {/* 即時操作提示條 / 昨日快報條 */}
        {(toast || (showBriefingBanner && dayBriefings.length > 0)) && (
          <div className="mt-2.5 space-y-2 border-t border-slate-800/80 pt-2.5 text-xs">
            {toast && (
              <div
                className={`flex items-center justify-between rounded-lg border px-3 py-1.5 ${
                  toast.kind === 'error'
                    ? 'border-rose-500/40 bg-rose-500/10 text-rose-200'
                    : toast.kind === 'success'
                      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
                      : 'border-sky-500/35 bg-sky-500/10 text-sky-200'
                }`}
              >
                <span>{toast.text}</span>
                <button
                  type="button"
                  onClick={() => setToast(null)}
                  className="ml-3 text-[11px] opacity-75 hover:opacity-100"
                >
                  關閉
                </button>
              </div>
            )}

            {showBriefingBanner && dayBriefings.length > 0 && (
              <div className="rounded-lg border border-amber-400/35 bg-amber-500/10 px-3 py-2 text-amber-100">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-amber-300">最新戰區與日報摘要</span>
                  <button
                    type="button"
                    onClick={() => setShowBriefingBanner(false)}
                    className="text-[11px] text-amber-200/80 hover:text-amber-100"
                  >
                    收合
                  </button>
                </div>
                <ul className="mt-1 space-y-0.5 text-[11px] leading-relaxed text-amber-50/90">
                  {dayBriefings.map((line, i) => (
                    <li key={i}>• {line}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </header>

      {/* 主畫面：左 8 欄網狀大地圖 ＋ 右 4 欄指揮面板 */}
      <div className="grid gap-4 lg:grid-cols-12">
        <section className="lg:col-span-8">
          <OverworldMap
            state={campaign}
            playerFactionId={playerFactionId}
            visibleNodeIds={visibleNodeIds}
            selectedNodeId={selectedNodeId}
            onSelectNode={handleSelectNode}
            highlightedOrderId={highlightedOrderId}
            onSelectMarchOrder={(orderId) => {
              const ord = campaign.marchOrders[orderId];
              if (ord) {
                setSelectedNodeId(ord.fromNodeId);
                setHighlightedOrderId(orderId);
                setSideTab('marches');
              }
            }}
            routePlanning={
              routeDraft
                ? {
                    fromNodeId: routeDraft.fromNodeId,
                    routeNodeIds: routeDraft.routeNodeIds,
                    validNextNodeIds: validNextRouteNodeIds,
                    onPickNode: handlePickRouteNode
                  }
                : null
            }
          />
        </section>

        {/* 右側指揮與情報面板 */}
        <aside className="command-panel flex h-[540px] flex-col rounded-xl p-4 lg:col-span-4 lg:h-[calc(100vh-160px)] lg:min-h-[480px] lg:max-h-[680px]">
          {/* 4 分頁切換 */}
          <div className="grid grid-cols-4 gap-1 rounded-lg border border-slate-800 bg-slate-950/70 p-1 text-xs">
            {(
              [
                ['stronghold', '據點指揮'],
                ['marches', `行軍(${playerOrders.length})`],
                ['economy', '金援日報'],
                ['diplomacy', '外交情報']
              ] as const
            ).map(([tabKey, label]) => (
              <button
                key={tabKey}
                id={`tab-${tabKey}`}
                type="button"
                onClick={() => setSideTab(tabKey)}
                className={`rounded-md py-1.5 text-center font-semibold transition ${
                  sideTab === tabKey
                    ? 'bg-amber-500/20 text-amber-200'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {/* 選路草稿懸浮操作盒（優先顯示於面板頂部，方便確認或取消） */}
          {routeDraft && (
            <div className="mt-3 rounded-lg border border-amber-400/60 bg-amber-500/10 p-3 text-xs">
              <div className="flex items-center justify-between font-bold text-amber-200">
                <span>
                  {routeDraft.mode === 'dispatch' ? '派遣選路中' : '行軍改道選路中'}（
                  {routeDraft.unitIds.length} 支單位）
                </span>
                <button
                  type="button"
                  onClick={() => setRouteDraft(null)}
                  className="text-[11px] text-amber-300/80 hover:text-amber-100"
                >
                  取消選路
                </button>
              </div>
              <div className="mt-1.5 text-[11px] leading-relaxed text-slate-200">
                路線：
                <span className="font-semibold text-amber-100">
                  {[
                    campaign.strongholds[routeDraft.fromNodeId]?.name ?? routeDraft.fromNodeId,
                    ...routeDraft.routeNodeIds.map(
                      (id) => campaign.strongholds[id]?.name ?? id
                    )
                  ].join(' → ')}
                </span>
              </div>
              <div className="mt-2 flex gap-2">
                <button
                  type="button"
                  disabled={routeDraft.routeNodeIds.length === 0}
                  onClick={() =>
                    setRouteDraft({
                      ...routeDraft,
                      routeNodeIds: routeDraft.routeNodeIds.slice(0, -1)
                    })
                  }
                  className="rounded border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] text-slate-300 disabled:opacity-40"
                >
                  退一步
                </button>
                <button
                  id="btn-confirm-route"
                  type="button"
                  disabled={routeDraft.routeNodeIds.length === 0}
                  onClick={handleConfirmRouteDraft}
                  className="flex-1 rounded bg-amber-500 py-1 text-[11px] font-bold text-slate-950 hover:bg-amber-400 disabled:opacity-40"
                >
                  確認下達行軍（{routeDraft.routeNodeIds.length} 日）
                </button>
              </div>
            </div>
          )}

          {/* 分頁內容區 */}
          <div className="thin-scroll mt-3 flex-1 space-y-3 overflow-y-auto pr-1 text-xs">
            {sideTab === 'stronghold' && selectedNode && (
              <>
                {/* 據點基本抬頭 */}
                <div className="rounded-lg border border-slate-800 bg-slate-950/65 p-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2">
                        <h2 className="text-sm font-bold text-slate-100">{selectedNode.name}</h2>
                        <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[11px] text-slate-300">
                          {STRONGHOLD_DEFS[selectedNode.strongholdType].name}
                          {isSelectedVisible ? ` · Lv.${selectedNode.economyLevel}` : ''}
                        </span>
                      </div>
                      <div className="mt-1 flex items-center gap-1.5 text-[11px] text-slate-400">
                        <span
                          className="inline-block h-2 w-2 rounded-full"
                          style={{
                            backgroundColor:
                              campaign.factions[selectedNode.ownerFactionId]?.color ?? '#94a3b8'
                          }}
                        />
                        <span>
                          所屬：{campaign.factions[selectedNode.ownerFactionId]?.name ?? '未知'}
                        </span>
                        {campaign.factions[selectedNode.ownerFactionId]?.capitalNodeId ===
                          selectedNode.id && (
                          <span className="rounded bg-amber-500/20 px-1.5 py-0.2 text-amber-200">
                            首都
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="text-right text-[11px] text-slate-400">
                      <div>
                        戰場 {selectedNode.battleConfig.dimensions.width}×
                        {selectedNode.battleConfig.dimensions.height}
                      </div>
                      <div className="text-amber-200">
                        寬度 {selectedNode.battleConfig.combatWidth}
                      </div>
                    </div>
                  </div>

                  {isSelectedOwn && !suppliedNodeIds.has(selectedNode.id) && (
                    <div className="mt-2 rounded border border-rose-500/40 bg-rose-500/10 px-2 py-1 text-[11px] text-rose-200">
                      與首都補給線中斷：每日產業稅收減半，請盡速打通相鄰己方據點。
                    </div>
                  )}

                  {!isSelectedVisible && (
                    <div className="mt-2 rounded border border-slate-700 bg-slate-900/90 px-2.5 py-2 text-[11px] text-slate-300">
                      此據點位於偵察迷霧之外：無法檢視敵方駐軍人數、兵種與既有設施。請進佔鄰近據點或建造「瞭望哨」擴大偵察半徑。
                    </div>
                  )}
                </div>

                {/* 若為我方據點：立即升級、施設改建、徵兵與派遣 */}
                {isSelectedOwn && (
                  <>
                    {/* 產業升級 */}
                    <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3">
                      <div className="flex items-center justify-between">
                        <div>
                          <div className="font-semibold text-slate-200">產業開發</div>
                          <div className="text-[11px] text-slate-400">
                            目前日產{' '}
                            <span className="font-mono text-emerald-300">
                              +
                              {getStrongholdDailyIncome(
                                selectedNode.strongholdType,
                                selectedNode.economyLevel
                              )}{' '}
                              金
                            </span>{' '}
                            （Lv.{selectedNode.economyLevel}/
                            {STRONGHOLD_DEFS[selectedNode.strongholdType].maxEconomyLevel}）
                          </div>
                        </div>
                        {(() => {
                          const upgradeCost = getUpgradeEconomyCost(
                            selectedNode.strongholdType,
                            selectedNode.economyLevel
                          );
                          if (upgradeCost === null) {
                            return (
                              <span className="rounded bg-slate-800 px-2 py-1 text-[11px] text-slate-400">
                                已滿級
                              </span>
                            );
                          }
                          const canAfford =
                            playerFaction.gold >= upgradeCost && campaign.phase === 'planning';
                          return (
                            <button
                              id="btn-upgrade-economy"
                              type="button"
                              disabled={!canAfford}
                              onClick={() =>
                                dispatchPlayerAction(
                                  { type: 'upgrade_economy', nodeId: selectedNode.id },
                                  `${selectedNode.name} 產業立即升級至 Lv.${selectedNode.economyLevel + 1}`
                                )
                              }
                              className={`rounded-md px-2.5 py-1.5 text-[11px] font-bold transition ${
                                canAfford
                                  ? 'bg-emerald-500/20 text-emerald-200 ring-1 ring-emerald-500/50 hover:bg-emerald-500/30'
                                  : 'cursor-not-allowed bg-slate-900 text-slate-500'
                              }`}
                            >
                              升級（{upgradeCost} 金）
                            </button>
                          );
                        })()}
                      </div>
                    </div>

                    {/* 設施立即改建 */}
                    <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-slate-200">設施改建（立即完成）</span>
                        <span className="font-mono text-[11px] text-amber-200">
                          槽位 {selectedNode.facilities.length}/{selectedNode.facilitySlots}
                        </span>
                      </div>
                      <div className="mt-2 grid grid-cols-3 gap-1.5">
                        {FACILITY_ORDER.map((fac) => {
                          const def = FACILITY_DEFS[fac];
                          const built = selectedNode.facilities.includes(fac);
                          const full = selectedNode.facilities.length >= selectedNode.facilitySlots;
                          const canBuild =
                            !built &&
                            !full &&
                            playerFaction.gold >= def.buildCost &&
                            campaign.phase === 'planning';
                          return (
                            <button
                              key={fac}
                              id={`btn-build-${fac}`}
                              type="button"
                              disabled={!canBuild}
                              title={def.description}
                              onClick={() =>
                                dispatchPlayerAction(
                                  { type: 'build_facility', nodeId: selectedNode.id, facility: fac },
                                  `${selectedNode.name} 立即建成${def.name}`
                                )
                              }
                              className={`rounded-md border px-2 py-1.5 text-center transition ${
                                built
                                  ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
                                  : canBuild
                                    ? 'border-slate-700 bg-slate-900 text-slate-200 hover:border-amber-400/60'
                                    : 'cursor-not-allowed border-slate-800 bg-slate-950 text-slate-500'
                              }`}
                            >
                              <div className="font-semibold">{def.name}</div>
                              <div className="text-[10px]">
                                {built ? '已建成' : `${def.buildCost} 金`}
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* 徵兵招募（需有徵兵所） */}
                    <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-slate-200">立即徵兵招募</span>
                        {!selectedNode.facilities.includes('barracks') && (
                          <span className="text-[11px] text-slate-500">須先改建徵兵所</span>
                        )}
                      </div>
                      <div className="mt-2 grid grid-cols-2 gap-1.5">
                        {RECRUITABLE_UNIT_TYPES.map((ut: RecruitableUnitType) => {
                          const def = UNIT_DEFS[ut];
                          const cost = def.recruitCost ?? 0;
                          const canRecruit =
                            selectedNode.facilities.includes('barracks') &&
                            playerFaction.gold >= cost &&
                            campaign.phase === 'planning';
                          return (
                            <button
                              key={ut}
                              id={`btn-recruit-${ut}`}
                              type="button"
                              disabled={!canRecruit}
                              onClick={() =>
                                dispatchPlayerAction(
                                  { type: 'recruit_unit', nodeId: selectedNode.id, unitType: ut },
                                  `${selectedNode.name} 招募 1 支${def.name}入列`
                                )
                              }
                              className={`flex items-center justify-between rounded-md border px-2.5 py-1.5 text-left transition ${
                                canRecruit
                                  ? 'border-slate-700 bg-slate-900 text-slate-200 hover:border-sky-400/60'
                                  : 'cursor-not-allowed border-slate-800/80 bg-slate-950 text-slate-500'
                              }`}
                            >
                              <span className="font-semibold">{def.name}</span>
                              <span className="font-mono text-[11px] text-amber-200">
                                {cost} 金
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* 駐軍名冊與派遣行軍 */}
                    <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-slate-200">
                          待命駐軍（{idleUnitsAtSelected.length} / {selectedNode.garrisonUnitIds.length}）
                        </span>
                        {idleUnitsAtSelected.length > 0 && (
                          <div className="flex gap-1.5 text-[11px]">
                            <button
                              type="button"
                              onClick={() =>
                                setSelectedUnitIds(idleUnitsAtSelected.map((u) => u.id))
                              }
                              className="text-sky-300 hover:underline"
                            >
                              全選
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setSelectedUnitIds(
                                  idleUnitsAtSelected
                                    .filter((u) => u.hp < u.maxHp)
                                    .map((u) => u.id)
                                )
                              }
                              className="text-amber-300 hover:underline"
                            >
                              選傷兵
                            </button>
                            <button
                              type="button"
                              onClick={() => setSelectedUnitIds([])}
                              className="text-slate-400 hover:underline"
                            >
                              清空
                            </button>
                          </div>
                        )}
                      </div>

                      {idleUnitsAtSelected.length === 0 ? (
                        <p className="mt-2 text-[11px] text-slate-500">
                          此據點目前無未受命駐軍。
                        </p>
                      ) : (
                        <div className="mt-2 space-y-1">
                          {idleUnitsAtSelected.map((u) => {
                            const checked = selectedUnitIds.includes(u.id);
                            const wounded = u.hp < u.maxHp;
                            return (
                              <label
                                key={u.id}
                                className={`flex cursor-pointer items-center justify-between rounded border px-2 py-1.5 transition ${
                                  checked
                                    ? 'border-sky-400/60 bg-sky-500/15 text-slate-100'
                                    : 'border-slate-800 bg-slate-900/60 text-slate-300 hover:border-slate-700'
                                }`}
                              >
                                <span className="flex items-center gap-2">
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={() =>
                                      setSelectedUnitIds((prev) =>
                                        prev.includes(u.id)
                                          ? prev.filter((x) => x !== u.id)
                                          : [...prev, u.id]
                                      )
                                    }
                                    className="accent-sky-400"
                                  />
                                  <span className="font-semibold">{UNIT_DEFS[u.type].name}</span>
                                  <span className="font-mono text-[10px] text-slate-500">
                                    {u.id}
                                  </span>
                                </span>
                                <span
                                  className={`font-mono text-[11px] ${
                                    wounded ? 'text-amber-300' : 'text-emerald-300'
                                  }`}
                                >
                                  HP {u.hp}/{u.maxHp}
                                </span>
                              </label>
                            );
                          })}
                        </div>
                      )}

                      <button
                        id="btn-start-dispatch"
                        type="button"
                        disabled={selectedUnitIds.length === 0 || campaign.phase !== 'planning'}
                        onClick={() =>
                          setRouteDraft({
                            mode: 'dispatch',
                            fromNodeId: selectedNode.id,
                            unitIds: [...selectedUnitIds],
                            routeNodeIds: []
                          })
                        }
                        className={`mt-2.5 w-full rounded-lg py-2 text-xs font-bold transition ${
                          selectedUnitIds.length > 0 && campaign.phase === 'planning'
                            ? 'bg-sky-500 text-slate-950 hover:bg-sky-400'
                            : 'cursor-not-allowed bg-slate-900 text-slate-500'
                        }`}
                      >
                        派遣已選 {selectedUnitIds.length} 支單位（點擊地圖選路）
                      </button>

                      {ordersFromSelected.length > 0 && (
                        <div className="mt-2.5 border-t border-slate-800 pt-2">
                          <div className="text-[11px] font-semibold text-slate-400">
                            本站已排定出發（{ordersFromSelected.length} 支隊伍）
                          </div>
                          <div className="mt-1 space-y-1">
                            {ordersFromSelected.map((ord) => {
                              const destId =
                                ord.remainingRoute[ord.remainingRoute.length - 1] ?? ord.nextNodeId;
                              return (
                                <div
                                  key={ord.id}
                                  className="flex items-center justify-between rounded border border-slate-800 bg-slate-900/70 px-2 py-1 text-[11px]"
                                >
                                  <span>
                                    {ord.unitIds.length} 支 →{' '}
                                    <strong className="text-sky-200">
                                      {campaign.strongholds[destId]?.name ?? destId}
                                    </strong>
                                  </span>
                                  <div className="flex gap-1.5">
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setRouteDraft({
                                          mode: 'reroute',
                                          orderId: ord.id,
                                          fromNodeId: ord.fromNodeId,
                                          unitIds: ord.unitIds,
                                          routeNodeIds: [ord.nextNodeId, ...ord.remainingRoute]
                                        })
                                      }
                                      className="text-amber-300 hover:underline"
                                    >
                                      改道
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        dispatchPlayerAction(
                                          {
                                            type: 'cancel_or_reroute_march',
                                            orderId: ord.id,
                                            newRouteNodeIds: null
                                          },
                                          '已取消行軍並歸隊待命'
                                        )
                                      }
                                      className="text-rose-300 hover:underline"
                                    >
                                      取消
                                    </button>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  </>
                )}

                {/* 若為非我方據點：顯示外交快捷與可見偵察情報 */}
                {!isSelectedOwn && (
                  <div className="space-y-3">
                    {(() => {
                      const owner = campaign.factions[selectedNode.ownerFactionId];
                      if (!owner) return null;
                      const relStatus = campaignEngine.getDiplomacyStatus(
                        campaign,
                        playerFactionId,
                        owner.id
                      );
                      const badge = diplomacyBadge(relStatus);
                      return (
                        <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3">
                          <div className="flex items-center justify-between">
                            <span className="font-semibold text-slate-200">
                              外交狀態（{owner.name}）
                            </span>
                            <span
                              className={`rounded border px-2 py-0.5 text-[11px] font-semibold ${badge.className}`}
                            >
                              {badge.label}
                            </span>
                          </div>
                          <div className="mt-1.5 text-[11px] text-slate-400">
                            勢力人才分佈：{formatTalentProfile(owner.talentProfile)}
                          </div>
                          {relStatus === 'peace' && !owner.eliminated && (
                            <button
                              type="button"
                              onClick={() => {
                                setConfirmWarTargetId(owner.id);
                                setSideTab('diplomacy');
                              }}
                              className="mt-2.5 w-full rounded-md border border-rose-500/50 bg-rose-500/15 py-1.5 text-[11px] font-semibold text-rose-200 hover:bg-rose-500/25"
                            >
                              前往外交面板向{owner.name}宣戰（隔日開攻）
                            </button>
                          )}
                        </div>
                      );
                    })()}

                    {isSelectedVisible && (
                      <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3">
                        <div className="font-semibold text-amber-200">
                          偵察情報（視野內已探明）
                        </div>
                        <div className="mt-1.5 text-[11px] text-slate-300">
                          現有設施：
                          {selectedNode.facilities.length > 0
                            ? selectedNode.facilities.map((f) => FACILITY_DEFS[f].name).join('、')
                            : '無'}
                        </div>
                        <div className="mt-2 text-[11px] text-slate-400">
                          探明駐軍（{selectedNode.garrisonUnitIds.length} 支）：
                        </div>
                        {selectedNode.garrisonUnitIds.length === 0 ? (
                          <div className="mt-1 text-[11px] text-emerald-300">
                            空城無守軍（交戰狀態下抵達可直接佔領）
                          </div>
                        ) : (
                          <div className="mt-1.5 flex flex-wrap gap-1.5">
                            {selectedNode.garrisonUnitIds.map((uid) => {
                              const u = campaign.units[uid];
                              if (!u) return null;
                              return (
                                <span
                                  key={uid}
                                  className="rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-[11px] text-slate-200"
                                >
                                  {UNIT_DEFS[u.type].name} ({u.hp}/{u.maxHp})
                                </span>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </>
            )}

            {/* 行軍總覽分頁 */}
            {sideTab === 'marches' && (
              <div className="space-y-2">
                {playerOrders.length === 0 ? (
                  <p className="rounded-lg border border-slate-800 bg-slate-950/60 p-3 text-slate-400">
                    目前尚無進行中的行軍指令。點選己方據點勾選駐軍後，即可在地圖上規劃單日或跨日行軍路線。
                  </p>
                ) : (
                  playerOrders.map((ord) => {
                    const chain = [ord.fromNodeId, ord.nextNodeId, ...ord.remainingRoute];
                    return (
                      <div
                        key={ord.id}
                        className={`rounded-lg border p-3 transition ${
                          highlightedOrderId === ord.id
                            ? 'border-amber-400/60 bg-amber-500/10'
                            : 'border-slate-800 bg-slate-950/60'
                        }`}
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-bold text-sky-200">
                            {ord.unitIds.length} 支部隊（剩 {chain.length - 1} 日）
                          </span>
                          <span className="font-mono text-[10px] text-slate-500">
                            第 {ord.issuedOnDay} 日下達
                          </span>
                        </div>
                        <div className="mt-1 text-[11px] text-slate-200">
                          {chain
                            .map((id) => campaign.strongholds[id]?.name ?? id)
                            .join(' → ')}
                        </div>
                        <div className="mt-1.5 flex flex-wrap gap-1 text-[10px] text-slate-400">
                          {ord.unitIds.map((uid) => {
                            const u = campaign.units[uid];
                            return u ? (
                              <span key={uid} className="rounded bg-slate-900 px-1.5 py-0.5">
                                {UNIT_DEFS[u.type].shortChar}({u.hp}/{u.maxHp})
                              </span>
                            ) : null;
                          })}
                        </div>
                        <div className="mt-2.5 flex gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              setRouteDraft({
                                mode: 'reroute',
                                orderId: ord.id,
                                fromNodeId: ord.fromNodeId,
                                unitIds: ord.unitIds,
                                routeNodeIds: [ord.nextNodeId, ...ord.remainingRoute]
                              })
                            }
                            className="flex-1 rounded border border-amber-400/50 bg-amber-500/15 py-1 text-[11px] font-semibold text-amber-200 hover:bg-amber-500/25"
                          >
                            重新選路改道
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              dispatchPlayerAction(
                                {
                                  type: 'cancel_or_reroute_march',
                                  orderId: ord.id,
                                  newRouteNodeIds: null
                                },
                                '已取消行軍並返回原據點待命'
                              )
                            }
                            className="rounded border border-rose-500/40 bg-rose-500/10 px-3 py-1 text-[11px] text-rose-200 hover:bg-rose-500/20"
                          >
                            取消
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            )}

            {/* 透明金援與歷史日報分頁 */}
            {sideTab === 'economy' && (
              <div className="space-y-3">
                <div className="rounded-lg border border-slate-800 bg-slate-950/65 p-3">
                  <div className="flex items-center justify-between font-bold text-amber-300">
                    <span>第 {campaign.day} 日終預估結算（透明公式）</span>
                    <span className="font-mono text-emerald-300">
                      +{expectedIndustryIncome + fundingPreview.totalAid} 金
                    </span>
                  </div>
                  <div className="mt-2 space-y-1 text-[11px]">
                    <div className="flex justify-between text-slate-300">
                      <span>自有據點產業收入</span>
                      <span className="font-mono text-emerald-300">+{expectedIndustryIncome}</span>
                    </div>
                    <div className="flex justify-between text-slate-300">
                      <span>基礎危機金援</span>
                      <span className="font-mono text-sky-300">
                        +{fundingPreview.baseCrisisAid}
                      </span>
                    </div>
                    <div className="flex justify-between text-slate-300">
                      <span>聲望戰績調整（目前 {playerFaction.reputationScore} 分）</span>
                      <span className="font-mono">
                        {fundingPreview.performanceModifier >= 0
                          ? `+${fundingPreview.performanceModifier}`
                          : fundingPreview.performanceModifier}
                      </span>
                    </div>
                    <div className="flex justify-between text-slate-300">
                      <span>戰時外交與首都補給調整</span>
                      <span className="font-mono">
                        {fundingPreview.supplyAndDiplomacyModifier >= 0
                          ? `+${fundingPreview.supplyAndDiplomacyModifier}`
                          : fundingPreview.supplyAndDiplomacyModifier}
                      </span>
                    </div>
                  </div>
                  <ul className="mt-2 space-y-0.5 border-t border-slate-800 pt-2 text-[10px] text-slate-400">
                    {fundingPreview.notes.map((n, idx) => (
                      <li key={idx}>• {n}</li>
                    ))}
                  </ul>
                </div>

                <div className="space-y-2">
                  <div className="font-semibold text-slate-300">
                    歷史每日財務與戰報（共 {playerLedgerDesc.length} 日）
                  </div>
                  {playerLedgerDesc.length === 0 ? (
                    <p className="text-slate-500">完成首日推進後將紀錄每日收支與戰報。</p>
                  ) : (
                    playerLedgerDesc.map((entry) => (
                      <div
                        key={entry.day}
                        className="rounded-lg border border-slate-800 bg-slate-950/55 p-2.5"
                      >
                        <div className="flex items-center justify-between font-semibold text-slate-200">
                          <span>第 {entry.day} 日結算</span>
                          <span className="font-mono text-amber-300">結餘 {entry.endingGold} 金</span>
                        </div>
                        <div className="mt-1 flex flex-wrap gap-2 font-mono text-[10px] text-slate-400">
                          <span>產業 +{entry.industryIncome}</span>
                          <span>金援 +{entry.funding.totalAid}</span>
                          {entry.battleSpoils > 0 && (
                            <span className="text-emerald-300">戰利品 +{entry.battleSpoils}</span>
                          )}
                          {entry.expenses > 0 && (
                            <span className="text-rose-300">支出 -{entry.expenses}</span>
                          )}
                          {entry.healedUnitCount > 0 && (
                            <span className="text-sky-300">醫療 {entry.healedUnitCount} 支</span>
                          )}
                        </div>
                        {entry.events.length > 0 && (
                          <ul className="mt-1.5 space-y-0.5 border-t border-slate-800/80 pt-1.5 text-[11px] text-slate-300">
                            {entry.events.map((ev, i) => (
                              <li key={i}>• {ev}</li>
                            ))}
                          </ul>
                        )}
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}

            {/* 外交與勢力情報分頁 */}
            {sideTab === 'diplomacy' && (
              <div className="space-y-3">
                <p className="rounded-lg border border-slate-800 bg-slate-950/60 p-2.5 text-[11px] leading-relaxed text-slate-400">
                  對和平勢力宣戰後當日進入「宣戰預告」緩衝期，次日（Day+1）起雙方始可發動據點進攻與觸發道路遭遇戰。
                </p>

                {otherFactions.map((fac) => {
                  const rel = campaign.diplomacy.find(
                    (r) =>
                      (r.factionA === playerFactionId && r.factionB === fac.id) ||
                      (r.factionB === playerFactionId && r.factionA === fac.id)
                  );
                  const status: DiplomacyStatus = rel?.status ?? 'peace';
                  const badge = diplomacyBadge(status);
                  const heldCount = Object.values(campaign.strongholds).filter(
                    (s) => s.ownerFactionId === fac.id
                  ).length;
                  const confirming = confirmWarTargetId === fac.id;

                  return (
                    <div
                      key={fac.id}
                      className="rounded-lg border border-slate-800 bg-slate-950/65 p-3"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span
                            className="inline-block h-3 w-3 rounded-full"
                            style={{ backgroundColor: fac.color }}
                          />
                          <span className="text-sm font-bold text-slate-100">{fac.name}</span>
                          {fac.isNeutral && (
                            <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">
                              中立勢力
                            </span>
                          )}
                        </div>
                        <span
                          className={`rounded border px-2 py-0.5 text-[10px] font-semibold ${badge.className}`}
                        >
                          {fac.eliminated ? '已覆滅' : badge.label}
                        </span>
                      </div>

                      <div className="mt-2 space-y-1 text-[11px] text-slate-400">
                        <div>掌控據點：{heldCount} 座</div>
                        <div>指揮官人才分佈：{formatTalentProfile(fac.talentProfile)}</div>
                        {status === 'war_declared' && rel?.warStartsOnDay && (
                          <div className="text-amber-300">
                            將於第 {rel.warStartsOnDay} 日正式進入交戰狀態。
                          </div>
                        )}
                      </div>

                      {!fac.eliminated && status === 'peace' && campaign.phase === 'planning' && (
                        <div className="mt-2.5">
                          {confirming ? (
                            <div className="flex gap-2">
                              <button
                                id={`btn-confirm-war-${fac.id}`}
                                type="button"
                                onClick={() => {
                                  const ok = dispatchPlayerAction(
                                    { type: 'declare_war', targetFactionId: fac.id },
                                    `已向${fac.name}宣戰！明日（第 ${campaign.day + 1} 日）起可發動進攻。`
                                  );
                                  if (ok) setConfirmWarTargetId(null);
                                }}
                                className="flex-1 rounded bg-rose-500 py-1.5 text-[11px] font-bold text-white hover:bg-rose-400"
                              >
                                確認向{fac.name}宣戰
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmWarTargetId(null)}
                                className="rounded border border-slate-700 bg-slate-900 px-3 py-1.5 text-[11px] text-slate-300"
                              >
                                取消
                              </button>
                            </div>
                          ) : (
                            <button
                              id={`btn-declare-war-${fac.id}`}
                              type="button"
                              onClick={() => setConfirmWarTargetId(fac.id)}
                              className="w-full rounded border border-rose-500/45 bg-rose-500/15 py-1.5 text-[11px] font-semibold text-rose-200 hover:bg-rose-500/25"
                            >
                              正式宣戰（隔日生效）
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </aside>
      </div>

      {/* 戰前簡報彈窗（僅對玩家參與的戰鬥彈出；嚴格不顯示本場抽中的實際 AI 難度徽章） */}
      {nextPlayerBattle && (
        <div
          id="pre-battle-modal"
          className="fixed inset-0 z-40 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm"
        >
          {(() => {
            const atk = campaign.factions[nextPlayerBattle.attackerFactionId]!;
            const def = campaign.factions[nextPlayerBattle.defenderFactionId]!;
            const isPlayerDefender = nextPlayerBattle.defenderFactionId === playerFactionId;
            const enemy = isPlayerDefender ? atk : def;
            const setup = nextPlayerBattle.battleSetup;

            return (
              <div className="command-panel w-full max-w-xl rounded-2xl p-6">
                <div className="flex items-start justify-between gap-3 border-b border-slate-800 pb-3">
                  <div>
                    <div className="text-xs font-semibold text-amber-300">
                      第 {nextPlayerBattle.day} 日 ·{' '}
                      {nextPlayerBattle.kind === 'road_encounter' ? '野外道路遭遇戰' : '據點攻防戰'}
                    </div>
                    <h2 className="mt-0.5 text-xl font-bold text-slate-100">
                      {nextPlayerBattle.title}
                    </h2>
                  </div>
                  <span className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 font-mono text-xs text-slate-200">
                    {setup.dimensions.width}×{setup.dimensions.height} · 寬度 {setup.combatWidth}
                  </span>
                </div>

                <div className="mt-4 grid gap-3 sm:grid-cols-2">
                  <div className="rounded-xl border border-slate-800 bg-slate-950/65 p-3.5 text-xs">
                    <div className="flex items-center gap-2 font-bold text-slate-100">
                      <span
                        className="inline-block h-2.5 w-2.5 rounded-full"
                        style={{ backgroundColor: atk.color }}
                      />
                      攻方：{atk.name}
                    </div>
                    <div className="mt-1.5 text-slate-300">
                      投入兵力池：{setup.attackerPool.length} 支（最多上場{' '}
                      {Math.min(setup.combatWidth, setup.attackerPool.length)} 支）
                    </div>
                    <div className="mt-1 text-slate-400">
                      免費自帶旗手：{setup.freeFlagCount.attacker} 名
                    </div>
                  </div>

                  <div className="rounded-xl border border-slate-800 bg-slate-950/65 p-3.5 text-xs">
                    <div className="flex items-center gap-2 font-bold text-slate-100">
                      <span
                        className="inline-block h-2.5 w-2.5 rounded-full"
                        style={{ backgroundColor: def.color }}
                      />
                      守方：{def.name}
                    </div>
                    <div className="mt-1.5 text-slate-300">
                      守備兵力池：{setup.defenderPool.length} 支（最多上場{' '}
                      {Math.min(setup.combatWidth, setup.defenderPool.length)} 支）
                    </div>
                    <div className="mt-1 text-slate-400">
                      免費自帶旗手：{setup.freeFlagCount.defender} 名
                    </div>
                  </div>
                </div>

                {/* 敵方勢力人才分佈（不洩漏本場抽中之具體難度） */}
                <div className="mt-3 rounded-xl border border-slate-800 bg-slate-900/60 px-3.5 py-2.5 text-xs text-slate-300">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span>
                      敵方（{enemy.name}）指揮官人才分佈：
                      <strong className="text-amber-200">
                        {formatTalentProfile(enemy.talentProfile)}
                      </strong>
                    </span>
                    <span className="text-slate-400">回合上限 {setup.maxTurns}</span>
                  </div>
                </div>

                {/* 守方戰前棄守撤退選項 */}
                {isPlayerDefender && nextPlayerBattle.canDefenderPreRetreat && (
                  <div className="mt-4 rounded-xl border border-amber-400/40 bg-amber-500/10 p-3.5 text-xs">
                    <div className="font-bold text-amber-200">戰前戰略選項：棄守撤退保兵</div>
                    <p className="mt-1 text-slate-300">
                      放棄此據點並將全部守軍安全撤回相鄰友方據點（免於永久戰損）。
                    </p>
                    <div className="mt-2.5 flex flex-wrap items-center gap-2">
                      <select
                        value={chosenPreRetreatNodeId}
                        onChange={(e) => setChosenPreRetreatNodeId(e.target.value)}
                        className="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100"
                      >
                        {nextPlayerBattle.defenderRetreatOptions.map((id) => {
                          const n = campaign.strongholds[id];
                          return (
                            <option key={id} value={id}>
                              撤往：{n?.name ?? id}
                              {n?.facilities.includes('medical') ? '（有醫療站）' : ''}
                            </option>
                          );
                        })}
                      </select>
                      <button
                        id="btn-pre-battle-retreat"
                        type="button"
                        onClick={() => void handlePlayerPreRetreat(nextPlayerBattle)}
                        className="rounded-lg border border-amber-400/60 bg-amber-500/20 px-3 py-1.5 font-semibold text-amber-100 hover:bg-amber-500/35"
                      >
                        棄守並全員撤退
                      </button>
                    </div>
                  </div>
                )}

                <div className="mt-5 flex justify-end gap-3">
                  <button
                    id="btn-enter-tactical-battle"
                    type="button"
                    onClick={() => setActiveTacticalBattleId(nextPlayerBattle.id)}
                    className="w-full rounded-xl bg-amber-500 py-2.5 text-sm font-bold text-slate-950 shadow hover:bg-amber-400"
                  >
                    進入戰術戰場（挑兵與迷霧布陣）
                  </button>
                </div>
              </div>
            );
          })()}
        </div>
      )}

      {/* 戰役終局勝負畫面 */}
      {campaign.phase === 'game_over' && (
        <div
          id="campaign-gameover-modal"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/85 p-4 backdrop-blur-sm"
        >
          <div className="command-panel w-full max-w-lg rounded-2xl p-6 text-center">
            <div className="text-xs font-semibold tracking-wider text-amber-300">戰役終局</div>
            <h2 className="mt-1 text-2xl font-bold text-slate-100">
              {campaign.winnerFactionId === playerFactionId
                ? `${playerFaction.name} 稱霸邊境裂隙！`
                : `${campaign.factions[campaign.winnerFactionId ?? '']?.name ?? '敵對勢力'} 奪得最終勝利`}
            </h2>
            <p className="mt-2 text-xs text-slate-400">
              歷時 {campaign.day} 日 · 剩餘據點 {playerStrongholds.length} 座 · 存活兵力{' '}
              {playerUnits.length} 支 · 最終金庫 {playerFaction.gold} 金
            </p>
            <div className="mt-5 flex flex-wrap justify-center gap-3 text-xs">
              <button
                type="button"
                onClick={() => exportCampaignJsonFile(campaign)}
                className="rounded-lg border border-slate-700 bg-slate-900 px-4 py-2 text-slate-200 hover:border-slate-500"
              >
                匯出終局存檔
              </button>
              <button
                type="button"
                onClick={onStartNewCampaign}
                className="rounded-lg bg-amber-500 px-5 py-2 font-bold text-slate-950 hover:bg-amber-400"
              >
                開始新戰役
              </button>
              <button
                type="button"
                onClick={onReturnToTitle}
                className="rounded-lg border border-slate-700 bg-slate-900 px-4 py-2 text-slate-300 hover:border-amber-400/60"
              >
                返回標題頁
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
