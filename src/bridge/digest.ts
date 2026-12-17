// Run digests: a small record of every run, kept on this computer only, for the self-improving loop (WREN-LOOP.md).
// Built from the events every run already sends to the panel, so it covers every model, Claude Code included, and
// changes nothing in how a run works. It keeps tool names, times, sizes, error codes and how the run ended; never page
// text, typed text or addresses. Read through the bridge's wren_digests tool, scored against the principles P1–P7.
import type { Usage } from '@src/store/types';
import { discover } from './discover';
import type { PanelEventBody, ToolRow } from '@src/ui/protocol';

const KEY = 'nb.runDigests';
const KEEP = 300;

/** Tools that do the same work as the fast hands (look, point, key): one way to do each thing (P4). */
const OLD_PAGE_TOOLS = new Set(['click', 'set', 'fill_form', 'type', 'press', 'hover', 'find', 'wait']);
const OBSERVATIONS = new Set(['look', 'read', 'snapshot', 'screenshot', 'find']);

export interface DigestCall {
  tool: string;
  ms: number;
  /** Characters of the result the model got back. */
  chars: number;
  ok: boolean;
  error?: string;
  /** Time since the previous call ended (the model's thinking between them), ms. */
  gapMs?: number;
}

export interface RunDigest {
  /** 2: replies of streamed brains counted once each (earlier digests counted their events). */
  v?: number;
  runId: string;
  conversationId: string;
  at: string;
  models: string[];
  status: string;
  reason?: string;
  ms: number;
  /** Model replies, and the replies that carried one call and no words (one action per round trip). */
  replies: number;
  soloReplies: number;
  calls: DigestCall[];
  images: number;
  /** Approval cards the user was shown. */
  prompts: number;
  usage?: Usage;
  /** What the user did next in the conversation: moved on, or corrected it. Stopped runs say so in `status`. */
  next?: 'followed' | 'corrected';
}

interface Live {
  digest: RunDigest;
  started: number;
  starts: Map<string, number>;
  lastEnd: number;
  /**
   * Replies of a brain that streams one model reply as several events (Claude Code: its text and each tool call
   * arrive apart), gathered by the reply's own id, so one reply is counted once with all it carried.
   */
  byReply?: Map<string, { tools: string[]; text: boolean }>;
}

const live = new Map<string, Live>();

export function startDigest(conversationId: string, runId: string): void {
  live.set(conversationId, {
    digest: {
      v: 2,
      runId,
      conversationId,
      at: new Date().toISOString(),
      models: [],
      status: 'running',
      ms: 0,
      replies: 0,
      soloReplies: 0,
      calls: [],
      images: 0,
      prompts: 0,
    },
    started: Date.now(),
    starts: new Map(),
    lastEnd: 0,
  });
}

/** Every panel event of a running conversation passes here. */
export function digestEvent(conversationId: string, body: PanelEventBody): void {
  const run = live.get(conversationId);
  if (!run) return;
  const d = run.digest;
  if (body.type === 'message_end' && body.entry.kind === 'assistant') {
    const model = body.entry.model?.model;
    if (model && !d.models.includes(model)) d.models.push(model);
    if (run.byReply) return;
    d.replies += 1;
    // One action and no words: a round trip spent on a single step. A batch is several steps, so it is not one.
    const only = body.entry.tools.length === 1 ? body.entry.tools[0] : null;
    if (only && only.tool !== 'batch' && !body.entry.text.trim()) d.soloReplies += 1;
  } else if (body.type === 'tool_execution_start') {
    run.starts.set(body.row.toolCallId, Date.now());
  } else if (body.type === 'tool_execution_end') {
    const row: ToolRow = body.row;
    const now = Date.now();
    const start = run.starts.get(row.toolCallId) ?? now;
    run.starts.delete(row.toolCallId);
    const error = row.status === 'failed' ? errorCode(row) : undefined;
    d.calls.push({
      tool: row.tool,
      ms: now - start,
      chars: row.text?.length ?? 0,
      ok: row.status === 'done',
      ...(error ? { error } : {}),
      ...(run.lastEnd ? { gapMs: Math.max(0, start - run.lastEnd) } : {}),
    });
    if (row.tool === 'screenshot') d.images += 1;
    run.lastEnd = now;
  } else if (body.type === 'prompt_open') {
    d.prompts += 1;
  }
}

