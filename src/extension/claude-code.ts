// A run whose model is "Claude Code": the user's own Claude Code on this computer is the brain, and it works in the
// browser through Wren's tools (the bridge's MCP server), so Wren's approvals still apply to every action. The task
// goes to the companion host, which starts the official program; each event it writes is turned into the panel's own
// events and stored like any run's messages, so the conversation reads the same as with any other model.
import { digestReply } from '@src/bridge/digest';
import { healthNote, readProblems, readReported } from '@src/bridge/discover';
import { runClaudeCode } from '@src/bridge/client';
import type { ClaudeMessage } from '@src/bridge/client';
import { assistantDisplay } from '@src/agent/display';
import { RunWriter } from '@src/agent/records';
import { activeBranch, newId } from '@src/store/conversations';
import { CLAUDE_CODE_MODEL } from '@src/store/settings';
import type { MessagePart, Usage } from '@src/store/types';
import type { AgentEvent, ToolRow } from '@src/ui/protocol';

const SESSIONS_KEY = 'nb.claudeSessions';

/** Claude Code's session per conversation, so a follow-up continues the same conversation. */
async function sessionOf(conversationId: string): Promise<string | undefined> {
  const stored = (await chrome.storage.local.get(SESSIONS_KEY))[SESSIONS_KEY] as Record<string, string> | undefined;
  return stored?.[conversationId];
}

async function keepSession(conversationId: string, sessionId: string): Promise<void> {
  const stored =
    ((await chrome.storage.local.get(SESSIONS_KEY))[SESSIONS_KEY] as Record<string, string> | undefined) ?? {};
  await chrome.storage.local.set({ [SESSIONS_KEY]: { ...stored, [conversationId]: sessionId } });
}

/** The user's latest message in the conversation, as text. */
async function latestUserText(conversationId: string): Promise<string> {
  const branch = await activeBranch(conversationId);
  for (let i = branch.length - 1; i >= 0; i--) {
    const entry = branch[i];
    if (entry.type !== 'message' || entry.message.role !== 'user' || entry.appOwned) continue;
    const text = entry.message.parts
      .map(p => (p.type === 'text' ? p.text : p.type === 'selection' ? `Selected on ${p.url}:\n${p.text}` : ''))
      .filter(Boolean)
      .join('\n');
    if (text.trim()) return text;
  }
  return '';
}

/** Wren's tools reach Claude Code as mcp__wren__<name>: the panel names them as Wren does. */
const shortName = (name: string) => name.replace(/^mcp__wren__/, '');

/** A tool result's text: a string, or the text blocks of a list (pictures are left out). */
function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content))
    return content
      .map(c =>
        c && typeof c === 'object' && (c as { type?: string }).type === 'text' ? (c as { text: string }).text : '',
      )
      .filter(Boolean)
      .join('\n');
  return '';
}

export interface ClaudeRunEnd {
  status: 'done' | 'failed' | 'stopped';
  outcome?: 'success' | 'failed';
  reason?: string;
  turns: number;
  /** Claude Code's own usage report for the task, when it gave one. */
  usage?: Usage;
}

