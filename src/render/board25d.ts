import type {
  BattleSide,
  BoardDimensions,
  GridCoord,
  TacticalUnit,
  TerrainCell
} from '../contracts/index.ts';
import { UNIT_DEFS } from '../data/index.ts';
import type {
  Board2DRenderScene,
  HoverCombatTooltip,
  ViewportSize
} from './board2d.ts';
import { hd25dAssets, type Hd25dAssetName } from './board25dAssets.ts';

/**
 * 2.5D 高清微縮沙盤渲染與鏡頭模組（v2 動態矩形＋水域＋360° 旋轉版）
 *
 * 完整支援：
 * - 10×10～20×20 任意矩形非對稱戰場與自動適配鏡頭
 * - 高地立體台地與岩壁、樹林多層松樹與林緣植被、平地花草碎石、新版凹陷淺灘水域動態波紋
 * - 完整沿用 public/assets/hd25d/ 本地預繪 26 張 PNG（載入中自動程序化備援）
 * - 360° 水平旋轉、右鍵拖曳平移、滾輪游標中心縮放與逆畫家序高程精確點格
 * - 嚴格戰爭迷霧雲層零洩密（僅依 Board2DRenderScene.vision 與已過濾之 units 繪製）
 */

export const CAMERA_25D_MIN_ZOOM = 0.6;
export const CAMERA_25D_MAX_ZOOM = 2.6;

const TAU = Math.PI * 2;
const WATER_ELEV = -0.22;
const HILL_ELEV = 1.0;

export interface Board25DCamera {
  /** 畫面中心位移（CSS 像素） */
  readonly panX: number;
  readonly panY: number;
  readonly zoom: number;
  /** 水平旋轉方位角（弧度，預設 0） */
  readonly theta: number;
}

export interface Board25DMetrics {
  readonly tw: number;
  readonly th: number;
  readonly elevH: number;
  readonly plinthDepth: number;
  readonly originX: number;
  readonly originY: number;
  readonly centerX: number;
  readonly centerY: number;
  readonly cos: number;
  readonly sin: number;
}

export interface ProjectedPoint {
  readonly x: number;
  readonly y: number;
  readonly depth: number;
}

interface ForestProp {
  readonly gx: number;
  readonly gy: number;
  readonly scale: number;
  readonly kind: 'pine' | 'underbrush';
  readonly asset: Hd25dAssetName;
}

interface GroundProp {
  readonly gx: number;
  readonly gy: number;
  readonly scale: number;
  readonly asset: Hd25dAssetName;
}

interface MapDecorCache {
  readonly forestPropsByCell: readonly (readonly ForestProp[])[];
  readonly groundPropsByCell: readonly (readonly GroundProp[])[];
}

const decorCacheMap = new WeakMap<readonly (readonly TerrainCell[])[], MapDecorCache>();
const patternCache = new WeakMap<HTMLImageElement, CanvasPattern | null>();

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export function normalizeAngle(theta: number): number {
  return Math.atan2(Math.sin(theta), Math.cos(theta));
}

function tileHash(x: number, y: number, salt = 0): number {
  let n = (x * 374761393 + y * 668265263 + salt * 1442695041) | 0;
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

export function cellVisualElevation(cell: TerrainCell | undefined): number {
  if (!cell) return 0;
  if (cell.terrain === 'water') return WATER_ELEV;
  return cell.elev > 0 ? HILL_ELEV : 0;
}

/** 計算指定尺寸、視窗與旋轉角度下，能讓整張任意矩形棋盤完整置中展開的基礎幾何量度 */
export function computeMetrics25D(
  dimensions: BoardDimensions,
  viewport: ViewportSize,
  theta: number
): Board25DMetrics {
  const safeW = Math.max(240, viewport.width);
  const safeH = Math.max(220, viewport.height);
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);

  // 計算旋轉後棋盤四角在等距基準座標 (tw=1, th=0.5) 下的包圍盒跨度
  const cx = dimensions.width * 0.5;
  const cy = dimensions.height * 0.5;
  const corners = [
    [0, 0],
    [dimensions.width, 0],
    [dimensions.width, dimensions.height],
    [0, dimensions.height]
  ] as const;

  let minIsoX = Infinity;
  let maxIsoX = -Infinity;
  let minIsoY = Infinity;
  let maxIsoY = -Infinity;

  for (const [gx, gy] of corners) {
    const rx = (gx - cx) * cos - (gy - cy) * sin;
    const ry = (gx - cx) * sin + (gy - cy) * cos;
    const isoX = (rx - ry) * 0.5;
    const isoY = (rx + ry) * 0.25;
    if (isoX < minIsoX) minIsoX = isoX;
    if (isoX > maxIsoX) maxIsoX = isoX;
    if (isoY < minIsoY) minIsoY = isoY;
    if (isoY > maxIsoY) maxIsoY = isoY;
  }

  const spanX = Math.max(1, maxIsoX - minIsoX);
  // 預留高地抬升、棋子高度與底部台座厚度所需的垂直空間
  const spanY = Math.max(1, maxIsoY - minIsoY) + 1.05;

  const twByW = (safeW * 0.9) / spanX;
  const twByH = (safeH * 0.86) / spanY;
  const tw = clamp(Math.min(twByW, twByH), 12, 86);
  const th = tw * 0.5;
  const elevH = th * 0.48;
  const plinthDepth = th * 0.56;

  // 將包圍盒幾何中心精確對齊視窗中心（微下偏保留上方旗手頂端空間）
  const originX = safeW * 0.5;
  const originY = safeH * 0.52;

  return {
    tw,
    th,
    elevH,
    plinthDepth,
    originX,
    originY,
    centerX: cx,
    centerY: cy,
    cos,
    sin
  };
}

/** 投影連續格線座標 (gx, gy, elev) 至基礎畫布座標（未套用 pan/zoom） */
export function projectBase25D(
  gx: number,
  gy: number,
  elev: number,
  metrics: Board25DMetrics
): ProjectedPoint {
  const dx = gx - metrics.centerX;
  const dy = gy - metrics.centerY;
  const rx = dx * metrics.cos - dy * metrics.sin;
  const ry = dx * metrics.sin + dy * metrics.cos;
  const x = metrics.originX + (rx - ry) * (metrics.tw * 0.5);
  const y = metrics.originY + (rx + ry) * (metrics.th * 0.5) - elev * metrics.elevH;
  return { x, y, depth: rx + ry };
}

/** 基礎畫布座標 ⇄ 螢幕 CSS 像素座標轉換 */
export function baseToScreen25D(
  bx: number,
  by: number,
  viewport: ViewportSize,
  camera: Board25DCamera
): { x: number; y: number } {
  const hw = viewport.width * 0.5;
  const hh = viewport.height * 0.5;
  return {
    x: (bx - hw) * camera.zoom + hw + camera.panX,
    y: (by - hh) * camera.zoom + hh + camera.panY
  };
}

