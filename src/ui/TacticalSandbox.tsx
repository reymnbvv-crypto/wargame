import { useMemo, useState } from 'react';
import type {
  AiDifficulty,
  BattleSide,
  RecruitableUnitType,
  RosterUnitSnapshot,
  TacticalBattleSetup
} from '../contracts/index.ts';
import {
  BATTLE_MAP_TEMPLATES,
  UNIT_DEFS,
  generateBattleMap,
  type BattleMapTemplateId
} from '../data/index.ts';
import { tacticalEngine } from '../core/tactical/index.ts';
import {
  TacticalBattleView,
  type PerspectiveMode,
  type TacticalSideDescriptor
} from './TacticalBattleView.tsx';

interface SandboxPreset {
  readonly id: string;
  readonly label: string;
  readonly templateId: BattleMapTemplateId;
  readonly width: number;
  readonly height: number;
  readonly combatWidth: number;
  readonly seed: number;
}

const SANDBOX_PRESETS: readonly SandboxPreset[] = [
  {
    id: 'pass',
    label: '關隘河谷 10×16（寬度 6 · 1 旗）',
    templateId: 'pass_gorge',
    width: 10,
    height: 16,
    combatWidth: 6,
    seed: 2026
  },
  {
    id: 'farm',
    label: '農莊河渠 16×14（寬度 10 · 2 旗）',
    templateId: 'farm_riverland',
    width: 16,
    height: 14,
    combatWidth: 10,
    seed: 3141
  },
  {
    id: 'mine',
    label: '礦區岩脊 14×14（寬度 9 · 2 旗）',
    templateId: 'mine_highlands',
    width: 14,
    height: 14,
    combatWidth: 9,
    seed: 5512
  },
  {
    id: 'grand',
    label: '大城戰場 20×20（寬度 12 · 2 旗）',
    templateId: 'town_moat',
    width: 20,
    height: 20,
    combatWidth: 12,
    seed: 8842
  },
  {
    id: 'classic',
    label: '標準尺度 10×10（寬度 8 · 1 旗）',
    templateId: 'wilderness_river',
    width: 10,
    height: 10,
    combatWidth: 8,
    seed: 1010
  }
];

type OpponentMode = 'human_vs_ai_def' | 'human_vs_ai_atk' | 'hotseat';

interface ConfigState {
  templateId: BattleMapTemplateId;
  width: number;
  height: number;
  combatWidth: number;
  seed: number;
  includeWounded: boolean;
}

function buildSandboxPool(
  side: BattleSide,
  count: number,
  includeWounded: boolean
): RosterUnitSnapshot[] {
  const pattern: readonly RecruitableUnitType[] = [
    'shield',
    'spear',
    'cavalry',
    'archer',
    'shield',
    'spear',
    'cavalry',
    'archer',
    'spear',
    'shield',
    'cavalry',
    'archer',
    'shield',
    'spear',
    'cavalry',
    'archer'
  ];
  const prefix = side === 'attacker' ? 'ATK' : 'DEF';
  const result: RosterUnitSnapshot[] = [];
  for (let i = 0; i < count; i++) {
    const type = pattern[i % pattern.length]!;
    const maxHp = UNIT_DEFS[type].maxHp;
    const hp = includeWounded && i % 3 === 1 ? Math.max(3, maxHp - 4) : maxHp;
    result.push({ rosterUnitId: `${prefix}_${i + 1}`, type, hp, maxHp });
  }
  return result;
}

function buildSandboxSetup(cfg: ConfigState, matchIndex: number): TacticalBattleSetup {
  const generated = generateBattleMap(
    cfg.templateId,
    { width: cfg.width, height: cfg.height },
    cfg.seed
  );
  const poolSize = Math.min(16, cfg.combatWidth + 3);
  const freeFlags = tacticalEngine.computeFreeFlagCount(cfg.combatWidth);
  const maxTurns = tacticalEngine.computeFloatingTurnLimit(generated.dimensions);

  return {
    battleId: `sandbox_${cfg.templateId}_${cfg.width}x${cfg.height}_${cfg.seed}_${matchIndex}`,
    seed: cfg.seed,
    dimensions: generated.dimensions,
    map: generated.map,
    combatWidth: cfg.combatWidth,
    maxTurns,
    deploymentZones: generated.deploymentZones,
    attackerFactionId: 'player',
    defenderFactionId: 'crimson',
    attackerPool: buildSandboxPool('attacker', poolSize, cfg.includeWounded),
    defenderPool: buildSandboxPool('defender', poolSize, cfg.includeWounded),
    freeFlagCount: { attacker: freeFlags, defender: freeFlags }
  };
}

