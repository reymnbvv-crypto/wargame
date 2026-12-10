import { useCallback, useMemo, useRef, useState } from 'react';
import type {
  CampaignState,
  FacilityType,
  FactionId,
  MarchOrder,
  RoadCorridor,
  StrongholdNode,
  StrongholdType,
  WildernessTerrainType
} from '../contracts/index.ts';
import { STRONGHOLD_DEFS } from '../data/index.ts';

export interface OverworldMapProps {
  readonly state: CampaignState;
  readonly playerFactionId: FactionId;
  readonly visibleNodeIds: ReadonlySet<string>;
  readonly selectedNodeId: string | null;
  readonly onSelectNode: (nodeId: string) => void;
  /** 若處於派遣／改道選路模式，提供出發據點與目前已選路徑 */
  readonly routePlanning?: {
    readonly fromNodeId: string;
    readonly routeNodeIds: readonly string[];
    readonly validNextNodeIds: ReadonlySet<string>;
    readonly onPickNode: (nodeId: string) => void;
  } | null;
  readonly highlightedOrderId?: string | null;
  readonly onSelectMarchOrder?: (orderId: string) => void;
}

interface MapCamera {
  readonly x: number;
  readonly y: number;
  readonly scale: number;
}

const WORLD_W = 1000;
const WORLD_H = 640;
const MIN_SCALE = 0.72;
const MAX_SCALE = 2.4;

const DEFAULT_CAMERA: MapCamera = { x: 0, y: 0, scale: 1 };

const FACILITY_BADGE: Readonly<Record<FacilityType, { char: string; color: string }>> =
  Object.freeze({
    medical: { char: '醫', color: '#34d399' },
    barracks: { char: '徵', color: '#60a5fa' },
    watchtower: { char: '哨', color: '#fbbf24' }
  });

const WILDERNESS_STYLE: Readonly<
  Record<WildernessTerrainType, { stroke: string; dash?: string; label: string }>
> = Object.freeze({
  plain: { stroke: '#64748b', label: '平原古道' },
  forest: { stroke: '#4d7c5b', dash: '8 4', label: '林間暗徑' },
  mountain: { stroke: '#927255', dash: '4 4', label: '險峻山道' },
  river: { stroke: '#38bdf8', dash: '10 4 2 4', label: '河谷涉道' }
});

function clampCamera(cam: MapCamera): MapCamera {
  const scale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, cam.scale));
  const maxOffsetX = WORLD_W * 0.45 * scale;
  const maxOffsetY = WORLD_H * 0.45 * scale;
  return {
    scale,
    x: Math.max(-maxOffsetX, Math.min(maxOffsetX, cam.x)),
    y: Math.max(-maxOffsetY, Math.min(maxOffsetY, cam.y))
  };
}

function renderNodeShape(type: StrongholdType, r: number): string {
  switch (type) {
    case 'town': {
      // 八角要塞
      const pts: string[] = [];
      for (let i = 0; i < 8; i++) {
        const a = (Math.PI / 8) + (i * Math.PI) / 4;
        pts.push(`${(Math.cos(a) * r).toFixed(1)},${(Math.sin(a) * r).toFixed(1)}`);
      }
      return pts.join(' ');
    }
    case 'mine':
      // 礦脈菱形
      return `0,${-r * 1.15} ${r * 1.12},0 0,${r * 1.15} ${-r * 1.12},0`;
    case 'pass': {
      // 六角關堡
      const pts: string[] = [];
      for (let i = 0; i < 6; i++) {
        const a = (i * Math.PI) / 3;
        pts.push(`${(Math.cos(a) * r * 1.08).toFixed(1)},${(Math.sin(a) * r * 1.08).toFixed(1)}`);
      }
      return pts.join(' ');
    }
    case 'farm':
    default: {
      // 盾形農莊
      return `0,${-r} ${r},${-r * 0.35} ${r * 0.85},${r * 0.55} 0,${r * 1.08} ${-r * 0.85},${r * 0.55} ${-r},${-r * 0.35}`;
    }
  }
}