export function screenToBase25D(
  sx: number,
  sy: number,
  viewport: ViewportSize,
  camera: Board25DCamera
): { x: number; y: number } {
  const hw = viewport.width * 0.5;
  const hh = viewport.height * 0.5;
  return {
    x: (sx - hw - camera.panX) / camera.zoom + hw,
    y: (sy - hh - camera.panY) / camera.zoom + hh
  };
}

export function projectScreen25D(
  gx: number,
  gy: number,
  elev: number,
  dimensions: BoardDimensions,
  viewport: ViewportSize,
  camera: Board25DCamera
): ProjectedPoint {
  const metrics = computeMetrics25D(dimensions, viewport, camera.theta);
  const base = projectBase25D(gx, gy, elev, metrics);
  const scr = baseToScreen25D(base.x, base.y, viewport, camera);
  return { x: scr.x, y: scr.y, depth: base.depth };
}

export function clampZoom25D(zoom: number): number {
  return clamp(zoom, CAMERA_25D_MIN_ZOOM, CAMERA_25D_MAX_ZOOM);
}

export function createFitCamera25D(theta = 0): Board25DCamera {
  return {
    panX: 0,
    panY: 0,
    zoom: 1,
    theta: normalizeAngle(theta)
  };
}

export function clampCamera25D(
  camera: Board25DCamera,
  viewport: ViewportSize
): Board25DCamera {
  const zoom = clampZoom25D(camera.zoom);
  const maxPanX = Math.max(120, viewport.width * 0.48 * zoom);
  const maxPanY = Math.max(100, viewport.height * 0.48 * zoom);
  return {
    panX: clamp(camera.panX, -maxPanX, maxPanX),
    panY: clamp(camera.panY, -maxPanY, maxPanY),
    zoom,
    theta: normalizeAngle(camera.theta)
  };
}

export function panCamera25D(
  camera: Board25DCamera,
  deltaX: number,
  deltaY: number,
  viewport: ViewportSize
): Board25DCamera {
  return clampCamera25D(
    {
      ...camera,
      panX: camera.panX + deltaX,
      panY: camera.panY + deltaY
    },
    viewport
  );
}

/** 以游標螢幕座標 (anchorX, anchorY) 為中心縮放，保持游標所指基礎世界點不動 */
export function zoomCamera25DAt(
  camera: Board25DCamera,
  nextZoomRaw: number,
  anchorX: number,
  anchorY: number,
  viewport: ViewportSize
): Board25DCamera {
  const nextZoom = clampZoom25D(nextZoomRaw);
  const base = screenToBase25D(anchorX, anchorY, viewport, camera);
  const hw = viewport.width * 0.5;
  const hh = viewport.height * 0.5;
  const panX = anchorX - hw - (base.x - hw) * nextZoom;
  const panY = anchorY - hh - (base.y - hh) * nextZoom;
  return clampCamera25D({ ...camera, zoom: nextZoom, panX, panY }, viewport);
}

export function rotateCamera25D(
  camera: Board25DCamera,
  deltaTheta: number,
  viewport: ViewportSize
): Board25DCamera {
  return clampCamera25D(
    {
      ...camera,
      theta: normalizeAngle(camera.theta + deltaTheta)
    },
    viewport
  );
}

function pointInQuad(
  px: number,
  py: number,
  q: readonly [ProjectedPoint, ProjectedPoint, ProjectedPoint, ProjectedPoint]
): boolean {
  let pos = 0;
  let neg = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i]!;
    const b = q[(i + 1) % 4]!;
    const cross = (b.x - a.x) * (py - a.y) - (b.y - a.y) * (px - a.x);
    if (cross > 1e-6) pos++;
    else if (cross < -1e-6) neg++;
    if (pos > 0 && neg > 0) return false;
  }
  return true;
}

/**
 * 精確逆畫家序高程拾取：
 * 依目前旋轉角度由近至遠檢測每格實際高程頂面（高地抬升 +1、平地/林地 0、水域 -0.22），
 * 若同時重疊則優先命中前景較高表面，點擊零偏移。
 */
export function screenToCell25D(
  screenX: number,
  screenY: number,
  map: readonly (readonly TerrainCell[])[],
  dimensions: BoardDimensions,
  viewport: ViewportSize,
  camera: Board25DCamera
): GridCoord | null {
  const metrics = computeMetrics25D(dimensions, viewport, camera.theta);
  const basePt = screenToBase25D(screenX, screenY, viewport, camera);
  const { width, height } = dimensions;

  let bestCell: GridCoord | null = null;
  let bestScore = -Infinity;

  for (let y = 0; y < height; y++) {
    const row = map[y];
    if (!row) continue;
    for (let x = 0; x < width; x++) {
      const cell = row[x];
      if (!cell) continue;
      const elev = cellVisualElevation(cell);
      const p0 = projectBase25D(x, y, elev, metrics);
      const p1 = projectBase25D(x + 1, y, elev, metrics);
      const p2 = projectBase25D(x + 1, y + 1, elev, metrics);
      const p3 = projectBase25D(x, y + 1, elev, metrics);

      const minX = Math.min(p0.x, p1.x, p2.x, p3.x);
      const maxX = Math.max(p0.x, p1.x, p2.x, p3.x);
      const minY = Math.min(p0.y, p1.y, p2.y, p3.y);
      const maxY = Math.max(p0.y, p1.y, p2.y, p3.y);
      if (basePt.x < minX || basePt.x > maxX || basePt.y < minY || basePt.y > maxY) {
        continue;
      }
      if (!pointInQuad(basePt.x, basePt.y, [p0, p1, p2, p3])) continue;

      // 較近攝影機（depth 較大）且海拔較高者優先
      const center = projectBase25D(x + 0.5, y + 0.5, elev, metrics);
      const score = center.depth + elev * 1.15;
      if (score > bestScore) {
        bestScore = score;
        bestCell = { x, y };
      }
    }
  }
  return bestCell;
}

/* =========================================================
 * 地景決定性預計算快取（每張戰場地圖只算一次）
 * ========================================================= */

const CARDINAL_DIRS = [
  { dx: 0, dy: -1 },
  { dx: 1, dy: 0 },
  { dx: 0, dy: 1 },
  { dx: -1, dy: 0 }
] as const;

const PINE_ASSETS: readonly Hd25dAssetName[] = [
  'props/pine_a.png',
  'props/pine_b.png',
  'props/pine_c.png'
];
const UNDERBRUSH_ASSETS: readonly Hd25dAssetName[] = [
  'props/bush_a.png',
  'props/fern.png',
  'props/bush_b.png'
];
const PLAIN_DECOR_ASSETS: readonly Hd25dAssetName[] = [
  'props/grass_tuft.png',
  'props/flowers.png',
  'props/rock_a.png',
  'props/rock_b.png'
];

