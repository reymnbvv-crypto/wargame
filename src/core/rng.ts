import type { RngSeed } from '../contracts/common.ts';

/** Mulberry32。每個呼叫端持有獨立的序列，包括種子 0。 */
export function createSeededRng(seed: RngSeed): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), state | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 0x100000000;
  };
}
