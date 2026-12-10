import { useRef, useState } from 'react';
import type { CampaignState } from '../contracts/index.ts';
import { DEFAULT_CAMPAIGN_SCENARIO, UNIT_DEFS, UNIT_TYPES } from '../data/index.ts';
import {
  parseImportedCampaignJson,
  type SavedCampaignSummary
} from './campaignStorage.ts';

const ASSET_BASE = `${import.meta.env.BASE_URL}assets/hd25d/units/`;

export interface TitleScreenProps {
  readonly savedSummary: SavedCampaignSummary | null;
  readonly onContinueCampaign: () => void;
  readonly onStartNewCampaign: (seed: number) => void;
  readonly onImportCampaign: (state: CampaignState) => void;
  readonly onOpenSandbox: () => void;
}

export function TitleScreen({
  savedSummary,
  onContinueCampaign,
  onStartNewCampaign,
  onImportCampaign,
  onOpenSandbox
}: TitleScreenProps) {
  const [showSeedInput, setShowSeedInput] = useState(false);
  const [seedText, setSeedText] = useState(String(DEFAULT_CAMPAIGN_SCENARIO.initialSeed));
  const [importError, setImportError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const handleFileChange = async (ev: React.ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parseImportedCampaignJson(text);
      if (!parsed.ok) {
        setImportError(parsed.error);
        return;
      }
      setImportError(null);
      onImportCampaign(parsed.value);
    } catch {
      setImportError('無法讀取存檔檔案，請確認為有效之 JSON 戰役存檔。');
    }
  };

  const handleLaunchNew = () => {
    const parsedSeed = Number.parseInt(seedText, 10);
    const validSeed =
      Number.isFinite(parsedSeed) && parsedSeed >= 0
        ? parsedSeed >>> 0
        : DEFAULT_CAMPAIGN_SCENARIO.initialSeed;
    onStartNewCampaign(validSeed);
  };

  const formattedSavedTime = savedSummary
    ? new Date(savedSummary.savedAtIso).toLocaleString('zh-TW', {
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit'
      })
    : null;

  return (
    <div className="relative flex min-h-screen items-center justify-center px-4 py-10">
      <input
        ref={fileInputRef}
        type="file"
        accept="application/json,.json"
        className="hidden"
        onChange={(e) => void handleFileChange(e)}
      />

      <div className="mx-auto grid w-full max-w-5xl items-stretch gap-8 lg:grid-cols-12">
        {/* 左側：世界觀與核心規則導覽 */}
        <section className="flex flex-col justify-between space-y-6 py-2 lg:col-span-7">
          <div className="space-y-4">
            <div className="text-xs font-semibold tracking-[0.22em] text-amber-300/90 uppercase">
              Tactical Fog Chess v2
            </div>
            <h1 className="text-4xl font-bold tracking-tight text-slate-100 sm:text-5xl">
              迷霧陣線
            </h1>
            <p className="max-w-xl text-sm leading-relaxed text-slate-300 sm:text-base">
              在網狀大戰略版圖上運籌每日內政、宣戰緩衝與跨日行軍；踏入{' '}
              <span className="font-semibold text-amber-200">10×10～20×20</span>{' '}
              非對稱戰爭迷霧戰場，以戰場寬度挑兵布陣、善用高地與水域風險，並於危急時由自帶旗手掩護撤離保全永久兵力。
            </p>
          </div>

          {/* 預設劇本情報卡 */}
          <div className="command-panel rounded-2xl p-5">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
              <div>
                <div className="text-xs text-amber-300/90">收錄劇本</div>
                <div className="text-lg font-bold text-slate-100">
                  {DEFAULT_CAMPAIGN_SCENARIO.name} · {DEFAULT_CAMPAIGN_SCENARIO.subtitle}
                </div>
              </div>
              <span className="rounded-md border border-slate-700 bg-slate-900/90 px-2.5 py-1 font-mono text-xs text-slate-300">
                {DEFAULT_CAMPAIGN_SCENARIO.strongholds.length} 據點 ·{' '}
                {DEFAULT_CAMPAIGN_SCENARIO.roads.length} 道路
              </span>
            </div>
            <p className="mt-3 text-xs leading-relaxed text-slate-400">
              {DEFAULT_CAMPAIGN_SCENARIO.description}
            </p>

            {/* 五大兵種紋章一覽 */}
            <div className="mt-4 grid grid-cols-5 gap-2">
              {UNIT_TYPES.map((type) => {
                const def = UNIT_DEFS[type];
                return (
                  <div
                    key={type}
                    className="flex flex-col items-center rounded-lg border border-slate-800/90 bg-slate-950/60 px-1.5 py-2 text-center"
                  >
                    <img
                      src={`${ASSET_BASE}blue_${type}.png`}
                      alt={def.name}
                      className="h-9 w-9 object-contain"
                    />
                    <div className="mt-1 text-[11px] font-semibold text-slate-200">{def.name}</div>
                    <div className="text-[10px] text-slate-400">
                      {def.recruitCost === null ? '免費自帶' : `${def.recruitCost} 金`}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        {/* 右側：四大主要入口 */}
        <aside className="command-panel flex flex-col justify-between rounded-2xl p-6 lg:col-span-5">
          <div className="space-y-4">
            <div className="border-b border-slate-800 pb-3">
              <h2 className="text-base font-bold text-slate-100">戰役指揮室</h2>
              <p className="mt-0.5 text-xs text-slate-400">
                每日結算自動保存於本機瀏覽器，亦可隨時匯出 .json 檔案備份。
              </p>
            </div>

            {/* 1. 繼續戰役 */}
            <button
              id="title-continue-campaign"
              type="button"
              disabled={!savedSummary}
              onClick={onContinueCampaign}
              className={`w-full rounded-xl border p-4 text-left transition ${
                savedSummary
                  ? 'border-amber-400/60 bg-amber-500/15 hover:bg-amber-500/25'
                  : 'cursor-not-allowed border-slate-800 bg-slate-950/50 opacity-55'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="text-sm font-bold text-amber-200">繼續戰役</span>
                {savedSummary ? (
                  <span className="rounded bg-amber-500/25 px-2 py-0.5 font-mono text-[11px] font-semibold text-amber-100">
                    第 {savedSummary.day} 日
                  </span>
                ) : (
                  <span className="text-[11px] text-slate-500">尚無自動存檔</span>
                )}
              </div>
              {savedSummary && (
                <div className="mt-1.5 text-xs text-slate-300">
                  {savedSummary.playerFactionName} · 據點 {savedSummary.playerStrongholdCount}/
                  {savedSummary.totalStrongholdCount} · 兵力 {savedSummary.playerUnitCount} 支 ·{' '}
                  {savedSummary.playerGold} 金
                  {formattedSavedTime && (
                    <div className="mt-0.5 text-[11px] text-slate-400">
                      上次存檔：{formattedSavedTime}
                    </div>
                  )}
                </div>
              )}
            </button>

            {/* 2. 開始新戰役 */}
            <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-950/60 p-3.5">
              <button
                id="title-new-campaign"
                type="button"
                onClick={handleLaunchNew}
                className="w-full rounded-lg bg-amber-500 py-2.5 text-sm font-bold text-slate-950 transition hover:bg-amber-400"
              >
                開始新戰役（邊境裂隙）
              </button>

              <div className="flex items-center justify-between text-[11px] text-slate-400">
                <span>
                  {savedSummary ? '將開啟全新進度並覆蓋自動存檔' : '以預設劇本開啟全新戰役'}
                </span>
                <button
                  type="button"
                  onClick={() => setShowSeedInput((v) => !v)}
                  className="text-amber-300/90 hover:underline"
                >
                  {showSeedInput ? '隱藏種子' : '自訂種子'}
                </button>
              </div>

              {showSeedInput && (
                <div className="flex items-center gap-2 pt-1 text-xs">
                  <input
                    id="title-seed-input"
                    type="number"
                    value={seedText}
                    onChange={(e) => setSeedText(e.target.value)}
                    className="flex-1 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-mono text-slate-100"
                  />
                  <button
                    type="button"
                    onClick={() => setSeedText(String(Math.floor(Math.random() * 90000000) + 10000000))}
                    className="rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-slate-200 hover:border-slate-500"
                  >
                    隨機
                  </button>
                </div>
              )}
            </div>

            {/* 3. 匯入戰役存檔 */}
            <button
              id="title-import-save"
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="flex w-full items-center justify-between rounded-xl border border-slate-700/80 bg-slate-900/75 px-4 py-3 text-left text-sm font-semibold text-slate-200 transition hover:border-sky-400/60 hover:text-sky-100"
            >
              <span>匯入戰役存檔（.json）</span>
              <span className="text-xs font-normal text-slate-400">本機讀檔</span>
            </button>

            {importError && (
              <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                匯入失敗：{importError}
              </div>
            )}

            {/* 4. 單局戰術沙盒 */}
            <button
              id="title-open-sandbox"
              type="button"
              onClick={onOpenSandbox}
              className="flex w-full items-center justify-between rounded-xl border border-slate-700/80 bg-slate-900/75 px-4 py-3 text-left text-sm font-semibold text-slate-200 transition hover:border-amber-400/60 hover:text-amber-100"
            >
              <span>單局戰術沙盒（2.5D 高清／2D 切換）</span>
              <span className="text-xs font-normal text-slate-400">自選三檔 AI / 熱座</span>
            </button>
          </div>

          <div className="mt-6 border-t border-slate-800/90 pt-3 text-[11px] text-slate-500">
            雙層零作弊戰爭迷霧 · Web Worker 非同步 AI 推演 · 永久死亡與旗手撤退系統
          </div>
        </aside>
      </div>
    </div>
  );
}
