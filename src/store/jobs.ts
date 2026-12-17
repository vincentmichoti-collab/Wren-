// Scheduled jobs and watches (run by src/extension/jobs.ts on chrome.alarms; listed in Settings → Learning).
import { createStorage } from './storage';

export interface Job {
  id: string;
  task: string;
  /** A watch reports only when its answer changes; a task reports every time. */
  kind: 'task' | 'watch';
  everyMinutes?: number;
  /** For a one-off job: when it runs (epoch ms). */
  at?: number;
  url?: string;
  createdAt: number;
  lastRunAt?: number;
  lastAnswer?: string;
  lastConversationId?: string;
}

export const jobsStorage = createStorage<Job[]>('nb.jobs', []);
export const JOB_ALARM_PREFIX = 'job:';