/** One part of a reply, by the reply's own id (see Live.byReply). Called before the part's panel events. */
export function digestReply(conversationId: string, replyId: string, part: { tools: string[]; text: boolean }): void {
  const run = live.get(conversationId);
  if (!run) return;
  run.byReply ??= new Map();
  const reply = run.byReply.get(replyId) ?? { tools: [], text: false };
  reply.tools.push(...part.tools);
  reply.text ||= part.text;
  run.byReply.set(replyId, reply);
}

function errorCode(row: ToolRow): string {
  const result = row.result as { error?: { code?: string } } | undefined;
  if (result?.error?.code) return result.error.code;
  const text = row.text ?? '';
  return /error ([A-Z_]{3,})/.exec(text)?.[1] ?? /\b([A-Z][A-Z_]{4,})\b/.exec(text)?.[1] ?? 'failed';
}

/** The run ended: its digest is stored, the oldest dropped past KEEP. */
export async function finishDigest(
  conversationId: string,
  end: { status: string; reason?: string; usage?: Usage },
): Promise<void> {
  const run = live.get(conversationId);
  if (!run) return;
  live.delete(conversationId);
  const d = run.digest;
  if (run.byReply) {
    d.replies = run.byReply.size;
    d.soloReplies = [...run.byReply.values()].filter(
      r => r.tools.length === 1 && r.tools[0] !== 'batch' && !r.text,
    ).length;
  }
  d.status = end.status;
  if (end.reason) d.reason = end.reason.slice(0, 160);
  if (end.usage && (end.usage.input || end.usage.output)) d.usage = end.usage;
  d.ms = Date.now() - run.started;
  const all = [...(await readDigests()), d].slice(-KEEP);
  await chrome.storage.local.set({ [KEY]: all });
  // Discovery runs on every finished run: plain code over the stored digests, no model.
  await discover(all).catch(error => console.warn('[discover] failed', error));
}

export async function readDigests(): Promise<RunDigest[]> {
  return (((await chrome.storage.local.get(KEY))[KEY] as RunDigest[] | undefined) ?? []).filter(Boolean);
}

/**
 * The user wrote again in a conversation: the run before is marked as followed, or as corrected when the message
 * reads as a correction. Only that one word is kept, never the message.
 */
export async function noteNextMessage(conversationId: string, text: string): Promise<void> {
  const stored = await readDigests();
  for (let i = stored.length - 1; i >= 0; i--) {
    const d = stored[i];
    if (d.conversationId !== conversationId) continue;
    if (d.next || Date.now() - Date.parse(d.at) - d.ms > 30 * 60_000) return;
    d.next = CORRECTION.test(text) ? 'corrected' : 'followed';
    await chrome.storage.local.set({ [KEY]: stored });
    return;
  }
}

const CORRECTION =
  /^\s*(no\b|not\b|wrong|stop|again|instead|that'?s not|that is not|you didn'?t|didn'?t|why (did|didn'?t)|try again|redo|undo)/i;

