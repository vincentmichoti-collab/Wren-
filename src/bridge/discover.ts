// Discovery: Wren finds its own problems (WREN-LOOP.md, step 2). After every run the recent run digests are read
// again and each principle break that keeps happening becomes a problem with its evidence, its cost across the runs
// (seconds and tokens), the harness stage to look at, and a state: new, known or resolved. It is plain code over the
// digests, costs no model tokens, and changes nothing in how runs work. Claude Code reads the list through the
// bridge's wren_problems tool (or companion/discover.mjs writes it to PROBLEMS.md) and fixes the top one.
import type { DigestCall, RunDigest } from './digest';

const KEY = 'nb.problems';
/** How many recent runs are looked at: enough to see a pattern, recent enough that a fix shows. */
export const WINDOW = 40;

export type Principle = 'P1' | 'P2' | 'P3' | 'P4' | 'P5' | 'P6' | 'P7' | 'errors' | 'speed' | 'brain';

export interface Problem {
  /** Stable across runs, so a problem is recognised again: the principle and what it is about. */
  id: string;
  principle: Principle;
  title: string;
  /** Numbers that show it, in a few words each. */
  evidence: string[];
  /** Seconds it cost across the runs looked at, and the runs it showed in. */
  costSeconds: number;
  runs: number;
  /** Where in the harness the cause most likely is. */
  stage: string;
  state: 'new' | 'known' | 'resolved';
  firstSeen: string;
  lastSeen: string;
}

const OLD_PAGE_TOOLS = new Set(['click', 'set', 'fill_form', 'type', 'press', 'hover', 'find', 'wait']);
const OBSERVATIONS = new Set(['look', 'read', 'snapshot', 'screenshot', 'find']);

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const median = (xs: number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};
const secs = (ms: number) => Math.round(ms / 100) / 10;

type Found = Omit<Problem, 'state' | 'firstSeen' | 'lastSeen'>;

