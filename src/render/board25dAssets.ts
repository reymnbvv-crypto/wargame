/**
 * 2.5D 高清微縮沙盤本地 PNG 素材載入管理器
 *
 * 完整沿用 public/assets/hd25d/ 下全部 26 張本地預繪 PNG（兵種 10、地表 5、植被岩石 11），
 * 採分批排隊載入與失敗自動重試機制，兼顧受限代理／弱網路環境與首屏順暢度。
 */

export const HD25D_ASSET_NAMES = Object.freeze([
  // 優先載入兵種與地表核心素材，再載入裝飾 props
  'units/blue_flag.png',
  'units/blue_shield.png',
  'units/blue_spear.png',
  'units/blue_archer.png',
  'units/blue_cavalry.png',
  'units/red_flag.png',
  'units/red_shield.png',
  'units/red_spear.png',
  'units/red_archer.png',
  'units/red_cavalry.png',
  'terrain/grass.png',
  'terrain/hilltop.png',
  'terrain/forest_floor.png',
  'terrain/cliff_face.png',
  'terrain/fog_cloud.png',
  'props/pine_a.png',
  'props/pine_b.png',
  'props/pine_c.png',
  'props/bush_a.png',
  'props/bush_b.png',
  'props/fern.png',
  'props/flowers.png',
  'props/grass_tuft.png',
  'props/rock_a.png',
  'props/rock_b.png',
  'props/rubble.png'
] as const);

export type Hd25dAssetName = (typeof HD25D_ASSET_NAMES)[number];

export interface Hd25dAssetStore {
  get(name: Hd25dAssetName): HTMLImageElement | null;
  isAllLoaded(): boolean;
  loadedCount(): number;
  totalCount(): number;
  subscribe(listener: () => void): () => void;
  preload(): void;
}

const MAX_CONCURRENT_LOADS = 4;
const MAX_RETRY_PER_ASSET = 2;

class BrowserHd25dAssetStore implements Hd25dAssetStore {
  private readonly images = new Map<Hd25dAssetName, HTMLImageElement>();
  private readonly listeners = new Set<() => void>();
  private readonly queue: { name: Hd25dAssetName; attempt: number }[] = [];
  private inFlight = 0;
  private started = false;

  get(name: Hd25dAssetName): HTMLImageElement | null {
    const img = this.images.get(name);
    if (!img || !img.complete || img.naturalWidth <= 0) return null;
    return img;
  }

  isAllLoaded(): boolean {
    return this.images.size >= HD25D_ASSET_NAMES.length;
  }

  loadedCount(): number {
    return this.images.size;
  }

  totalCount(): number {
    return HD25D_ASSET_NAMES.length;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    for (const fn of this.listeners) {
      fn();
    }
  }

  private pump(): void {
    if (typeof Image === 'undefined') return;
    const base = `${import.meta.env.BASE_URL}assets/hd25d/`;
    while (this.inFlight < MAX_CONCURRENT_LOADS && this.queue.length > 0) {
      const task = this.queue.shift()!;
      if (this.images.has(task.name)) continue;
      this.inFlight++;
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => {
        this.inFlight--;
        this.images.set(task.name, img);
        this.notify();
        this.pump();
      };
      img.onerror = () => {
        this.inFlight--;
        if (task.attempt < MAX_RETRY_PER_ASSET) {
          window.setTimeout(() => {
            this.queue.push({ name: task.name, attempt: task.attempt + 1 });
            this.pump();
          }, 300 * (task.attempt + 1));
        }
        this.pump();
      };
      img.src = `${base}${task.name}`;
    }
  }

  preload(): void {
    if (typeof Image === 'undefined') return;
    if (!this.started) {
      this.started = true;
      for (const name of HD25D_ASSET_NAMES) {
        this.queue.push({ name, attempt: 0 });
      }
      this.pump();
      return;
    }
    // 若先前有未載入完成的資源且目前佇列已空，再次溫和補載
    if (this.inFlight === 0 && this.queue.length === 0 && !this.isAllLoaded()) {
      for (const name of HD25D_ASSET_NAMES) {
        if (!this.images.has(name)) {
          this.queue.push({ name, attempt: 0 });
        }
      }
      this.pump();
    }
  }
}

export const hd25dAssets: Hd25dAssetStore = new BrowserHd25dAssetStore();
