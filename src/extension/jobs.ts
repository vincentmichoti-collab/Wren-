// Background work: subagents and scheduled jobs. Both start ordinary runs in conversations of their own, in a
// background tab, through the RunManager, so every rule of a run holds for them (the user's permission mode, writes
// asking in Ask mode, payments the user's step). A subagent run cannot start further subagents or jobs, and a job run
// cannot either: there is one level of fan-out. Stopping a run stops the subagents it started.
import type { AgentTool } from '@src/agent/tools';
import type { ToolProvider } from '@src/agent/tool-core';
import type { ToolCallRequest } from '@src/llm';
import { JOB_ALARM_PREFIX, jobsStorage } from '@src/store/jobs';
import type { Job } from '@src/store/jobs';

export type { Job };

type Outcome = { text: string; isError: boolean; data?: unknown };

/** What jobs and subagents need from the RunManager. */
export interface BackgroundRuns {
  /** Starts a run of `task` in a new conversation in a background tab; returns the conversation. */
  spawn(task: string, options: { parentId?: string; mode: string; url?: string; title: string }): Promise<string>;
  /** Waits up to `ms` for the conversation's run to end; true when it ended. */
  waitRun(conversationId: string, ms: number): Promise<boolean>;
  /** The run's end and its final answer. */
  result(conversationId: string): Promise<{ status: string; outcome?: string; answer: string }>;
  stop(conversationId: string): void;
}

export const MAX_SUBTASKS = 4;
const SUBTASK_MS = 5 * 60_000;
const ANSWER_MAX = 3_000;

export const DELEGATE_TOOL: AgentTool = {
  name: 'delegate',
  source: 'agent',
  group: 'working',
  description: `Runs up to ${MAX_SUBTASKS} independent tasks at the same time, each by a helper agent with your tools in its own background tab, and returns each one's answer. Use it when a task splits into parts that do not depend on each other (research several sites, check several items). Each task must say everything the helper needs: it sees nothing of this conversation. Helpers cannot delegate further. At most 5 minutes.`,
  parameters: {
    type: 'object',
    properties: {
      tasks: {
        type: 'array',
        maxItems: MAX_SUBTASKS,
        items: {
          type: 'object',
          properties: {
            task: { type: 'string', description: 'The whole task, standing on its own.' },
            url: { type: 'string', description: 'A page to start on (optional).' },
          },
          required: ['task'],
        },
      },
    },
    required: ['tasks'],
  },
};

/** The delegate tool for one run: children run in the parent's permission mode and stop with it. */
export function delegateProvider(
  runs: BackgroundRuns,
  parent: { conversationId: string; mode: () => string },
): ToolProvider<ToolCallRequest, Outcome> {
  return {
    name: 'delegate',
    handles: name => name === 'delegate',
    mode: () => 'exclusive',
    timeoutMs: () => SUBTASK_MS + 30_000,
    execute: async (call, signal) => {
      const args = (call.input ?? {}) as { tasks?: Array<{ task?: unknown; url?: unknown }> };
      const tasks = (Array.isArray(args.tasks) ? args.tasks : [])
        .map(t => ({ task: String(t?.task ?? '').trim(), url: typeof t?.url === 'string' ? t.url : undefined }))
        .filter(t => t.task);
      if (!tasks.length) return { text: 'error: give at least one task.', isError: true };
      if (tasks.length > MAX_SUBTASKS) return { text: `error: at most ${MAX_SUBTASKS} tasks.`, isError: true };
      const ids: string[] = [];
      const stopAll = () => ids.forEach(id => runs.stop(id));
      signal.addEventListener('abort', stopAll, { once: true });
      try {
        for (const t of tasks) {
          ids.push(
            await runs.spawn(t.task, {
              parentId: parent.conversationId,
              mode: parent.mode(),
              url: t.url,
              title: `Subtask: ${t.task.slice(0, 60)}`,
            }),
          );
        }
        const ended = await Promise.all(ids.map(id => runs.waitRun(id, SUBTASK_MS)));
        const parts = await Promise.all(
          ids.map(async (id, i) => {
            if (!ended[i]) {
              runs.stop(id);
              return `### Task ${i + 1}: did not finish in 5 minutes (stopped)\n${tasks[i].task}`;
            }
            const r = await runs.result(id);
            const how = r.outcome ?? r.status;
            return `### Task ${i + 1}: ${how}\n${tasks[i].task}\n\nAnswer:\n${r.answer.slice(0, ANSWER_MAX) || '(no answer)'}`;
          }),
        );
        return { text: parts.join('\n\n'), isError: false };
      } finally {
        signal.removeEventListener('abort', stopAll);
      }
    },
  };
}

// --- Scheduled jobs and watches -----------------------------------------------------------------------------------

export const MIN_EVERY_MINUTES = 5;
const ALARM_PREFIX = JOB_ALARM_PREFIX;

export const SCHEDULE_TOOL: AgentTool = {
  name: 'schedule',
  source: 'agent',
  group: 'working',
  description: `Runs a task later or again and again, in the background, even when no panel is open. create: a task (standing on its own, as if the user typed it), with every_minutes (at least ${MIN_EVERY_MINUTES}) to repeat it or in_minutes to run it once; watch: true to tell the user only when the answer changes. list: the jobs. delete: a job by id. The user approves a new job in Ask mode.`,
  parameters: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['create', 'list', 'delete'] },
      task: { type: 'string' },
      every_minutes: { type: 'number' },
      in_minutes: { type: 'number' },
      watch: { type: 'boolean' },
      url: { type: 'string' },
      id: { type: 'string' },
    },
    required: ['action'],
  },
};