/** The problems in a set of digests, most costly first. Pure: the same digests give the same list. */
export function findProblems(digests: RunDigest[]): Found[] {
  const runs = digests.slice(-WINDOW);
  const found: Found[] = [];
  if (!runs.length) return found;
  const calls = runs.flatMap(d => d.calls.map(c => ({ ...c, run: d })));
  const meanGap = median(calls.map(c => c.gapMs).filter((g): g is number => g !== undefined)) || 1500;

  // P2: replies that carried one action and no words: a round trip to the model for a single step.
  // Only digests that count a streamed reply once (v2): earlier ones counted each of its events as a reply.
  const counted = runs.filter(d => (d.v ?? 1) >= 2);
  const replies = sum(counted.map(d => d.replies));
  const solo = sum(counted.map(d => d.soloReplies));
  const soloRuns = counted.filter(d => d.soloReplies >= 3).length;
  if (replies >= 10 && solo / replies > 0.4 && soloRuns >= 2) {
    found.push({
      id: 'P2:solo-replies',
      principle: 'P2',
      title: 'Most replies carry one action: a round trip per step',
      evidence: [
        `${solo} of ${replies} replies (${Math.round((100 * solo) / replies)}%) had one call and no words`,
        `median thinking between calls ${secs(meanGap)} s`,
      ],
      costSeconds: secs(solo * meanGap * 0.6),
      runs: soloRuns,
      stage: 'tool contract and prompt: batch, multi-call replies (src/agent/prompt.ts, companion/claude-runner.mjs)',
    });
  }

  // P3: a full read straight after another observation, and observations that return a lot.
  const rereads: Array<DigestCall & { run: RunDigest }> = [];
  for (const d of runs)
    for (let i = 1; i < d.calls.length; i++)
      if (d.calls[i].tool === 'read' && OBSERVATIONS.has(d.calls[i - 1].tool)) rereads.push({ ...d.calls[i], run: d });
  if (rereads.length >= 3) {
    found.push({
      id: 'P3:rereads',
      principle: 'P3',
      title: 'The page is read again right after a look',
      evidence: [
        `${rereads.length} reads straight after another observation, in ${new Set(rereads.map(r => r.run.runId)).size} runs`,
        `${Math.round(sum(rereads.map(r => r.chars)) / rereads.length)} characters each`,
      ],
      costSeconds: secs(sum(rereads.map(r => r.ms + (r.gapMs ?? meanGap)))),
      runs: new Set(rereads.map(r => r.run.runId)).size,
      stage: 'perception: what look and action results report (src/browser-control/core/tools/fast.ts)',
    });
  }
  const bigObs = calls.filter(c => OBSERVATIONS.has(c.tool) && c.tool !== 'screenshot' && c.chars > 6000);
  if (bigObs.length >= 3) {
    found.push({
      id: 'P3:large-observations',
      principle: 'P3',
      title: 'Observations return a lot of text',
      evidence: [
        `${bigObs.length} observations over 6,000 characters, median ${median(bigObs.map(c => c.chars))}`,
        `tools: ${[...new Set(bigObs.map(c => c.tool))].join(', ')}`,
      ],
      // Reading a long result costs the model about a second per 10,000 characters.
      costSeconds: secs(sum(bigObs.map(c => c.chars / 10))),
      runs: new Set(bigObs.map(c => c.run.runId)).size,
      stage: 'perception: result size and truncation (src/browser-control/core/perception)',
    });
  }

  // P4: tools that do what the fast hands do.
  const old = calls.filter(c => OLD_PAGE_TOOLS.has(c.tool));
  if (old.length >= 3) {
    found.push({
      id: 'P4:old-tools',
      principle: 'P4',
      title: 'Older duplicate tools are still used',
      evidence: [
        `${old.length} calls: ${Object.entries(count(old.map(c => c.tool)))
          .map(([t, n]) => `${t}×${n}`)
          .join(' ')}`,
      ],
      costSeconds: secs(sum(old.map(c => c.ms))),
      runs: new Set(old.map(c => c.run.runId)).size,
      stage: 'tool set offered to the model (src/agent/tools.ts CORE_TOOLS, src/bridge/client.ts)',
    });
  }

  // Errors: the same tool failing with the same code again and again.
  const failures = calls.filter(c => !c.ok);
  for (const [key, list] of Object.entries(group(failures, c => `${c.tool}:${c.error ?? 'failed'}`))) {
    if (list.length < 3) continue;
    const [tool, code] = key.split(':');
    found.push({
      id: `errors:${key}`,
      principle: 'errors',
      title: `${tool} keeps failing with ${code}`,
      evidence: [`${list.length} failures in ${new Set(list.map(c => c.run.runId)).size} runs`],
      costSeconds: secs(sum(list.map(c => c.ms + (c.gapMs ?? meanGap)))),
      runs: new Set(list.map(c => c.run.runId)).size,
      stage: stageOf(tool),
    });
  }

  // Speed: a tool whose usual time is long.
  for (const [tool, list] of Object.entries(group(calls, c => c.tool))) {
    const ok = list.filter(c => c.ok).map(c => c.ms);
    const typical = median(ok);
    if (ok.length < 5 || typical < 2500) continue;
    found.push({
      id: `speed:${tool}`,
      principle: 'speed',
      title: `${tool} is slow`,
      evidence: [`median ${secs(typical)} s over ${ok.length} calls, slowest ${secs(Math.max(...ok))} s`],
      costSeconds: secs(sum(ok.map(ms => Math.max(0, ms - 800)))),
      runs: new Set(list.map(c => c.run.runId)).size,
      stage: stageOf(tool),
    });
  }

  // P5: runs the user stopped or corrected, and runs that failed for the same reason.
  const unhappy = runs.filter(d => d.status === 'stopped' || d.next === 'corrected');
  if (unhappy.length >= 2) {
    found.push({
      id: 'P5:unhappy',
      principle: 'P5',
      title: 'Runs the user stopped or corrected',
      evidence: [
        `${unhappy.filter(d => d.status === 'stopped').length} stopped, ${unhappy.filter(d => d.next === 'corrected').length} corrected, of ${runs.length} runs`,
        `most used tools in them: ${top(unhappy.flatMap(d => d.calls.map(c => c.tool)))}`,
      ],
      costSeconds: secs(sum(unhappy.map(d => d.ms))),
      runs: unhappy.length,
      stage: 'whole run: read these runs in wren_digests',
    });
  }
  for (const [reason, list] of Object.entries(
    group(
      runs.filter(d => d.status === 'failed' && d.reason),
      d => (d.reason ?? '').slice(0, 60),
    ),
  )) {
    if (list.length < 2) continue;
    found.push({
      id: `P5:failed:${reason}`,
      principle: 'P5',
      title: `Runs fail: ${reason}`,
      evidence: [`${list.length} runs, models ${[...new Set(list.flatMap(d => d.models))].join(', ') || '?'}`],
      costSeconds: secs(sum(list.map(d => d.ms))),
      runs: list.length,
      stage: 'model routing and errors (src/agent/loop.ts, src/llm)',
    });
  }

  // P1: runs answered by more than one model, when the user chose one.
  const switched = runs.filter(d => d.models.length > 1);
  if (switched.length >= 3) {
    found.push({
      id: 'P1:model-switches',
      principle: 'P1',
      title: 'Runs switch models part way',
      evidence: [`${switched.length} of ${runs.length} runs: ${top(switched.map(d => d.models.join('+')))}`],
      costSeconds: 0,
      runs: switched.length,
      stage: 'model routing (src/agent/loop.ts backup model)',
    });
  }

  // P6: runs without a token record.
  const noCost = runs.filter(d => !d.usage && d.replies > 0);
  if (noCost.length >= 3) {
    found.push({
      id: 'P6:no-tokens',
      principle: 'P6',
      title: 'Runs with no token record',
      evidence: [`${noCost.length} runs, models ${top(noCost.flatMap(d => d.models))}`],
      costSeconds: 0,
      runs: noCost.length,
      stage: 'usage reporting (src/llm/usage, src/extension/claude-code.ts)',
    });
  }

  // P7: approval cards in runs that did not end in a consequential action are friction to look at.
  const prompted = runs.filter(d => d.prompts >= 2);
  if (prompted.length >= 2) {
    found.push({
      id: 'P7:many-approvals',
      principle: 'P7',
      title: 'Several approval cards in one run',
      evidence: [`${prompted.length} runs with 2 or more cards, ${sum(prompted.map(d => d.prompts))} cards in all`],
      costSeconds: secs(prompted.length * 8000),
      runs: prompted.length,
      stage: 'write detection and gates (src/browser-control interaction/request-classify.ts, write-watch.ts)',
    });
  }

  return found.sort((a, b) => b.costSeconds - a.costSeconds || b.runs - a.runs);
}

