import { useCallback, useEffect, useState } from 'react';
import type { CampaignState } from '../contracts/index.ts';
import { DEFAULT_CAMPAIGN_SCENARIO } from '../data/index.ts';
import { campaignEngine } from '../core/campaign/index.ts';
import { hd25dAssets } from '../render/board25dAssets.ts';
import { sharedAiClient } from '../workers/aiClient.ts';
import {
  getSavedCampaignSummary,
  loadCampaignFromStorage,
  saveCampaignToStorage,
  type SavedCampaignSummary
} from './campaignStorage.ts';
import { CampaignView } from './CampaignView.tsx';
import { TacticalSandbox } from './TacticalSandbox.tsx';
import { TitleScreen } from './TitleScreen.tsx';

type AppScreen = 'title' | 'campaign' | 'sandbox';

export function App() {
  const [screen, setScreen] = useState<AppScreen>('title');
  const [savedSummary, setSavedSummary] = useState<SavedCampaignSummary | null>(() =>
    getSavedCampaignSummary()
  );
  const [activeCampaign, setActiveCampaign] = useState<CampaignState | null>(null);
  const [campaignSessionKey, setCampaignSessionKey] = useState(1);

  useEffect(() => {
    hd25dAssets.preload();
  }, []);

  const refreshSavedSummary = useCallback(() => {
    setSavedSummary(getSavedCampaignSummary());
  }, []);

  const handleContinueCampaign = useCallback(() => {
    const loaded = loadCampaignFromStorage();
    if (!loaded) {
      refreshSavedSummary();
      return;
    }
    sharedAiClient.reset();
    setActiveCampaign(loaded);
    setCampaignSessionKey((k) => k + 1);
    setScreen('campaign');
  }, [refreshSavedSummary]);

  const handleStartNewCampaign = useCallback((seed = DEFAULT_CAMPAIGN_SCENARIO.initialSeed) => {
    sharedAiClient.reset();
    const fresh = campaignEngine.createCampaignState(DEFAULT_CAMPAIGN_SCENARIO, seed);
    saveCampaignToStorage(fresh);
    setActiveCampaign(fresh);
    setCampaignSessionKey((k) => k + 1);
    setSavedSummary(getSavedCampaignSummary());
    setScreen('campaign');
  }, []);

  const handleImportCampaign = useCallback((state: CampaignState) => {
    sharedAiClient.reset();
    saveCampaignToStorage(state);
    setActiveCampaign(state);
    setCampaignSessionKey((k) => k + 1);
    setSavedSummary(getSavedCampaignSummary());
    setScreen('campaign');
  }, []);

  const handleReturnToTitle = useCallback(() => {
    sharedAiClient.reset();
    refreshSavedSummary();
    setScreen('title');
  }, [refreshSavedSummary]);

  if (screen === 'title') {
    return (
      <TitleScreen
        savedSummary={savedSummary}
        onContinueCampaign={handleContinueCampaign}
        onStartNewCampaign={handleStartNewCampaign}
        onImportCampaign={handleImportCampaign}
        onOpenSandbox={() => {
          sharedAiClient.reset();
          setScreen('sandbox');
        }}
      />
    );
  }

  if (screen === 'campaign' && activeCampaign) {
    return (
      <div className="min-h-screen text-slate-100">
        <CampaignView
          key={campaignSessionKey}
          initialState={activeCampaign}
          onReturnToTitle={handleReturnToTitle}
          onStartNewCampaign={() =>
            handleStartNewCampaign((Date.now() ^ 0x5f3759df) >>> 0)
          }
        />
      </div>
    );
  }

  return (
    <div className="min-h-screen text-slate-100">
      <header className="border-b border-slate-800/90 bg-[#0d141e]/90 backdrop-blur">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-3 px-4 py-2">
          <div className="flex flex-wrap items-baseline gap-2.5">
            <h1 className="text-base font-bold tracking-wide text-amber-300">
              迷霧陣線｜單局戰術沙盒
            </h1>
            <p className="hidden text-xs text-slate-400 md:block">
              10×10～20×20 動態矩形迷霧戰場 · 水域半渡而擊 · 自帶旗手撤退 · 三檔通用 AI
            </p>
          </div>

          <nav aria-label="主要檢視切換" className="flex items-center gap-2 text-xs">
            <button
              id="nav-back-title"
              type="button"
              onClick={handleReturnToTitle}
              className="rounded-lg border border-slate-700/80 bg-slate-900/70 px-3 py-1 font-semibold text-slate-200 transition hover:border-amber-400/60 hover:text-amber-200"
            >
              返回標題頁
            </button>
            <button
              id="nav-start-campaign"
              type="button"
              onClick={() =>
                savedSummary ? handleContinueCampaign() : handleStartNewCampaign()
              }
              className="rounded-lg bg-amber-500/20 px-3 py-1 font-semibold text-amber-200 ring-1 ring-amber-400/60 transition hover:bg-amber-500/30"
            >
              {savedSummary ? `繼續佔地戰役（第 ${savedSummary.day} 日）` : '前往佔地戰役'}
            </button>
          </nav>
        </div>
      </header>

      <main>
        <TacticalSandbox />
      </main>
    </div>
  );
}
