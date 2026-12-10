import type {
  BattleSide,
  BoardDimensions,
  CombatPreview,
  DeploymentZone,
  GridCoord,
  ReachableTile,
  TacticalUnit,
  TerrainCell,
  VisionData
} from '../contracts/index.ts';
import { UNIT_DEFS } from '../data/index.ts';

/**
 * 全新 2D Canvas 戰術戰場渲染與鏡頭模組
 *
 * 支援 10×10～20×20 任意矩形非對稱地圖、水域／高地／樹林／平地程序繪製、
 * 嚴格迷霧零洩密遮蔽（含未探明林地）、右鍵拖曳平移與滾輪游標中心縮放。
 */

export const BASE_TILE_PX = 52;
export const BOARD_MARGIN_PX = 34;
export const CAMERA_MIN_ZOOM = 0.55;
export const CAMERA_MAX_ZOOM = 2.8;

export interface Board2DCamera {
  /** 畫布中心在世界像素空間中的偏移（未縮放座標原點為棋盤左上角） */
  readonly offsetX: number;
  readonly offsetY: number;
  readonly zoom: number;
}

export interface ViewportSize {
  readonly width: number;
  readonly height: number;
}

export interface StagedMoveOverlay {
  readonly unitId: string;
  readonly path: readonly GridCoord[];
  readonly dest: GridCoord;
  readonly validTargetIds: readonly string[];
  readonly isChargeReady: boolean;
}

export interface HoverCombatTooltip {
  readonly targetCoord: GridCoord;
  readonly preview: CombatPreview;
}

export interface Board2DRenderScene {
  readonly dimensions: BoardDimensions;
  readonly map: readonly (readonly TerrainCell[])[];
  readonly deploymentZones: Readonly<Record<BattleSide, DeploymentZone>>;
  readonly phase: 'deployment' | 'battle' | 'finished';
  /** 目前呈現視角：'omniscient' 僅限沙盒觀戰模式，其餘嚴格遵守 vision 迷霧 */
  readonly perspective: BattleSide | 'omniscient';
  readonly activeSide: BattleSide;
  /** 僅於非 omniscient 時用來繪製迷霧與未探明林地 */
  readonly vision: VisionData | null;
  /** 已由迷霧邊界過濾完成之可見單位（渲染器絕不接收隱藏敵軍） */
  readonly units: readonly TacticalUnit[];
  readonly selectedUnitId: string | null;
  readonly hoveredCell: GridCoord | null;
  readonly reachable: ReadonlyMap<string, ReachableTile>;
  readonly validAttackTargetIds: ReadonlySet<string>;
  readonly stagedMove: StagedMoveOverlay | null;
  readonly hoverPath: readonly GridCoord[] | null;
  readonly hoverPathCost: number | null;
  readonly hoverPathCharge: boolean;
  readonly combatTooltip: HoverCombatTooltip | null;
  readonly canRetreatUnitIds: ReadonlySet<string>;
  /** 布陣階段待擺放預覽提示 */
  readonly deploymentActiveSide: BattleSide | null;
  readonly showGridCoords: boolean;
  readonly animationTimeMs: number;
}

export function getWorldBounds(dimensions: BoardDimensions): ViewportSize {
  return {
    width: dimensions.width * BASE_TILE_PX + BOARD_MARGIN_PX * 2,
    height: dimensions.height * BASE_TILE_PX + BOARD_MARGIN_PX * 2
  };
}

/** 計算將任意矩形棋盤完整置中放入視窗的初始鏡頭 */
export function createFitCamera(
  dimensions: BoardDimensions,
  viewport: ViewportSize
): Board2DCamera {
  const world = getWorldBounds(dimensions);
  const safeW = Math.max(120, viewport.width);
  const safeH = Math.max(120, viewport.height);
  const fitZoom = Math.min((safeW - 24) / world.width, (safeH - 24) / world.height);
  const zoom = clampZoom(Math.min(1.25, fitZoom));
  return {
    offsetX: (safeW - world.width * zoom) / 2,
    offsetY: (safeH - world.height * zoom) / 2,
    zoom
  };
}

