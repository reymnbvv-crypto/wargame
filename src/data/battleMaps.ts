import {
  TACTICAL_BOARD_LIMITS,
  type BattleSide,
  type BoardDimensions,
  type DeploymentZone,
  type GridCoord,
  type RngSeed,
  type TerrainCell,
  type TerrainType
} from '../contracts/index.ts';

/**
 * 確定性參數化戰術戰場地圖生成器（靜態模板資料層）
 *
 * 依據據點／野外遭遇戰模板 ID、任意矩形尺寸（10×10～20×20）與確定性種子，
 * 生成非對稱地形網格（含平地、高地、樹林與水域）及雙方專屬限定部署區。
 */

export type BattleMapTemplateId =
  | 'farm_riverland'
  | 'mine_highlands'
  | 'town_moat'
  | 'pass_gorge'
  | 'wilderness_forest'
  | 'wilderness_mountain'
  | 'wilderness_river'
  | 'wilderness_plain';

export interface BattleMapTemplateSpec {
  readonly id: BattleMapTemplateId;
  readonly name: string;
  readonly hillDensity: number;
  readonly forestDensity: number;
  readonly waterFeature: 'none' | 'meander_river' | 'moat_band' | 'ford_stream' | 'pond_cluster';
  readonly description: string;
}

export const BATTLE_MAP_TEMPLATES: Readonly<Record<BattleMapTemplateId, BattleMapTemplateSpec>> =
  Object.freeze({
    farm_riverland: Object.freeze({
      id: 'farm_riverland',
      name: '農莊河渠平地',
      hillDensity: 0.05,
      forestDensity: 0.12,
      waterFeature: 'ford_stream',
      description: '開闊農田夾雜淺溪與零星林地，視野良好且適合多線包抄。'
    }),
    mine_highlands: Object.freeze({
      id: 'mine_highlands',
      name: '礦區岩脊高地',
      hillDensity: 0.24,
      forestDensity: 0.08,
      waterFeature: 'pond_cluster',
      description: '起伏岩脊與制高點林立，搶佔高地與反仰攻成為勝負關鍵。'
    }),
    town_moat: Object.freeze({
      id: 'town_moat',
      name: '城鎮護河防線',
      hillDensity: 0.12,
      forestDensity: 0.14,
      waterFeature: 'moat_band',
      description: '護城淺水帶與多處林蔭掩體交織，強渡與反擊節奏緊湊。'
    }),
    pass_gorge: Object.freeze({
      id: 'pass_gorge',
      name: '關隘河谷咽喉',
      hillDensity: 0.26,
      forestDensity: 0.12,
      waterFeature: 'meander_river',
      description: '兩側高地聳立、中路涉水河道收束，極利於小規模精銳卡位拖延。'
    }),
    wilderness_forest: Object.freeze({
      id: 'wilderness_forest',
      name: '密林遭遇戰',
      hillDensity: 0.06,
      forestDensity: 0.3,
      waterFeature: 'pond_cluster',
      description: '大片林地構成極高迷霧伏擊風險，近距偵察與重盾開路至關重要。'
    }),
    wilderness_mountain: Object.freeze({
      id: 'wilderness_mountain',
      name: '山區隘路遭遇戰',
      hillDensity: 0.3,
      forestDensity: 0.1,
      waterFeature: 'none',
      description: '高低差劇烈的山地遭遇戰，弓手高地射程與長矛卡線威脅極大。'
    }),
    wilderness_river: Object.freeze({
      id: 'wilderness_river',
      name: '涉水河谷遭遇戰',
      hillDensity: 0.08,
      forestDensity: 0.12,
      waterFeature: 'meander_river',
      description: '寬闊淺水河道貫穿戰場中央，考驗半渡而擊與遠程火力壓制。'
    }),
    wilderness_plain: Object.freeze({
      id: 'wilderness_plain',
      name: '荒原開闊遭遇戰',
      hillDensity: 0.08,
      forestDensity: 0.1,
      waterFeature: 'none',
      description: '視野開闊且少阻礙，輕騎衝鋒破盾與側翼夾擊空間極大。'
    })
  });

