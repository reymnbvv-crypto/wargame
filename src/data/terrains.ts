import type { TerrainDefinition, TerrainType } from '../contracts/index.ts';

/**
 * 純規則戰術地形靜態資料表（含新版可進入之 water 水域）
 */
export const TERRAIN_DEFS: Readonly<Record<TerrainType, TerrainDefinition>> = Object.freeze({
  plain: Object.freeze({
    terrain: 'plain',
    name: '平地',
    elev: 0,
    enterMpCost: 1,
    defenseModifier: 0,
    rangedDefenseBonus: 0,
    blocksLowSight: false,
    grantsForestConcealment: false,
    forbidsCavalryCharge: false,
    description: '標準地形（海拔 0），移動消耗 1 MP，無攻防或視野修正。'
  }),
  hill: Object.freeze({
    terrain: 'hill',
    name: '高地',
    elev: 1,
    enterMpCost: 2,
    defenseModifier: 0,
    rangedDefenseBonus: 0,
    blocksLowSight: true,
    grantsForestConcealment: false,
    forbidsCavalryCharge: false,
    description:
      '制高點（海拔 1）；由低處上坡耗 2 MP（高地間或下坡 1 MP）；視野 +1、高打低攻 +1／低打高攻 -1、弓手射程擴至 2～4 格。'
  }),
  forest: Object.freeze({
    terrain: 'forest',
    name: '樹林',
    elev: 0,
    enterMpCost: 2,
    defenseModifier: 1,
    rangedDefenseBonus: 1,
    blocksLowSight: true,
    grantsForestConcealment: true,
    forbidsCavalryCharge: true,
    description:
      '隱蔽掩體（海拔 0）；入林耗 2 MP；守方防 +1（受距 ≥2 遠程再 +1）；林內敵軍須歐距 ≤2.05 且有射線方現形；禁輕騎衝鋒。'
  }),
  water: Object.freeze({
    terrain: 'water',
    name: '水域',
    elev: 0,
    enterMpCost: 2,
    defenseModifier: -1,
    rangedDefenseBonus: 0,
    blocksLowSight: false,
    grantsForestConcealment: false,
    forbidsCavalryCharge: true,
    description:
      '可涉水進入之危險地形（海拔 0）；入水耗 2 MP；水中立足不穩防禦 -1、開闊無隱蔽且不阻擋視線；禁輕騎衝鋒（半渡而擊）。'
  })
});

export const TERRAIN_TYPES: readonly TerrainType[] = Object.freeze([
  'plain',
  'hill',
  'forest',
  'water'
]);