export function clampZoom(zoom: number): number {
  return Math.max(CAMERA_MIN_ZOOM, Math.min(CAMERA_MAX_ZOOM, zoom));
}

/** 將鏡頭限制在合理可見範圍內，避免右鍵拖曳把整張棋盤拖飛 */
export function clampCamera(
  camera: Board2DCamera,
  dimensions: BoardDimensions,
  viewport: ViewportSize
): Board2DCamera {
  const world = getWorldBounds(dimensions);
  const scaledW = world.width * camera.zoom;
  const scaledH = world.height * camera.zoom;
  const padX = Math.min(viewport.width * 0.35, 160);
  const padY = Math.min(viewport.height * 0.35, 160);

  const minX = viewport.width - scaledW - padX;
  const maxX = padX;
  const minY = viewport.height - scaledH - padY;
  const maxY = padY;

  const offsetX =
    scaledW <= viewport.width
      ? Math.max(minX, Math.min(maxX, camera.offsetX))
      : Math.max(viewport.width - scaledW - padX, Math.min(padX, camera.offsetX));
  const offsetY =
    scaledH <= viewport.height
      ? Math.max(minY, Math.min(maxY, camera.offsetY))
      : Math.max(viewport.height - scaledH - padY, Math.min(padY, camera.offsetY));

  return { offsetX, offsetY, zoom: camera.zoom };
}

/** 以游標螢幕座標 (anchorX, anchorY) 為中心縮放，保持游標指著的世界點不動 */
export function zoomCameraAt(
  camera: Board2DCamera,
  nextZoomRaw: number,
  anchorX: number,
  anchorY: number,
  dimensions: BoardDimensions,
  viewport: ViewportSize
): Board2DCamera {
  const nextZoom = clampZoom(nextZoomRaw);
  const worldX = (anchorX - camera.offsetX) / camera.zoom;
  const worldY = (anchorY - camera.offsetY) / camera.zoom;
  const next: Board2DCamera = {
    offsetX: anchorX - worldX * nextZoom,
    offsetY: anchorY - worldY * nextZoom,
    zoom: nextZoom
  };
  return clampCamera(next, dimensions, viewport);
}

export function panCamera(
  camera: Board2DCamera,
  deltaX: number,
  deltaY: number,
  dimensions: BoardDimensions,
  viewport: ViewportSize
): Board2DCamera {
  return clampCamera(
    {
      offsetX: camera.offsetX + deltaX,
      offsetY: camera.offsetY + deltaY,
      zoom: camera.zoom
    },
    dimensions,
    viewport
  );
}

/** 將畫布內 CSS 像素座標反算為棋盤格座標，超出範圍回傳 null */
export function screenToCell(
  screenX: number,
  screenY: number,
  camera: Board2DCamera,
  dimensions: BoardDimensions
): GridCoord | null {
  const worldX = (screenX - camera.offsetX) / camera.zoom - BOARD_MARGIN_PX;
  const worldY = (screenY - camera.offsetY) / camera.zoom - BOARD_MARGIN_PX;
  const x = Math.floor(worldX / BASE_TILE_PX);
  const y = Math.floor(worldY / BASE_TILE_PX);
  if (x < 0 || x >= dimensions.width || y < 0 || y >= dimensions.height) return null;
  return { x, y };
}

export function cellCenterToWorld(coord: GridCoord): { x: number; y: number } {
  return {
    x: BOARD_MARGIN_PX + (coord.x + 0.5) * BASE_TILE_PX,
    y: BOARD_MARGIN_PX + (coord.y + 0.5) * BASE_TILE_PX
  };
}