const describe = (j: Job) =>
  `${j.id} · ${j.kind}${j.everyMinutes ? ` every ${j.everyMinutes} min` : j.at ? ` once at ${new Date(j.at).toISOString()}` : ''}${j.lastRunAt ? ` · last run ${new Date(j.lastRunAt).toISOString()}` : ''} · ${j.task.slice(0, 120)}`;

/** Checks a create request and makes the job, or says what is wrong. */
export function newJob(args: Record<string, unknown>, now = Date.now()): Job | string {
  const task = String(args.task ?? '').trim();
  if (!task) return 'error: give the task.';
  const every = Number(args.every_minutes ?? 0);
  const inMinutes = Number(args.in_minutes ?? 0);
  if (!every && !inMinutes) return 'error: give every_minutes to repeat or in_minutes to run once.';
  if (every && every < MIN_EVERY_MINUTES) return `error: every_minutes must be at least ${MIN_EVERY_MINUTES}.`;
  return {
    id: `j${now.toString(36)}`,
    task,
    kind: args.watch ? 'watch' : 'task',
    ...(every ? { everyMinutes: every } : { at: now + Math.max(1, inMinutes) * 60_000 }),
    ...(typeof args.url === 'string' ? { url: args.url } : {}),
    createdAt: now,
  };
}

function arm(job: Job): void {
  const info = job.everyMinutes
    ? { periodInMinutes: job.everyMinutes, delayInMinutes: job.everyMinutes }
    : { when: job.at ?? Date.now() + 60_000 };
  void chrome.alarms?.create(`${ALARM_PREFIX}${job.id}`, info);
}

export function scheduleProvider(): ToolProvider<ToolCallRequest, Outcome> {
  return {
    name: 'schedule',
    handles: name => name === 'schedule',
    mode: () => 'exclusive',
    execute: async call => {
      const args = (call.input ?? {}) as Record<string, unknown>;
      const jobs = await jobsStorage.get();
      if (args.action === 'list')
        return { text: jobs.length ? jobs.map(describe).join('\n') : 'No jobs.', isError: false };
      if (args.action === 'delete') {
        const id = String(args.id ?? '');
        if (!jobs.some(j => j.id === id)) return { text: `error: no job ${id}.`, isError: true };
        await jobsStorage.set(jobs.filter(j => j.id !== id));
        void chrome.alarms?.clear(`${ALARM_PREFIX}${id}`);
        return { text: `job ${id} deleted.`, isError: false };
      }
      if (args.action !== 'create') return { text: 'error: action is create, list or delete.', isError: true };
      const job = newJob(args);
      if (typeof job === 'string') return { text: job, isError: true };
      await jobsStorage.set([...jobs, job]);
      arm(job);
      return { text: `job created: ${describe(job)}`, isError: false };
    },
  };
}

/** The task a watch runs: its own words, the last answer, and how to say whether it changed. */
export function watchTask(job: Job): string {
  if (job.kind !== 'watch') return job.task;
  return `${job.task}\n\nThis is a watch that runs again and again. ${
    job.lastAnswer
      ? `Last time the answer was:\n«${job.lastAnswer.slice(0, 1_500)}»\nStart your answer with CHANGED if what matters differs from that, or SAME if not.`
      : 'This is its first run: start your answer with FIRST.'
  } Then give the answer in a few lines with only the facts asked for.`;
}

/** Whether a watch's answer reports a change. */
export function watchChanged(answer: string): boolean {
  return /^\W*changed\b/i.test(answer.trim());
}

/** An alarm fired: runs its job, records the answer, and tells the user when there is something to tell. */
export async function fireJob(
  alarmName: string,
  runs: BackgroundRuns,
  notify: (id: string, message: string, conversationId: string) => Promise<void>,
): Promise<void> {
  if (!alarmName.startsWith(ALARM_PREFIX)) return;
  const id = alarmName.slice(ALARM_PREFIX.length);
  const job = (await jobsStorage.get()).find(j => j.id === id);
  if (!job) {
    void chrome.alarms?.clear(alarmName);
    return;
  }
  const conversationId = await runs.spawn(watchTask(job), {
    mode: 'ask',
    url: job.url,
    title: `${job.kind === 'watch' ? 'Watch' : 'Scheduled'}: ${job.task.slice(0, 60)}`,
  });
  await jobsStorage.set(js =>
    js.map(j => (j.id === id ? { ...j, lastRunAt: Date.now(), lastConversationId: conversationId } : j)),
  );
  await runs.waitRun(conversationId, 10 * 60_000);
  const r = await runs.result(conversationId);
  const answer = r.answer.replace(/^\W*(changed|same|first)\b\W*/i, '').trim();
  const once = !job.everyMinutes;
  await jobsStorage.set(js =>
    once ? js.filter(j => j.id !== id) : js.map(j => (j.id === id ? { ...j, lastAnswer: answer || j.lastAnswer } : j)),
  );
  // The notification is the extension's own words: never the page's or the model's.
  if (job.kind === 'watch') {
    if (watchChanged(r.answer)) await notify(`job-${id}`, 'A page Wren watches for you has changed.', conversationId);
  } else {
    await notify(
      `job-${id}`,
      r.outcome === 'success' ? 'Wren finished a scheduled task.' : 'A scheduled task did not finish.',
      conversationId,
    );
  }
}