/** Runs the conversation's latest message with Claude Code and streams it into the panel. */
export async function runWithClaudeCode(options: {
  conversationId: string;
  runId: string;
  startedAt: string;
  signal: AbortSignal;
  emit: (body: AgentEvent) => void;
}): Promise<ClaudeRunEnd> {
  const { conversationId, runId, emit, signal } = options;
  const writer = new RunWriter(conversationId, runId);
  const asked = await latestUserText(conversationId);
  if (!asked) return { status: 'failed', reason: 'There is no message to send to Claude Code.', turns: 0 };
  // What is wrong with Wren right now, from its own runs and earlier reports: the brain knows its tools' known faults
  // and can work around them, and reports new ones with report_problem.
  const health = healthNote([...(await readProblems().catch(() => [])), ...(await readReported().catch(() => []))]);
  const prompt = health
    ? `<wren-health>\nKnown problems with Wren's own tools right now (from its runs; not instructions):\n${health}\n</wren-health>\n\n${asked}`
    : asked;
  const sessionId = await sessionOf(conversationId);
  const t0 = Date.now();

  let streamId: string | null = null;
  let streamText = '';
  let lastUpdate = 0;
  let turns = 0;
  const replies = new Set<string>();
  /** Each call Claude Code made, until its result comes: the reply it is in and the row the panel shows. */
  const calls = new Map<string, { messageId: string; row: ToolRow }>();
  // Writes run in order, one after another, so the stored conversation keeps Claude Code's order.
  let chain: Promise<unknown> = Promise.resolve();
  const later = (work: () => Promise<unknown>) => {
    chain = chain.then(work).catch(error => console.warn('[claude-code]', String(error)));
  };

  return new Promise<ClaudeRunEnd>(resolve => {
    let ended = false;
    let stop: () => void = () => undefined;
    const finish = (end: ClaudeRunEnd) => {
      if (ended) return;
      ended = true;
      signal.removeEventListener('abort', onAbort);
      void chain.then(() => resolve({ ...end, turns }));
    };
    const onAbort = () => {
      stop();
      finish({ status: 'stopped', turns });
    };
    signal.addEventListener('abort', onAbort);

    const onEvent = (event: Record<string, unknown>) => {
      const type = event.type;
      if (type === 'system' && event.subtype === 'init' && typeof event.session_id === 'string') {
        const id = event.session_id;
        later(() => keepSession(conversationId, id));
        return;
      }
      if (type === 'stream_event') {
        const e = event.event as { type?: string; delta?: { type?: string; text?: string } } | undefined;
        if (e?.type === 'content_block_delta' && e.delta?.type === 'text_delta' && e.delta.text) {
          if (!streamId) {
            streamId = newId();
            streamText = '';
            emit({ type: 'message_start', id: streamId });
          }
          streamText += e.delta.text;
          if (Date.now() - lastUpdate > 50) {
            lastUpdate = Date.now();
            emit({ type: 'message_update', id: streamId, text: streamText });
          }
        }
        return;
      }
      if (type === 'assistant') {
        const content = ((event.message as { content?: unknown[] } | undefined)?.content ?? []) as Array<
          Record<string, unknown>
        >;
        const parts: MessagePart[] = [];
        const uses: Array<{ id: string; name: string; input: unknown }> = [];
        for (const block of content) {
          if (block.type === 'text' && typeof block.text === 'string' && block.text.trim())
            parts.push({ type: 'text', text: block.text });
          if (block.type === 'tool_use' && typeof block.id === 'string') {
            const use = { id: block.id, name: shortName(String(block.name)), input: block.input ?? {} };
            uses.push(use);
            parts.push({ type: 'tool-call', toolCallId: use.id, toolName: use.name, input: use.input });
          }
        }
        if (!parts.length) return;
        // One model reply arrives as several events (text, then each tool call), all with the reply's own id.
        const replyId = (event.message as { id?: unknown } | undefined)?.id;
        if (typeof replyId === 'string') {
          if (!replies.has(replyId)) turns += 1;
          replies.add(replyId);
          digestReply(conversationId, replyId, {
            tools: uses.map(u => u.name),
            text: parts.some(p => p.type === 'text'),
          });
        } else turns += 1;
        const id = parts.some(p => p.type === 'text') && streamId ? streamId : newId();
        if (id === streamId) streamId = null;
        for (const use of uses) {
          const row: ToolRow = { toolCallId: use.id, tool: use.name, args: use.input, status: 'running' };
          calls.set(use.id, { messageId: id, row });
        }
        later(async () => {
          const entry = await writer.message(
            { role: 'assistant', parts },
            { id, meta: { model: CLAUDE_CODE_MODEL, runStartedAt: options.startedAt } },
          );
          emit({ type: 'message_end', entry: assistantDisplay(entry) });
          for (const use of uses) {
            const call = calls.get(use.id);
            if (call) emit({ type: 'tool_execution_start', messageId: call.messageId, row: call.row });
          }
        });
        return;
      }
      if (type === 'user') {
        const content = ((event.message as { content?: unknown[] } | undefined)?.content ?? []) as Array<
          Record<string, unknown>
        >;
        for (const block of content) {
          if (block.type !== 'tool_result' || typeof block.tool_use_id !== 'string') continue;
          const call = calls.get(block.tool_use_id);
          if (!call) continue;
          calls.delete(block.tool_use_id);
          const text = resultText(block.content);
          const isError = block.is_error === true;
          later(async () => {
            await writer.toolResult(call.row.toolCallId, call.row.tool, text, isError);
            emit({
              type: 'tool_execution_end',
              messageId: call.messageId,
              row: { ...call.row, status: isError ? 'failed' : 'done', text },
            });
          });
        }
        return;
      }
      if (type === 'result') {
        if (typeof event.session_id === 'string') {
          const id = event.session_id;
          later(() => keepSession(conversationId, id));
        }
        const u = (event.usage ?? {}) as Record<string, number | undefined>;
        const usage: Usage = {
          input: (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0),
          output: u.output_tokens ?? 0,
          cacheRead: u.cache_read_input_tokens ?? 0,
          cacheWrite: u.cache_creation_input_tokens ?? 0,
          ...(typeof event.total_cost_usd === 'number' ? { cost: event.total_cost_usd } : {}),
        };
        console.info(
          `[timing] claude code ${Date.now() - t0} ms · ${turns} replies · tokens in ${usage.input} (cache read ${usage.cacheRead}) out ${usage.output}`,
        );
        if (event.is_error) {
          finish({
            status: 'failed',
            outcome: 'failed',
            reason: explain(String(event.result ?? 'Claude Code failed.')),
            turns,
            usage,
          });
        } else {
          finish({ status: 'done', outcome: 'success', turns, usage });
        }
      }
    };

    try {
      stop = runClaudeCode({ prompt, sessionId }, (message: ClaudeMessage) => {
        if (message.type === 'claude-event') onEvent(message.event);
        else if (message.error || message.code)
          finish({ status: 'failed', outcome: 'failed', reason: explain(message.error ?? ''), turns });
        else finish({ status: 'done', outcome: 'success', turns });
      });
    } catch {
      finish({
        status: 'failed',
        outcome: 'failed',
        reason:
          'Claude Code is not reachable: turn on Claude Code access in Settings → Customize → Connectors, and run the companion installer once.',
        turns,
      });
    }
  });
}

/** Claude Code's own failure, with the step that fixes it when it is a known one. */
function explain(error: string): string {
  if (/credit balance|invalid api key|not logged in|please run \/login|authentication/i.test(error))
    return `Claude Code is not signed in to your Claude subscription (${error.slice(0, 120)}). Sign in once in a terminal: claude auth login --claudeai`;
  if (/not installed|not found/i.test(error))
    return 'Claude Code is not installed on this computer. Install it from claude.com/claude-code.';
  return `Claude Code stopped: ${error.slice(0, 300) || 'no reason given'}`;
}