function getMapDecor(
  map: readonly (readonly TerrainCell[])[],
  dimensions: BoardDimensions
): MapDecorCache {
  const existing = decorCacheMap.get(map);
  if (existing) return existing;

  const { width, height } = dimensions;
  const total = width * height;
  const forestPropsByCell: ForestProp[][] = Array.from({ length: total }, () => []);
  const groundPropsByCell: GroundProp[][] = Array.from({ length: total }, () => []);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const cell = map[y]?.[x];
      if (!cell) continue;
      const idx = y * width + x;

      if (cell.terrain === 'forest') {
        const list = forestPropsByCell[idx]!;
        // 每格配置 3 棵分散松樹，兼顧茂密森林感與大圖 20×20 效能
        const anchors: readonly [number, number][] = [
          [0.24, 0.28],
          [0.74, 0.34],
          [0.48, 0.75]
        ];
        anchors.forEach(([ax, ay], i) => {
          const jx = (tileHash(x, y, 110 + i) - 0.5) * 0.22;
          const jy = (tileHash(x, y, 210 + i) - 0.5) * 0.22;
          list.push({
            gx: x + clamp(ax + jx, 0.12, 0.88),
            gy: y + clamp(ay + jy, 0.12, 0.88),
            scale: 0.8 + tileHash(x, y, 310 + i) * 0.34,
            kind: 'pine',
            asset: PINE_ASSETS[Math.floor(tileHash(x, y, 410 + i) * PINE_ASSETS.length)]!
          });
        });
        // 臨近非樹林邊緣點綴灌木／蕨草
        for (let d = 0; d < CARDINAL_DIRS.length; d++) {
          const dir = CARDINAL_DIRS[d]!;
          if (map[y + dir.dy]?.[x + dir.dx]?.terrain === 'forest') continue;
          if (tileHash(x, y, 510 + d) < 0.35) continue;
          const along = (tileHash(x, y, 610 + d) - 0.5) * 0.44;
          list.push({
            gx: x + 0.5 + dir.dx * 0.38 + dir.dy * along,
            gy: y + 0.5 + dir.dy * 0.38 + dir.dx * along,
            scale: 0.72 + tileHash(x, y, 710 + d) * 0.3,
            kind: 'underbrush',
            asset:
              UNDERBRUSH_ASSETS[
                Math.floor(tileHash(x, y, 810 + d) * UNDERBRUSH_ASSETS.length)
              ]!
          });
        }
      } else if (cell.terrain === 'plain') {
        const list = groundPropsByCell[idx]!;
        if (tileHash(x, y, 901) > 0.46) {
          const angle = tileHash(x, y, 902) * TAU;
          const dist = 0.16 + tileHash(x, y, 903) * 0.2;
          list.push({
            gx: x + 0.5 + Math.cos(angle) * dist,
            gy: y + 0.5 + Math.sin(angle) * dist,
            scale: 0.82 + tileHash(x, y, 904) * 0.3,
            asset:
              PLAIN_DECOR_ASSETS[
                Math.floor(tileHash(x, y, 905) * PLAIN_DECOR_ASSETS.length)
              ]!
          });
        }
      } else if (cell.terrain === 'hill') {
        const list = groundPropsByCell[idx]!;
        if (tileHash(x, y, 940) > 0.55) {
          list.push({
            gx: x + 0.25 + tileHash(x, y, 941) * 0.5,
            gy: y + 0.25 + tileHash(x, y, 942) * 0.5,
            scale: 0.78 + tileHash(x, y, 943) * 0.28,
            asset: tileHash(x, y, 944) > 0.5 ? 'props/rock_a.png' : 'props/rubble.png'
          });
        }
      }
    }
  }

  const cache: MapDecorCache = { forestPropsByCell, groundPropsByCell };
  decorCacheMap.set(map, cache);
  return cache;
}

/* =========================================================
 * Canvas 繪製輔助工具
 * ========================================================= */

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

function tracePoly(ctx: CanvasRenderingContext2D, pts: readonly { x: number; y: number }[]): void {
  if (pts.length === 0) return;
  ctx.beginPath();
  ctx.moveTo(pts[0]!.x, pts[0]!.y);
  for (let i = 1; i < pts.length; i++) {
    ctx.lineTo(pts[i]!.x, pts[i]!.y);
  }
  ctx.closePath();
}

function getCachedPattern(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement | null
): CanvasPattern | null {
  if (!img) return null;
  if (patternCache.has(img)) return patternCache.get(img) ?? null;
  const pat = ctx.createPattern(img, 'repeat');
  patternCache.set(img, pat);
  return pat;
}

function fillTexturedQuad(
  ctx: CanvasRenderingContext2D,
  pts: readonly [ProjectedPoint, ProjectedPoint, ProjectedPoint, ProjectedPoint],
  img: HTMLImageElement | null,
  fallbackColor: string,
  tileScalePx: number,
  tintColor?: string
): void {
  tracePoly(ctx, pts);
  const pat = getCachedPattern(ctx, img);
  if (pat && img) {
    ctx.save();
    ctx.clip();
    const s = tileScalePx / Math.max(64, img.naturalWidth);
    ctx.scale(s, s);
    ctx.fillStyle = pat;
    const minX = Math.min(pts[0].x, pts[1].x, pts[2].x, pts[3].x) / s - 2;
    const minY = Math.min(pts[0].y, pts[1].y, pts[2].y, pts[3].y) / s - 2;
    const maxX = Math.max(pts[0].x, pts[1].x, pts[2].x, pts[3].x) / s + 2;
    const maxY = Math.max(pts[0].y, pts[1].y, pts[2].y, pts[3].y) / s + 2;
    ctx.fillRect(minX, minY, maxX - minX, maxY - minY);
    ctx.restore();
    if (tintColor) {
      tracePoly(ctx, pts);
      ctx.fillStyle = tintColor;
      ctx.fill();
    }
  } else {
    ctx.fillStyle = fallbackColor;
    ctx.fill();
  }
}

