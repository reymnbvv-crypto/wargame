import type { CampaignEngineApi } from '../../contracts/campaign.ts';
import { applyBattleOutcome, resolvePreBattleRetreat } from './battles.ts';
import { computeFundingPreview, getVisibleNodeIds } from './economy.ts';
import { advanceDayMarches } from './marches.ts';
import { applyCampaignAction } from './planning.ts';
import { deserializeCampaign, serializeCampaign } from './save.ts';
import { canAttackFactionToday, createCampaignState, getDiplomacyStatus } from './state.ts';

export {
  createCampaignState, getDiplomacyStatus, canAttackFactionToday, computeFundingPreview, getVisibleNodeIds,
  applyCampaignAction, advanceDayMarches, resolvePreBattleRetreat, applyBattleOutcome, serializeCampaign, deserializeCampaign
};

export const campaignEngine: CampaignEngineApi = {
  createCampaignState, getDiplomacyStatus, canAttackFactionToday, computeFundingPreview, getVisibleNodeIds,
  applyCampaignAction, advanceDayMarches, resolvePreBattleRetreat, applyBattleOutcome, serializeCampaign, deserializeCampaign
};
