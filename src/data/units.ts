import type { RecruitableUnitType, UnitDefinition, UnitType } from '../contracts/index.ts';

/**
 * 純規則兵種靜態數值表（不含任何 AI 估值或策略權重）
 *
 * 數值承襲《迷霧陣線》核心戰鬥公式，並配合新版「自帶旗手撤退樞紐」與「大戰略徵兵成本」更新。
 */
export const UNIT_DEFS: Readonly<Record<UnitType, UnitDefinition>> = Object.freeze({
  flag: Object.freeze({
    type: 'flag',
    name: '旗手',
    shortChar: '旗',
    maxHp: 9,
    baseAtk: 4,
    baseDef: 3,
    mp: 3,
    vision: 3,
    recruitCost: null,
    rangeDesc: '1 格',
    traitDesc:
      '戰鬥免費自帶（戰後不保留）；軍旗激勵（周圍曼距 1～2 格友軍攻+1、防+1，多旗不疊加）；站立於己方部署區時開啟友軍撤離通道；陣亡將扣減戰役聲望與金援評價。'
  }),
  shield: Object.freeze({
    type: 'shield',
    name: '重盾步兵',
    shortChar: '盾',
    maxHp: 10,
    baseAtk: 4,
    baseDef: 5,
    mp: 2,
    vision: 2,
    recruitCost: 65,
    rangeDesc: '1 格',
    traitDesc:
      '控制區 ZoC（踏入即停、離開 +1 MP）；受距 ≥2 遠程攻擊防+2；遭輕騎衝鋒時觸發破盾衝散（防-3 且無法反擊）。'
  }),
  spear: Object.freeze({
    type: 'spear',
    name: '長矛兵',
    shortChar: '矛',
    maxHp: 10,
    baseAtk: 6,
    baseDef: 3,
    mp: 3,
    vision: 2,
    recruitCost: 60,
    rangeDesc: '1～2 格直線',
    traitDesc:
      '長柄突刺（直線距 2 可越過友軍攻擊，距 2 攻-1，不可平地高打／隔高／越敵）；反騎槍陣（對輕騎攻+2）。'
  }),
  archer: Object.freeze({
    type: 'archer',
    name: '弓手',
    shortChar: '弓',
    maxHp: 7,
    baseAtk: 7,
    baseDef: 1,
    mp: 2,
    vision: 3,
    recruitCost: 75,
    rangeDesc: '2～3 格（高地 2～4）',
    traitDesc: '曲射支援（可射擊陣營共享視野內目標）；無法攻擊距 1、無法近戰反擊。'
  }),
  cavalry: Object.freeze({
    type: 'cavalry',
    name: '輕騎',
    shortChar: '騎',
    maxHp: 9,
    baseAtk: 5,
    baseDef: 2,
    mp: 4,
    vision: 4,
    recruitCost: 70,
    rangeDesc: '1 格',
    traitDesc:
      '衝鋒（起終曼距 ≥3 且終點非樹林與水域時攻+2）；破盾衝散（衝鋒攻擊重盾時重盾防-3 且無法反擊，鄰接援護照常計算）。'
  })
});

export const UNIT_TYPES: readonly UnitType[] = Object.freeze([
  'flag',
  'shield',
  'spear',
  'archer',
  'cavalry'
]);

export const RECRUITABLE_UNIT_TYPES: readonly RecruitableUnitType[] = Object.freeze([
  'shield',
  'spear',
  'archer',
  'cavalry'
]);
