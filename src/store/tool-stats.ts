// Measured tool physics: how long each tool took and how often it worked, per site, across every run on this machine.
// The harness keeps no rules about which tool suits which site: it records what happened and shows the model the
// numbers, so the model picks the fast, reliable way from experience (read_url failing on a site that needs the
// browser, fetch answering in 0.3 s, a tab taking 20 s to open).
import { createStorage } from './storage';

export interface ToolStat {
  tool: string;
  /** The site the call addressed ('' when it named none). */
  site: string;
  calls: number;
  ok: number;
  /** Mean time of the calls that worked, in ms. */
  okMs: number;
  /** The last error's code (NEEDS_TAB, 404, TIMEOUT…), when the last call failed. */
  lastError?: string;
  updatedAt: number;
}

export type ToolStats = Record<string, ToolStat>;

const STATS_CAP = 400;
export const toolStatsStorage = createStorage<ToolStats>('nb.toolStats', {});

export interface CallSample {
  tool: string;
  site: string;
  ok: boolean;
  ms: number;
  error?: string;
}

/** Folds one run's calls into the stats; the least recently used entries go past the cap. */
export function foldStats(stats: ToolStats, samples: CallSample[], now = Date.now()): ToolStats {
  const out: ToolStats = { ...stats };
  for (const s of samples) {
    const key = `${s.site}|${s.tool}`;
    const prev = out[key] ?? { tool: s.tool, site: s.site, calls: 0, ok: 0, okMs: 0, updatedAt: now };
    const ok = prev.ok + (s.ok ? 1 : 0);
    out[key] = {
      ...prev,
      calls: prev.calls + 1,
      ok,
      okMs: s.ok ? Math.round((prev.okMs * prev.ok + s.ms) / ok) : prev.okMs,
      lastError: s.ok ? undefined : s.error,
      updatedAt: now,
    };
  }
  const keys = Object.keys(out);
  if (keys.length > STATS_CAP) {
    keys
      .sort((a, b) => out[a].updatedAt - out[b].updatedAt)
      .slice(0, keys.length - STATS_CAP)
      .forEach(k => delete out[k]);
  }
  return out;
}

export async function recordCalls(samples: CallSample[]): Promise<void> {
  if (!samples.length) return;
  const stats = await toolStatsStorage.get();
  await toolStatsStorage.set(foldStats(stats, samples));
}

const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

function line(s: ToolStat): string {
  const failed = s.calls - s.ok;
  return `${s.tool} ${s.ok ? `${secs(s.okMs)}, ` : ''}worked ${s.ok}/${s.calls}${failed && s.lastError ? ` (last failure: ${s.lastError})` : ''}`;
}

/**
 * The prompt's "Measured" section: each tool's typical time over all sites, then per site the tools used there, for the
 * task's own sites and for the sites where a tool failed (the lessons). Empty until there is something to show.
 */
export function measuredSection(stats: ToolStats, sites: string[], maxSites = 8): string {
  const all = Object.values(stats);
  if (!all.length) return '';
  const byTool = new Map<string, { calls: number; ok: number; ms: number }>();
  for (const s of all) {
    const t = byTool.get(s.tool) ?? { calls: 0, ok: 0, ms: 0 };
    t.ms = t.ok + s.ok ? (t.ms * t.ok + s.okMs * s.ok) / (t.ok + s.ok) : 0;
    t.calls += s.calls;
    t.ok += s.ok;
    byTool.set(s.tool, t);
  }
  const tools = [...byTool.entries()]
    .filter(([, t]) => t.calls >= 3)
    .sort((a, b) => b[1].calls - a[1].calls)
    .slice(0, 14)
    .map(([tool, t]) => `${tool} ${secs(t.ms)} (${t.ok}/${t.calls} worked)`);
  const siteSet = new Set(sites);
  const lessons = new Set(all.filter(s => s.site && s.calls - s.ok >= 1).map(s => s.site));
  const shown = [...new Set([...sites, ...[...lessons].sort((a, b) => recent(all, b) - recent(all, a))])]
    .filter(site => all.some(s => s.site === site))
    .slice(0, maxSites);
  const siteLines = shown.map(
    site =>
      `- ${site}${siteSet.has(site) ? ' (this task)' : ''}: ${all
        .filter(s => s.site === site)
        .sort((a, b) => b.calls - a.calls)
        .slice(0, 5)
        .map(line)
        .join('; ')}`,
  );
  if (!tools.length && !siteLines.length) return '';
  return [
    '## Measured on this computer',
    'How your tools actually performed in earlier runs. Choose the way that was fastest and worked; do not repeat one that failed on a site.',
    ...(tools.length ? [`Typical times: ${tools.join(', ')}.`] : []),
    ...siteLines,
  ].join('\n');
}

const recent = (all: ToolStat[], site: string) => Math.max(...all.filter(s => s.site === site).map(s => s.updatedAt));

/** Tools whose time says nothing about a site or a way of working. */
const UNMEASURED = new Set(['done', 'ask_user', 'show_plan', 'skill_view', 'skill_manage', 'memory', 'recall']);

/** One call as a sample, or null for the control tools. The site is the URL the call named, else the page it ran on. */
export function sampleOf(input: {
  tool: string;
  args: Record<string, unknown>;
  ok: boolean;
  ms: number | undefined;
  text: string;
  pageUrl?: string;
}): CallSample | null {
  if (UNMEASURED.has(input.tool) || input.ms === undefined) return null;
  const url = typeof input.args.url === 'string' ? input.args.url : input.pageUrl;
  let site = '';
  try {
    if (url && /^https?:/i.test(url)) site = new URL(url).hostname.replace(/^www\./, '');
  } catch {
    site = '';
  }
  const code = input.text.match(/^error ([A-Z_]+)/m)?.[1] ?? input.text.match(/ · ([45]\d\d) · /)?.[1];
  const error = input.ok ? undefined : (code ?? input.text.split('\n')[0].slice(0, 60));
  return { tool: input.tool, site, ok: input.ok, ms: input.ms, error };
}