function tileHash(x: number, y: number): number {
  let h = (x * 374761393 + y * 668265263) ^ 0x5bf03635;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function hasFlagAuraVisible(unit: TacticalUnit, units: readonly TacticalUnit[]): boolean {
  if (unit.type === 'flag') return false;
  return units.some(
    (other) =>
      other.alive &&
      !other.retreated &&
      other.side === unit.side &&
      other.type === 'flag' &&
      Math.abs(other.x - unit.x) + Math.abs(other.y - unit.y) >= 1 &&
      Math.abs(other.x - unit.x) + Math.abs(other.y - unit.y) <= 2
  );
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function drawTerrainTile(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  cell: TerrainCell,
  px: number,
  py: number,
  size: number,
  timeSec: number
): void {
  const h = tileHash(x, y);

  if (cell.terrain === 'plain') {
    const shade = Math.round((h - 0.5) * 8);
    ctx.fillStyle = `rgb(${55 + shade}, ${72 + shade}, ${54 + shade})`;
    ctx.fillRect(px, py, size, size);

    // 細緻草叢點綴
    ctx.fillStyle = 'rgba(136, 170, 114, 0.16)';
    const gx = px + 10 + h * 26;
    const gy = py + 12 + tileHash(y + 11, x + 7) * 26;
    ctx.fillRect(gx, gy, 3, 2);
    ctx.fillRect(gx + 5, gy + 3, 2, 2);
    return;
  }

  if (cell.terrain === 'hill') {
    // 岩土基座 + 層次等高線
    ctx.fillStyle = '#5c4e3c';
    ctx.fillRect(px, py, size, size);

    // 東南側坡面陰影
    ctx.fillStyle = 'rgba(22, 16, 10, 0.34)';
    ctx.fillRect(px + 3, py + size - 7, size - 3, 7);
    ctx.fillRect(px + size - 7, py + 3, 7, size - 3);

    // 高地台面
    drawRoundedRect(ctx, px + 4, py + 4, size - 10, size - 10, 6);
    ctx.fillStyle = '#8b7655';
    ctx.fill();
    ctx.strokeStyle = 'rgba(232, 206, 158, 0.45)';
    ctx.lineWidth = 1.2;
    ctx.stroke();

    // 內圈等高紋與小山標記
    drawRoundedRect(ctx, px + 10, py + 10, size - 22, size - 22, 4);
    ctx.strokeStyle = 'rgba(255, 238, 205, 0.22)';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = 'rgba(248, 232, 198, 0.58)';
    ctx.beginPath();
    ctx.moveTo(px + size * 0.46, py + 14);
    ctx.lineTo(px + size * 0.46 - 5, py + 22);
    ctx.lineTo(px + size * 0.46 + 5, py + 22);
    ctx.closePath();
    ctx.fill();
    return;
  }

  if (cell.terrain === 'forest') {
    ctx.fillStyle = '#253c2e';
    ctx.fillRect(px, py, size, size);

    // 多層松林樹冠剪影（確保即使疊加迷霧也能辨認森林地形）
    const trees = [
      { ox: 0.3, oy: 0.36, r: 10 },
      { ox: 0.68, oy: 0.38, r: 9.5 },
      { ox: 0.5, oy: 0.66, r: 11 }
    ];
    for (const t of trees) {
      const tx = px + t.ox * size + (h - 0.5) * 3;
      const ty = py + t.oy * size;
      ctx.fillStyle = 'rgba(7, 17, 12, 0.45)';
      ctx.beginPath();
      ctx.arc(tx + 2, ty + 2.5, t.r, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#2f6544';
      ctx.beginPath();
      ctx.arc(tx, ty, t.r, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#458a5d';
      ctx.beginPath();
      ctx.arc(tx - 2, ty - 2, t.r * 0.55, 0, Math.PI * 2);
      ctx.fill();
    }
    return;
  }

  // water 水域（淺灘河道：沙岸緣＋微動水波紋，清楚傳達「可涉水但暴露減防」）
  ctx.fillStyle = '#184b63';
  ctx.fillRect(px, py, size, size);

  ctx.fillStyle = 'rgba(56, 189, 248, 0.16)';
  ctx.fillRect(px + 2, py + 2, size - 4, size - 4);

  const waveShift = Math.sin(timeSec * 1.9 + x * 0.8 + y * 0.5) * 2.2;
  ctx.strokeStyle = 'rgba(186, 230, 253, 0.45)';
  ctx.lineWidth = 1.4;
  for (let row = 0; row < 3; row++) {
    const wy = py + 12 + row * 14;
    const wx = px + 8 + ((row % 2) * 5) + waveShift;
    ctx.beginPath();
    ctx.moveTo(wx, wy);
    ctx.quadraticCurveTo(wx + 8, wy - 3, wx + 16, wy);
    ctx.quadraticCurveTo(wx + 24, wy + 3, wx + 32, wy);
    ctx.stroke();
  }
}

function drawFogTile(
  ctx: CanvasRenderingContext2D,
  px: number,
  py: number,
  size: number,
  isUnrevealedForest: boolean
): void {
  ctx.fillStyle = isUnrevealedForest ? 'rgba(9, 15, 24, 0.58)' : 'rgba(7, 11, 18, 0.68)';
  ctx.fillRect(px, py, size, size);

  // 細斜紋戰術迷霧罩
  ctx.save();
  ctx.beginPath();
  ctx.rect(px, py, size, size);
  ctx.clip();
  ctx.strokeStyle = isUnrevealedForest
    ? 'rgba(125, 168, 145, 0.16)'
    : 'rgba(148, 163, 184, 0.11)';
  ctx.lineWidth = 1;
  for (let d = -size; d < size * 2; d += 10) {
    ctx.beginPath();
    ctx.moveTo(px + d, py);
    ctx.lineTo(px + d + size, py + size);
    ctx.stroke();
  }
  ctx.restore();
}

function drawUnitToken(
  ctx: CanvasRenderingContext2D,
  unit: TacticalUnit,
  cx: number,
  cy: number,
  scene: Board2DRenderScene,
  isGhost = false
): void {
  const def = UNIT_DEFS[unit.type];
  const isAttacker = unit.side === 'attacker';
  const isSelected = !isGhost && scene.selectedUnitId === unit.id;
  const isTarget = !isGhost && scene.validAttackTargetIds.has(unit.id);
  const canRetreat = !isGhost && scene.canRetreatUnitIds.has(unit.id);
  const aura = hasFlagAuraVisible(unit, scene.units);
  const standingWater = scene.map[unit.y]?.[unit.x]?.terrain === 'water';

  ctx.save();
  if (isGhost) ctx.globalAlpha = 0.72;

  const radius = unit.isFreeFlag ? 17 : 18.5;

  // 選取光環
  if (isSelected) {
    ctx.strokeStyle = '#fbbf24';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(cx, cy, radius + 4.5, 0, Math.PI * 2);
    ctx.stroke();
  }

  // 可攻擊目標鎖定外框
  if (isTarget) {
    ctx.strokeStyle = '#fb7185';
    ctx.lineWidth = 2.6;
    ctx.setLineDash([5, 3]);
    ctx.beginPath();
    ctx.arc(cx, cy, radius + 5, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // 底座陰影
  ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
  ctx.beginPath();
  ctx.arc(cx + 1.5, cy + 2.5, radius, 0, Math.PI * 2);
  ctx.fill();

  // 主體徽章圓盤
  const grad = ctx.createRadialGradient(cx - 5, cy - 6, 3, cx, cy, radius);
  if (isAttacker) {
    grad.addColorStop(0, unit.isFreeFlag ? '#38bdf8' : '#0ea5e9');
    grad.addColorStop(1, unit.isFreeFlag ? '#0c4a6e' : '#0f3454');
  } else {
    grad.addColorStop(0, unit.isFreeFlag ? '#fb7185' : '#e11d48');
    grad.addColorStop(1, unit.isFreeFlag ? '#7f1d1d' : '#581223');
  }
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.fill();

  // 外框（免費旗手採用暖金雙框區別）
  ctx.strokeStyle = unit.isFreeFlag
    ? '#facc15'
    : isAttacker
      ? '#bae6fd'
      : '#fecdd3';
  ctx.lineWidth = unit.isFreeFlag ? 2.6 : 2;
  ctx.stroke();

  // 兵種中文短字
  ctx.fillStyle = '#f8fafc';
  ctx.font = '700 15px "Noto Sans TC", "PingFang TC", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(def.shortChar, cx, cy - 1);

  // 底部血條
  const barW = 32;
  const barH = 5;
  const barX = cx - barW / 2;
  const barY = cy + radius - 2;
  const hpRatio = Math.max(0, Math.min(1, unit.hp / unit.maxHp));

  ctx.fillStyle = 'rgba(2, 6, 23, 0.88)';
  drawRoundedRect(ctx, barX - 1, barY - 1, barW + 2, barH + 2, 2);
  ctx.fill();

  ctx.fillStyle = hpRatio > 0.55 ? '#34d399' : hpRatio > 0.28 ? '#fbbf24' : '#f43f5e';
  if (hpRatio > 0) {
    drawRoundedRect(ctx, barX, barY, barW * hpRatio, barH, 1.5);
    ctx.fill();
  }

  // 右上角血量數字小標
  ctx.fillStyle = 'rgba(2, 6, 23, 0.85)';
  drawRoundedRect(ctx, cx + 8, cy - radius - 4, 15, 12, 4);
  ctx.fill();
  ctx.fillStyle = '#f8fafc';
  ctx.font = '700 9px ui-monospace, SFMono-Regular, monospace';
  ctx.fillText(String(unit.hp), cx + 15.5, cy - radius + 2.5);

  // 左上角狀態微徽章（優先序：可撤退 > 軍旗激勵 > 水中減防）
  if (canRetreat) {
    ctx.fillStyle = '#f59e0b';
    drawRoundedRect(ctx, cx - radius - 3, cy - radius - 4, 13, 12, 3);
    ctx.fill();
    ctx.fillStyle = '#0f172a';
    ctx.font = '700 9px "Noto Sans TC", sans-serif';
    ctx.fillText('撤', cx - radius + 3.5, cy - radius + 2.5);
  } else if (aura) {
    ctx.fillStyle = '#eab308';
    ctx.beginPath();
    ctx.arc(cx - radius + 2, cy - radius + 2, 5.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#0f172a';
    ctx.font = '700 8px sans-serif';
    ctx.fillText('★', cx - radius + 2, cy - radius + 2.5);
  } else if (standingWater) {
    ctx.fillStyle = '#38bdf8';
    drawRoundedRect(ctx, cx - radius - 3, cy - radius - 4, 13, 12, 3);
    ctx.fill();
    ctx.fillStyle = '#082f49';
    ctx.font = '700 9px "Noto Sans TC", sans-serif';
    ctx.fillText('水', cx - radius + 3.5, cy - radius + 2.5);
  }

  ctx.restore();
}

function drawPathLine(
  ctx: CanvasRenderingContext2D,
  path: readonly GridCoord[],
  isStaged: boolean,
  isCharge: boolean,
  cost: number | null
): void {
  if (path.length < 2) return;
  ctx.save();
  ctx.strokeStyle = isCharge ? '#facc15' : isStaged ? '#38bdf8' : 'rgba(186, 230, 253, 0.9)';
  ctx.lineWidth = isStaged ? 3.5 : 2.8;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (!isStaged) ctx.setLineDash([7, 5]);

  ctx.beginPath();
  for (let i = 0; i < path.length; i++) {
    const pt = cellCenterToWorld(path[i]!);
    if (i === 0) ctx.moveTo(pt.x, pt.y);
    else ctx.lineTo(pt.x, pt.y);
  }
  ctx.stroke();
  ctx.setLineDash([]);

  const end = cellCenterToWorld(path[path.length - 1]!);
  ctx.fillStyle = isCharge ? '#facc15' : '#38bdf8';
  ctx.beginPath();
  ctx.arc(end.x, end.y, 4.5, 0, Math.PI * 2);
  ctx.fill();

  if (cost !== null || isCharge) {
    const label = isCharge ? `⚡衝鋒 · ${cost ?? ''}MP` : `${cost} MP`;
    ctx.font = '700 10px "Noto Sans TC", ui-monospace, sans-serif';
    const textW = ctx.measureText(label).width + 10;
    drawRoundedRect(ctx, end.x - textW / 2, end.y - 26, textW, 16, 4);
    ctx.fillStyle = isCharge ? 'rgba(113, 63, 18, 0.94)' : 'rgba(15, 23, 42, 0.9)';
    ctx.fill();
    ctx.strokeStyle = isCharge ? '#facc15' : 'rgba(56, 189, 248, 0.7)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = isCharge ? '#fef08a' : '#e0f2fe';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, end.x, end.y - 17.5);
  }
  ctx.restore();
}

function drawCombatTooltip(
  ctx: CanvasRenderingContext2D,
  tooltip: HoverCombatTooltip,
  camera: Board2DCamera,
  viewport: ViewportSize
): void {
  const worldPt = cellCenterToWorld(tooltip.targetCoord);
  const sx = camera.offsetX + worldPt.x * camera.zoom;
  const sy = camera.offsetY + worldPt.y * camera.zoom - BASE_TILE_PX * camera.zoom * 0.62;

  const { preview } = tooltip;
  const line1 = `預計攻擊 -${preview.damage}${preview.defenderSurvives ? '' : '（擊殺）'}${preview.isShattered ? ' ⚡破盾' : ''}`;
  const line2 = preview.canCounter
    ? `敵方反擊 -${preview.counterDamage}${preview.attackerSurvives ? '' : '（陣亡）'}`
    : `敵方無法反擊（${preview.noCounterReason}）`;

  ctx.save();
  ctx.font = '700 11px "Noto Sans TC", sans-serif';
  const w1 = ctx.measureText(line1).width;
  ctx.font = '500 10px "Noto Sans TC", sans-serif';
  const w2 = ctx.measureText(line2).width;
  const boxW = Math.max(w1, w2) + 18;
  const boxH = 40;
  const bx = Math.max(8, Math.min(viewport.width - boxW - 8, sx - boxW / 2));
  const by = Math.max(8, Math.min(viewport.height - boxH - 8, sy - boxH));

  drawRoundedRect(ctx, bx, by, boxW, boxH, 7);
  ctx.fillStyle = 'rgba(10, 15, 22, 0.94)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(251, 113, 133, 0.72)';
  ctx.lineWidth = 1.25;
  ctx.stroke();

  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.font = '700 11px "Noto Sans TC", sans-serif';
  ctx.fillStyle = '#fda4af';
  ctx.fillText(line1, bx + 9, by + 13);

  ctx.font = '500 10px "Noto Sans TC", sans-serif';
  ctx.fillStyle = preview.canCounter ? '#fcd34d' : '#94a3b8';
  ctx.fillText(line2, bx + 9, by + 28);
  ctx.restore();
}

/** 渲染完整 2D 戰術棋盤 */
export function renderBoard2D(
  ctx: CanvasRenderingContext2D,
  camera: Board2DCamera,
  viewport: ViewportSize,
  scene: Board2DRenderScene
): void {
  const { width, height } = scene.dimensions;
  const timeSec = scene.animationTimeMs / 1000;

  ctx.save();
  ctx.clearRect(0, 0, viewport.width, viewport.height);

  // 背景底板
  ctx.fillStyle = '#090e15';
  ctx.fillRect(0, 0, viewport.width, viewport.height);

  // 進入世界座標變換（套用右鍵平移與滾輪縮放）
  ctx.translate(camera.offsetX, camera.offsetY);
  ctx.scale(camera.zoom, camera.zoom);

  const boardW = width * BASE_TILE_PX;
  const boardH = height * BASE_TILE_PX;

  // 棋盤外框台座
  drawRoundedRect(
    ctx,
    BOARD_MARGIN_PX - 8,
    BOARD_MARGIN_PX - 8,
    boardW + 16,
    boardH + 16,
    10
  );
  ctx.fillStyle = '#131c29';
  ctx.fill();
  ctx.strokeStyle = 'rgba(212, 162, 89, 0.35)';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // 1. 地形格繪製
  for (let y = 0; y < height; y++) {
    const row = scene.map[y];
    if (!row) continue;
    for (let x = 0; x < width; x++) {
      const cell = row[x];
      if (!cell) continue;
      const px = BOARD_MARGIN_PX + x * BASE_TILE_PX;
      const py = BOARD_MARGIN_PX + y * BASE_TILE_PX;
      drawTerrainTile(ctx, x, y, cell, px, py, BASE_TILE_PX, timeSec);
    }
  }

  // 2. 部署區標示（布陣期高亮當前布陣方，戰鬥期標示柔和虛線撤退邊界）
  const drawZone = (side: BattleSide, highlightStrong: boolean) => {
    const zone = scene.deploymentZones[side];
    const fill =
      side === 'attacker'
        ? highlightStrong
          ? 'rgba(56, 189, 248, 0.22)'
          : 'rgba(56, 189, 248, 0.06)'
        : highlightStrong
          ? 'rgba(244, 63, 94, 0.22)'
          : 'rgba(244, 63, 94, 0.06)';
    const stroke =
      side === 'attacker'
        ? highlightStrong
          ? 'rgba(125, 211, 252, 0.85)'
          : 'rgba(56, 189, 248, 0.28)'
        : highlightStrong
          ? 'rgba(253, 164, 175, 0.85)'
          : 'rgba(244, 63, 94, 0.28)';

    for (const c of zone) {
      const px = BOARD_MARGIN_PX + c.x * BASE_TILE_PX;
      const py = BOARD_MARGIN_PX + c.y * BASE_TILE_PX;
      ctx.fillStyle = fill;
      ctx.fillRect(px + 1, py + 1, BASE_TILE_PX - 2, BASE_TILE_PX - 2);
      ctx.strokeStyle = stroke;
      ctx.lineWidth = highlightStrong ? 1.5 : 1;
      if (!highlightStrong) ctx.setLineDash([4, 4]);
      ctx.strokeRect(px + 2, py + 2, BASE_TILE_PX - 4, BASE_TILE_PX - 4);
      ctx.setLineDash([]);
    }
  };

  if (scene.phase === 'deployment' && scene.deploymentActiveSide) {
    drawZone(scene.deploymentActiveSide, true);
  } else {
    drawZone('attacker', false);
    drawZone('defender', false);
  }

  // 3. 格線
  ctx.strokeStyle = 'rgba(15, 23, 42, 0.45)';
  ctx.lineWidth = 1;
  for (let x = 0; x <= width; x++) {
    const lx = BOARD_MARGIN_PX + x * BASE_TILE_PX;
    ctx.beginPath();
    ctx.moveTo(lx, BOARD_MARGIN_PX);
    ctx.lineTo(lx, BOARD_MARGIN_PX + boardH);
    ctx.stroke();
  }
  for (let y = 0; y <= height; y++) {
    const ly = BOARD_MARGIN_PX + y * BASE_TILE_PX;
    ctx.beginPath();
    ctx.moveTo(BOARD_MARGIN_PX, ly);
    ctx.lineTo(BOARD_MARGIN_PX + boardW, ly);
    ctx.stroke();
  }

  // 4. 戰爭迷霧遮罩（嚴格遵循 vision，包含未探明林地）
  if (scene.perspective !== 'omniscient' && scene.vision) {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const cell = scene.map[y]?.[x];
        if (!cell) continue;
        const vis = scene.vision.tileVisible[y]?.[x] ?? false;
        const fRev = scene.vision.forestReveal[y]?.[x] ?? false;
        const isForest = cell.terrain === 'forest';
        if (!vis || (isForest && !fRev)) {
          const px = BOARD_MARGIN_PX + x * BASE_TILE_PX;
          const py = BOARD_MARGIN_PX + y * BASE_TILE_PX;
          drawFogTile(ctx, px, py, BASE_TILE_PX, isForest && vis && !fRev);
        }
      }
    }
  }

  // 5. 可達移動格覆蓋層
  if (!scene.stagedMove && scene.reachable.size > 0) {
    for (const tile of scene.reachable.values()) {
      const px = BOARD_MARGIN_PX + tile.x * BASE_TILE_PX;
      const py = BOARD_MARGIN_PX + tile.y * BASE_TILE_PX;
      ctx.fillStyle = tile.entersZoc ? 'rgba(245, 158, 11, 0.28)' : 'rgba(56, 189, 248, 0.22)';
      ctx.fillRect(px + 2, py + 2, BASE_TILE_PX - 4, BASE_TILE_PX - 4);
      ctx.strokeStyle = tile.entersZoc ? 'rgba(251, 191, 36, 0.85)' : 'rgba(125, 211, 252, 0.72)';
      ctx.lineWidth = 1.6;
      ctx.strokeRect(px + 2.5, py + 2.5, BASE_TILE_PX - 5, BASE_TILE_PX - 5);
    }
  }

  // 6. 滑鼠懸停格框
  if (scene.hoveredCell) {
    const px = BOARD_MARGIN_PX + scene.hoveredCell.x * BASE_TILE_PX;
    const py = BOARD_MARGIN_PX + scene.hoveredCell.y * BASE_TILE_PX;
    ctx.strokeStyle = 'rgba(253, 224, 71, 0.9)';
    ctx.lineWidth = 2;
    ctx.strokeRect(px + 1.5, py + 1.5, BASE_TILE_PX - 3, BASE_TILE_PX - 3);
  }

  // 7. 暫存移動路徑或懸停移動路徑
  if (scene.stagedMove) {
    drawPathLine(
      ctx,
      scene.stagedMove.path,
      true,
      scene.stagedMove.isChargeReady,
      null
    );
  } else if (scene.hoverPath && scene.hoverPath.length >= 2) {
    drawPathLine(ctx, scene.hoverPath, false, scene.hoverPathCharge, scene.hoverPathCost);
  }

  // 8. 單位繪製（僅繪製合法可見單位；若有 stagedMove 則額外繪製落點幽靈預覽）
  for (const unit of scene.units) {
    if (!unit.alive || unit.retreated) continue;
    const center = cellCenterToWorld(unit);
    const dimmed = scene.stagedMove?.unitId === unit.id;
    drawUnitToken(ctx, unit, center.x, center.y, scene, dimmed);
  }

  if (scene.stagedMove) {
    const movingUnit = scene.units.find((u) => u.id === scene.stagedMove?.unitId);
    if (movingUnit) {
      const ghostCenter = cellCenterToWorld(scene.stagedMove.dest);
      drawUnitToken(
        ctx,
        { ...movingUnit, x: scene.stagedMove.dest.x, y: scene.stagedMove.dest.y },
        ghostCenter.x,
        ghostCenter.y,
        scene,
        false
      );
    }
  }

  // 9. 座標軸刻度
  if (scene.showGridCoords) {
    ctx.fillStyle = 'rgba(148, 163, 184, 0.72)';
    ctx.font = '600 10px ui-monospace, SFMono-Regular, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let x = 0; x < width; x++) {
      const cx = BOARD_MARGIN_PX + (x + 0.5) * BASE_TILE_PX;
      ctx.fillText(String(x), cx, BOARD_MARGIN_PX - 17);
      ctx.fillText(String(x), cx, BOARD_MARGIN_PX + boardH + 17);
    }
    for (let y = 0; y < height; y++) {
      const cy = BOARD_MARGIN_PX + (y + 0.5) * BASE_TILE_PX;
      ctx.fillText(String(y), BOARD_MARGIN_PX - 17, cy);
      ctx.fillText(String(y), BOARD_MARGIN_PX + boardW + 17, cy);
    }
  }

  ctx.restore();

  // 10. 螢幕空間浮動戰鬥預測小窗（不受縮放變形影響，永遠清晰銳利）
  if (scene.combatTooltip) {
    drawCombatTooltip(ctx, scene.combatTooltip, camera, viewport);
  }
}
