import { useEffect, useState } from 'react';
import type {
  CampaignState,
  FactionId,
  RngSeed,
  SideDeploymentPlan,
  TacticalAiDecision,
  TacticalAiRequest,
  TacticalDeploymentAiRequest
} from '../contracts/index.ts';
import { strategicAiEngine, tacticalAiEngine } from '../ai/index.ts';
import type {
  AiVsAiResolution,
  AiWorkerPayload,
  AiWorkerRequestMessage,
  AiWorkerResponseMessage,
  AiWorkerResultMap,
  FactionPlannedActions
} from './aiProtocol.ts';
import { planAiFactionsForDay, resolveAiVsAiBattle } from './aiSimulation.ts';

interface PendingCall {
  readonly resolve: (value: unknown) => void;
  readonly reject: (reason: Error) => void;
}

function executePayloadLocally(
  payload: AiWorkerPayload
): AiWorkerResultMap[keyof AiWorkerResultMap] {
  switch (payload.type) {
    case 'tactical_deploy':
      return tacticalAiEngine.chooseDeployment(payload.request);
    case 'tactical_action':
      return tacticalAiEngine.chooseAction(payload.request);
    case 'strategic_plan_day':
      return planAiFactionsForDay(payload.state, payload.factionIds, payload.seed);
    case 'strategic_pre_retreat':
      return strategicAiEngine.decidePreBattleRetreat(
        payload.state,
        payload.battleId,
        payload.factionId,
        payload.seed
      );
    case 'resolve_ai_battle':
      return resolveAiVsAiBattle(
        payload.state,
        payload.battleId,
        payload.seed,
        payload.stepBudgetMs
      );
  }
}

/**
 * 瀏覽器端 ES Module Web Worker 非同步橋接客戶端
 *
 * 優先透過 Vite ES Module Web Worker 執行所有戰術／戰略 AI 推演以保持主執行緒流暢；
 * 若遇到受限代理、嚴格 CSP 或無法載入 Worker 腳本的執行環境，先自動重試一次，
 * 仍無法啟動 Worker 時則平滑降級為讓出渲染幀的非同步本地執行，確保遊戲流程永不卡死。
 */
export class AiWorkerClient {
  private worker: Worker | null = null;
  private workerDisabled = false;
  private nextRequestId = 1;
  private pending = new Map<number, PendingCall>();

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker(new URL('./ai.worker.ts', import.meta.url), {
      type: 'module'
    });
    worker.onmessage = (ev: MessageEvent<AiWorkerResponseMessage>) => {
      const data = ev.data;
      const entry = this.pending.get(data.requestId);
      if (!entry) return;
      this.pending.delete(data.requestId);
      if (data.ok) {
        entry.resolve(data.result);
      } else {
        entry.reject(new Error(data.error));
      }
    };
    worker.onerror = (ev) => {
      const err = new Error(ev.message || 'WORKER_LOAD_ERROR');
      for (const entry of this.pending.values()) {
        entry.reject(err);
      }
      this.pending.clear();
      worker.terminate();
      this.worker = null;
    };
    this.worker = worker;
    return worker;
  }

  private runFallback<T extends AiWorkerPayload['type']>(
    payload: Extract<AiWorkerPayload, { type: T }>
  ): Promise<AiWorkerResultMap[T]> {
    return new Promise<AiWorkerResultMap[T]>((resolve, reject) => {
      window.setTimeout(() => {
        try {
          resolve(executePayloadLocally(payload) as AiWorkerResultMap[T]);
        } catch (err) {
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      }, 0);
    });
  }

  private async call<T extends AiWorkerPayload['type']>(
    payload: Extract<AiWorkerPayload, { type: T }>
  ): Promise<AiWorkerResultMap[T]> {
    if (this.workerDisabled || typeof Worker === 'undefined') {
      return this.runFallback(payload);
    }

    const attemptWorker = (): Promise<AiWorkerResultMap[T]> => {
      const worker = this.ensureWorker();
      const requestId = this.nextRequestId++;
      const message: AiWorkerRequestMessage = { ...payload, requestId };
      return new Promise<AiWorkerResultMap[T]>((resolve, reject) => {
        this.pending.set(requestId, {
          resolve: resolve as (v: unknown) => void,
          reject
        });
        worker.postMessage(message);
      });
    };

    try {
      return await attemptWorker();
    } catch (err) {
      if (err instanceof Error && err.message === 'AI 推演已取消') {
        throw err;
      }
      // 首次載入抖動先重建 Worker 重試一次
      try {
        return await attemptWorker();
      } catch (retryErr) {
        if (retryErr instanceof Error && retryErr.message === 'AI 推演已取消') {
          throw retryErr;
        }
        // 環境禁止載入 Worker 腳本時，自動切換為讓出渲染幀的本地非同步執行
        this.workerDisabled = true;
        return this.runFallback(payload);
      }
    }
  }

  chooseDeployment(request: TacticalDeploymentAiRequest): Promise<SideDeploymentPlan> {
    return this.call({ type: 'tactical_deploy', request });
  }

  chooseAction(request: TacticalAiRequest): Promise<TacticalAiDecision> {
    return this.call({ type: 'tactical_action', request });
  }

  planDailyActions(
    state: CampaignState,
    factionIds: readonly FactionId[],
    seed: RngSeed
  ): Promise<readonly FactionPlannedActions[]> {
    return this.call({ type: 'strategic_plan_day', state, factionIds, seed });
  }

  decidePreBattleRetreat(
    state: CampaignState,
    battleId: string,
    factionId: FactionId,
    seed: RngSeed
  ): Promise<string | null> {
    return this.call({ type: 'strategic_pre_retreat', state, battleId, factionId, seed });
  }

  resolveAiBattle(
    state: CampaignState,
    battleId: string,
    seed: RngSeed,
    stepBudgetMs = 20
  ): Promise<AiVsAiResolution> {
    return this.call({ type: 'resolve_ai_battle', state, battleId, seed, stepBudgetMs });
  }

  /** 強制終止進行中的推演並重建乾淨 Worker 狀態 */
  reset(): void {
    for (const entry of this.pending.values()) {
      entry.reject(new Error('AI 推演已取消'));
    }
    this.pending.clear();
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
  }
}

export const sharedAiClient = new AiWorkerClient();

/**
 * 滿 3 秒起顯示即時思考秒數之 React Hook（未滿 3 秒回傳 null）
 */
export function useThinkingSeconds(isBusy: boolean, thresholdSeconds = 3): number | null {
  const [elapsedSec, setElapsedSec] = useState<number>(0);

  useEffect(() => {
    if (!isBusy) {
      setElapsedSec(0);
      return;
    }
    const startedAt = Date.now();
    const timer = window.setInterval(() => {
      const sec = Math.floor((Date.now() - startedAt) / 1000);
      setElapsedSec(sec);
    }, 250);
    return () => window.clearInterval(timer);
  }, [isBusy]);

  if (!isBusy || elapsedSec < thresholdSeconds) return null;
  return elapsedSec;
}