function stageOf(tool: string): string {
  if (tool.startsWith('mcp__') || tool === 'ToolSearch')
    return 'connectors (companion/claude-runner.mjs, src/customize)';
  if (['navigate', 'tabs'].includes(tool)) return 'navigation (src/browser-control/core/tools/navigate.ts)';
  if (['look', 'point', 'key'].includes(tool)) return 'fast hands (src/browser-control/core/tools/fast.ts)';
  if (['read', 'snapshot', 'screenshot', 'find'].includes(tool))
    return 'perception (src/browser-control/core/perception)';
  if (tool === 'batch') return 'bridge batch (src/bridge/index.ts)';
  return `the ${tool} tool`;
}

function count(xs: string[]): Record<string, number> {
  return xs.reduce<Record<string, number>>((m, x) => ((m[x] = (m[x] ?? 0) + 1), m), {});
}

function top(xs: string[]): string {
  return (
    Object.entries(count(xs))
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([x, n]) => `${x}×${n}`)
      .join(' ') || 'none'
  );
}

function group<T>(xs: T[], key: (x: T) => string): Record<string, T[]> {
  const out: Record<string, T[]> = {};
  for (const x of xs) (out[key(x)] ??= []).push(x);
  return out;
}

/**
 * The new list against the stored one: a problem seen before stays known (with its first date), a new one is new, and
 * one that was open and is no longer found is resolved. Resolved ones are kept for a week, so a fix can be checked.
 */
export function mergeProblems(previous: Problem[], found: Found[], now = new Date().toISOString()): Problem[] {
  const before = new Map(previous.map(p => [p.id, p]));
  const out: Problem[] = found.map(f => {
    const was = before.get(f.id);
    return {
      ...f,
      state: was && was.state !== 'resolved' ? 'known' : 'new',
      firstSeen: was && was.state !== 'resolved' ? was.firstSeen : now,
      lastSeen: now,
    };
  });
  const weekAgo = Date.parse(now) - 7 * 86_400_000;
  for (const p of previous) {
    if (found.some(f => f.id === p.id)) continue;
    if (p.state === 'resolved' && Date.parse(p.lastSeen) < weekAgo) continue;
    out.push(p.state === 'resolved' ? p : { ...p, state: 'resolved', lastSeen: now });
  }
  return out;
}