export function TacticalSandbox() {
  const [config, setConfig] = useState<ConfigState>({
    templateId: SANDBOX_PRESETS[0]!.templateId,
    width: SANDBOX_PRESETS[0]!.width,
    height: SANDBOX_PRESETS[0]!.height,
    combatWidth: SANDBOX_PRESETS[0]!.combatWidth,
    seed: SANDBOX_PRESETS[0]!.seed,
    includeWounded: true
  });
  const [appliedConfig, setAppliedConfig] = useState<ConfigState>(config);
  const [matchIndex, setMatchIndex] = useState(1);

  const [opponentMode, setOpponentMode] = useState<OpponentMode>('human_vs_ai_def');
  const [aiDifficulty, setAiDifficulty] = useState<AiDifficulty>('general');
  const [perspectiveMode, setPerspectiveMode] = useState<PerspectiveMode>('active');
  const [hotseatPrivacy, setHotseatPrivacy] = useState<boolean>(false);
  const [showConfigDrawer, setShowConfigDrawer] = useState<boolean>(false);

  const setup = useMemo(
    () => buildSandboxSetup(appliedConfig, matchIndex),
    [appliedConfig, matchIndex]
  );

  const startNewBattle = (nextCfg: ConfigState) => {
    setConfig(nextCfg);
    setAppliedConfig(nextCfg);
    setMatchIndex((i) => i + 1);
  };

  const attackerDesc: TacticalSideDescriptor = useMemo(
    () => ({
      factionId: 'player',
      name: opponentMode === 'human_vs_ai_atk' ? '赤鐵 AI' : '銀盾軍',
      color: '#38bdf8',
      isAi: opponentMode === 'human_vs_ai_atk',
      aiDifficulty: opponentMode === 'human_vs_ai_atk' ? aiDifficulty : undefined
    }),
    [opponentMode, aiDifficulty]
  );

  const defenderDesc: TacticalSideDescriptor = useMemo(
    () => ({
      factionId: 'crimson',
      name: opponentMode === 'human_vs_ai_def' ? '赤鐵 AI' : '守備軍',
      color: '#f43f5e',
      isAi: opponentMode === 'human_vs_ai_def',
      aiDifficulty: opponentMode === 'human_vs_ai_def' ? aiDifficulty : undefined
    }),
    [opponentMode, aiDifficulty]
  );

  const tplName = BATTLE_MAP_TEMPLATES[appliedConfig.templateId].name;

  return (
    <div className="mx-auto max-w-[1440px] space-y-2.5 px-4 py-2.5">
      {/* 沙盒對戰設定與快速預設列 */}
      <section className="command-panel rounded-xl px-3.5 py-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            {SANDBOX_PRESETS.map((preset) => {
              const isCurrent =
                appliedConfig.templateId === preset.templateId &&
                appliedConfig.width === preset.width &&
                appliedConfig.height === preset.height &&
                appliedConfig.combatWidth === preset.combatWidth;
              return (
                <button
                  key={preset.id}
                  id={`preset-${preset.id}`}
                  type="button"
                  onClick={() =>
                    startNewBattle({
                      ...config,
                      templateId: preset.templateId,
                      width: preset.width,
                      height: preset.height,
                      combatWidth: preset.combatWidth,
                      seed: preset.seed
                    })
                  }
                  className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                    isCurrent
                      ? 'border-amber-400/70 bg-amber-500/20 text-amber-200'
                      : 'border-slate-700/80 bg-slate-900/70 text-slate-300 hover:border-slate-500 hover:text-slate-100'
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
            <button
              id="toggle-custom-config"
              type="button"
              onClick={() => setShowConfigDrawer((v) => !v)}
              className="rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1.5 text-xs font-medium text-slate-200 transition hover:border-amber-400/60"
            >
              {showConfigDrawer ? '收合自訂參數' : '自訂尺寸／地形'}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <label className="flex items-center gap-1.5 text-slate-300">
              <span>對戰模式</span>
              <select
                id="sandbox-opponent-select"
                value={opponentMode}
                onChange={(e) => {
                  setOpponentMode(e.target.value as OpponentMode);
                  setMatchIndex((i) => i + 1);
                }}
                className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100"
              >
                <option value="human_vs_ai_def">玩家（攻） vs AI（守）</option>
                <option value="human_vs_ai_atk">AI（攻） vs 玩家（守）</option>
                <option value="hotseat">雙人熱座</option>
              </select>
            </label>

            {opponentMode !== 'hotseat' && (
              <label className="flex items-center gap-1.5 text-slate-300">
                <span>AI 難度</span>
                <select
                  id="sandbox-difficulty-select"
                  value={aiDifficulty}
                  onChange={(e) => {
                    setAiDifficulty(e.target.value as AiDifficulty);
                    setMatchIndex((i) => i + 1);
                  }}
                  className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100"
                >
                  <option value="warrior">戰士（Warrior）</option>
                  <option value="general">將軍（General）</option>
                  <option value="marshal">元帥（Marshal）</option>
                </select>
              </label>
            )}

            <label className="flex items-center gap-1.5 text-slate-300">
              <span>視角</span>
              <select
                id="perspective-select"
                value={perspectiveMode}
                onChange={(e) => setPerspectiveMode(e.target.value as PerspectiveMode)}
                className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100"
              >
                <option value="active">跟隨玩家／行動方</option>
                <option value="attacker">攻方（藍）視野</option>
                <option value="defender">守方（紅）視野</option>
                <option value="omniscient">全圖觀戰</option>
              </select>
            </label>

            {opponentMode === 'hotseat' && (
              <label className="flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-700/80 bg-slate-900/70 px-2 py-1 text-slate-300">
                <input
                  type="checkbox"
                  checked={hotseatPrivacy}
                  onChange={(e) => setHotseatPrivacy(e.target.checked)}
                  className="accent-amber-400"
                />
                換邊隱私遮罩
              </label>
            )}
          </div>
        </div>

        {showConfigDrawer && (
          <div className="mt-3 grid gap-3 border-t border-slate-800 pt-3 text-xs sm:grid-cols-2 lg:grid-cols-6">
            <label className="flex flex-col gap-1">
              <span className="text-slate-400">地形模板</span>
              <select
                value={config.templateId}
                onChange={(e) =>
                  setConfig((c) => ({ ...c, templateId: e.target.value as BattleMapTemplateId }))
                }
                className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1.5 text-slate-100"
              >
                {Object.values(BATTLE_MAP_TEMPLATES).map((tpl) => (
                  <option key={tpl.id} value={tpl.id}>
                    {tpl.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-slate-400">寬度（{config.width} 格，10～20）</span>
              <input
                type="range"
                min={10}
                max={20}
                value={config.width}
                onChange={(e) => setConfig((c) => ({ ...c, width: Number(e.target.value) }))}
                className="accent-amber-400"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-slate-400">高度（{config.height} 格，10～20）</span>
              <input
                type="range"
                min={10}
                max={20}
                value={config.height}
                onChange={(e) => setConfig((c) => ({ ...c, height: Number(e.target.value) }))}
                className="accent-amber-400"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-slate-400">
                戰場寬度（{config.combatWidth} · 自帶{' '}
                {tacticalEngine.computeFreeFlagCount(config.combatWidth)} 旗）
              </span>
              <input
                type="range"
                min={4}
                max={14}
                value={config.combatWidth}
                onChange={(e) => setConfig((c) => ({ ...c, combatWidth: Number(e.target.value) }))}
                className="accent-amber-400"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-slate-400">亂數種子 / 殘血測試</span>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  value={config.seed}
                  onChange={(e) => setConfig((c) => ({ ...c, seed: Number(e.target.value) || 1 }))}
                  className="w-24 rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-slate-100"
                />
                <label className="flex items-center gap-1 text-slate-300">
                  <input
                    type="checkbox"
                    checked={config.includeWounded}
                    onChange={(e) =>
                      setConfig((c) => ({ ...c, includeWounded: e.target.checked }))
                    }
                    className="accent-amber-400"
                  />
                  帶傷兵
                </label>
              </div>
            </label>
            <div className="flex items-end">
              <button
                id="apply-custom-battle"
                type="button"
                onClick={() => startNewBattle(config)}
                className="w-full rounded-lg bg-amber-500 px-3 py-1.5 font-semibold text-slate-950 transition hover:bg-amber-400"
              >
                套用並重新開局（上限{' '}
                {tacticalEngine.computeFloatingTurnLimit({
                  width: config.width,
                  height: config.height
                })}{' '}
                回合）
              </button>
            </div>
          </div>
        )}
      </section>

      <TacticalBattleView
        mode="sandbox"
        title={`單局戰術沙盒 — ${tplName}`}
        subtitle={`種子 #${appliedConfig.seed}`}
        setup={setup}
        attacker={attackerDesc}
        defender={defenderDesc}
        perspectiveMode={perspectiveMode}
        hotseatPrivacy={hotseatPrivacy}
        completeButtonLabel="開啟下一場沙盒戰局"
        onComplete={() => startNewBattle({ ...appliedConfig, seed: appliedConfig.seed + 1 })}
      />
    </div>
  );
}