function createMulberry32(seed: RngSeed): () => number {
  let state = (seed >>> 0) || 1;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeCell(terrain: TerrainType): TerrainCell {
  return terrain === 'hill' ? { terrain: 'hill', elev: 1 } : { terrain, elev: 0 };
}

export interface GeneratedBattleMap {
  readonly dimensions: BoardDimensions;
  readonly map: readonly (readonly TerrainCell[])[];
  readonly deploymentZones: Readonly<Record<BattleSide, DeploymentZone>>;
}

/**
 * 依據模板與矩形尺寸確定性生成非對稱戰場與限定部署區
 */
export function generateBattleMap(
  templateId: string,
  dimensions: BoardDimensions,
  seed: RngSeed
): GeneratedBattleMap {
  const width = Math.max(
    TACTICAL_BOARD_LIMITS.minWidth,
    Math.min(TACTICAL_BOARD_LIMITS.maxWidth, Math.trunc(dimensions.width))
  );
  const height = Math.max(
    TACTICAL_BOARD_LIMITS.minHeight,
    Math.min(TACTICAL_BOARD_LIMITS.maxHeight, Math.trunc(dimensions.height))
  );

  const spec =
    BATTLE_MAP_TEMPLATES[templateId as BattleMapTemplateId] ?? BATTLE_MAP_TEMPLATES.wilderness_plain;
  const rng = createMulberry32(seed ^ (width * 7919) ^ (height * 104729));

  const grid: TerrainCell[][] = Array.from({ length: height }, () =>
    Array.from({ length: width }, () => makeCell('plain'))
  );

  // 部署區深度：高度 >= 14 時雙方各 3 排，否則各 2 排（確保恆有 >= 20 格可排陣與撤退）
  const deployRows = height >= 14 ? 3 : 2;
  const isInDeployRow = (y: number): boolean => y < deployRows || y >= height - deployRows;

  // 1. 先舖設自然連片高地與樹林（保留非對稱自然分佈）
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (isInDeployRow(y)) continue;
      const roll = rng();
      if (roll < spec.hillDensity) {
        grid[y]![x] = makeCell('hill');
      } else if (roll < spec.hillDensity + spec.forestDensity) {
        grid[y]![x] = makeCell('forest');
      }
    }
  }

  // 2. 輕微有機聚攏（讓高地與樹林成群而非純雜訊）
  const nextGrid: TerrainCell[][] = grid.map((row) => row.slice());
  for (let y = deployRows; y < height - deployRows; y++) {
    for (let x = 0; x < width; x++) {
      let hillNeighbors = 0;
      let forestNeighbors = 0;
      for (const [dx, dy] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1]
      ] as const) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx >= 0 && nx < width && ny >= 0 && ny < height) {
          const n = grid[ny]![nx]!;
          if (n.terrain === 'hill') hillNeighbors++;
          if (n.terrain === 'forest') forestNeighbors++;
        }
      }
      if (hillNeighbors >= 3 && rng() < 0.65) {
        nextGrid[y]![x] = makeCell('hill');
      } else if (forestNeighbors >= 3 && rng() < 0.65) {
        nextGrid[y]![x] = makeCell('forest');
      }
    }
  }

  // 3. 雕刻水域地貌（可進入，避免完全覆蓋部署區）
  const midY = Math.floor(height / 2);
  if (spec.waterFeature === 'meander_river' || spec.waterFeature === 'ford_stream') {
    let riverY = midY + (rng() < 0.5 ? -1 : 0);
    const bandWidth = spec.waterFeature === 'meander_river' ? 2 : 1;
    for (let x = 0; x < width; x++) {
      if (x > 0 && rng() < 0.35) {
        riverY += rng() < 0.5 ? -1 : 1;
        riverY = Math.max(deployRows + 1, Math.min(height - deployRows - bandWidth - 1, riverY));
      }
      for (let dy = 0; dy < bandWidth; dy++) {
        const wy = riverY + dy;
        if (wy >= deployRows && wy < height - deployRows) {
          // 留出少量乾地渡口（約 15%）增添走位節點
          if (spec.waterFeature === 'ford_stream' && rng() < 0.2) continue;
          nextGrid[wy]![x] = makeCell('water');
        }
      }
    }
  } else if (spec.waterFeature === 'moat_band') {
    const moatY = Math.max(deployRows + 1, Math.min(height - deployRows - 2, deployRows + 2));
    const bridgeA = Math.floor(width * 0.3);
    const bridgeB = Math.floor(width * 0.7);
    for (let x = 0; x < width; x++) {
      if (Math.abs(x - bridgeA) <= 1 || Math.abs(x - bridgeB) <= 1) {
        nextGrid[moatY]![x] = makeCell('plain');
      } else {
        nextGrid[moatY]![x] = makeCell('water');
      }
    }
  } else if (spec.waterFeature === 'pond_cluster') {
    const pondCount = Math.max(1, Math.floor((width * height) / 140));
    for (let p = 0; p < pondCount; p++) {
      const cx = 1 + Math.floor(rng() * (width - 2));
      const cy = deployRows + 1 + Math.floor(rng() * Math.max(1, height - deployRows * 2 - 2));
      for (const [dx, dy] of [
        [0, 0],
        [1, 0],
        [0, 1]
      ] as const) {
        const wx = cx + dx;
        const wy = cy + dy;
        if (wx >= 0 && wx < width && wy >= deployRows && wy < height - deployRows) {
          nextGrid[wy]![wx] = makeCell('water');
        }
      }
    }
  }

  // 4. 建立雙方限定部署區（守方在上方前排、攻方在下方後排，保留側翼邊界彈性）
  const defenderZone: GridCoord[] = [];
  const attackerZone: GridCoord[] = [];
  for (let y = 0; y < deployRows; y++) {
    for (let x = 0; x < width; x++) {
      defenderZone.push({ x, y });
    }
  }
  for (let y = height - deployRows; y < height; y++) {
    for (let x = 0; x < width; x++) {
      attackerZone.push({ x, y });
    }
  }

  return {
    dimensions: { width, height },
    map: nextGrid,
    deploymentZones: {
      defender: defenderZone,
      attacker: attackerZone
    }
  };
}