function facingSignFor(side: BattleSide, theta: number): 1 | -1 {
  const x = Math.sin(theta) + Math.cos(theta);
  return (side === 'attacker' ? x : -x) >= 0 ? 1 : -1;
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

/** 繪製整張 2.5D 微縮沙盤外框木石台座（自動對任意旋轉方位繪製朝向攝影機的前側雙邊壁） */
function drawBoardPlinth(
  ctx: CanvasRenderingContext2D,
  dimensions: BoardDimensions,
  metrics: Board25DMetrics
): void {
  const { width, height } = dimensions;
  const pad = 0.14;
  const corners = [
    projectBase25D(-pad, -pad, 0, metrics),
    projectBase25D(width + pad, -pad, 0, metrics),
    projectBase25D(width + pad, height + pad, 0, metrics),
    projectBase25D(-pad, height + pad, 0, metrics)
  ] as const;

  const depth = metrics.plinthDepth;

  // 底部落地投影陰影
  ctx.save();
  tracePoly(
    ctx,
    corners.map((p) => ({ x: p.x + 6, y: p.y + depth + 12 }))
  );
  ctx.fillStyle = 'rgba(2, 6, 14, 0.56)';
  ctx.fill();
  ctx.restore();

  // 繪製朝向攝影機的外側壁（邊的螢幕法向量 y > 0）
  for (let i = 0; i < 4; i++) {
    const a = corners[i]!;
    const b = corners[(i + 1) % 4]!;
    // 順時針繞向：外法線為 (-(b.y - a.y), b.x - a.x)；若向下 (y > 0) 代表面向觀察者
    const nx = -(b.y - a.y);
    const ny = b.x - a.x;
    if (ny <= 0.01) continue;

    const lit = nx < 0;
    const grad = ctx.createLinearGradient(0, Math.min(a.y, b.y), 0, Math.max(a.y, b.y) + depth);
    grad.addColorStop(0, lit ? '#3d3328' : '#26201a');
    grad.addColorStop(1, lit ? '#221c16' : '#13100d');

    tracePoly(ctx, [
      a,
      b,
      { x: b.x, y: b.y + depth },
      { x: a.x, y: a.y + depth }
    ]);
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.strokeStyle = 'rgba(212, 162, 89, 0.22)';
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  // 台座頂框邊線
  tracePoly(ctx, corners);
  ctx.fillStyle = '#1d2633';
  ctx.fill();
  ctx.strokeStyle = 'rgba(212, 162, 89, 0.42)';
  ctx.lineWidth = 1.6;
  ctx.stroke();
}

/** 繪製高地／水域之垂直側壁（由高處往相鄰低處，僅畫面向攝影機的前側邊） */
function drawVerticalWalls(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  cellElev: number,
  map: readonly (readonly TerrainCell[])[],
  metrics: Board25DMetrics,
  isWaterBank: boolean
): void {
  const edges: readonly {
    dx: number;
    dy: number;
    a: readonly [number, number];
    b: readonly [number, number];
  }[] = [
    { dx: 0, dy: -1, a: [x, y], b: [x + 1, y] },
    { dx: 1, dy: 0, a: [x + 1, y], b: [x + 1, y + 1] },
    { dx: 0, dy: 1, a: [x + 1, y + 1], b: [x, y + 1] },
    { dx: -1, dy: 0, a: [x, y + 1], b: [x, y] }
  ];

  const cliffImg = hd25dAssets.get('terrain/cliff_face.png');

  for (const edge of edges) {
    const neighborCell = map[y + edge.dy]?.[x + edge.dx];
    const neighborElev = neighborCell ? cellVisualElevation(neighborCell) : 0;
    if (cellElev <= neighborElev + 0.01) continue;

    const topA = projectBase25D(edge.a[0], edge.a[1], cellElev, metrics);
    const topB = projectBase25D(edge.b[0], edge.b[1], cellElev, metrics);
    // 順時針外法線 ny = topB.x - topA.x；> 0 代表這條邊朝向攝影機下方
    if (topB.x - topA.x <= 0.01) continue;

    const botA = projectBase25D(edge.a[0], edge.a[1], neighborElev, metrics);
    const botB = projectBase25D(edge.b[0], edge.b[1], neighborElev, metrics);
    const isLeftSun = -(topB.y - topA.y) < 0;

    if (isWaterBank) {
      tracePoly(ctx, [topA, topB, botB, botA]);
      ctx.fillStyle = isLeftSun ? '#5e533e' : '#3e3729';
      ctx.fill();
      ctx.strokeStyle = 'rgba(186, 230, 253, 0.25)';
      ctx.lineWidth = 0.8;
      ctx.stroke();
    } else {
      fillTexturedQuad(
        ctx,
        [topA, topB, botB, botA],
        cliffImg,
        isLeftSun ? '#6b5b44' : '#4a3e2e',
        metrics.tw * 1.4,
        isLeftSun ? 'rgba(255, 232, 195, 0.06)' : 'rgba(10, 12, 18, 0.34)'
      );
      tracePoly(ctx, [topA, topB, botB, botA]);
      ctx.strokeStyle = 'rgba(20, 16, 12, 0.45)';
      ctx.lineWidth = 0.9;
      ctx.stroke();
    }
  }
}

/** 繪製單格 2.5D 地表（平地／高地／樹林／動態水域） */
function drawTileSurface25D(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  cell: TerrainCell,
  map: readonly (readonly TerrainCell[])[],
  metrics: Board25DMetrics,
  timeSec: number,
  decor: MapDecorCache,
  width: number
): void {
  const elev = cellVisualElevation(cell);
  const p0 = projectBase25D(x, y, elev, metrics);
  const p1 = projectBase25D(x + 1, y, elev, metrics);
  const p2 = projectBase25D(x + 1, y + 1, elev, metrics);
  const p3 = projectBase25D(x, y + 1, elev, metrics);
  const quad: [ProjectedPoint, ProjectedPoint, ProjectedPoint, ProjectedPoint] = [p0, p1, p2, p3];

  // 高地或水域臨岸側壁
  if (elev > 0) {
    drawVerticalWalls(ctx, x, y, elev, map, metrics, false);
  } else if (cell.terrain === 'plain' || cell.terrain === 'forest') {
    // 若緊鄰水域，繪製低矮河岸土坡
    drawVerticalWalls(ctx, x, y, 0, map, metrics, true);
  }

  const h = tileHash(x, y, 17);

  if (cell.terrain === 'plain') {
    fillTexturedQuad(
      ctx,
      quad,
      hd25dAssets.get('terrain/grass.png'),
      h > 0.5 ? '#4c6546' : '#465e41',
      metrics.tw * 2.4,
      h > 0.5 ? 'rgba(255, 250, 220, 0.03)' : 'rgba(10, 20, 12, 0.06)'
    );
  } else if (cell.terrain === 'hill') {
    fillTexturedQuad(
      ctx,
      quad,
      hd25dAssets.get('terrain/hilltop.png'),
      '#847253',
      metrics.tw * 2.1,
      'rgba(248, 228, 184, 0.08)'
    );
    // 高地台頂柔亮緣線
    tracePoly(ctx, quad);
    ctx.strokeStyle = 'rgba(242, 220, 172, 0.45)';
    ctx.lineWidth = 1.15;
    ctx.stroke();
  } else if (cell.terrain === 'forest') {
    fillTexturedQuad(
      ctx,
      quad,
      hd25dAssets.get('terrain/forest_floor.png'),
      '#284231',
      metrics.tw * 2.2,
      'rgba(8, 20, 14, 0.14)'
    );
  } else {
    // water 水域（凹陷淺灘河道：深淺藍漸層＋動態水波紋）
    const grad = ctx.createLinearGradient(p0.x, p0.y, p2.x, p2.y);
    grad.addColorStop(0, '#14506b');
    grad.addColorStop(0.5, '#1d6787');
    grad.addColorStop(1, '#104158');
    tracePoly(ctx, quad);
    ctx.fillStyle = grad;
    ctx.fill();

    // 柔和內水光與微動波紋
    ctx.save();
    tracePoly(ctx, quad);
    ctx.clip();
    const center = projectBase25D(x + 0.5, y + 0.5, elev, metrics);
    const wave = Math.sin(timeSec * 2.1 + x * 0.9 + y * 0.6) * (metrics.tw * 0.06);
    ctx.strokeStyle = 'rgba(186, 230, 253, 0.48)';
    ctx.lineWidth = Math.max(1, metrics.tw * 0.022);
    for (let r = -1; r <= 1; r++) {
      const wy = center.y + r * metrics.th * 0.24;
      const wx = center.x - metrics.tw * 0.22 + wave + (r % 2) * metrics.tw * 0.06;
      const wlen = metrics.tw * 0.42;
      ctx.beginPath();
      ctx.moveTo(wx, wy);
      ctx.quadraticCurveTo(wx + wlen * 0.25, wy - 2.2, wx + wlen * 0.5, wy);
      ctx.quadraticCurveTo(wx + wlen * 0.75, wy + 2.2, wx + wlen, wy);
      ctx.stroke();
    }
    ctx.restore();

    tracePoly(ctx, quad);
    ctx.strokeStyle = 'rgba(125, 211, 252, 0.32)';
    ctx.lineWidth = 0.9;
    ctx.stroke();
  }

  // 細格線（維持戰棋精確判讀）
  tracePoly(ctx, quad);
  ctx.strokeStyle =
    cell.terrain === 'water' ? 'rgba(125, 211, 252, 0.16)' : 'rgba(10, 15, 22, 0.28)';
  ctx.lineWidth = 0.75;
  ctx.stroke();

  // 平地／高地貼地微縮裝飾 props
  const gProps = decor.groundPropsByCell[y * width + x];
  if (gProps && gProps.length > 0) {
    for (const gp of gProps) {
      const img = hd25dAssets.get(gp.asset);
      if (!img) continue;
      const pt = projectBase25D(gp.gx, gp.gy, elev, metrics);
      const w = metrics.tw * 0.24 * gp.scale;
      const hPx = w * (img.naturalHeight / Math.max(1, img.naturalWidth));
      ctx.drawImage(img, pt.x - w * 0.5, pt.y - hPx * 0.78, w, hPx);
    }
  }
}

/** 繪製單株 2.5D 立體松樹／林緣灌木（若該格有可見單位，自動微半透明讓出棋身視線） */
function drawForestProp25D(
  ctx: CanvasRenderingContext2D,
  prop: ForestProp,
  metrics: Board25DMetrics,
  dimmedForUnit: boolean,
  fogged: boolean
): void {
  const pt = projectBase25D(prop.gx, prop.gy, 0, metrics);
  const img = hd25dAssets.get(prop.asset);
  const size =
    prop.kind === 'pine'
      ? metrics.tw * 0.56 * prop.scale
      : metrics.tw * 0.27 * prop.scale;

  ctx.save();
  if (dimmedForUnit) ctx.globalAlpha *= 0.48;
  if (fogged) ctx.globalAlpha *= 0.52;

  // 樹底陰影
  ctx.fillStyle = 'rgba(6, 14, 10, 0.36)';
  ctx.beginPath();
  ctx.ellipse(pt.x + size * 0.08, pt.y + size * 0.04, size * 0.26, size * 0.12, 0, 0, TAU);
  ctx.fill();

  if (img) {
    const ratio = img.naturalHeight / Math.max(1, img.naturalWidth);
    const drawH = size * ratio;
    ctx.drawImage(img, pt.x - size * 0.5, pt.y - drawH * 0.88, size, drawH);
  } else {
    // 載入前精簡松樹剪影備援
    ctx.fillStyle = prop.kind === 'pine' ? '#2c5e3f' : '#3a714a';
    ctx.beginPath();
    ctx.moveTo(pt.x, pt.y - size * 0.9);
    ctx.lineTo(pt.x - size * 0.34, pt.y - size * 0.1);
    ctx.lineTo(pt.x + size * 0.34, pt.y - size * 0.1);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

/** 繪製單枚 2.5D 高清微縮兵種棋子（底座＋血量弧環＋高清 PNG＋狀態徽章） */
function drawUnit25D(
  ctx: CanvasRenderingContext2D,
  unit: TacticalUnit,
  metrics: Board25DMetrics,
  scene: Board2DRenderScene,
  theta: number,
  timeSec: number,
  isGhost = false
): void {
  const cell = scene.map[unit.y]?.[unit.x];
  const elev = cellVisualElevation(cell);
  const pt = projectBase25D(unit.x + 0.5, unit.y + 0.5, elev, metrics);

  const s = clamp(metrics.tw / 64, 0.48, 1.32);
  const isAttacker = unit.side === 'attacker';
  const isSelected = !isGhost && scene.selectedUnitId === unit.id;
  const isTarget = !isGhost && scene.validAttackTargetIds.has(unit.id);
  const canRetreat = !isGhost && scene.canRetreatUnitIds.has(unit.id);
  const aura = hasFlagAuraVisible(unit, scene.units);
  const standingWater = cell?.terrain === 'water';

  const rx = 14 * s;
  const ry = 7 * s;
  const x = pt.x;
  const y = pt.y - (isSelected ? 2.2 * s : 0);

  ctx.save();
  if (isGhost) ctx.globalAlpha *= 0.62;

  // 1. 選中旋轉光陣
  if (isSelected) {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(1, 0.5);
    ctx.strokeStyle = 'rgba(253, 224, 71, 0.92)';
    ctx.lineWidth = 2 * s;
    ctx.beginPath();
    ctx.arc(0, 0, 21 * s, 0, TAU);
    ctx.stroke();
    ctx.rotate(timeSec * 0.75);
    ctx.beginPath();
    for (let i = 0; i < 8; i++) {
      ctx.rotate(TAU / 8);
      ctx.moveTo(19.5 * s, -2 * s);
      ctx.lineTo(24.5 * s, 0);
      ctx.lineTo(19.5 * s, 2 * s);
    }
    ctx.stroke();
    ctx.restore();
  }

  // 2. 可攻擊敵軍脈動鎖定外環
  if (isTarget) {
    const pulse = 1 + Math.sin(timeSec * 5) * 0.08;
    ctx.save();
    ctx.strokeStyle = 'rgba(251, 113, 133, 0.95)';
    ctx.lineWidth = 2.2 * s;
    ctx.setLineDash([5 * s, 3 * s]);
    ctx.beginPath();
    ctx.ellipse(x, y, (rx + 6 * s) * pulse, (ry + 3.2 * s) * pulse, 0, 0, TAU);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }

  // 3. 落地陰影
  ctx.fillStyle = 'rgba(4, 8, 16, 0.52)';
  ctx.beginPath();
  ctx.ellipse(x + 1.5 * s, y + 3 * s, rx + 3 * s, ry + 1.6 * s, 0, 0, TAU);
  ctx.fill();

  // 4. 立體微縮底座（攻方圓盤、守方八角盤；免費旗手配暖金雙緣）
  const traceBase = (cy: number) => {
    ctx.beginPath();
    if (isAttacker) {
      ctx.ellipse(x, cy, rx, ry, 0, 0, TAU);
    } else {
      for (let i = 0; i < 8; i++) {
        const a = ((i + 0.5) * TAU) / 8;
        const px = x + Math.cos(a) * rx;
        const py = cy + Math.sin(a) * ry;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
    }
    ctx.closePath();
  };

  traceBase(y + 3.2 * s);
  ctx.fillStyle = isAttacker ? '#102c4a' : '#4c1623';
  ctx.fill();

  const baseGrad = ctx.createLinearGradient(x, y - ry, x, y + ry);
  if (isAttacker) {
    baseGrad.addColorStop(0, unit.isFreeFlag ? '#38bdf8' : '#2563eb');
    baseGrad.addColorStop(1, '#102c4a');
  } else {
    baseGrad.addColorStop(0, unit.isFreeFlag ? '#fb7185' : '#be123c');
    baseGrad.addColorStop(1, '#4c1623');
  }
  traceBase(y);
  ctx.fillStyle = baseGrad;
  ctx.fill();
  ctx.strokeStyle = unit.isFreeFlag
    ? '#facc15'
    : isSelected
      ? '#fde047'
      : isAttacker
        ? '#93c5fd'
        : '#fda4af';
  ctx.lineWidth = (unit.isFreeFlag ? 2.2 : 1.35) * s;
  ctx.stroke();

  // 5. 底座血量弧環
  if (!isGhost) {
    const hpRatio = clamp(unit.hp / unit.maxHp, 0, 1);
    const ringColor = hpRatio > 0.55 ? '#34d399' : hpRatio > 0.28 ? '#fbbf24' : '#f43f5e';
    ctx.beginPath();
    ctx.ellipse(x, y, rx + 2.2 * s, ry + 1.3 * s, 0, 0, TAU);
    ctx.strokeStyle = 'rgba(2, 6, 23, 0.85)';
    ctx.lineWidth = 3 * s;
    ctx.stroke();

    if (hpRatio > 0) {
      ctx.beginPath();
      ctx.ellipse(
        x,
        y,
        rx + 2.2 * s,
        ry + 1.3 * s,
        0,
        -Math.PI * 0.5,
        -Math.PI * 0.5 + TAU * hpRatio
      );
      ctx.strokeStyle = ringColor;
      ctx.lineWidth = 1.9 * s;
      ctx.stroke();
    }
  }

  // 6. 2.5D 高清微縮兵種 PNG（依方位角自動面向前線＋細微動態）
  const colorPrefix = isAttacker ? 'blue' : 'red';
  const unitAsset = `units/${colorPrefix}_${unit.type}.png` as Hd25dAssetName;
  const img = hd25dAssets.get(unitAsset);
  const dir = facingSignFor(unit.side, theta);
  const artSize = 56 * s;
  const phase = timeSec * 2.8 + unit.x * 1.4 + unit.y * 1.9;
  const bob = !isGhost && timeSec > 0 && unit.type === 'cavalry' ? Math.sin(phase) * 0.9 * s : 0;
  const sway = !isGhost && timeSec > 0 && unit.type === 'flag' ? Math.sin(phase * 0.8) * 0.024 : 0;

  ctx.save();
  ctx.translate(x, y - bob);
  if (sway !== 0) ctx.rotate(sway);
  if (dir < 0) ctx.scale(-1, 1);
  if (img) {
    ctx.drawImage(img, -artSize * 0.5, -artSize * 0.86, artSize, artSize);
  } else {
    // 圖片載入前簡潔立體圓牌備援
    ctx.fillStyle = isAttacker ? '#0284c7' : '#e11d48';
    ctx.beginPath();
    ctx.arc(0, -18 * s, 12 * s, 0, TAU);
    ctx.fill();
    ctx.scale(dir < 0 ? -1 : 1, 1);
    ctx.fillStyle = '#f8fafc';
    ctx.font = `700 ${Math.round(12 * s)}px "Noto Sans TC", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(UNIT_DEFS[unit.type].shortChar, 0, -18 * s);
  }
  ctx.restore();

  // 7. 聚焦型頭頂血量與狀態徽章（選中、懸停、可攻擊目標、殘血、涉水或放大檢視時顯示，平常由底座血量環呈現免遮擋微縮棋身）
  const isHovered =
    scene.hoveredCell !== null &&
    scene.hoveredCell.x === unit.x &&
    scene.hoveredCell.y === unit.y;
  const isWounded = unit.hp < unit.maxHp;
  const showDetailTag =
    !isGhost && (isSelected || isHovered || isTarget || isWounded || standingWater);

  if (showDetailTag) {
    const tagY = y - artSize * 0.84;
    const badgeChars: string[] = [];
    if (canRetreat) badgeChars.push('撤');
    else if (aura) badgeChars.push('★');
    if (standingWater) badgeChars.push('水');

    const label =
      badgeChars.length > 0 ? `${unit.hp}/${unit.maxHp} ${badgeChars.join('')}` : `${unit.hp}/${unit.maxHp}`;
    const fontSize = clamp(10 * s, 8.5, 11.5);
    ctx.font = `700 ${fontSize}px ui-monospace, "Noto Sans TC", sans-serif`;
    const textW = ctx.measureText(label).width + 8;
    const boxH = fontSize + 5;

    drawRoundedRect(ctx, x - textW * 0.5, tagY - boxH * 0.5, textW, boxH, 4);
    ctx.fillStyle = 'rgba(7, 12, 22, 0.9)';
    ctx.fill();
    ctx.strokeStyle = canRetreat
      ? '#f59e0b'
      : unit.isFreeFlag
        ? '#facc15'
        : isSelected
          ? '#fde047'
          : isAttacker
            ? 'rgba(125, 211, 252, 0.72)'
            : 'rgba(253, 164, 175, 0.72)';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = canRetreat ? '#fde68a' : '#f8fafc';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, x, tagY + 0.5);
  }

  ctx.restore();
}

/** 繪製 2.5D 貼合高程之移動預覽路徑線 */
function drawPath25D(
  ctx: CanvasRenderingContext2D,
  path: readonly GridCoord[],
  map: readonly (readonly TerrainCell[])[],
  metrics: Board25DMetrics,
  isStaged: boolean,
  isCharge: boolean,
  cost: number | null
): void {
  if (path.length < 2) return;
  ctx.save();
  ctx.strokeStyle = isCharge ? '#facc15' : isStaged ? '#38bdf8' : 'rgba(186, 230, 253, 0.92)';
  ctx.lineWidth = isStaged ? 3.5 : 2.6;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (!isStaged) ctx.setLineDash([7, 5]);

  ctx.beginPath();
  let endPt = { x: 0, y: 0 };
  for (let i = 0; i < path.length; i++) {
    const c = path[i]!;
    const elev = cellVisualElevation(map[c.y]?.[c.x]);
    const pt = projectBase25D(c.x + 0.5, c.y + 0.5, elev + 0.08, metrics);
    if (i === 0) ctx.moveTo(pt.x, pt.y);
    else ctx.lineTo(pt.x, pt.y);
    endPt = pt;
  }
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.fillStyle = isCharge ? '#facc15' : '#38bdf8';
  ctx.beginPath();
  ctx.arc(endPt.x, endPt.y, 4.5, 0, TAU);
  ctx.fill();

  if (cost !== null || isCharge) {
    const label = isCharge ? `⚡衝鋒 · ${cost ?? ''}MP` : `${cost} MP`;
    ctx.font = '700 10px "Noto Sans TC", ui-monospace, sans-serif';
    const textW = ctx.measureText(label).width + 10;
    drawRoundedRect(ctx, endPt.x - textW / 2, endPt.y - 24, textW, 16, 4);
    ctx.fillStyle = isCharge ? 'rgba(113, 63, 18, 0.94)' : 'rgba(15, 23, 42, 0.92)';
    ctx.fill();
    ctx.strokeStyle = isCharge ? '#facc15' : 'rgba(56, 189, 248, 0.72)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = isCharge ? '#fef08a' : '#e0f2fe';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, endPt.x, endPt.y - 16);
  }
  ctx.restore();
}

/** 繪製螢幕空間浮動戰鬥預測小窗 */
function drawCombatTooltip25D(
  ctx: CanvasRenderingContext2D,
  tooltip: HoverCombatTooltip,
  scene: Board2DRenderScene,
  camera: Board25DCamera,
  viewport: ViewportSize
): void {
  const cell = scene.map[tooltip.targetCoord.y]?.[tooltip.targetCoord.x];
  const elev = cellVisualElevation(cell);
  const pt = projectScreen25D(
    tooltip.targetCoord.x + 0.5,
    tooltip.targetCoord.y + 0.5,
    elev + 0.9,
    scene.dimensions,
    viewport,
    camera
  );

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
  const bx = clamp(pt.x - boxW / 2, 8, viewport.width - boxW - 8);
  const by = clamp(pt.y - boxH - 18, 8, viewport.height - boxH - 8);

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

/** 渲染完整 2.5D 高清微縮沙盤（與 2D 共用同一份迷霧安全 Board2DRenderScene） */
export function renderBoard25D(
  ctx: CanvasRenderingContext2D,
  camera: Board25DCamera,
  viewport: ViewportSize,
  scene: Board2DRenderScene
): void {
  hd25dAssets.preload();

  const { width, height } = scene.dimensions;
  const timeSec = scene.animationTimeMs / 1000;
  const metrics = computeMetrics25D(scene.dimensions, viewport, camera.theta);
  const decor = getMapDecor(scene.map, scene.dimensions);

  ctx.save();
  ctx.clearRect(0, 0, viewport.width, viewport.height);

  // 沉穩戰略沙盤背景微光漸層
  const bg = ctx.createRadialGradient(
    viewport.width * 0.5,
    viewport.height * 0.45,
    30,
    viewport.width * 0.5,
    viewport.height * 0.5,
    Math.max(viewport.width, viewport.height) * 0.75
  );
  bg.addColorStop(0, '#131d2b');
  bg.addColorStop(0.65, '#0b111b');
  bg.addColorStop(1, '#060a10');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, viewport.width, viewport.height);

  // 進入鏡頭 pan + zoom 變換
  const hw = viewport.width * 0.5;
  const hh = viewport.height * 0.5;
  ctx.translate(hw + camera.panX, hh + camera.panY);
  ctx.scale(camera.zoom, camera.zoom);
  ctx.translate(-hw, -hh);

  // 1. 棋盤立體木石台座
  drawBoardPlinth(ctx, scene.dimensions, metrics);

  // 2. 依旋轉方位由遠到近排序所有棋盤格（Painter's Order）
  const orderedCells: { x: number; y: number; depth: number }[] = [];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const c = projectBase25D(x + 0.5, y + 0.5, 0, metrics);
      orderedCells.push({ x, y, depth: c.depth });
    }
  }
  orderedCells.sort((a, b) => a.depth - b.depth);

  // 準備部署區與單位佔格快速索引
  const attackerZoneSet = new Set(scene.deploymentZones.attacker.map((c) => `${c.x},${c.y}`));
  const defenderZoneSet = new Set(scene.deploymentZones.defender.map((c) => `${c.x},${c.y}`));
  const unitCellSet = new Set<string>();
  for (const u of scene.units) {
    if (!u.alive || u.retreated) continue;
    unitCellSet.add(`${u.x},${u.y}`);
  }

  const isCellFogged = (x: number, y: number, cell: TerrainCell): { fog: boolean; forestOnly: boolean } => {
    if (scene.perspective === 'omniscient' || !scene.vision) {
      return { fog: false, forestOnly: false };
    }
    const vis = scene.vision.tileVisible[y]?.[x] ?? false;
    const fRev = scene.vision.forestReveal[y]?.[x] ?? false;
    if (!vis) return { fog: true, forestOnly: false };
    if (cell.terrain === 'forest' && !fRev) return { fog: true, forestOnly: true };
    return { fog: false, forestOnly: false };
  };

  // 3. 繪製全部地表、部署區高亮、可達格與基礎迷霧（由遠到近）
  const fogCloudImg = hd25dAssets.get('terrain/fog_cloud.png');
  for (const { x, y } of orderedCells) {
    const cell = scene.map[y]?.[x];
    if (!cell) continue;
    drawTileSurface25D(ctx, x, y, cell, scene.map, metrics, timeSec, decor, width);

    const elev = cellVisualElevation(cell);
    const quad: [ProjectedPoint, ProjectedPoint, ProjectedPoint, ProjectedPoint] = [
      projectBase25D(x, y, elev, metrics),
      projectBase25D(x + 1, y, elev, metrics),
      projectBase25D(x + 1, y + 1, elev, metrics),
      projectBase25D(x, y + 1, elev, metrics)
    ];

    const key = `${x},${y}`;

    // 部署區覆蓋層
    const showAtkStrong = scene.phase === 'deployment' && scene.deploymentActiveSide === 'attacker';
    const showDefStrong = scene.phase === 'deployment' && scene.deploymentActiveSide === 'defender';
    if (attackerZoneSet.has(key) && (scene.phase !== 'deployment' || showAtkStrong)) {
      tracePoly(ctx, quad);
      ctx.fillStyle = showAtkStrong ? 'rgba(56, 189, 248, 0.28)' : 'rgba(56, 189, 248, 0.08)';
      ctx.fill();
      ctx.strokeStyle = showAtkStrong ? 'rgba(125, 211, 252, 0.92)' : 'rgba(56, 189, 248, 0.34)';
      ctx.lineWidth = showAtkStrong ? 1.6 : 1;
      if (!showAtkStrong) ctx.setLineDash([4, 4]);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    if (defenderZoneSet.has(key) && (scene.phase !== 'deployment' || showDefStrong)) {
      tracePoly(ctx, quad);
      ctx.fillStyle = showDefStrong ? 'rgba(244, 63, 94, 0.28)' : 'rgba(244, 63, 94, 0.08)';
      ctx.fill();
      ctx.strokeStyle = showDefStrong ? 'rgba(253, 164, 175, 0.92)' : 'rgba(244, 63, 94, 0.34)';
      ctx.lineWidth = showDefStrong ? 1.6 : 1;
      if (!showDefStrong) ctx.setLineDash([4, 4]);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // 戰爭迷霧格面遮罩（嚴格遵循 vision）
    const { fog, forestOnly } = isCellFogged(x, y, cell);
    if (fog) {
      tracePoly(ctx, quad);
      ctx.fillStyle = forestOnly ? 'rgba(10, 22, 26, 0.56)' : 'rgba(7, 13, 24, 0.68)';
      ctx.fill();
      if (fogCloudImg && !forestOnly) {
        ctx.save();
        tracePoly(ctx, quad);
        ctx.clip();
        ctx.globalAlpha = 0.24;
        const center = projectBase25D(x + 0.5, y + 0.5, elev, metrics);
        const drift = Math.sin(timeSec * 0.35 + x * 0.7 + y * 0.4) * metrics.tw * 0.12;
        const cw = metrics.tw * 1.45;
        ctx.drawImage(fogCloudImg, center.x - cw * 0.5 + drift, center.y - cw * 0.35, cw, cw * 0.7);
        ctx.restore();
      }
    }

    // 可達移動格覆蓋
    if (!scene.stagedMove) {
      const reach = scene.reachable.get(key);
      if (reach) {
        tracePoly(ctx, quad);
        ctx.fillStyle = reach.entersZoc
          ? 'rgba(245, 158, 11, 0.32)'
          : 'rgba(56, 189, 248, 0.28)';
        ctx.fill();
        ctx.strokeStyle = reach.entersZoc
          ? 'rgba(251, 191, 36, 0.92)'
          : 'rgba(125, 211, 252, 0.85)';
        ctx.lineWidth = 1.6;
        ctx.stroke();
      }
    }

    // 懸停格金框
    if (scene.hoveredCell && scene.hoveredCell.x === x && scene.hoveredCell.y === y) {
      tracePoly(ctx, quad);
      ctx.strokeStyle = 'rgba(253, 224, 71, 0.95)';
      ctx.lineWidth = 2.1;
      ctx.stroke();
    }
  }

  // 4. 移動路徑預覽線（繪於地表之上、棋子之下）
  if (scene.stagedMove) {
    drawPath25D(
      ctx,
      scene.stagedMove.path,
      scene.map,
      metrics,
      true,
      scene.stagedMove.isChargeReady,
      null
    );
  } else if (scene.hoverPath && scene.hoverPath.length >= 2) {
    drawPath25D(
      ctx,
      scene.hoverPath,
      scene.map,
      metrics,
      false,
      scene.hoverPathCharge,
      scene.hoverPathCost
    );
  }

  // 5. 深度排序渲染立體物件：所有松樹／灌木與可見棋子統一依等距 depth 由遠到近穿插繪製！
  type Drawable3D =
    | { readonly depth: number; readonly kind: 'prop'; readonly prop: ForestProp; readonly dimmed: boolean; readonly fogged: boolean }
    | { readonly depth: number; readonly kind: 'unit'; readonly unit: TacticalUnit; readonly isGhost: boolean };

  const queue3d: Drawable3D[] = [];

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const cell = scene.map[y]?.[x];
      if (!cell) continue;
      const key = `${x},${y}`;
      const fProps = decor.forestPropsByCell[y * width + x];
      if (fProps && fProps.length > 0) {
        const hasUnitHere = unitCellSet.has(key);
        const { fog } = isCellFogged(x, y, cell);
        for (const prop of fProps) {
          const p = projectBase25D(prop.gx, prop.gy, 0, metrics);
          queue3d.push({ depth: p.depth, kind: 'prop', prop, dimmed: hasUnitHere, fogged: fog });
        }
      }
    }
  }

  for (const unit of scene.units) {
    if (!unit.alive || unit.retreated) continue;
    const elev = cellVisualElevation(scene.map[unit.y]?.[unit.x]);
    const p = projectBase25D(unit.x + 0.5, unit.y + 0.5, elev, metrics);
    const dimmed = scene.stagedMove?.unitId === unit.id;
    queue3d.push({ depth: p.depth + 0.04, kind: 'unit', unit, isGhost: dimmed });
  }

  if (scene.stagedMove) {
    const movingUnit = scene.units.find((u) => u.id === scene.stagedMove?.unitId);
    if (movingUnit) {
      const dest = scene.stagedMove.dest;
      const elev = cellVisualElevation(scene.map[dest.y]?.[dest.x]);
      const p = projectBase25D(dest.x + 0.5, dest.y + 0.5, elev, metrics);
      queue3d.push({
        depth: p.depth + 0.05,
        kind: 'unit',
        unit: { ...movingUnit, x: dest.x, y: dest.y },
        isGhost: false
      });
    }
  }

  queue3d.sort((a, b) => a.depth - b.depth);

  for (const item of queue3d) {
    if (item.kind === 'prop') {
      drawForestProp25D(ctx, item.prop, metrics, item.dimmed, item.fogged);
    } else {
      drawUnit25D(ctx, item.unit, metrics, scene, camera.theta, timeSec, item.isGhost);
    }
  }

  // 6. 沿著朝向攝影機的前側雙邊繪製清晰不重疊的座標軸刻度
  if (scene.showGridCoords) {
    ctx.fillStyle = 'rgba(186, 203, 224, 0.82)';
    ctx.font = `600 ${clamp(metrics.tw * 0.2, 8.5, 11.5)}px ui-monospace, SFMono-Regular, monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    // 判斷南北哪條邊在下方、東西哪條邊在下方
    const southPt = projectBase25D(width * 0.5, height, 0, metrics);
    const northPt = projectBase25D(width * 0.5, 0, 0, metrics);
    const xLabelY = southPt.y >= northPt.y ? height + 0.42 : -0.42;

    const eastPt = projectBase25D(width, height * 0.5, 0, metrics);
    const westPt = projectBase25D(0, height * 0.5, 0, metrics);
    const yLabelX = eastPt.y >= westPt.y ? width + 0.42 : -0.42;

    for (let x = 0; x < width; x++) {
      const pt = projectBase25D(x + 0.5, xLabelY, 0, metrics);
      ctx.fillText(String(x), pt.x, pt.y + metrics.plinthDepth * 0.55);
    }
    for (let y = 0; y < height; y++) {
      const pt = projectBase25D(yLabelX, y + 0.5, 0, metrics);
      ctx.fillText(String(y), pt.x, pt.y + metrics.plinthDepth * 0.55);
    }
  }

  ctx.restore();

  // 7. 螢幕空間浮動戰鬥預測小窗
  if (scene.combatTooltip) {
    drawCombatTooltip25D(ctx, scene.combatTooltip, scene, camera, viewport);
  }
}