export async function readProblems(): Promise<Problem[]> {
  return (((await chrome.storage.local.get(KEY))[KEY] as Problem[] | undefined) ?? []).filter(Boolean);
}

/** After a run: the problems are found again over the recent digests and stored. */
export async function discover(digests: RunDigest[]): Promise<Problem[]> {
  const merged = mergeProblems(await readProblems(), findProblems(digests));
  await chrome.storage.local.set({ [KEY]: merged });
  return merged;
}

const REPORTED = 'nb.reportedProblems';
const REPORT_KEEP_MS = 7 * 86_400_000;

/** Problems the brain reported itself (report_problem): kept for a week from the last report, then dropped. */
export async function readReported(now = Date.now()): Promise<Problem[]> {
  const all = ((await chrome.storage.local.get(REPORTED))[REPORTED] as Problem[] | undefined) ?? [];
  return all.filter(p => p && now - Date.parse(p.lastSeen) < REPORT_KEEP_MS);
}

/**
 * The brain saw something wrong with Wren itself (a tool that lied, a result that misled it, something slow): it is
 * kept with the found problems. The same title again counts as one more run.
 */
export async function reportProblem(report: { title: string; evidence?: string; stage?: string }): Promise<Problem> {
  const now = new Date().toISOString();
  const title = report.title.trim().slice(0, 160);
  const list = await readReported();
  const was = list.find(p => p.title.toLowerCase() === title.toLowerCase());
  const evidence = report.evidence?.trim().slice(0, 300);
  const problem: Problem = was
    ? {
        ...was,
        runs: was.runs + 1,
        lastSeen: now,
        state: 'known',
        evidence: evidence ? [...was.evidence.slice(-2), evidence] : was.evidence,
      }
    : {
        id: `brain:${title
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .slice(0, 60)}`,
        principle: 'brain',
        title,
        evidence: evidence ? [evidence] : [],
        costSeconds: 0,
        runs: 1,
        stage: report.stage?.trim().slice(0, 160) || 'reported by the brain: find the stage from the evidence',
        state: 'new',
        firstSeen: now,
        lastSeen: now,
      };
  await chrome.storage.local.set({ [REPORTED]: [...list.filter(p => p !== was), problem] });
  return problem;
}

/**
 * A few lines on Wren's open problems for the brain at the start of a task, so it knows what is wrong with its own
 * tools right now and can work around it. Empty when nothing is open. At most about 600 characters.
 */
export function healthNote(problems: Problem[]): string {
  const open = problems.filter(p => p.state !== 'resolved').slice(0, 4);
  if (!open.length) return '';
  const lines = open.map(p => `- ${p.title}${p.evidence[0] ? ` (${p.evidence[0].slice(0, 90)})` : ''}`);
  return lines.join('\n').slice(0, 600);
}

/** The list as text for Claude Code: open problems by cost, then the resolved ones. */
export function problemsReport(problems: Problem[], runsLookedAt: number): string {
  const open = problems.filter(p => p.state !== 'resolved');
  const resolved = problems.filter(p => p.state === 'resolved');
  const lines = [
    `${open.length} open problems over the last ${Math.min(runsLookedAt, WINDOW)} runs, most costly first (fix the first; each is a principle break, not a site):`,
  ];
  open.forEach((p, i) => {
    lines.push(
      `${i + 1}. [${p.principle}${p.state === 'new' ? ', new' : ''}] ${p.title} · cost ${p.costSeconds} s over ${p.runs} runs · since ${p.firstSeen.slice(0, 16)}`,
    );
    for (const e of p.evidence) lines.push(`   - ${e}`);
    lines.push(`   look at: ${p.stage}`);
  });
  if (!open.length) lines.push('none: every principle holds in these runs.');
  if (resolved.length)
    lines.push(`Resolved: ${resolved.map(p => `${p.title} (${p.lastSeen.slice(0, 10)})`).join('; ')}`);
  return lines.join('\n');
}
