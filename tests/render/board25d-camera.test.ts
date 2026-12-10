import { describe, expect, it } from 'vitest';
import { generateBattleMap } from '../../src/data/index.ts';
import {
  CAMERA_25D_MAX_ZOOM,
  CAMERA_25D_MIN_ZOOM,
  cellVisualElevation,
  createFitCamera25D,
  panCamera25D,
  projectScreen25D,
  rotateCamera25D,
  screenToBase25D,
  screenToCell25D,
  zoomCamera25DAt
} from '../../src/render/board25d.ts';
import { HD25D_ASSET_NAMES } from '../../src/render/board25dAssets.ts';

describe('2.5D 高清微縮沙盤鏡頭與精確拾取', () => {
  const viewport = { width: 820, height: 560 };

  it('資產清單完整涵蓋 public/assets/hd25d 全部 26 張本地預繪 PNG', () => {
    expect(HD25D_ASSET_NAMES.length).toBe(26);
    expect(new Set(HD25D_ASSET_NAMES).size).toBe(26);
    expect(HD25D_ASSET_NAMES).toContain('terrain/grass.png');
    expect(HD25D_ASSET_NAMES).toContain('terrain/cliff_face.png');
    expect(HD25D_ASSET_NAMES).toContain('terrain/fog_cloud.png');
    expect(HD25D_ASSET_NAMES).toContain('units/blue_flag.png');
    expect(HD25D_ASSET_NAMES).toContain('units/red_cavalry.png');
  });

  it('跨 10×10、10×16、20×20 非對稱矩形與水域高地，投影與逆畫家序拾取完全精準', () => {
    const cases = [
      { tpl: 'wilderness_river', width: 10, height: 10, seed: 101 },
      { tpl: 'pass_gorge', width: 10, height: 16, seed: 202 },
      { tpl: 'town_moat', width: 20, height: 20, seed: 303 }
    ] as const;

    for (const c of cases) {
      const board = generateBattleMap(c.tpl, { width: c.width, height: c.height }, c.seed);
      const cam = createFitCamera25D(0);

      // 抽查平地、高地、水域與邊角格
      const samples: { x: number; y: number }[] = [
        { x: 0, y: 0 },
        { x: c.width - 1, y: c.height - 1 },
        { x: Math.floor(c.width / 2), y: Math.floor(c.height / 2) }
      ];
      for (const terrain of ['plain', 'hill', 'forest', 'water'] as const) {
        let found: { x: number; y: number } | null = null;
        for (let y = 0; y < c.height && !found; y++) {
          for (let x = 0; x < c.width && !found; x++) {
            if (board.map[y]![x]!.terrain === terrain) found = { x, y };
          }
        }
        if (found) samples.push(found);
      }

      for (const cell of samples) {
        const elev = cellVisualElevation(board.map[cell.y]![cell.x]!);
        const scr = projectScreen25D(
          cell.x + 0.5,
          cell.y + 0.5,
          elev,
          board.dimensions,
          viewport,
          cam
        );
        expect(scr.x).toBeGreaterThan(0);
        expect(scr.x).toBeLessThan(viewport.width);
        expect(scr.y).toBeGreaterThan(0);
        expect(scr.y).toBeLessThan(viewport.height);

        const picked = screenToCell25D(scr.x, scr.y, board.map, board.dimensions, viewport, cam);
        expect(picked).toEqual(cell);
      }
    }
  });

  it('360° 多方位旋轉下高地、水域與四角點格拾取維持精準', () => {
    const board = generateBattleMap('farm_riverland', { width: 16, height: 14 }, 777);
    const angles = [0, Math.PI / 4, Math.PI / 2, Math.PI, -Math.PI / 2, -Math.PI / 4];

    for (const theta of angles) {
      const cam = rotateCamera25D(createFitCamera25D(0), theta, viewport);
      for (const target of [
        { x: 1, y: 1 },
        { x: 8, y: 7 },
        { x: 14, y: 12 }
      ]) {
        const elev = cellVisualElevation(board.map[target.y]![target.x]!);
        const scr = projectScreen25D(
          target.x + 0.5,
          target.y + 0.5,
          elev,
          board.dimensions,
          viewport,
          cam
        );
        const picked = screenToCell25D(scr.x, scr.y, board.map, board.dimensions, viewport, cam);
        expect(picked).toEqual(target);
      }
    }
  });

  it('游標中心縮放保持游標所指基礎座標點不漂移，且遵守縮放與平移邊界', () => {
    const cam0 = createFitCamera25D(0);
    const anchorX = 310;
    const anchorY = 240;
    const before = screenToBase25D(anchorX, anchorY, viewport, cam0);

    const zoomed = zoomCamera25DAt(cam0, 1.85, anchorX, anchorY, viewport);
    const after = screenToBase25D(anchorX, anchorY, viewport, zoomed);
    expect(zoomed.zoom).toBeCloseTo(1.85, 5);
    expect(after.x).toBeCloseTo(before.x, 4);
    expect(after.y).toBeCloseTo(before.y, 4);

    const overMax = zoomCamera25DAt(cam0, 99, anchorX, anchorY, viewport);
    expect(overMax.zoom).toBe(CAMERA_25D_MAX_ZOOM);

    const underMin = zoomCamera25DAt(cam0, 0.01, anchorX, anchorY, viewport);
    expect(underMin.zoom).toBe(CAMERA_25D_MIN_ZOOM);

    const pannedFar = panCamera25D(zoomed, 99999, -99999, viewport);
    expect(Math.abs(pannedFar.panX)).toBeLessThanOrEqual(viewport.width * 0.48 * zoomed.zoom + 1);
    expect(Math.abs(pannedFar.panY)).toBeLessThanOrEqual(viewport.height * 0.48 * zoomed.zoom + 1);
  });
});
