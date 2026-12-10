/**
 * 共用基礎型別與不變常數（角色 A 定義與鎖定，角色 B 唯讀不可私改）
 *
 * 本模組嚴禁包含任何瀏覽器 DOM 型別或 AI 啟發式權重。
 */

/** 戰術棋盤合法尺寸邊界（支援矩形，寬與高各自介於 10～20） */
export const TACTICAL_BOARD_LIMITS = Object.freeze({
  minWidth: 10,
  maxWidth: 20,
  minHeight: 10,
  maxHeight: 20
});

/** 戰術單局最小回合上限（隨戰場規模自 120 向上浮動） */
export const BASE_TURN_LIMIT = 120;

/** 免費自帶旗手配發門檻：戰場寬度 <= 8 配 1 名，>= 9 配 2 名 */
export const FREE_FLAG_WIDTH_THRESHOLD = 8;

/** 棋盤格整數座標（x 向右遞增，y 向下遞增） */
export interface GridCoord {
  readonly x: number;
  readonly y: number;
}

/** 矩形戰術戰場尺寸 */
export interface BoardDimensions {
  readonly width: number;
  readonly height: number;
}

/** 戰術地形種類（新版新增可進入之 water 水域） */
export type TerrainType = 'plain' | 'hill' | 'forest' | 'water';

/** 單一戰術地圖格資料 */
export interface TerrainCell {
  readonly terrain: TerrainType;
  /** 海拔高度：0 為平地／樹林／水域，1 為高地 */
  readonly elev: 0 | 1;
}

/** 所有兵種鍵值（含戰鬥免費自帶之 flag 旗手） */
export type UnitType = 'flag' | 'shield' | 'spear' | 'archer' | 'cavalry';

/** 可招募並保留於大地圖永久名冊之兵種（排除戰鬥免費自帶的旗手） */
export type RecruitableUnitType = Exclude<UnitType, 'flag'>;

/** 單場戰術戰鬥中之攻守雙方身份 */
export type BattleSide = 'attacker' | 'defender';

/** 大地圖勢力識別鍵（原生支援任意多勢力擴充） */
export type FactionId = string;

/** 通用戰術 AI 難度階梯（對標舊版戰士 → 將軍 → 元帥） */
export type AiDifficulty = 'warrior' | 'general' | 'marshal';

/** 勢力人才強度權重分佈（非負權重，於每場戰鬥依確定性種子抽樣難度） */
export type TalentProfile = Readonly<Record<AiDifficulty, number>>;

/** 確定性亂數種子（非負 32-bit 整數） */
export type RngSeed = number;

/** 標準不可變結果型別（取代無差別拋錯，方便無頭驗證與 UI 呈現錯誤原因） */
export type Result<T, E = string> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

/** 純規則兵種靜態定義（不含任何 AI 估值欄位） */
export interface UnitDefinition {
  readonly type: UnitType;
  readonly name: string;
  readonly shortChar: string;
  readonly maxHp: number;
  readonly baseAtk: number;
  readonly baseDef: number;
  readonly mp: number;
  readonly vision: number;
  /** 招募金錢成本；免費自帶旗手為 null */
  readonly recruitCost: number | null;
  readonly rangeDesc: string;
  readonly traitDesc: string;
}

/** 純規則地形靜態定義 */
export interface TerrainDefinition {
  readonly terrain: TerrainType;
  readonly name: string;
  readonly elev: 0 | 1;
  /** 自平地進入該格之基礎移動消耗（高地間／下高地於引擎依海拔差判定為 1） */
  readonly enterMpCost: number;
  /** 守方立於此地形時之近／全距基礎防禦修正（樹林 +1，水域 -1） */
  readonly defenseModifier: number;
  /** 守方立於此地形受距 >= 2 遠程攻擊時額外防禦修正（樹林 +1） */
  readonly rangedDefenseBonus: number;
  /** 低地觀察者射線經過此格時是否阻斷後方視線 */
  readonly blocksLowSight: boolean;
  /** 是否套用樹林隱蔽規則（須歐幾里得距離 <= 2.05 且有射線才現形） */
  readonly grantsForestConcealment: boolean;
  /** 輕騎停於此格時是否禁止觸發衝鋒 */
  readonly forbidsCavalryCharge: boolean;
  readonly description: string;
}
