import type {
  FacilityDefinition,
  FacilityType,
  StrongholdType,
  StrongholdTypeDefinition
} from '../contracts/index.ts';

/**
 * 四類正式據點靜態特性表（農莊／礦區／城鎮／關隘）
 */
export const STRONGHOLD_DEFS: Readonly<Record<StrongholdType, StrongholdTypeDefinition>> =
  Object.freeze({
    farm: Object.freeze({
      type: 'farm',
      name: '農莊',
      baseIncome: 30,
      incomePerLevel: 15,
      maxEconomyLevel: 4,
      baseUpgradeCost: 60,
      upgradeCostStep: 40,
      defaultFacilitySlots: 2,
      defaultDimensions: Object.freeze({ width: 16, height: 14 }),
      defaultCombatWidth: 12,
      description: '開闊農地與灌溉河渠；升級成本低廉、戰場寬度大，適合主力機動作戰與前線補給。'
    }),
    mine: Object.freeze({
      type: 'mine',
      name: '礦區',
      baseIncome: 50,
      incomePerLevel: 25,
      maxEconomyLevel: 4,
      baseUpgradeCost: 90,
      upgradeCostStep: 60,
      defaultFacilitySlots: 1,
      defaultDimensions: Object.freeze({ width: 14, height: 14 }),
      defaultCombatWidth: 9,
      description: '高產金核心財源；高地地形密集但設施改建槽位有限，是雙方必爭的經濟命脈。'
    }),
    town: Object.freeze({
      type: 'town',
      name: '城鎮',
      baseIncome: 45,
      incomePerLevel: 20,
      maxEconomyLevel: 5,
      baseUpgradeCost: 85,
      upgradeCostStep: 55,
      defaultFacilitySlots: 3,
      defaultDimensions: Object.freeze({ width: 18, height: 16 }),
      defaultCombatWidth: 12,
      description: '區域後勤與行政樞紐；擁有最多設施改建槽，可兼備醫療站、徵兵所與瞭望哨。'
    }),
    pass: Object.freeze({
      type: 'pass',
      name: '關隘',
      baseIncome: 10,
      incomePerLevel: 5,
      maxEconomyLevel: 2,
      baseUpgradeCost: 70,
      upgradeCostStep: 50,
      defaultFacilitySlots: 1,
      defaultDimensions: Object.freeze({ width: 10, height: 16 }),
      defaultCombatWidth: 6,
      description: '狹長天險咽喉；產金微薄但戰場寬度極窄，擅長以少數精銳死守拖延主力援軍。'
    })
  });

/**
 * 據點可立即改建之功能設施定義
 */
export const FACILITY_DEFS: Readonly<Record<FacilityType, FacilityDefinition>> = Object.freeze({
  medical: Object.freeze({
    type: 'medical',
    name: '醫療站',
    buildCost: 90,
    healPerDay: 3,
    extraScoutHops: 0,
    description: '駐留此據點且當日未行軍／未參戰的受傷棋子，於日終自動回復 3 HP。'
  }),
  barracks: Object.freeze({
    type: 'barracks',
    name: '徵兵所',
    buildCost: 110,
    healPerDay: 0,
    extraScoutHops: 0,
    description: '開放於此據點立即花費金錢招募重盾、長矛、弓手與輕騎並直接加入駐軍。'
  }),
  watchtower: Object.freeze({
    type: 'watchtower',
    name: '瞭望哨',
    buildCost: 70,
    healPerDay: 0,
    extraScoutHops: 1,
    description: '將此據點的大地圖偵察半徑額外擴大 1 跳，提前掌握敵軍集結與調度動向。'
  })
});

/**
 * 經濟、戰利品與透明動態金援計算參數表
 */
export const ECONOMY_RULES = Object.freeze({
  /** 基礎危機金援上限（產業規模小時提供較高輸血防死檔） */
  baseFundingCeiling: 70,
  /** 基礎危機金援下限（產業發達後金援最低保留額） */
  baseFundingFloor: 15,
  /** 每 1 元自有產業日收入使基礎金援遞減之係數 */
  industryOffsetRate: 0.25,
  /** 基準聲望分數（50 為中性，高於 50 加成、低於 50 扣減） */
  neutralReputation: 50,
  /** 每點聲望偏離中性對金援之加減值 */
  reputationAidPerPoint: 0.8,
  /** 勝局基礎戰利品與每名參戰敵軍額外賞金 */
  winSpoilsBase: 35,
  winSpoilsPerEnemyUnit: 8,
  /** 勝負與免費旗手折損對聲望之增減 */
  winReputationGain: 6,
  lossReputationPenalty: 5,
  fallenFreeFlagReputationPenalty: 8,
  /** 與大本營失聯據點之產業收稅係數 */
  isolatedStrongholdIncomeMultiplier: 0.5,
  /** 處於全面交戰狀態時之外交戰時金援加給 */
  atWarDiplomacyAidBonus: 15
});

export function getUpgradeEconomyCost(type: StrongholdType, currentLevel: number): number | null {
  const def = STRONGHOLD_DEFS[type];
  if (currentLevel >= def.maxEconomyLevel) return null;
  return def.baseUpgradeCost + (currentLevel - 1) * def.upgradeCostStep;
}

export function getStrongholdDailyIncome(type: StrongholdType, economyLevel: number): number {
  const def = STRONGHOLD_DEFS[type];
  return def.baseIncome + Math.max(0, economyLevel - 1) * def.incomePerLevel;
}