/** Per-principle numbers for one run (WREN-LOOP.md). Higher is worse for each count. */
export function scoreDigest(d: RunDigest) {
  const calls = d.calls.length;
  const gaps = d.calls.map(c => c.gapMs).filter((g): g is number => g !== undefined);
  const obs = d.calls.filter(c => OBSERVATIONS.has(c.tool));
  let rereads = 0;
  for (let i = 1; i < d.calls.length; i++) {
    if (d.calls[i].tool === 'read' && OBSERVATIONS.has(d.calls[i - 1].tool)) rereads += 1;
  }
  return {
    /** P1: more than one model answered. */
    p1Models: d.models.length,
    /** P2: share of replies that carried a single call and no words, and the mean thinking time between calls. */
    p2Solo: d.replies ? Math.round((100 * d.soloReplies) / d.replies) : 0,
    p2GapMs: gaps.length ? Math.round(gaps.reduce((a, b) => a + b, 0) / gaps.length) : 0,
    /** P3: characters per observation, and reads straight after another look. */
    p3ObsChars: obs.length ? Math.round(obs.reduce((a, c) => a + c.chars, 0) / obs.length) : 0,
    p3Rereads: rereads,
    /** P4: calls to tools that duplicate the fast hands. */
    p4OldTools: d.calls.filter(c => OLD_PAGE_TOOLS.has(c.tool)).length,
    /** P5: the user stopped or corrected it. */
    p5Unhappy: d.status === 'stopped' || d.next === 'corrected' ? 1 : 0,
    /** P6: no token record. */
    p6NoCost: d.usage ? 0 : 1,
    /** P7: approval cards shown. */
    p7Prompts: d.prompts,
    calls,
    failed: d.calls.filter(c => !c.ok).length,
  };
}

/** The digests as short lines for Claude Code, with totals per principle across them. */
export function digestReport(digests: RunDigest[]): string {
  const lines: string[] = [];
  const total = {
    runs: 0,
    ms: 0,
    calls: 0,
    solo: 0,
    replies: 0,
    old: 0,
    unhappy: 0,
    noCost: 0,
    prompts: 0,
    rereads: 0,
  };
  for (const d of digests) {
    const s = scoreDigest(d);
    total.runs += 1;
    total.ms += d.ms;
    total.calls += s.calls;
    total.solo += d.soloReplies;
    total.replies += d.replies;
    total.old += s.p4OldTools;
    total.unhappy += s.p5Unhappy;
    total.noCost += s.p6NoCost;
    total.prompts += s.p7Prompts;
    total.rereads += s.p3Rereads;
    const tools = Object.entries(
      d.calls.reduce<Record<string, number>>((m, c) => ((m[c.tool] = (m[c.tool] ?? 0) + 1), m), {}),
    )
      .map(([t, n]) => `${t}×${n}`)
      .join(' ');
    const errors = d.calls.filter(c => c.error).map(c => `${c.tool}:${c.error}`);
    lines.push(
      [
        `${d.at.slice(0, 16)} ${d.status}${d.next ? `/${d.next}` : ''} ${Math.round(d.ms / 1000)}s`,
        `models ${d.models.join('+') || '?'}`,
        `replies ${d.replies} (solo ${s.p2Solo}%) gap ${s.p2GapMs}ms`,
        `calls ${s.calls} (failed ${s.failed}) ${tools}`,
        `obs ${s.p3ObsChars}ch rereads ${s.p3Rereads}`,
        `old ${s.p4OldTools} img ${d.images} prompts ${d.prompts}`,
        d.usage ? `tok in ${d.usage.input} out ${d.usage.output}` : 'tok ?',
        ...(errors.length ? [`err ${errors.slice(0, 4).join(',')}`] : []),
        ...(d.reason ? [`why ${d.reason.slice(0, 80)}`] : []),
      ].join(' · '),
    );
  }
  const pct = (a: number, b: number) => (b ? Math.round((100 * a) / b) : 0);
  lines.unshift(
    `${total.runs} runs · ${Math.round(total.ms / 1000)} s · ${total.calls} calls · P2 solo replies ${pct(total.solo, total.replies)}% · P3 rereads ${total.rereads} · P4 old-tool calls ${total.old} · P5 stopped/corrected ${total.unhappy} · P6 runs without tokens ${total.noCost} · P7 approval cards ${total.prompts}`,
  );
  return lines.join('\n');
}
