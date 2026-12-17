// The replay cache's store (src/agent/replay.ts): action chains that worked, per site and task, in chrome.storage.local.
import { createStorage } from './storage';

export interface ReplayStep {
  tool: string;
  args: Record<string, unknown>;
}

export interface Replay {
  host: string;
  task: string;
  steps: ReplayStep[];
  at: string;
}

export const replayStorage = createStorage<Replay[]>('nb.replays', []);
