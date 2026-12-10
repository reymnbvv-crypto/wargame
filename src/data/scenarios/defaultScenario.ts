import type {
  CampaignScenarioDefinition,
  CampaignUnit,
  RecruitableUnitType
} from '../../contracts/index.ts';
import { UNIT_DEFS } from '../units.ts';

function makeUnit(
  id: string,
  factionId: string,
  type: RecruitableUnitType,
  locationNodeId: string
): CampaignUnit {
  const maxHp = UNIT_DEFS[type].maxHp;
  return {
    id,
    factionId,
    type,
    hp: maxHp,
    maxHp,
    locationNodeId,
    activeOrderId: null,
    battlesFought: 0,
    kills: 0
  };
}

const PLAYER_UNITS: readonly CampaignUnit[] = [
  makeUnit('U_P1', 'player', 'shield', 'n_silver_town'),
  makeUnit('U_P2', 'player', 'shield', 'n_silver_town'),
  makeUnit('U_P3', 'player', 'spear', 'n_silver_town'),
  makeUnit('U_P4', 'player', 'archer', 'n_silver_town'),
  makeUnit('U_P5', 'player', 'cavalry', 'n_south_farm'),
  makeUnit('U_P6', 'player', 'spear', 'n_south_farm'),
  makeUnit('U_P7', 'player', 'shield', 'n_west_pass'),
  makeUnit('U_P8', 'player', 'spear', 'n_west_pass')
];

const CRIMSON_UNITS: readonly CampaignUnit[] = [
  makeUnit('U_C1', 'crimson', 'shield', 'n_iron_town'),
  makeUnit('U_C2', 'crimson', 'shield', 'n_iron_town'),
  makeUnit('U_C3', 'crimson', 'spear', 'n_iron_town'),
  makeUnit('U_C4', 'crimson', 'archer', 'n_iron_town'),
  makeUnit('U_C5', 'crimson', 'cavalry', 'n_iron_town'),
  makeUnit('U_C6', 'crimson', 'shield', 'n_north_mine'),
  makeUnit('U_C7', 'crimson', 'spear', 'n_north_mine'),
  makeUnit('U_C8', 'crimson', 'cavalry', 'n_north_farm'),
  makeUnit('U_C9', 'crimson', 'shield', 'n_east_pass'),
  makeUnit('U_C10', 'crimson', 'archer', 'n_east_pass')
];

const NEUTRAL_UNITS: readonly CampaignUnit[] = [
  makeUnit('U_N1', 'neutral', 'shield', 'n_river_pass'),
  makeUnit('U_N2', 'neutral', 'spear', 'n_river_pass'),
  makeUnit('U_N3', 'neutral', 'shield', 'n_mid_farm'),
  makeUnit('U_N4', 'neutral', 'cavalry', 'n_mid_farm'),
  makeUnit('U_N5', 'neutral', 'shield', 'n_amber_mine'),
  makeUnit('U_N6', 'neutral', 'spear', 'n_amber_mine'),
  makeUnit('U_N7', 'neutral', 'archer', 'n_amber_mine'),
  makeUnit('U_N8', 'neutral', 'shield', 'n_cross_town'),
  makeUnit('U_N9', 'neutral', 'spear', 'n_cross_town'),
  makeUnit('U_N10', 'neutral', 'archer', 'n_cross_town'),
  makeUnit('U_N11', 'neutral', 'shield', 'n_deep_mine'),
  makeUnit('U_N12', 'neutral', 'spear', 'n_deep_mine')
];

/**
 * 預設第一張網狀佔地戰役劇本：「邊境裂隙（Frontier Rift）」
 *
 * 12 座網狀據點（涵蓋農莊、礦區、城鎮、關隘）＋ 19 條附帶野外途經點遭遇戰地形之道路；
 * 開局採「玩家 vs 赤鐵帝國（＋自由領地中立據點）」起步，結構原生支援未來擴充多勢力與多劇本。
 */
