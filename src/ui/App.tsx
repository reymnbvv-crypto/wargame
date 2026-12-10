import { useState } from 'react';
import {
  DEFAULT_CAMPAIGN_SCENARIO,
  FACILITY_DEFS,
  STRONGHOLD_DEFS,
  TERRAIN_DEFS,
  TERRAIN_TYPES,
  UNIT_DEFS,
  UNIT_TYPES,
  getStrongholdDailyIncome
} from '../data/index.ts';
import type { StrongholdNode } from '../contracts/index.ts';
import { TacticalSandbox } from './TacticalSandbox.tsx';

const ASSET_BASE = `${import.meta.env.BASE_URL}assets/hd25d/units/`;

type ActiveTab = 'tactical' | 'overworld_preview';

function OverworldPreview() {
  const scenario = DEFAULT_CAMPAIGN_SCENARIO;
  const [selectedNodeId, setSelectedNodeId] = useState<string>(scenario.strongholds[0]?.id ?? '');

  const factionMap = new Map(scenario.factions.map((f) => [f.id, f]));
  const strongholdMap = new Map(scenario.strongholds.map((s) => [s.id, s]));
  const selectedNode: StrongholdNode | undefined = strongholdMap.get(selectedNodeId);

  return (
    <div className="mx-auto grid max-w-7xl gap-6 px-4 py-5 lg:grid-cols-12">
      <section className="command-panel rounded-xl p-4 lg:col-span-8">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-slate-100">
              網狀大地圖資料預覽：{scenario.name} — {scenario.subtitle}
            </h2>
            <p className="text-xs text-slate-400">
              Phase 3 大戰略核心合併後將正式接入每日同步行軍、宣戰隔日、據點改建與動態金援
            </p>
          </div>
          <div className="flex items-center gap-3 text-xs">
            {scenario.factions.map((f) => (
              <span key={f.id} className="flex items-center gap-1.5 text-slate-300">
                <span
                  className="inline-block h-2.5 w-2.5 rounded-full"
                  style={{ backgroundColor: f.color }}
                />
                {f.name}
              </span>
            ))}
          </div>
        </div>

        <div className="overflow-hidden rounded-lg border border-slate-800 bg-slate-950">
          <svg viewBox="0 0 1000 630" className="h-auto w-full select-none">
            <defs>
              <radialGradient id="mapGlow" cx="50%" cy="50%" r="60%">
                <stop offset="0%" stopColor="#1e293b" stopOpacity="0.65" />
                <stop offset="100%" stopColor="#020617" stopOpacity="1" />
              </radialGradient>
            </defs>
            <rect width="1000" height="630" fill="url(#mapGlow)" />

            {scenario.roads.map((road) => {
              const a = strongholdMap.get(road.fromNodeId);
              const b = strongholdMap.get(road.toNodeId);
              if (!a || !b) return null;
              const mx = (a.pos.x + b.pos.x) / 2;
              const my = (a.pos.y + b.pos.y) / 2;
              return (
                <g key={road.id}>
                  <line
                    x1={a.pos.x}
                    y1={a.pos.y}
                    x2={b.pos.x}
                    y2={b.pos.y}
                    stroke="#475569"
                    strokeWidth="2.5"
                    strokeDasharray={road.wildernessTerrain === 'river' ? '6 4' : undefined}
                  />
                  <circle cx={mx} cy={my} r="4" fill="#64748b" />
                </g>
              );
            })}

            {scenario.strongholds.map((node) => {
              const owner = factionMap.get(node.ownerFactionId);
              const isSelected = node.id === selectedNodeId;
              const fill = owner?.color ?? '#94a3b8';
              return (
                <g
                  key={node.id}
                  className="cursor-pointer"
                  onClick={() => setSelectedNodeId(node.id)}
                >
                  {isSelected && (
                    <circle
                      cx={node.pos.x}
                      cy={node.pos.y}
                      r="28"
                      fill="none"
                      stroke="#fde047"
                      strokeWidth="2.5"
                      strokeDasharray="5 3"
                    />
                  )}
                  <circle
                    cx={node.pos.x}
                    cy={node.pos.y}
                    r="19"
                    fill="#0f172a"
                    stroke={fill}
                    strokeWidth="3.5"
                  />
                  <text
                    x={node.pos.x}
                    y={node.pos.y + 4}
                    textAnchor="middle"
                    fontSize="11"
                    fontWeight="700"
                    fill="#f8fafc"
                  >
                    {STRONGHOLD_DEFS[node.strongholdType].name}
                  </text>
                  <text
                    x={node.pos.x}
                    y={node.pos.y + 34}
                    textAnchor="middle"
                    fontSize="12"
                    fontWeight="600"
                    fill="#e2e8f0"
                  >
                    {node.name}（{node.garrisonUnitIds.length}）
                  </text>
                </g>
              );
            })}
          </svg>
        </div>
      </section>

      <aside className="space-y-4 lg:col-span-4">
        <div className="command-panel rounded-xl p-4">
          <h2 className="text-sm font-semibold text-amber-300">據點資訊檢視</h2>
          {selectedNode ? (
            <div className="mt-3 space-y-2 text-sm">
              <div className="flex items-center justify-between">
                <span className="text-base font-bold text-slate-100">{selectedNode.name}</span>
                <span className="rounded bg-slate-800 px-2 py-0.5 text-xs text-slate-300">
                  {STRONGHOLD_DEFS[selectedNode.strongholdType].name} · Lv.
                  {selectedNode.economyLevel}
                </span>
              </div>
              <p className="text-xs text-slate-400">
                {STRONGHOLD_DEFS[selectedNode.strongholdType].description}
              </p>
              <div className="grid grid-cols-2 gap-2 pt-2 text-xs">
                <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-2.5">
                  <div className="text-slate-400">戰場尺寸 / 寬度</div>
                  <div className="mt-0.5 font-semibold text-slate-100">
                    {selectedNode.battleConfig.dimensions.width}×
                    {selectedNode.battleConfig.dimensions.height}（寬度{' '}
                    {selectedNode.battleConfig.combatWidth}）
                  </div>
                </div>
                <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-2.5">
                  <div className="text-slate-400">每日產業收入</div>
                  <div className="mt-0.5 font-semibold text-emerald-300">
                    +
                    {getStrongholdDailyIncome(
                      selectedNode.strongholdType,
                      selectedNode.economyLevel
                    )}{' '}
                    金
                  </div>
                </div>
                <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-2.5">
                  <div className="text-slate-400">起始駐軍數</div>
                  <div className="mt-0.5 font-semibold text-sky-300">
                    {selectedNode.garrisonUnitIds.length} 支單位
                  </div>
                </div>
                <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-2.5">
                  <div className="text-slate-400">設施槽（已建/上限）</div>
                  <div className="mt-0.5 font-semibold text-amber-200">
                    {selectedNode.facilities.length} / {selectedNode.facilitySlots}
                  </div>
                </div>
              </div>
              <div className="pt-1 text-xs text-slate-300">
                現有設施：
                {selectedNode.facilities.length > 0
                  ? selectedNode.facilities.map((f) => FACILITY_DEFS[f].name).join('、')
                  : '無（可即時改建）'}
              </div>
            </div>
          ) : (
            <p className="mt-2 text-xs text-slate-400">請點選地圖上的據點。</p>
          )}
        </div>

        <div className="command-panel rounded-xl p-4">
          <h2 className="text-sm font-semibold text-amber-300">新版核心地形規則（含水域）</h2>
          <ul className="mt-2.5 space-y-2 text-xs">
            {TERRAIN_TYPES.map((t) => {
              const def = TERRAIN_DEFS[t];
              return (
                <li
                  key={t}
                  className="rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2"
                >
                  <div className="flex items-center justify-between font-semibold text-slate-100">
                    <span>{def.name}</span>
                    <span className="text-slate-400">
                      入格 {def.enterMpCost} MP · 防{' '}
                      {def.defenseModifier >= 0 ? `+${def.defenseModifier}` : def.defenseModifier}
                    </span>
                  </div>
                  <p className="mt-1 text-slate-400">{def.description}</p>
                </li>
              );
            })}
          </ul>
        </div>
      </aside>

      <section className="command-panel rounded-xl p-4 lg:col-span-12">
        <h2 className="text-sm font-semibold text-amber-300">
          兵種數值與 2.5D 本地 PNG 素材（public/assets/hd25d/，供 Phase 5 移植沿用）
        </h2>
        <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          {UNIT_TYPES.map((type) => {
            const def = UNIT_DEFS[type];
            return (
              <div
                key={type}
                className="rounded-lg border border-slate-800 bg-slate-950/70 p-3 text-xs"
              >
                <div className="flex items-center gap-2.5">
                  <img
                    src={`${ASSET_BASE}blue_${type}.png`}
                    alt={def.name}
                    className="h-10 w-10 rounded border border-slate-700 bg-slate-900 object-contain p-0.5"
                  />
                  <div>
                    <div className="font-semibold text-slate-100">{def.name}</div>
                    <div className="text-slate-400">
                      {def.recruitCost === null ? '戰鬥免費自帶' : `招募 ${def.recruitCost} 金`}
                    </div>
                  </div>
                </div>
                <div className="mt-2 flex flex-wrap gap-1.5 text-[11px] text-slate-300">
                  <span className="rounded bg-slate-800 px-1.5 py-0.5">HP {def.maxHp}</span>
                  <span className="rounded bg-slate-800 px-1.5 py-0.5">
                    攻/防 {def.baseAtk}/{def.baseDef}
                  </span>
                  <span className="rounded bg-slate-800 px-1.5 py-0.5">MP {def.mp}</span>
                  <span className="rounded bg-slate-800 px-1.5 py-0.5">視野 {def.vision}</span>
                </div>
                <p className="mt-2 leading-relaxed text-slate-400">{def.traitDesc}</p>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}

export function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('tactical');

  return (
    <div className="min-h-screen text-slate-100">
      <header className="border-b border-slate-800/90 bg-[#0d141e]/90 backdrop-blur">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-4 px-4 py-3">
          <div>
            <h1 className="text-lg font-bold tracking-wide text-amber-300">
              迷霧陣線｜Tactical Fog Chess v2
            </h1>
            <p className="text-xs text-slate-400">
              10×10～20×20 動態矩形迷霧戰場 · 水域半渡而擊 · 自帶旗手撤退樞紐 · 網狀大戰略佔地
            </p>
          </div>

          <nav aria-label="主要檢視切換" className="flex items-center gap-2 text-xs">
            <button
              id="nav-tactical-sandbox"
              type="button"
              onClick={() => setActiveTab('tactical')}
              className={`rounded-lg border px-3 py-1.5 font-semibold transition ${
                activeTab === 'tactical'
                  ? 'border-amber-400/70 bg-amber-500/20 text-amber-200'
                  : 'border-slate-700/80 bg-slate-900/70 text-slate-300 hover:border-slate-500'
              }`}
            >
              戰術戰場試玩（2D 可拖曳縮放）
            </button>
            <button
              id="nav-overworld-preview"
              type="button"
              onClick={() => setActiveTab('overworld_preview')}
              className={`rounded-lg border px-3 py-1.5 font-semibold transition ${
                activeTab === 'overworld_preview'
                  ? 'border-amber-400/70 bg-amber-500/20 text-amber-200'
                  : 'border-slate-700/80 bg-slate-900/70 text-slate-300 hover:border-slate-500'
              }`}
            >
              網狀大地圖劇本預覽
            </button>
          </nav>
        </div>
      </header>

      <main>{activeTab === 'tactical' ? <TacticalSandbox /> : <OverworldPreview />}</main>
    </div>
  );
}
