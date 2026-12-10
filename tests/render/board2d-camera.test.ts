import { describe, expect, it } from 'vitest';
import {
  BASE_TILE_PX,
  BOARD_MARGIN_PX,
  CAMERA_MAX_ZOOM,
  CAMERA_MIN_ZOOM,
  cellCenterToWorld,
  createFitCamera,
  panCamera,
  screenToCell,
  zoomCameraAt
} from '../../src/render/board2d.ts';

describe('Canvas 2D 戰術棋盤鏡頭與點格投影（10×10～20×20 動態矩形）', () => {
  it.each([
    { width: 10, height: 10 },
    { width: 10, height: 16 },
    { width: 16, height: 14 },
    { width: 20, height: 20 }
  ])('%o 棋盤初始置中鏡頭可精準反算四角落格心與越界外緣', (dims) => {
    const viewport = { width: 800, height: 600 };
    const cam = createFitCamera(dims, viewport);
    expect(cam.zoom).toBeGreaterThanOrEqual(CAMERA_MIN_ZOOM);
    expect(cam.zoom).toBeLessThanOrEqual(CAMERA_MAX_ZOOM);

    const corners = [
      { x: 0, y: 0 },
      { x: dims.width - 1, y: 0 },
      { x: 0, y: dims.height - 1 },
      { x: dims.width - 1, y: dims.height - 1 }
    ];
    for (const c of corners) {
      const world = cellCenterToWorld(c);
      const sx = cam.offsetX + world.x * cam.zoom;
      const sy = cam.offsetY + world.y * cam.zoom;
      expect(screenToCell(sx, sy, cam, dims)).toEqual(c);
    }

    // 棋盤外側點擊應回傳 null
    const outX = cam.offsetX + (BOARD_MARGIN_PX - 10) * cam.zoom;
    const outY = cam.offsetY + (BOARD_MARGIN_PX - 10) * cam.zoom;
    expect(screenToCell(outX, outY, cam, dims)).toBeNull();
  });

  it('滾輪以游標位置為中心縮放時，游標指著的世界格保持鎖定不動', () => {
    const dims = { width: 20, height: 20 };
    const viewport = { width: 820, height: 600 };
    const start = createFitCamera(dims, viewport);

    // 挑選 (14, 12) 的螢幕座標作為游標錨點
    const targetCell = { x: 14, y: 12 };
    const worldPt = cellCenterToWorld(targetCell);
    const anchorX = start.offsetX + worldPt.x * start.zoom;
    const anchorY = start.offsetY + worldPt.y * start.zoom;

    const zoomedIn = zoomCameraAt(start, 2.0, anchorX, anchorY, dims, viewport);
    expect(zoomedIn.zoom).toBe(2.0);
    expect(screenToCell(anchorX, anchorY, zoomedIn, dims)).toEqual(targetCell);

    // 縮放至超過上下限應受安全邊界夾制
    expect(zoomCameraAt(zoomedIn, 99, anchorX, anchorY, dims, viewport).zoom).toBe(CAMERA_MAX_ZOOM);
    expect(zoomCameraAt(zoomedIn, 0.01, anchorX, anchorY, dims, viewport).zoom).toBe(CAMERA_MIN_ZOOM);
  });

  it('右鍵拖曳平移可將 20×20 角落拉進畫面且受邊界防拖飛夾制', () => {
    const dims = { width: 20, height: 20 };
    const viewport = { width: 760, height: 560 };
    const zoomed = zoomCameraAt(
      createFitCamera(dims, viewport),
      1.8,
      viewport.width / 2,
      viewport.height / 2,
      dims,
      viewport
    );
    const panned = panCamera(zoomed, -120, -80, dims, viewport);
    expect(panned.offsetX).toBeLessThan(zoomed.offsetX);
    expect(panned.offsetY).toBeLessThan(zoomed.offsetY);

    // 單格世界偏移精確驗證
    const oneTile = panCamera(zoomed, BASE_TILE_PX * zoomed.zoom, 0, dims, viewport);
    const before = screenToCell(viewport.width / 2, viewport.height / 2, zoomed, dims);
    const after = screenToCell(viewport.width / 2, viewport.height / 2, oneTile, dims);
    expect(before).not.toBeNull();
    expect(after).not.toBeNull();
    expect(after!.x).toBe(before!.x - 1);
    expect(after!.y).toBe(before!.y);

    // 極端拖曳不會把棋盤移至 NaN 或無限遠
    const extreme = panCamera(zoomed, 999999, -999999, dims, viewport);
    expect(Number.isFinite(extreme.offsetX)).toBe(true);
    expect(Number.isFinite(extreme.offsetY)).toBe(true);
    expect(extreme.offsetX).toBeLessThanOrEqual(200);
  });
});