export const DEFAULT_CAMPAIGN_SCENARIO: CampaignScenarioDefinition =
  Object.freeze<CampaignScenarioDefinition>({
  id: 'frontier_rift',
  name: '邊境裂隙',
  subtitle: '河谷與礦脈爭奪戰',
  description:
    '南北兩大勢力隔著中立河谷與豐富礦區遙遙相望。先搶佔中立礦區與要道關隘、善用宣戰前一日調兵佈防，在永久戰損與迷霧戰場中步步奪取全局霸權。',
  initialSeed: 20261210,
  factions: [
    {
      id: 'player',
      name: '銀盾同盟',
      color: '#38bdf8',
      isPlayer: true,
      isNeutral: false,
      capitalNodeId: 'n_silver_town',
      gold: 180,
      reputationScore: 55,
      talentProfile: { warrior: 0.34, general: 0.33, marshal: 0.33 },
      eliminated: false
    },
    {
      id: 'crimson',
      name: '赤鐵帝國',
      color: '#f43f5e',
      isPlayer: false,
      isNeutral: false,
      capitalNodeId: 'n_iron_town',
      gold: 200,
      reputationScore: 55,
      talentProfile: { warrior: 0.25, general: 0.5, marshal: 0.25 },
      eliminated: false
    },
    {
      id: 'neutral',
      name: '自由領地',
      color: '#d97706',
      isPlayer: false,
      isNeutral: true,
      capitalNodeId: 'n_cross_town',
      gold: 120,
      reputationScore: 50,
      talentProfile: { warrior: 0.75, general: 0.25, marshal: 0 },
      eliminated: false
    }
  ],
  strongholds: [
    // --- 南方：銀盾同盟（玩家起始領地） ---
    {
      id: 'n_silver_town',
      name: '銀盾主城',
      strongholdType: 'town',
      pos: { x: 220, y: 540 },
      ownerFactionId: 'player',
      economyLevel: 2,
      facilitySlots: 3,
      facilities: ['barracks', 'medical'],
      battleConfig: {
        dimensions: { width: 18, height: 16 },
        combatWidth: 12,
        mapTemplateId: 'town_moat'
      },
      garrisonUnitIds: ['U_P1', 'U_P2', 'U_P3', 'U_P4']
    },
    {
      id: 'n_south_farm',
      name: '青麥農莊',
      strongholdType: 'farm',
      pos: { x: 460, y: 555 },
      ownerFactionId: 'player',
      economyLevel: 1,
      facilitySlots: 2,
      facilities: [],
      battleConfig: {
        dimensions: { width: 16, height: 14 },
        combatWidth: 12,
        mapTemplateId: 'farm_riverland'
      },
      garrisonUnitIds: ['U_P5', 'U_P6']
    },
    {
      id: 'n_west_pass',
      name: '斷崖西關',
      strongholdType: 'pass',
      pos: { x: 150, y: 365 },
      ownerFactionId: 'player',
      economyLevel: 1,
      facilitySlots: 1,
      facilities: ['watchtower'],
      battleConfig: {
        dimensions: { width: 10, height: 16 },
        combatWidth: 6,
        mapTemplateId: 'pass_gorge'
      },
      garrisonUnitIds: ['U_P7', 'U_P8']
    },

    // --- 中央：自由領地（高價值爭奪帶） ---
    {
      id: 'n_river_pass',
      name: '淺灘渡關',
      strongholdType: 'pass',
      pos: { x: 350, y: 380 },
      ownerFactionId: 'neutral',
      economyLevel: 1,
      facilitySlots: 1,
      facilities: [],
      battleConfig: {
        dimensions: { width: 12, height: 16 },
        combatWidth: 6,
        mapTemplateId: 'pass_gorge'
      },
      garrisonUnitIds: ['U_N1', 'U_N2']
    },
    {
      id: 'n_mid_farm',
      name: '河灣農莊',
      strongholdType: 'farm',
      pos: { x: 640, y: 455 },
      ownerFactionId: 'neutral',
      economyLevel: 1,
      facilitySlots: 2,
      facilities: [],
      battleConfig: {
        dimensions: { width: 16, height: 14 },
        combatWidth: 11,
        mapTemplateId: 'farm_riverland'
      },
      garrisonUnitIds: ['U_N3', 'U_N4']
    },
    {
      id: 'n_amber_mine',
      name: '琥珀礦區',
      strongholdType: 'mine',
      pos: { x: 280, y: 215 },
      ownerFactionId: 'neutral',
      economyLevel: 1,
      facilitySlots: 1,
      facilities: [],
      battleConfig: {
        dimensions: { width: 14, height: 14 },
        combatWidth: 9,
        mapTemplateId: 'mine_highlands'
      },
      garrisonUnitIds: ['U_N5', 'U_N6', 'U_N7']
    },
    {
      id: 'n_cross_town',
      name: '十字商鎮',
      strongholdType: 'town',
      pos: { x: 525, y: 310 },
      ownerFactionId: 'neutral',
      economyLevel: 2,
      facilitySlots: 3,
      facilities: ['medical'],
      battleConfig: {
        dimensions: { width: 18, height: 16 },
        combatWidth: 12,
        mapTemplateId: 'town_moat'
      },
      garrisonUnitIds: ['U_N8', 'U_N9', 'U_N10']
    },
    {
      id: 'n_deep_mine',
      name: '赤銅深礦',
      strongholdType: 'mine',
      pos: { x: 825, y: 360 },
      ownerFactionId: 'neutral',
      economyLevel: 1,
      facilitySlots: 1,
      facilities: [],
      battleConfig: {
        dimensions: { width: 14, height: 14 },
        combatWidth: 8,
        mapTemplateId: 'mine_highlands'
      },
      garrisonUnitIds: ['U_N11', 'U_N12']
    },

    // --- 北方：赤鐵帝國（主要敵對勢力） ---
    {
      id: 'n_iron_town',
      name: '赤鐵要塞城',
      strongholdType: 'town',
      pos: { x: 760, y: 105 },
      ownerFactionId: 'crimson',
      economyLevel: 2,
      facilitySlots: 3,
      facilities: ['barracks', 'medical'],
      battleConfig: {
        dimensions: { width: 20, height: 16 },
        combatWidth: 14,
        mapTemplateId: 'town_moat'
      },
      garrisonUnitIds: ['U_C1', 'U_C2', 'U_C3', 'U_C4', 'U_C5']
    },
    {
      id: 'n_north_mine',
      name: '黑岩礦場',
      strongholdType: 'mine',
      pos: { x: 470, y: 115 },
      ownerFactionId: 'crimson',
      economyLevel: 1,
      facilitySlots: 1,
      facilities: [],
      battleConfig: {
        dimensions: { width: 14, height: 14 },
        combatWidth: 9,
        mapTemplateId: 'mine_highlands'
      },
      garrisonUnitIds: ['U_C6', 'U_C7']
    },
    {
      id: 'n_north_farm',
      name: '紅土農莊',
      strongholdType: 'farm',
      pos: { x: 635, y: 195 },
      ownerFactionId: 'crimson',
      economyLevel: 1,
      facilitySlots: 2,
      facilities: [],
      battleConfig: {
        dimensions: { width: 16, height: 14 },
        combatWidth: 12,
        mapTemplateId: 'farm_riverland'
      },
      garrisonUnitIds: ['U_C8']
    },
    {
      id: 'n_east_pass',
      name: '鐵門東關',
      strongholdType: 'pass',
      pos: { x: 855, y: 225 },
      ownerFactionId: 'crimson',
      economyLevel: 1,
      facilitySlots: 1,
      facilities: ['watchtower'],
      battleConfig: {
        dimensions: { width: 10, height: 16 },
        combatWidth: 6,
        mapTemplateId: 'pass_gorge'
      },
      garrisonUnitIds: ['U_C9', 'U_C10']
    }
  ],
  roads: [
    {
      id: 'r_01',
      fromNodeId: 'n_silver_town',
      toNodeId: 'n_south_farm',
      wildernessName: '麥浪平道',
      wildernessTerrain: 'plain',
      encounterBattleConfig: { dimensions: { width: 14, height: 12 }, combatWidth: 10, mapTemplateId: 'wilderness_plain' }
    },
    {
      id: 'r_02',
      fromNodeId: 'n_silver_town',
      toNodeId: 'n_west_pass',
      wildernessName: '西麓林徑',
      wildernessTerrain: 'forest',
      encounterBattleConfig: { dimensions: { width: 12, height: 14 }, combatWidth: 8, mapTemplateId: 'wilderness_forest' }
    },
    {
      id: 'r_03',
      fromNodeId: 'n_silver_town',
      toNodeId: 'n_river_pass',
      wildernessName: '南岸河谷',
      wildernessTerrain: 'river',
      encounterBattleConfig: { dimensions: { width: 14, height: 14 }, combatWidth: 9, mapTemplateId: 'wilderness_river' }
    },
    {
      id: 'r_04',
      fromNodeId: 'n_south_farm',
      toNodeId: 'n_river_pass',
      wildernessName: '蘆葦涉道',
      wildernessTerrain: 'river',
      encounterBattleConfig: { dimensions: { width: 14, height: 12 }, combatWidth: 9, mapTemplateId: 'wilderness_river' }
    },
    {
      id: 'r_05',
      fromNodeId: 'n_south_farm',
      toNodeId: 'n_mid_farm',
      wildernessName: '南原古道',
      wildernessTerrain: 'plain',
      encounterBattleConfig: { dimensions: { width: 16, height: 12 }, combatWidth: 10, mapTemplateId: 'wilderness_plain' }
    },
    {
      id: 'r_06',
      fromNodeId: 'n_west_pass',
      toNodeId: 'n_amber_mine',
      wildernessName: '碎岩山脊',
      wildernessTerrain: 'mountain',
      encounterBattleConfig: { dimensions: { width: 12, height: 14 }, combatWidth: 8, mapTemplateId: 'wilderness_mountain' }
    },
    {
      id: 'r_07',
      fromNodeId: 'n_west_pass',
      toNodeId: 'n_river_pass',
      wildernessName: '黑松暗道',
      wildernessTerrain: 'forest',
      encounterBattleConfig: { dimensions: { width: 14, height: 12 }, combatWidth: 8, mapTemplateId: 'wilderness_forest' }
    },
    {
      id: 'r_08',
      fromNodeId: 'n_river_pass',
      toNodeId: 'n_amber_mine',
      wildernessName: '溪澗高坡',
      wildernessTerrain: 'mountain',
      encounterBattleConfig: { dimensions: { width: 12, height: 14 }, combatWidth: 8, mapTemplateId: 'wilderness_mountain' }
    },
    {
      id: 'r_09',
      fromNodeId: 'n_river_pass',
      toNodeId: 'n_cross_town',
      wildernessName: '中流淺灘',
      wildernessTerrain: 'river',
      encounterBattleConfig: { dimensions: { width: 16, height: 14 }, combatWidth: 10, mapTemplateId: 'wilderness_river' }
    },
    {
      id: 'r_10',
      fromNodeId: 'n_mid_farm',
      toNodeId: 'n_cross_town',
      wildernessName: '白樺林道',
      wildernessTerrain: 'forest',
      encounterBattleConfig: { dimensions: { width: 14, height: 14 }, combatWidth: 10, mapTemplateId: 'wilderness_forest' }
    },
    {
      id: 'r_11',
      fromNodeId: 'n_mid_farm',
      toNodeId: 'n_deep_mine',
      wildernessName: '赤砂丘道',
      wildernessTerrain: 'mountain',
      encounterBattleConfig: { dimensions: { width: 14, height: 12 }, combatWidth: 9, mapTemplateId: 'wilderness_mountain' }
    },
    {
      id: 'r_12',
      fromNodeId: 'n_amber_mine',
      toNodeId: 'n_north_mine',
      wildernessName: '北嶺礦道',
      wildernessTerrain: 'mountain',
      encounterBattleConfig: { dimensions: { width: 14, height: 14 }, combatWidth: 8, mapTemplateId: 'wilderness_mountain' }
    },
    {
      id: 'r_13',
      fromNodeId: 'n_amber_mine',
      toNodeId: 'n_cross_town',
      wildernessName: '迷霧松林',
      wildernessTerrain: 'forest',
      encounterBattleConfig: { dimensions: { width: 14, height: 14 }, combatWidth: 10, mapTemplateId: 'wilderness_forest' }
    },
    {
      id: 'r_14',
      fromNodeId: 'n_cross_town',
      toNodeId: 'n_north_mine',
      wildernessName: '灰石坂道',
      wildernessTerrain: 'mountain',
      encounterBattleConfig: { dimensions: { width: 14, height: 14 }, combatWidth: 9, mapTemplateId: 'wilderness_mountain' }
    },
    {
      id: 'r_15',
      fromNodeId: 'n_cross_town',
      toNodeId: 'n_north_farm',
      wildernessName: '北岸平川',
      wildernessTerrain: 'plain',
      encounterBattleConfig: { dimensions: { width: 16, height: 14 }, combatWidth: 11, mapTemplateId: 'wilderness_plain' }
    },
    {
      id: 'r_16',
      fromNodeId: 'n_deep_mine',
      toNodeId: 'n_east_pass',
      wildernessName: '東峽危徑',
      wildernessTerrain: 'mountain',
      encounterBattleConfig: { dimensions: { width: 12, height: 14 }, combatWidth: 7, mapTemplateId: 'wilderness_mountain' }
    },
    {
      id: 'r_17',
      fromNodeId: 'n_north_mine',
      toNodeId: 'n_north_farm',
      wildernessName: '赤土林間路',
      wildernessTerrain: 'forest',
      encounterBattleConfig: { dimensions: { width: 14, height: 12 }, combatWidth: 9, mapTemplateId: 'wilderness_forest' }
    },
    {
      id: 'r_18',
      fromNodeId: 'n_north_farm',
      toNodeId: 'n_iron_town',
      wildernessName: '鐵壁官道',
      wildernessTerrain: 'plain',
      encounterBattleConfig: { dimensions: { width: 16, height: 14 }, combatWidth: 11, mapTemplateId: 'wilderness_plain' }
    },
    {
      id: 'r_19',
      fromNodeId: 'n_east_pass',
      toNodeId: 'n_iron_town',
      wildernessName: '護城河道',
      wildernessTerrain: 'river',
      encounterBattleConfig: { dimensions: { width: 14, height: 14 }, combatWidth: 9, mapTemplateId: 'wilderness_river' }
    }
  ],
  initialUnits: [...PLAYER_UNITS, ...CRIMSON_UNITS, ...NEUTRAL_UNITS],
  initialDiplomacy: [
    {
      factionA: 'crimson',
      factionB: 'player',
      status: 'peace',
      declaredBy: null,
      declaredOnDay: null,
      warStartsOnDay: null
    },
    {
      factionA: 'neutral',
      factionB: 'player',
      status: 'peace',
      declaredBy: null,
      declaredOnDay: null,
      warStartsOnDay: null
    },
    {
      factionA: 'crimson',
      factionB: 'neutral',
      status: 'peace',
      declaredBy: null,
      declaredOnDay: null,
      warStartsOnDay: null
    }
  ]
});

export const CAMPAIGN_SCENARIOS: readonly CampaignScenarioDefinition[] = Object.freeze([
  DEFAULT_CAMPAIGN_SCENARIO
]);
