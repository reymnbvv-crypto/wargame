import { strategicAiEngine, tacticalAiEngine } from '../ai/index.ts';
import type { AiWorkerRequestMessage, AiWorkerResponseMessage } from './aiProtocol.ts';
import { planAiFactionsForDay, resolveAiVsAiBattle } from './aiSimulation.ts';

interface WorkerScope {
  onmessage: ((event: MessageEvent<AiWorkerRequestMessage>) => void) | null;
  postMessage(message: AiWorkerResponseMessage): void;
}

const workerSelf = globalThis as unknown as WorkerScope;

function handleRequest(msg: AiWorkerRequestMessage): AiWorkerResponseMessage {
  try {
    switch (msg.type) {
      case 'tactical_deploy': {
        const result = tacticalAiEngine.chooseDeployment(msg.request);
        return { requestId: msg.requestId, ok: true, result };
      }
      case 'tactical_action': {
        const result = tacticalAiEngine.chooseAction(msg.request);
        return { requestId: msg.requestId, ok: true, result };
      }
      case 'strategic_plan_day': {
        const result = planAiFactionsForDay(msg.state, msg.factionIds, msg.seed);
        return { requestId: msg.requestId, ok: true, result };
      }
      case 'strategic_pre_retreat': {
        const result = strategicAiEngine.decidePreBattleRetreat(
          msg.state,
          msg.battleId,
          msg.factionId,
          msg.seed
        );
        return { requestId: msg.requestId, ok: true, result };
      }
      case 'resolve_ai_battle': {
        const result = resolveAiVsAiBattle(msg.state, msg.battleId, msg.seed, msg.stepBudgetMs);
        return { requestId: msg.requestId, ok: true, result };
      }
    }
  } catch (err) {
    return {
      requestId: msg.requestId,
      ok: false,
      error: err instanceof Error ? err.message : String(err)
    };
  }
}

workerSelf.onmessage = (event: MessageEvent<AiWorkerRequestMessage>) => {
  const response = handleRequest(event.data);
  workerSelf.postMessage(response);
};
