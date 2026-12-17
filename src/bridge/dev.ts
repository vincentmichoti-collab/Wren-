// Developer tools on the bridge: what lets Claude Code test Wren in the user's own Chrome and see where it goes wrong.
// wren_run starts a real agent task with the user's chosen model, in Ask mode in a tab of its own, and returns the run's
// trace: each tool call with its arguments and result, the errors and notices, the cards waiting for the user, and the
// timing record. wren_result reads a run again (or waits for it), wren_stop stops it, wren_logs reads the worker's
// recent warnings and errors, and wren_status says what is set up. None of them returns a key, a token or a typed
// secret: the trace is built from the stored conversation, where the layer already masks secret values.
import type { Entry } from '@src/store/types';

export interface DevTool {
  name: string;
  description: string;
  inputSchema: unknown;
}

export const DEV_TOOLS: DevTool[] = [
  {
    name: 'wren_status',
    description:
      "Wren's setup: version, the chosen model and fast model, providers (names only), connectors with their last state, skills, running tasks and the last runs' timing.",
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'wren_run',
    description:
      "Run a task with Wren's own agent and the user's chosen model, in Ask mode in a new tab, as if the user typed it in the side panel. Waits up to wait_s seconds and returns the run's trace (every tool call, its result and errors, notices, cards waiting for the user, timing). Writes still wait for the user's approval in Wren's side panel. Use wren_result to read a run that was still going.",
    inputSchema: {
      type: 'object',
      properties: {
        task: { type: 'string', description: 'What to ask Wren, in the user’s words' },
        url: { type: 'string', description: 'Page to open in the new tab first (http or https)' },
        model: {
          type: 'string',
          description: "A model for this run only, by name (with providerId); the user's default stays",
        },
        providerId: { type: 'string', description: 'The provider of `model`' },
        wait_s: { type: 'integer', minimum: 0, maximum: 840, description: 'How long to wait for the run; default 240' },
        background: { type: 'boolean', description: 'Open the tab without switching to it; default false' },
      },
      required: ['task'],
      additionalProperties: false,
    },
  },
  {
    name: 'wren_result',
    description: "A run's trace again, waiting up to wait_s seconds for it to finish first.",
    inputSchema: {
      type: 'object',
      properties: {
        conversation_id: { type: 'string' },
        wait_s: { type: 'integer', minimum: 0, maximum: 840 },
        full: { type: 'boolean', description: 'Tool results in full, not cut to 1500 characters' },
      },
      required: ['conversation_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'wren_stop',
    description: 'Stop a run started with wren_run.',
    inputSchema: {
      type: 'object',
      properties: { conversation_id: { type: 'string' } },
      required: ['conversation_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'wren_problems',
    description:
      "Wren's own problems, found after every run from the recent run digests: each principle break that keeps happening (WREN-LOOP.md), with its evidence, its cost in seconds across the runs, the harness stage to look at, and whether it is new, known or resolved. Most costly first.",
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'wren_digests',
    description:
      "Digests of Wren's recent runs (every model), scored against the principles in WREN-LOOP.md: models, replies, calls with times, sizes and errors, gaps between calls, images, approval cards, tokens, how each ended and what the user did next. No page or typed text.",
    inputSchema: {
      type: 'object',
      properties: { limit: { type: 'integer', minimum: 1, maximum: 300 } },
      additionalProperties: false,
    },
  },
  {
    name: 'wren_logs',
    description:
      "The worker's recent console warnings and errors (and its [timing] and [bridge] lines), newest last. Pass since (ms epoch) to read only newer lines.",
    inputSchema: {
      type: 'object',
      properties: {
        since: { type: 'integer', minimum: 0 },
        limit: { type: 'integer', minimum: 1, maximum: 500 },
      },
      additionalProperties: false,
    },
  },
];

/** The tools that drive Wren's own screens: offered only while the user has Developer access on. */
export const UI_TOOLS: DevTool[] = [
  {
    name: 'wren_open_ui',
    description:
      "Open Wren's own screen in a tab, to test it as the user would: page 'panel' opens the side panel for a page tab (tab_id, or a new tab on url), page 'options' opens Settings (section such as 'customize', 'providers'). Returns the tab id to pass to wren_ui.",
    inputSchema: {
      type: 'object',
      properties: {
        page: { type: 'string', enum: ['panel', 'options'] },
        tab_id: { type: 'integer', description: 'For panel: the page tab it works on' },
        url: { type: 'string', description: 'For panel without tab_id: a page to open first' },
        section: { type: 'string', description: 'For options: the hash, such as customize or providers' },
      },
      required: ['page'],
      additionalProperties: false,
    },
  },
  {
    name: 'wren_ui',
    description:
      "Drive a Wren screen opened with wren_open_ui. op: read (text, transcript, status, buttons, dialog), type-send (text; sends a message in the panel), click (label: button text or aria-label), fill (label, text, submit), toggle (label: start of a checkbox's label), select (label, value), key (key). Approval buttons and Auto mode stay the user's.",
    inputSchema: {
      type: 'object',
      properties: {
        page: { type: 'string', enum: ['panel', 'options'] },
        tab_id: { type: 'integer', description: 'For panel: the page tab the panel works on' },
        op: { type: 'string', enum: ['read', 'type-send', 'click', 'fill', 'toggle', 'select', 'key', 'field'] },
        label: { type: 'string' },
        text: { type: 'string' },
        value: { type: 'string' },
        key: { type: 'string' },
        submit: { type: 'boolean' },
        nth: {
          type: 'integer',
          description: 'For click, fill and field: which match when the label repeats (0 = first)',
        },
      },
      required: ['page', 'op'],
      additionalProperties: false,
    },
  },
  {
    name: 'wren_reload',
    description:
      'Reload Wren from its folder (after a rebuild of dist), as the reload button on chrome://extensions does. Running tasks stop; the bridge reconnects by itself within a few seconds.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'wren_capture',
    description:
      "A picture of a tab exactly as the user sees it, with Wren's pointer, highlights and border (the agent's own screenshots leave those out). The tab is brought to the front first.",
    inputSchema: {
      type: 'object',
      properties: { tab_id: { type: 'integer' } },
      required: ['tab_id'],
      additionalProperties: false,
    },
  },
];

export const UI_TOOL_NAMES = new Set(UI_TOOLS.map(t => t.name));

/** A line a Wren page (side panel, Settings) logged, sent to the worker while Developer access is on. */
export function addLog(level: LogLine['level'], text: string): void {
  keepLog(level, text);
}

export const DEV_TOOL_NAMES = new Set([...DEV_TOOLS, ...UI_TOOLS].map(t => t.name));

const RESULT_CHARS = 1_500;
const ARGS_CHARS = 400;

function cut(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}… [${text.length - max} more characters]` : text;
}

function oneLine(value: unknown): string {
  try {
    return JSON.stringify(value) ?? '';
  } catch {
    return String(value);
  }
}

/** A run's trace from its stored branch: messages, tool calls with arguments, results, notices and cards. */
export function transcript(branch: Entry[], options: { full?: boolean } = {}): string {
  const max = options.full ? Number.MAX_SAFE_INTEGER : RESULT_CHARS;
  const lines: string[] = [];
  for (const body of branch) {
    if (body.type === 'message') {
      const { role, parts } = body.message;
      if (body.appOwned?.kind === 'header') {
        const text = parts.map(p => (p.type === 'text' ? p.text : '')).join('');
        lines.push(`[page] ${cut(text, 300)}`);
        continue;
      }
      if (body.appOwned?.kind === 'notice') {
        lines.push(`[notice] ${parts.map(p => (p.type === 'text' ? p.text : '')).join('')}`);
        continue;
      }
      for (const part of parts) {
        if (part.type === 'text' && part.text.trim()) {
          const who = role === 'user' ? 'USER' : role === 'assistant' ? 'WREN' : 'TOOL';
          lines.push(`${who}: ${cut(part.text.trim(), role === 'user' ? 4_000 : max)}`);
        } else if (part.type === 'tool-call') {
          lines.push(`→ ${part.toolName} ${cut(oneLine(part.input), ARGS_CHARS)}`);
        } else if (part.type === 'tool-result') {
          lines.push(`${part.isError ? '✗' : '←'} ${part.toolName}: ${cut(part.text.trim(), max)}`);
        } else if (part.type === 'image') {
          lines.push(`[image] ${part.note}`);
        } else if (part.type === 'attachment') {
          lines.push(`[attachment] ${part.name}`);
        }
      }
    } else if (body.type === 'ui') {
      lines.push(`[${body.kind}] ${cut(oneLine(body.data), 600)}`);
    }
  }
  return lines.join('\n');
}

/** One line the worker logged. */
export interface LogLine {
  at: number;
  level: 'error' | 'warn' | 'info';
  text: string;
}

const LOG_KEPT = 500;
const logs: LogLine[] = [];
let installed = false;

function render(args: unknown[]): string {
  return args
    .map(a =>
      a instanceof Error
        ? `${a.name}: ${a.message}${a.stack ? `\n${a.stack}` : ''}`
        : typeof a === 'string'
          ? a
          : oneLine(a),
    )
    .join(' ')
    .slice(0, 4_000);
}

function keepLog(level: LogLine['level'], text: string): void {
  logs.push({ at: Date.now(), level, text });
  if (logs.length > LOG_KEPT) logs.splice(0, logs.length - LOG_KEPT);
}

/**
 * Keeps the worker's warnings and errors, and the info lines that start with a tag such as [timing], in a ring in
 * memory, for wren_logs. The console still prints them as before. Uncaught errors and rejections are kept too.
 */
export function installLogRing(scope: { addEventListener?: typeof addEventListener } = globalThis): void {
  if (installed) return;
  installed = true;
  for (const level of ['error', 'warn', 'info'] as const) {
    const original = console[level].bind(console);
    console[level] = (...args: unknown[]) => {
      original(...args);
      try {
        if (level !== 'info' || (typeof args[0] === 'string' && args[0].startsWith('['))) keepLog(level, render(args));
      } catch {
        // Logging never throws.
      }
    };
  }
  scope.addEventListener?.('error', event =>
    keepLog('error', `uncaught: ${render([(event as ErrorEvent).error ?? (event as ErrorEvent).message])}`),
  );
  scope.addEventListener?.('unhandledrejection', event =>
    keepLog('error', `unhandled rejection: ${render([(event as PromiseRejectionEvent).reason])}`),
  );
}

export function readLogs(since = 0, limit = 200): string {
  const picked = logs.filter(l => l.at > since).slice(-limit);
  if (!picked.length) return 'No warnings or errors logged since then.';
  return picked.map(l => `${new Date(l.at).toISOString()} ${l.level.toUpperCase()} ${l.text}`).join('\n');
}

/** For tests. */
export function clearLogs(): void {
  logs.length = 0;
}