export function OverworldMap({
  state,
  playerFactionId,
  visibleNodeIds,
  selectedNodeId,
  onSelectNode,
  routePlanning = null,
  highlightedOrderId = null,
  onSelectMarchOrder
}: OverworldMapProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [camera, setCamera] = useState<MapCamera>(DEFAULT_CAMERA);
  const [hoveredRoad, setHoveredRoad] = useState<RoadCorridor | null>(null);
  const [isPanning, setIsPanning] = useState(false);

  const panStateRef = useRef<{
    active: boolean;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    moved: boolean;
  }>({ active: false, startX: 0, startY: 0, origX: 0, origY: 0, moved: false });
  const pinchRef = useRef<{ dist: number; scale: number } | null>(null);

  const strongholds = useMemo(() => Object.values(state.strongholds), [state.strongholds]);
  const roads = useMemo(() => Object.values(state.roads), [state.roads]);

  // 僅顯示玩家自己的行軍隊伍（嚴格遵守戰爭迷霧，不洩漏敵軍未動前之規劃指令）
  const playerOrders: readonly MarchOrder[] = useMemo(
    () => Object.values(state.marchOrders).filter((o) => o.factionId === playerFactionId),
    [state.marchOrders, playerFactionId]
  );

  const activeBattleNodeIds = useMemo(() => {
    const set = new Set<string>();
    for (const b of state.pendingBattles) {
      if (b.locationNodeId) set.add(b.locationNodeId);
    }
    return set;
  }, [state.pendingBattles]);

  const activeBattleRoadIds = useMemo(() => {
    const set = new Set<string>();
    for (const b of state.pendingBattles) {
      if (b.roadId) set.add(b.roadId);
    }
    return set;
  }, [state.pendingBattles]);

  const clientDeltaToWorld = useCallback((dx: number, dy: number) => {
    const svg = svgRef.current;
    if (!svg) return { wx: dx, wy: dy };
    const rect = svg.getBoundingClientRect();
    const scaleX = WORLD_W / Math.max(1, rect.width);
    const scaleY = WORLD_H / Math.max(1, rect.height);
    return { wx: dx * scaleX, wy: dy * scaleY };
  }, []);

  const zoomAtPoint = useCallback((nextScale: number, clientX: number, clientY: number) => {
    const svg = svgRef.current;
    if (!svg) {
      setCamera((prev) => clampCamera({ ...prev, scale: nextScale }));
      return;
    }
    const rect = svg.getBoundingClientRect();
    const px = ((clientX - rect.left) / Math.max(1, rect.width)) * WORLD_W;
    const py = ((clientY - rect.top) / Math.max(1, rect.height)) * WORLD_H;

    setCamera((prev) => {
      const clampedScale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, nextScale));
      const ratio = clampedScale / prev.scale;
      const worldX = (px - WORLD_W / 2 - prev.x) * ratio;
      const worldY = (py - WORLD_H / 2 - prev.y) * ratio;
      return clampCamera({
        scale: clampedScale,
        x: px - WORLD_W / 2 - worldX,
        y: py - WORLD_H / 2 - worldY
      });
    });
  }, []);

  const handleWheel = (ev: React.WheelEvent<SVGSVGElement>) => {
    ev.preventDefault();
    const factor = Math.exp(-ev.deltaY * 0.0014);
    zoomAtPoint(camera.scale * factor, ev.clientX, ev.clientY);
  };

  const handlePointerDown = (ev: React.MouseEvent<SVGSVGElement>) => {
    // 允許右鍵、中鍵，或在空白背景拖曳平移
    const targetTag = (ev.target as Element).tagName.toLowerCase();
    const isBackground = targetTag === 'svg' || targetTag === 'rect' || targetTag === 'path';
    if (ev.button === 2 || ev.button === 1 || (ev.button === 0 && isBackground)) {
      ev.preventDefault();
      panStateRef.current = {
        active: true,
        startX: ev.clientX,
        startY: ev.clientY,
        origX: camera.x,
        origY: camera.y,
        moved: false
      };
      setIsPanning(true);
    }
  };

  const handlePointerMove = (ev: React.MouseEvent<SVGSVGElement>) => {
    if (!panStateRef.current.active) return;
    const dx = ev.clientX - panStateRef.current.startX;
    const dy = ev.clientY - panStateRef.current.startY;
    if (Math.hypot(dx, dy) > 4) panStateRef.current.moved = true;
    const { wx, wy } = clientDeltaToWorld(dx, dy);
    setCamera((prev) =>
      clampCamera({
        ...prev,
        x: panStateRef.current.origX + wx,
        y: panStateRef.current.origY + wy
      })
    );
  };

  const handlePointerUp = () => {
    panStateRef.current.active = false;
    setIsPanning(false);
  };

  const handleTouchStart = (ev: React.TouchEvent<SVGSVGElement>) => {
    if (ev.touches.length === 1) {
      const t = ev.touches[0]!;
      panStateRef.current = {
        active: true,
        startX: t.clientX,
        startY: t.clientY,
        origX: camera.x,
        origY: camera.y,
        moved: false
      };
      pinchRef.current = null;
    } else if (ev.touches.length === 2) {
      const [a, b] = [ev.touches[0]!, ev.touches[1]!];
      pinchRef.current = {
        dist: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
        scale: camera.scale
      };
      panStateRef.current.active = false;
    }
  };

  const handleTouchMove = (ev: React.TouchEvent<SVGSVGElement>) => {
    if (ev.touches.length === 2 && pinchRef.current) {
      const [a, b] = [ev.touches[0]!, ev.touches[1]!];
      const dist = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
      const ratio = dist / Math.max(10, pinchRef.current.dist);
      const midX = (a.clientX + b.clientX) / 2;
      const midY = (a.clientY + b.clientY) / 2;
      zoomAtPoint(pinchRef.current.scale * ratio, midX, midY);
      return;
    }
    if (ev.touches.length === 1 && panStateRef.current.active) {
      const t = ev.touches[0]!;
      const dx = t.clientX - panStateRef.current.startX;
      const dy = t.clientY - panStateRef.current.startY;
      if (Math.hypot(dx, dy) > 6) {
        panStateRef.current.moved = true;
        const { wx, wy } = clientDeltaToWorld(dx, dy);
        setCamera((prev) =>
          clampCamera({
            ...prev,
            x: panStateRef.current.origX + wx,
            y: panStateRef.current.origY + wy
          })
        );
      }
    }
  };

  const handleTouchEnd = () => {
    panStateRef.current.active = false;
    pinchRef.current = null;
  };

  // 路徑規劃折線座標
  const planningSegments = useMemo(() => {
    if (!routePlanning) return [];
    const chain = [routePlanning.fromNodeId, ...routePlanning.routeNodeIds];
    const segs: {
      from: StrongholdNode;
      to: StrongholdNode;
      dayStep: number;
      isHostile: boolean;
    }[] = [];
    for (let i = 0; i < chain.length - 1; i++) {
      const from = state.strongholds[chain[i]!];
      const to = state.strongholds[chain[i + 1]!];
      if (from && to) {
        segs.push({
          from,
          to,
          dayStep: i + 1,
          isHostile: to.ownerFactionId !== playerFactionId
        });
      }
    }
    return segs;
  }, [routePlanning, state.strongholds, playerFactionId]);

  const transformAttr = `translate(${WORLD_W / 2 + camera.x} ${WORLD_H / 2 + camera.y}) scale(${camera.scale}) translate(${-WORLD_W / 2} ${-WORLD_H / 2})`;

  return (
    <div className="relative h-[500px] w-full overflow-hidden rounded-xl border border-slate-800/90 bg-[#080d14] lg:h-[calc(100vh-160px)] lg:min-h-[480px] lg:max-h-[680px]">
      <svg
        id="overworld-svg-map"
        ref={svgRef}
        viewBox={`0 0 ${WORLD_W} ${WORLD_H}`}
        preserveAspectRatio="xMidYMid meet"
        onContextMenu={(e) => e.preventDefault()}
        onWheel={handleWheel}
        onMouseDown={handlePointerDown}
        onMouseMove={handlePointerMove}
        onMouseUp={handlePointerUp}
        onMouseLeave={handlePointerUp}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        className={`h-full w-full touch-none select-none ${
          isPanning ? 'cursor-grabbing' : routePlanning ? 'cursor-pointer' : 'cursor-grab'
        }`}
      >
        <defs>
          <radialGradient id="ovMapBg" cx="50%" cy="48%" r="65%">
            <stop offset="0%" stopColor="#162233" />
            <stop offset="65%" stopColor="#0d1522" />
            <stop offset="100%" stopColor="#070b12" />
          </radialGradient>
          <linearGradient id="riverBand" x1="0%" y1="100%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="#0ea5e9" stopOpacity="0.06" />
            <stop offset="50%" stopColor="#38bdf8" stopOpacity="0.13" />
            <stop offset="100%" stopColor="#0284c7" stopOpacity="0.05" />
          </linearGradient>
          <pattern
            id="fogHatch"
            width="8"
            height="8"
            patternUnits="userSpaceOnUse"
            patternTransform="rotate(45)"
          >
            <line x1="0" y1="0" x2="0" y2="8" stroke="#020617" strokeWidth="3" strokeOpacity="0.55" />
          </pattern>
          <marker
            id="arrow-friendly"
            viewBox="0 0 10 10"
            refX="8"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto-start-reverse"
          >
            <path d="M 0 1 L 10 5 L 0 9 z" fill="#38bdf8" />
          </marker>
          <marker
            id="arrow-hostile"
            viewBox="0 0 10 10"
            refX="8"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto-start-reverse"
          >
            <path d="M 0 1 L 10 5 L 0 9 z" fill="#f59e0b" />
          </marker>
          <marker
            id="arrow-plan"
            viewBox="0 0 10 10"
            refX="8"
            refY="5"
            markerWidth="6.5"
            markerHeight="6.5"
            orient="auto-start-reverse"
          >
            <path d="M 0 1 L 10 5 L 0 9 z" fill="#fde047" />
          </marker>
        </defs>

        <rect width={WORLD_W} height={WORLD_H} fill="url(#ovMapBg)" />

        <g transform={transformAttr}>
          {/* 戰略底圖地形輪廓（河谷裂隙、南北山脊等高線，純氛圍輔助判讀） */}
          <path
            d="M 40 470 Q 240 420 420 350 T 880 265 L 960 300 Q 740 355 520 420 T 60 520 Z"
            fill="url(#riverBand)"
          />
          <path
            d="M 110 175 Q 320 95 570 120 T 915 160"
            fill="none"
            stroke="#94a3b8"
            strokeOpacity="0.08"
            strokeWidth="2"
            strokeDasharray="10 8"
          />
          <path
            d="M 85 575 Q 360 510 640 535 T 930 465"
            fill="none"
            stroke="#94a3b8"
            strokeOpacity="0.08"
            strokeWidth="2"
            strokeDasharray="10 8"
          />

          {/* 網狀道路與野外途經點 */}
          {roads.map((road) => {
            const a = state.strongholds[road.fromNodeId];
            const b = state.strongholds[road.toNodeId];
            if (!a || !b) return null;
            const style = WILDERNESS_STYLE[road.wildernessTerrain];
            const mx = (a.pos.x + b.pos.x) / 2;
            const my = (a.pos.y + b.pos.y) / 2;
            const isHovered = hoveredRoad?.id === road.id;
            const hasBattle = activeBattleRoadIds.has(road.id);
            const bothVisible = visibleNodeIds.has(a.id) || visibleNodeIds.has(b.id);

            return (
              <g
                key={road.id}
                onMouseEnter={() => setHoveredRoad(road)}
                onMouseLeave={() => setHoveredRoad((prev) => (prev?.id === road.id ? null : prev))}
                className="cursor-help"
              >
                {/* 寬透明命中線方便滑鼠檢視途經點 */}
                <line
                  x1={a.pos.x}
                  y1={a.pos.y}
                  x2={b.pos.x}
                  y2={b.pos.y}
                  stroke="transparent"
                  strokeWidth="16"
                />
                <line
                  x1={a.pos.x}
                  y1={a.pos.y}
                  x2={b.pos.x}
                  y2={b.pos.y}
                  stroke={hasBattle ? '#f43f5e' : isHovered ? '#e2e8f0' : style.stroke}
                  strokeWidth={hasBattle ? 4 : isHovered ? 3.2 : 2.3}
                  strokeOpacity={bothVisible ? 0.85 : 0.35}
                  strokeDasharray={style.dash}
                />
                <circle
                  cx={mx}
                  cy={my}
                  r={isHovered || hasBattle ? 5.5 : 3.5}
                  fill={hasBattle ? '#f43f5e' : '#0f172a'}
                  stroke={isHovered ? '#fde047' : style.stroke}
                  strokeWidth="1.8"
                  opacity={bothVisible ? 0.95 : 0.45}
                />
              </g>
            );
          })}

          {/* 玩家已排定之行軍命令箭頭（含多日續行虛線） */}
          {playerOrders.map((order) => {
            const chain = [order.fromNodeId, order.nextNodeId, ...order.remainingRoute];
            const isHighlighted = highlightedOrderId === order.id;
            const firstFrom = state.strongholds[order.fromNodeId];
            const firstTo = state.strongholds[order.nextNodeId];
            if (!firstFrom || !firstTo) return null;
            const finalNode = state.strongholds[chain[chain.length - 1]!];
            const isHostile = finalNode ? finalNode.ownerFactionId !== playerFactionId : false;

            return (
              <g
                key={order.id}
                onClick={(ev) => {
                  ev.stopPropagation();
                  onSelectMarchOrder?.(order.id);
                }}
                className="cursor-pointer"
              >
                {chain.slice(0, -1).map((fromId, idx) => {
                  const p1 = state.strongholds[fromId];
                  const p2 = state.strongholds[chain[idx + 1]!];
                  if (!p1 || !p2) return null;
                  const dx = p2.pos.x - p1.pos.x;
                  const dy = p2.pos.y - p1.pos.y;
                  const len = Math.max(1, Math.hypot(dx, dy));
                  const ux = dx / len;
                  const uy = dy / len;
                  const sx = p1.pos.x + ux * 24;
                  const sy = p1.pos.y + uy * 24;
                  const ex = p2.pos.x - ux * 28;
                  const ey = p2.pos.y - uy * 28;
                  const segHostile = p2.ownerFactionId !== playerFactionId;
                  return (
                    <line
                      key={`${order.id}_${idx}`}
                      x1={sx}
                      y1={sy}
                      x2={ex}
                      y2={ey}
                      stroke={segHostile ? '#f59e0b' : '#38bdf8'}
                      strokeWidth={isHighlighted ? 4.5 : idx === 0 ? 3.5 : 2.5}
                      strokeOpacity={idx === 0 ? 0.95 : 0.6}
                      strokeDasharray={idx === 0 ? '8 4' : '4 5'}
                      markerEnd={segHostile ? 'url(#arrow-hostile)' : 'url(#arrow-friendly)'}
                    />
                  );
                })}
                {/* 行軍兵力標籤膠囊 */}
                <g
                  transform={`translate(${(firstFrom.pos.x + firstTo.pos.x) / 2}, ${(firstFrom.pos.y + firstTo.pos.y) / 2 - 12})`}
                >
                  <rect
                    x="-22"
                    y="-10"
                    width="44"
                    height="18"
                    rx="9"
                    fill="#0f172a"
                    stroke={isHighlighted ? '#fde047' : isHostile ? '#f59e0b' : '#38bdf8'}
                    strokeWidth="1.5"
                  />
                  <text
                    x="0"
                    y="3"
                    textAnchor="middle"
                    fontSize="10"
                    fontWeight="700"
                    fill={isHostile ? '#fde68a' : '#bae6fd'}
                  >
                    {isHostile ? '攻' : '援'} {order.unitIds.length}
                  </text>
                </g>
              </g>
            );
          })}

          {/* 互動選路預覽（多日規劃路徑） */}
          {planningSegments.map((seg) => {
            const dx = seg.to.pos.x - seg.from.pos.x;
            const dy = seg.to.pos.y - seg.from.pos.y;
            const len = Math.max(1, Math.hypot(dx, dy));
            const ux = dx / len;
            const uy = dy / len;
            return (
              <g key={`plan_${seg.dayStep}`} className="pointer-events-none">
                <line
                  x1={seg.from.pos.x + ux * 24}
                  y1={seg.from.pos.y + uy * 24}
                  x2={seg.to.pos.x - ux * 29}
                  y2={seg.to.pos.y - uy * 29}
                  stroke="#fde047"
                  strokeWidth="4.2"
                  strokeDasharray="7 4"
                  markerEnd="url(#arrow-plan)"
                />
                <g
                  transform={`translate(${(seg.from.pos.x + seg.to.pos.x) / 2}, ${(seg.from.pos.y + seg.to.pos.y) / 2 + 12})`}
                >
                  <rect
                    x="-20"
                    y="-9"
                    width="40"
                    height="17"
                    rx="8"
                    fill="#422006"
                    stroke="#fde047"
                    strokeWidth="1.2"
                  />
                  <text
                    x="0"
                    y="3"
                    textAnchor="middle"
                    fontSize="9.5"
                    fontWeight="700"
                    fill="#fef08a"
                  >
                    第{seg.dayStep}日
                  </text>
                </g>
              </g>
            );
          })}

          {/* 據點節點（嚴格遵守偵察迷霧） */}
          {strongholds.map((node) => {
            const owner = state.factions[node.ownerFactionId];
            const isVisible = visibleNodeIds.has(node.id);
            const isOwn = node.ownerFactionId === playerFactionId;
            const isSelected = selectedNodeId === node.id;
            const isCapital = owner?.capitalNodeId === node.id;
            const hasBattle = activeBattleNodeIds.has(node.id);
            const isRouteOrigin = routePlanning?.fromNodeId === node.id;
            const isValidRouteStep = routePlanning?.validNextNodeIds.has(node.id) ?? false;
            const isInPlannedRoute = routePlanning?.routeNodeIds.includes(node.id) ?? false;

            const fillColor = owner?.color ?? '#94a3b8';
            const radius = node.strongholdType === 'town' ? 23 : 20;
            const garrisonCount = node.garrisonUnitIds.length;
            const woundedCount = isVisible
              ? node.garrisonUnitIds.filter((uid) => {
                  const u = state.units[uid];
                  return u && u.hp < u.maxHp;
                }).length
              : 0;
            const marchingOutCount = isOwn
              ? node.garrisonUnitIds.filter((uid) => state.units[uid]?.activeOrderId !== null)
                  .length
              : 0;
            const hasWatchtower = isVisible && node.facilities.includes('watchtower');

            return (
              <g
                key={node.id}
                id={`map-node-${node.id}`}
                transform={`translate(${node.pos.x}, ${node.pos.y})`}
                onClick={(ev) => {
                  ev.stopPropagation();
                  if (routePlanning) {
                    routePlanning.onPickNode(node.id);
                  } else {
                    onSelectNode(node.id);
                  }
                }}
                className="cursor-pointer"
              >
                {/* 我方瞭望哨偵察光圈 */}
                {isOwn && hasWatchtower && (
                  <circle
                    r={radius + 17}
                    fill="none"
                    stroke="#fbbf24"
                    strokeOpacity="0.22"
                    strokeWidth="1.5"
                    strokeDasharray="4 4"
                  />
                )}

                {/* 選路模式可點擊目標提示環 */}
                {isValidRouteStep && (
                  <circle
                    r={radius + 12}
                    fill="rgba(250, 204, 21, 0.08)"
                    stroke="#fde047"
                    strokeWidth="2.2"
                    strokeDasharray="5 3"
                  />
                )}

                {/* 當前選中或出征起點外環 */}
                {(isSelected || isRouteOrigin || isInPlannedRoute) && (
                  <circle
                    r={radius + 9}
                    fill="none"
                    stroke={isInPlannedRoute ? '#fde047' : '#f8fafc'}
                    strokeWidth="2.4"
                    strokeDasharray={isSelected && !isInPlannedRoute ? '6 3' : undefined}
                  />
                )}

                {/* 待決戰場警示環 */}
                {hasBattle && (
                  <circle
                    r={radius + 14}
                    fill="rgba(244, 63, 94, 0.14)"
                    stroke="#f43f5e"
                    strokeWidth="2.5"
                  />
                )}

                {/* 據點主徽章多邊形 */}
                <polygon
                  points={renderNodeShape(node.strongholdType, radius)}
                  fill={isVisible ? '#0f172a' : '#090d14'}
                  stroke={fillColor}
                  strokeOpacity={isVisible ? 1 : 0.55}
                  strokeWidth={isSelected ? 4 : 3}
                />

                {/* 迷霧未探明斜線遮罩 */}
                {!isVisible && (
                  <polygon
                    points={renderNodeShape(node.strongholdType, radius - 2)}
                    fill="url(#fogHatch)"
                  />
                )}

                {/* 首都金冠標記 */}
                {isCapital && (
                  <polygon
                    points="-7,-27 -4,-21 0,-26 4,-21 7,-27 6,-18 -6,-18"
                    fill="#fbbf24"
                    stroke="#0f172a"
                    strokeWidth="1"
                  />
                )}

                {/* 據點類型字樣 */}
                <text
                  y="4"
                  textAnchor="middle"
                  fontSize="11"
                  fontWeight="700"
                  fill={isVisible ? '#f8fafc' : '#94a3b8'}
                >
                  {STRONGHOLD_DEFS[node.strongholdType].name}
                </text>

                {/* 右上角駐軍數徽章（迷霧外顯示 ?） */}
                <g transform={`translate(${radius - 2}, ${-radius + 2})`}>
                  <circle
                    r="11"
                    fill={isVisible ? '#0f172a' : '#1e293b'}
                    stroke={isVisible ? fillColor : '#475569'}
                    strokeWidth="1.8"
                  />
                  <text
                    y="3.5"
                    textAnchor="middle"
                    fontSize="10"
                    fontWeight="800"
                    fill={isVisible ? '#f8fafc' : '#94a3b8'}
                  >
                    {isVisible ? garrisonCount : '?'}
                  </text>
                  {woundedCount > 0 && (
                    <circle cx="8" cy="-7" r="3.5" fill="#fb923c" stroke="#0f172a" strokeWidth="1" />
                  )}
                </g>

                {/* 左上角己方待命／已派軍提醒 */}
                {isOwn && marchingOutCount > 0 && (
                  <g transform={`translate(${-radius + 2}, ${-radius + 2})`}>
                    <circle r="8.5" fill="#0c4a6e" stroke="#38bdf8" strokeWidth="1.4" />
                    <text y="3" textAnchor="middle" fontSize="8.5" fontWeight="700" fill="#e0f2fe">
                      ↗{marchingOutCount}
                    </text>
                  </g>
                )}

                {/* 據點名稱與等級標籤 */}
                <g transform={`translate(0, ${radius + 17})`}>
                  <rect
                    x="-46"
                    y="-10"
                    width="92"
                    height="17"
                    rx="4"
                    fill="#090e16"
                    fillOpacity="0.86"
                    stroke={isSelected ? '#fde047' : '#1e293b'}
                    strokeWidth="1"
                  />
                  <text
                    y="2.5"
                    textAnchor="middle"
                    fontSize="11"
                    fontWeight="600"
                    fill={isVisible ? '#e2e8f0' : '#94a3b8'}
                  >
                    {node.name}
                    {isVisible ? ` Lv.${node.economyLevel}` : ''}
                  </text>
                </g>

                {/* 可見據點之設施小徽章（醫／徵／哨） */}
                {isVisible && node.facilities.length > 0 && (
                  <g transform={`translate(0, ${radius + 32})`}>
                    {node.facilities.map((fac, idx) => {
                      const badge = FACILITY_BADGE[fac];
                      const offsetX = (idx - (node.facilities.length - 1) / 2) * 18;
                      return (
                        <g key={fac} transform={`translate(${offsetX}, 0)`}>
                          <rect
                            x="-7.5"
                            y="-7"
                            width="15"
                            height="14"
                            rx="3"
                            fill="#0f172a"
                            stroke={badge.color}
                            strokeWidth="1.1"
                          />
                          <text
                            y="3"
                            textAnchor="middle"
                            fontSize="8.5"
                            fontWeight="700"
                            fill={badge.color}
                          >
                            {badge.char}
                          </text>
                        </g>
                      );
                    })}
                  </g>
                )}
              </g>
            );
          })}
        </g>
      </svg>

      {/* 左上角：選路模式導引條 / 道路懸停資訊 */}
      <div className="pointer-events-none absolute top-3 left-3 flex flex-col gap-2">
        {routePlanning && (
          <div className="rounded-lg border border-amber-400/60 bg-amber-950/90 px-3 py-1.5 text-xs font-medium text-amber-100 shadow-lg backdrop-blur">
            選路模式：點擊地圖上亮黃圈據點串接行軍路徑（可經我方據點跨日遠征，或直接點選最終目標）
          </div>
        )}
        {hoveredRoad && (
          <div className="rounded-lg border border-slate-700/80 bg-slate-950/90 px-3 py-1.5 text-xs text-slate-200 shadow-lg backdrop-blur">
            <span className="font-semibold text-amber-300">{hoveredRoad.wildernessName}</span>
            <span className="mx-1.5 text-slate-500">·</span>
            <span>{WILDERNESS_STYLE[hoveredRoad.wildernessTerrain].label}</span>
            <span className="mx-1.5 text-slate-500">·</span>
            <span className="text-slate-400">
              遭遇戰 {hoveredRoad.encounterBattleConfig.dimensions.width}×
              {hoveredRoad.encounterBattleConfig.dimensions.height}（寬度{' '}
              {hoveredRoad.encounterBattleConfig.combatWidth}）
            </span>
          </div>
        )}
      </div>

      {/* 左下角：勢力與迷霧圖例 */}
      <div className="pointer-events-none absolute bottom-3 left-3 flex flex-wrap items-center gap-3 rounded-lg border border-slate-800/90 bg-slate-950/88 px-3 py-1.5 text-[11px] text-slate-300 backdrop-blur">
        {Object.values(state.factions).map((f) => (
          <span key={f.id} className="flex items-center gap-1.5">
            <span
              className="inline-block h-2.5 w-2.5 rounded-full"
              style={{ backgroundColor: f.color }}
            />
            <span className={f.eliminated ? 'text-slate-500 line-through' : ''}>{f.name}</span>
          </span>
        ))}
        <span className="text-slate-600">|</span>
        <span className="text-slate-400">斜紋 ? = 偵察迷霧外</span>
      </div>

      {/* 右下角：縮放與重置鏡頭按鈕 */}
      <div className="absolute right-3 bottom-3 flex items-center gap-1 rounded-lg border border-slate-700/80 bg-slate-950/90 p-1 text-xs backdrop-blur">
        <button
          id="overworld-zoom-out"
          type="button"
          onClick={() => setCamera((c) => clampCamera({ ...c, scale: c.scale / 1.2 }))}
          className="rounded px-2 py-1 text-slate-200 hover:bg-slate-800"
          title="縮小地圖"
        >
          −
        </button>
        <span className="w-11 text-center font-mono text-[11px] text-slate-300">
          {Math.round(camera.scale * 100)}%
        </span>
        <button
          id="overworld-zoom-in"
          type="button"
          onClick={() => setCamera((c) => clampCamera({ ...c, scale: c.scale * 1.2 }))}
          className="rounded px-2 py-1 text-slate-200 hover:bg-slate-800"
          title="放大地圖"
        >
          +
        </button>
        <button
          id="overworld-reset-cam"
          type="button"
          onClick={() => setCamera(DEFAULT_CAMERA)}
          className="rounded border-l border-slate-800 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-800 hover:text-amber-200"
        >
          置中
        </button>
      </div>
    </div>
  );
}
