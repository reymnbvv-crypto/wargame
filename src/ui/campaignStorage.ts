import type { CampaignState, Result } from '../contracts/index.ts';
import { campaignEngine } from '../core/campaign/index.ts';

export const CAMPAIGN_AUTOSAVE_KEY = 'fog_frontline_campaign_autosave_v2';
export const CAMPAIGN_META_KEY = 'fog_frontline_campaign_meta_v2';

export interface SavedCampaignSummary {
  readonly scenarioId: string;
  readonly day: number;
  readonly phase: CampaignState['phase'];
  readonly playerFactionName: string;
  readonly playerGold: number;
  readonly playerStrongholdCount: number;
  readonly totalStrongholdCount: number;
  readonly playerUnitCount: number;
  readonly savedAtIso: string;
}

export function extractCampaignSummary(
  state: CampaignState,
  savedAtIso = new Date().toISOString()
): SavedCampaignSummary {
  const player = Object.values(state.factions).find((f) => f.isPlayer);
  const strongholds = Object.values(state.strongholds);
  const units = Object.values(state.units);
  const playerId = player?.id ?? 'player';
  return {
    scenarioId: state.scenarioId,
    day: state.day,
    phase: state.phase,
    playerFactionName: player?.name ?? '銀盾同盟',
    playerGold: player?.gold ?? 0,
    playerStrongholdCount: strongholds.filter((s) => s.ownerFactionId === playerId).length,
    totalStrongholdCount: strongholds.length,
    playerUnitCount: units.filter((u) => u.factionId === playerId).length,
    savedAtIso
  };
}

export function saveCampaignToStorage(state: CampaignState): boolean {
  try {
    const serialized = campaignEngine.serializeCampaign(state);
    const summary = extractCampaignSummary(state);
    window.localStorage.setItem(CAMPAIGN_AUTOSAVE_KEY, serialized);
    window.localStorage.setItem(CAMPAIGN_META_KEY, JSON.stringify(summary));
    return true;
  } catch {
    return false;
  }
}

export function loadCampaignFromStorage(): CampaignState | null {
  try {
    const raw = window.localStorage.getItem(CAMPAIGN_AUTOSAVE_KEY);
    if (!raw) return null;
    const parsed = campaignEngine.deserializeCampaign(raw);
    if (!parsed.ok) return null;
    return parsed.value;
  } catch {
    return null;
  }
}

export function getSavedCampaignSummary(): SavedCampaignSummary | null {
  const state = loadCampaignFromStorage();
  if (!state) return null;
  try {
    const metaRaw = window.localStorage.getItem(CAMPAIGN_META_KEY);
    if (metaRaw) {
      const parsed = JSON.parse(metaRaw) as Partial<SavedCampaignSummary>;
      if (typeof parsed.savedAtIso === 'string') {
        return extractCampaignSummary(state, parsed.savedAtIso);
      }
    }
  } catch {
    // 忽略中繼資訊損毀，直接以有效存檔重建摘要
  }
  return extractCampaignSummary(state);
}

export function clearCampaignStorage(): void {
  try {
    window.localStorage.removeItem(CAMPAIGN_AUTOSAVE_KEY);
    window.localStorage.removeItem(CAMPAIGN_META_KEY);
  } catch {
    // 忽略無痕模式或受限環境之儲存錯誤
  }
}

export function parseImportedCampaignJson(jsonText: string): Result<CampaignState> {
  return campaignEngine.deserializeCampaign(jsonText);
}

export function exportCampaignJsonFile(state: CampaignState): void {
  const json = campaignEngine.serializeCampaign(state);
  const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `fog-frontline-day${state.day}-${state.scenarioId}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
