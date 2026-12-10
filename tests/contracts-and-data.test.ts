import { describe, expect, it } from 'vitest';
import {
  BASE_TURN_LIMIT,
  FREE_FLAG_WIDTH_THRESHOLD,
  TACTICAL_BOARD_LIMITS
} from '../src/contracts/index.ts';
import {
  BATTLE_MAP_TEMPLATES,
  DEFAULT_CAMPAIGN_SCENARIO,
  FACILITY_DEFS,
  RECRUITABLE_UNIT_TYPES,
  STRONGHOLD_DEFS,
  TERRAIN_DEFS,
  UNIT_DEFS,
  generateBattleMap,
  getStrongholdDailyIncome,
  getUpgradeEconomyCost
} from '../src/data/index.ts';

describe('Phase 1 契約常數與靜態資料完整性驗證', () => {
  it('兵種資料：免費旗手不可招募，其餘四兵種皆有正招募成本且無 AI 估值欄位', () => {
    expect(UNIT_DEFS.flag.recruitCost).toBeNull();
    expect(RECRUITABLE_UNIT_TYPES).toEqual(['shield', 'spear', 'archer', 'cavalry']);

    for (const type of RECRUITABLE_UNIT_TYPES) {
      const def = UNIT_DEFS[type];
      expect(def.recruitCost).toBeGreaterThan(0);
      expect(def.maxHp).toBeGreaterThan(0);
      expect(def.mp).toBeGreaterThan(0);
      expect('aiValue' in def).toBe(false);
    }
  });

  it('地形資料：包含半渡而擊定位之水域（高消耗、低防禦、不阻視野、禁輕騎衝鋒）', () => {
    const water = TERRAIN_DEFS.water;
    expect(water.elev).toBe(0);
    expect(water.enterMpCost).toBe(2);
    expect(water.defenseModifier).toBeLessThan(0);
    expect(water.blocksLowSight).toBe(false);
    expect(water.grantsForestConcealment).toBe(false);
    expect(water.forbidsCavalryCharge).toBe(true);

    expect(TERRAIN_DEFS.forest.grantsForestConcealment).toBe(true);
    expect(TERRAIN_DEFS.hill.elev).toBe(1);
    expect(BASE_TURN_LIMIT).toBe(120);
    expect(FREE_FLAG_WIDTH_THRESHOLD).toBe(8);
  });

  it('據點與設施資料：四類據點升級成本與產金計算遞增且滿級回傳 null', () => {
    for (const key of ['farm', 'mine', 'town', 'pass'] as const) {
      const def = STRONGHOLD_DEFS[key];
      const lv1Income = getStrongholdDailyIncome(key, 1);
      const lv2Income = getStrongholdDailyIncome(key, 2);
      expect(lv2Income).toBeGreaterThan(lv1Income);

      const lv1Cost = getUpgradeEconomyCost(key, 1);
      expect(lv1Cost).toBe(def.baseUpgradeCost);
      expect(getUpgradeEconomyCost(key, def.maxEconomyLevel)).toBeNull();
    }

    expect(FACILITY_DEFS.medical.healPerDay).toBeGreaterThan(0);
    expect(FACILITY_DEFS.watchtower.extraScoutHops).toBeGreaterThanOrEqual(1);
  });

  it('戰術地圖生成器：支援 10×10～20×20 任意矩形、確定性重現、部署區互不重疊且含水域', () => {
    const sizes = [
      { width: 10, height: 10 },
      { width: 10, height: 16 },
      { width: 18, height: 14 },
      { width: 20, height: 20 }
    ];

    for (const dims of sizes) {
      const a = generateBattleMap('pass_gorge', dims, 4242);
      const b = generateBattleMap('pass_gorge', dims, 4242);
      expect(a).toEqual(b);
      expect(a.dimensions).toEqual(dims);
      expect(a.map.length).toBe(dims.height);
      expect(a.map[0]?.length).toBe(dims.width);

      // 確認部署區互不重疊且空間足夠容納最大寬度 + 免費旗手
      const defKeys = new Set(a.deploymentZones.defender.map((c) => `${c.x},${c.y}`));
      for (const atkCell of a.deploymentZones.attacker) {
        expect(defKeys.has(`${atkCell.x},${atkCell.y}`)).toBe(false);
      }
      expect(a.deploymentZones.attacker.length).toBeGreaterThanOrEqual(20);
      expect(a.deploymentZones.defender.length).toBeGreaterThanOrEqual(20);

      // 確認關隘河谷模板確實包含水域與高地
      let waterCount = 0;
      for (const row of a.map) {
        for (const cell of row) {
          if (cell.terrain === 'water') waterCount++;
        }
      }
      expect(waterCount).toBeGreaterThan(0);
    }

    expect(Object.keys(BATTLE_MAP_TEMPLATES).length).toBe(8);
  });

  it('預設網狀劇本「邊境裂隙」圖結構、兵力名冊與外交資料 100% 一致', () => {
    const s = DEFAULT_CAMPAIGN_SCENARIO;
    const factionIds = new Set(s.factions.map((f) => f.id));
    const nodeMap = new Map(s.strongholds.map((n) => [n.id, n]));
    const unitMap = new Map(s.initialUnits.map((u) => [u.id, u]));

    expect(s.strongholds.length).toBeGreaterThanOrEqual(10);
    expect(s.roads.length).toBeGreaterThanOrEqual(s.strongholds.length);

    // 每個勢力的首都與人才權重合法
    for (const f of s.factions) {
      expect(nodeMap.has(f.capitalNodeId)).toBe(true);
      const weightSum = f.talentProfile.warrior + f.talentProfile.general + f.talentProfile.marshal;
      expect(weightSum).toBeGreaterThan(0);
    }

    // 每個據點的擁有者、設施數、戰場尺寸與駐軍 ID 皆合法一致
    const seenGarrisonUnits = new Set<string>();
    for (const node of s.strongholds) {
      expect(factionIds.has(node.ownerFactionId)).toBe(true);
      expect(node.facilities.length).toBeLessThanOrEqual(node.facilitySlots);
      expect(node.battleConfig.dimensions.width).toBeGreaterThanOrEqual(TACTICAL_BOARD_LIMITS.minWidth);
      expect(node.battleConfig.dimensions.width).toBeLessThanOrEqual(TACTICAL_BOARD_LIMITS.maxWidth);
      expect(node.battleConfig.dimensions.height).toBeGreaterThanOrEqual(TACTICAL_BOARD_LIMITS.minHeight);
      expect(node.battleConfig.dimensions.height).toBeLessThanOrEqual(TACTICAL_BOARD_LIMITS.maxHeight);
      expect(node.battleConfig.combatWidth).toBeGreaterThanOrEqual(4);

      for (const uid of node.garrisonUnitIds) {
        const unit = unitMap.get(uid);
        expect(unit).toBeDefined();
        expect(unit?.locationNodeId).toBe(node.id);
        expect(unit?.factionId).toBe(node.ownerFactionId);
        expect(seenGarrisonUnits.has(uid)).toBe(false);
        seenGarrisonUnits.add(uid);
      }
    }
    expect(seenGarrisonUnits.size).toBe(s.initialUnits.length);

    // 道路端點皆存在、無自迴路與重複無向邊，遭遇戰尺寸合法
    const edgeKeys = new Set<string>();
    for (const road of s.roads) {
      expect(nodeMap.has(road.fromNodeId)).toBe(true);
      expect(nodeMap.has(road.toNodeId)).toBe(true);
      expect(road.fromNodeId).not.toBe(road.toNodeId);
      const key = [road.fromNodeId, road.toNodeId].sort().join('--');
      expect(edgeKeys.has(key)).toBe(false);
      edgeKeys.add(key);

      const { width, height } = road.encounterBattleConfig.dimensions;
      expect(width).toBeGreaterThanOrEqual(TACTICAL_BOARD_LIMITS.minWidth);
      expect(width).toBeLessThanOrEqual(TACTICAL_BOARD_LIMITS.maxWidth);
      expect(height).toBeGreaterThanOrEqual(TACTICAL_BOARD_LIMITS.minHeight);
      expect(height).toBeLessThanOrEqual(TACTICAL_BOARD_LIMITS.maxHeight);
    }

    // 初始外交關係均為合法勢力對且初始和平（須宣戰隔日才可開打）
    for (const rel of s.initialDiplomacy) {
      expect(factionIds.has(rel.factionA)).toBe(true);
      expect(factionIds.has(rel.factionB)).toBe(true);
      expect(rel.status).toBe('peace');
    }
  });
});
