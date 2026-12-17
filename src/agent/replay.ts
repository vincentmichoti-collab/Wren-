// The replay cache (the idea from Stagehand, MIT, adapted): the actions of a run that succeeded with every stated
// expectation met, kept per site and task with targets the model can use again (role and name, or x/y; never refs,
// which die with their document). On a similar task on that site the model is shown the chain in its prompt and may
// send it in one reply. Nothing replays on its own: the model picks it, its expectations are the precondition checks,
// and the first one that does not hold stops the batch and gives the turn back to the model.
import type { Entry, EntryOf } from '@src/store/types';
import type { Replay, ReplayStep } from '@src/store/replays';

export type { Replay, ReplayStep };

const ACTING = new Set([
  'navigate',
  'click',
  'set',
  'type',
  'press',
  'fill_form',
  'select',
  'scroll',
  'hover',
  'check',
]);
export const REPLAY_MAX = 50;
const STEPS_MAX = 12;

/** `button «Compose»` in a receipt's target description, as a role and name target. */
function roleName(description: string | undefined): { role: string; name: string } | null {
  const m = description?.match(/(?:\[[^\]]*\]\s*)?([a-zA-Z]+)\s+«([^»]+)»/);
  return m ? { role: m[1], name: m[2] } : null;
}

function reusable(target: unknown, description: string | undefined): unknown | null {
  if (!target || typeof target !== 'object') return target ?? null;
  const t = target as Record<string, unknown>;
  if (t.ref === undefined) return t;
  return roleName(description);
}

/** The run's action chain when every action is reusable, or null. Reads and failed calls are left out. */
export function chainFrom(entries: Entry[]): { host: string; steps: ReplayStep[] } | null {
  const results = new Map<string, { isError: boolean; result?: Record<string, unknown> }>();
  for (const e of entries) {
    if (e.type !== 'message' || e.message.role !== 'tool') continue;
    for (const p of e.message.parts)
      if (p.type === 'tool-result')
        results.set(p.toolCallId, { isError: p.isError, result: e.result as Record<string, unknown> | undefined });
  }
  const steps: ReplayStep[] = [];
  let host = '';
  for (const e of entries) {
    if (e.type !== 'message' || e.message.role !== 'assistant') continue;
    for (const p of (e as EntryOf<'message'>).message.parts) {
      if (p.type !== 'tool-call' || !ACTING.has(p.toolName)) continue;
      const r = results.get(p.toolCallId);
      if (!r || r.isError) continue;
      const args = { ...((p.input ?? {}) as Record<string, unknown>) };
      delete args.tabId;
      delete args.observe;
      const receipt = r.result?.receipt as { target?: string } | undefined;
      if ('target' in args) {
        const target = reusable(args.target, receipt?.target);
        if (!target) return null;
        args.target = target;
      }
      if (Array.isArray(args.fields)) {
        // fill_form fields carry refs too: the chain is not reusable without their names.
        if (args.fields.some(f => (f as { target?: { ref?: unknown } }).target?.ref !== undefined)) return null;
      }
      const url = (r.result?.page as { url?: string } | undefined)?.url;
      if (!host && url) host = hostOf(url);
      steps.push({ tool: p.toolName, args });
    }
  }
  if (steps.length < 2 || steps.length > STEPS_MAX || !host) return null;
  return { host, steps };
}

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

const words = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []);

/** Saved chains for these sites whose task shares enough words with this one, best first. */
export function matchReplays(all: Replay[], sites: string[], task: string, n = 2): Replay[] {
  const hosts = new Set(sites.map(s => s.replace(/^www\./, '')));
  const want = words(task);
  return all
    .filter(r => hosts.has(r.host))
    .map(r => {
      const have = words(r.task);
      const shared = [...want].filter(w => have.has(w)).length;
      return { r, score: shared / Math.max(1, Math.min(want.size, have.size)) };
    })
    .filter(x => x.score >= 0.34)
    .sort((a, b) => b.score - a.score)
    .slice(0, n)
    .map(x => x.r);
}

/** Adds a chain, replacing an older one for the same site and task; newest first, at most REPLAY_MAX. */
export function addReplay(all: Replay[], replay: Replay): Replay[] {
  return [replay, ...all.filter(r => !(r.host === replay.host && r.task === replay.task))].slice(0, REPLAY_MAX);
}

/** The prompt section: what worked before, for the model to reuse or ignore. */
export function replaySection(replays: Replay[]): string {
  if (!replays.length) return '';
  return [
    '# Worked before on this site',
    'These action chains finished similar tasks with every expectation met. If the task matches, you may send the chain in one reply (change the values; keep the expects): the first expectation that does not hold stops it and you continue.',
    ...replays.map(
      r =>
        `- ${r.host}, for "${r.task.slice(0, 160)}":\n${r.steps.map(s => `  ${s.tool} ${JSON.stringify(s.args).slice(0, 300)}`).join('\n')}`,
    ),
  ].join('\n');
}
