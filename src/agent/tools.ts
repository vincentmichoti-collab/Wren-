// The agent's tools: the layer's catalogue as it is, plus the agent's own. One list for every model; `screenshot` is
// offered to vision models only, and page script, devtools and uploads from a path are not in the list at all.
import { argsJsonSchema, isReadOnly, TOOL_SPECS } from '@src/browser-control';
import type { ToolDefinition } from '@src/llm';
import { READ_ATTACHMENT_TOOL } from './attachments';
import { SAVE_FILE_TOOL } from './save-file';
import { READ_URL_TOOL } from './read-url';
import { SEARCH_TOOL_NAMES, SEARCH_TOOLS } from './web-search';
import { kindOfCustomizeTool } from '@src/customize/names';

export type ToolKind = 'read' | 'wait' | 'mutate' | 'control' | 'state';

export interface AgentTool extends ToolDefinition {
  name: string;
  /** Where it comes from: the layer runs it, or the agent itself. */
  source: 'layer' | 'agent';
  /** The group the tool belongs to. */
  group: 'reading' | 'acting' | 'files' | 'working';
  /** `snapshot` and `done`: a run always has them, even with `disabled`. */
  required?: boolean;
}

/** Tools of the layer the agent never gets: page script, devtools, coordinates and selectors. */
const NOT_OFFERED = new Set(['eval', 'devtools']);

const GROUPS: Record<string, AgentTool['group']> = {
  snapshot: 'reading',
  find: 'reading',
  read: 'reading',
  screenshot: 'reading',
  wait: 'reading',
  click: 'acting',
  set: 'acting',
  type: 'acting',
  press: 'acting',
  navigate: 'acting',
  handle_dialog: 'acting',
  fill_form: 'acting',
  hover: 'acting',
  scroll: 'acting',
  tabs: 'acting',
  ask_user: 'working',
  upload: 'files',
  look: 'reading',
  point: 'acting',
  key: 'acting',
};

/** Parameters the wrapper sets or the session decides, removed from what the model sees. */
const HIDDEN: Record<string, string[]> = {
  // `timeoutMs`: the layer's own budgets apply; only `wait` keeps it, where the model sets how long to wait.
  // `observe` is described once in the prompt (TARGET_GUIDE), not in every schema: an action returns one line unless
  // the model adds it to get the page back.
  '*': ['observe', 'timeoutMs'],
  ask_user: ['timeoutMs'],
  // The agent names attached files by id; the wrapper turns them into bytes.
  upload: ['paths', 'attachments'],
  // The loop's own per-turn glance keeps the coordinate scale of the last screenshot.
  look: ['quiet'],
  point: ['steps'],
};

/** What the model gives `upload` in place of paths or bytes: the ids of files the user attached. */
const ATTACHMENT_IDS = {
  type: 'array',
  items: { type: 'string' },
  minItems: 1,
  maxItems: 20,
  description: 'Ids of files the user attached, from the note that lists them',
};

function withAttachmentIds(schema: unknown): unknown {
  const s = schema as { properties?: Record<string, unknown>; required?: string[] };
  return {
    ...s,
    properties: { ...s.properties, attachmentIds: ATTACHMENT_IDS },
    required: [...(s.required ?? []), 'attachmentIds'],
  };
}

function schemaWithout(schema: unknown, hidden: string[]): unknown {
  const s = { ...(schema as Record<string, unknown>) };
  delete s.$schema;
  if (s.properties && typeof s.properties === 'object') {
    const props = { ...(s.properties as Record<string, unknown>) };
    for (const h of hidden) delete props[h];
    s.properties = props;
    if (Array.isArray(s.required)) s.required = (s.required as string[]).filter(r => !hidden.includes(r));
  }
  return s;
}

// --- The compact schemas the model sees ----------------------------------------------------------------------------
// The layer's schemas are exact, and the layer still validates every call with them. What the model is sent is a
// shorter form of the same parameters: every request carries it, so each character costs time to first token on every
// turn. Nothing the layer takes from the agent is removed; only what the agent's session refuses anyway (CSS selectors
// and coordinates, which need capabilities it does not have), limits the layer checks itself, and repeated wording.

/**
 * An element to act on, as the agent gives it: a ref, or a role and name. Used for every target; what its fields mean
 * is said once, in the system prompt's tool guide (TARGET_GUIDE), not in every tool.
 */
export const COMPACT_TARGET = {
  type: 'object',
  properties: {
    ref: { type: 'string' },
    role: { type: 'string' },
    name: { type: 'string' },
    nth: { type: 'integer' },
    within: { type: 'string' },
    x: { type: 'number' },
    y: { type: 'number' },
  },
};

/** A schema with `see` (a target in words, for the point locator) added to every target in it. */
export function withSee(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(withSee);
  if (!node || typeof node !== 'object') return node;
  const s = node as Record<string, unknown>;
  if (
    s === COMPACT_TARGET ||
    (s.properties && (s.properties as Record<string, unknown>).within && (s.properties as Record<string, unknown>).ref)
  )
    return { ...s, properties: { ...(s.properties as Record<string, unknown>), see: { type: 'string' } } };
  return Object.fromEntries(Object.entries(s).map(([k, v]) => [k, withSee(v)]));
}

/** The prompt's one description of `target` and `expect`, for every tool that takes them. */
export const TARGET_GUIDE =
  '- target is {"ref":"e12"} from an observation, {"role","name"} matching one element, seen or not yet seen (nth picks among matches, from 0; within is a container ref or role, e.g. "dialog"), or {"x","y"} on your last screenshot. expect is what you expect after the action, as plain strings: {"url":"/inbox"} (the URL contains it), {"text":"Message sent"} (shown), {"textGone":"…"}, {"value":"…"}, {"checked":true} or {"gone":true}. The action waits for it and reports matched or what happened instead. An action returns one line; add "observe":"diff" to any action to get what changed on the page with it.';

/** The postcondition an action checks after it settles. */
export const COMPACT_EXPECT = {
  type: 'object',
  properties: {
    url: { type: 'string' },
    text: { type: 'string' },
    textGone: { type: 'string' },
    value: { type: 'string' },
    checked: { type: 'boolean' },
    gone: { type: 'boolean' },
  },
};

/** Shorter descriptions of layer tools, for the model; the layer's own stay in the test panel and the docs. */
const SHORT_DESCRIPTIONS: Record<string, string> = {
  screenshot: 'What the user sees, as an image; x/y on it point at anything. region zooms in. labels draws refs.',
  snapshot:
    'The page as an outline of elements (roles, names, states, values); actionable ones carry a ref like [e12].',
  find: 'Find elements by role, name or text in the latest observation. Returns refs and their lines.',
  click: 'Click a point (x/y) or an element. The result says what changed.',
  set: 'Set a control in one step: text for fields and editors, true/false for checkboxes and switches, an option for selects. Read back.',
  type: 'Type key by key (slow): for widgets that need keystrokes, such as search-as-you-type or spreadsheet cells.',
  upload: 'Put attached files into a file input, or the pending file chooser (no target).',
  look: 'Glance at the visible page in milliseconds: controls with their x/y, what covers them, layers, frames.',
  point: 'Raw mouse input at x/y (from look), sent at once: click, double, right, move, down, up, drag to `to`, wheel.',
  key: 'Raw keyboard input to the focused element, sent at once: text, then keys like Enter, Tab, Control+A.',
};

/** The few tools a small or free model gets: see, point, type, go, finish. Everything a person needs, nothing more. */
export const CORE_TOOLS = new Set([
  'look',
  'point',
  'key',
  'navigate',
  'tabs',
  'read',
  'screenshot',
  'snapshot',
  'scroll',
  'done',
  'note',
  'ask_user',
]);
/** Page tools with no fast equivalent, kept beside the core set for a larger model. */
const PAGE_EXTRAS = new Set(['upload', 'handle_dialog']);

/** Even shorter words for the core set, sent on every request of a small model. */
const CORE_DESCRIPTIONS: Record<string, string> = {
  look: 'See the page: controls with x/y, surfaces, covers, layers, frames. Milliseconds. `wait` ms: first wait for the page to change.',
  point: 'Mouse at x/y: click (default), double, right, move, down, up, drag to `to`, wheel dy.',
  key: 'Keyboard: text into the focused field, then keys (Enter, Tab, Escape, Control+A).',
  navigate: 'Go to a url, or back/forward/reload.',
  tabs: 'List, open, select or close tabs.',
  read: 'Page text as Markdown.',
  screenshot: 'The page as an image.',
  snapshot: 'The page as an outline with refs.',
  scroll: 'Scroll the page or a container.',
  done: 'Finish: outcome and your answer.',
  note: 'Your working notes, shown every turn.',
  ask_user: 'Ask the user, or hand them a step.',
};

/** A tool's first sentence: what it does. The rest of a long description is sent on every request. */
function firstSentence(text: string): string {
  const m = /^[\s\S]*?[.!?](\s|$)/.exec(text);
  const first = (m ? m[0] : text).trim();
  return first.length > 220 ? `${first.slice(0, 217)}…` : first;
}

/**
 * Whether a model gets the core tool set and the short prompt: a free tier, a small or "lite" model, or a small
 * context window. Every request then carries a few thousand characters of instructions instead of about 30,000.
 */
export function isSmallModel(modelName: string, contextWindow: number): boolean {
  // Only a window too small for the full set decides it. A model's name ("lite", ":free") says nothing about what it
  // can do, and cutting its tools took its connectors, code and skills away.
  void modelName;
  return contextWindow <= 32_768;
}

/** Descriptions of common parameters that every tool repeated; the parameter names say it. */
const PLAIN_PARAMS = new Set(['tabId', 'intent']);

/** A target schema of the layer: an `anyOf` of the ref form, the role form and the forms the agent cannot use. */
function isTargetUnion(s: Record<string, unknown>): boolean {
  const any = s.anyOf as Array<Record<string, unknown>> | undefined;
  return (
    !!any &&
    any.some(v => (v.properties as Record<string, unknown> | undefined)?.ref !== undefined) &&
    any.some(v => (v.properties as Record<string, unknown> | undefined)?.role !== undefined)
  );
}

/** The compact form of one schema node; `top` keeps `additionalProperties: false` on the arguments object. */
export function compactSchema(node: unknown, top = true): unknown {
  if (Array.isArray(node)) return node.map(n => compactSchema(n, false));
  if (!node || typeof node !== 'object') return node;
  const s = node as Record<string, unknown>;
  if (isTargetUnion(s)) {
    // A description that says more than the layer's generic one (scroll's container, fill_form's submit) is kept.
    const said = typeof s.description === 'string' && !s.description.startsWith('The element to act on');
    return said ? { ...COMPACT_TARGET, description: s.description } : COMPACT_TARGET;
  }
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(s)) {
    // zod's integer bounds and string lengths: the layer checks them; the model does not need them.
    if ((key === 'minimum' || key === 'maximum') && Math.abs(Number(value)) >= Number.MAX_SAFE_INTEGER) continue;
    if (key === 'minLength' || key === 'maxLength' || key === 'maxItems' || key === 'minItems') continue;
    if (key === 'additionalProperties' && value === false && !top) continue;
    if (key === 'properties' && value && typeof value === 'object') {
      const props: Record<string, unknown> = {};
      for (const [name, prop] of Object.entries(value as Record<string, unknown>)) {
        if (top && name === 'expect') {
          props[name] = COMPACT_EXPECT;
          continue;
        }
        const p = compactSchema(prop, false) as Record<string, unknown>;
        if (top && PLAIN_PARAMS.has(name)) delete p.description;
        props[name] = p;
      }
      out.properties = props;
      continue;
    }
    out[key] = compactSchema(value, false);
  }
  // `anyOf` with a single form left is that form.
  const any = out.anyOf as unknown[] | undefined;
  if (any?.length === 1) {
    const rest = { ...out };
    delete rest.anyOf;
    return { ...(any[0] as object), ...rest };
  }
  return out;
}

export const DONE_TOOL: AgentTool = {
  name: 'done',
  source: 'agent',
  group: 'working',
  required: true,
  description: 'End the run. outcome is your judgement; summary is your answer to the user.',
  parameters: {
    type: 'object',
    properties: {
      outcome: { type: 'string', enum: ['success', 'partial', 'failed'] },
      summary: { type: 'string', description: 'Markdown' },
    },
    required: ['outcome', 'summary'],
    additionalProperties: false,
  },
};

/** The run's rolling notes: what the model keeps for itself while it works, shown at the end of every request. */
export const NOTE_TOOL: AgentTool = {
  name: 'note',
  source: 'agent',
  group: 'working',
  description:
    'Replace your working notes for this run (progress, what is left, values found): they are shown at the end of every request, so older results need not be reread. Call it in the same reply as your actions.',
  parameters: {
    type: 'object',
    properties: {
      text: { type: 'string', maxLength: 1500 },
      effort: {
        type: 'string',
        enum: ['none', 'low', 'medium', 'high'],
        description:
          'How hard to think on your next turns: low for routine steps, higher to plan. At most the user setting.',
      },
    },
    required: ['text'],
    additionalProperties: false,
  },
};

/** Every tool the agent can have, before switches and capabilities. */
export function allTools(agentTools: AgentTool[] = []): AgentTool[] {
  const layer = TOOL_SPECS.filter(spec => spec.available && !NOT_OFFERED.has(spec.name) && GROUPS[spec.name]).map(
    spec =>
      ({
        name: spec.name,
        source: 'layer',
        group: GROUPS[spec.name],
        required: spec.name === 'snapshot',
        description: SHORT_DESCRIPTIONS[spec.name] ?? spec.description,
        parameters: ((p: unknown) => (spec.name === 'upload' ? withAttachmentIds(p) : p))(
          compactSchema(
            schemaWithout(argsJsonSchema(spec), [
              ...HIDDEN['*'].filter(h => !(spec.name === 'wait' && h === 'timeoutMs')),
              ...(HIDDEN[spec.name] ?? []),
            ]),
          ),
        ),
      }) satisfies AgentTool,
  );
  return [
    ...layer,
    DONE_TOOL,
    NOTE_TOOL,
    READ_URL_TOOL,
    ...SEARCH_TOOLS,
    READ_ATTACHMENT_TOOL,
    SAVE_FILE_TOOL,
    ...agentTools,
  ];
}

/**
 * The tools a run gets: every tool the model can use. The run keeps this list from start to end, so its prompt prefix
 * stays cached; it is checked again at dispatch. `disabled` is for the unit tests and scenario sets, which test that
 * check and keep requests small; the product never passes it.
 */
export function toolsForRun(options: {
  disabled?: readonly string[];
  vision: boolean;
  /** A search provider and its key are set: the run gets web_search and research. */
  search?: boolean;
  agentTools?: AgentTool[];
  /** A point locator model is set: targets also take {"see": "…"}. */
  locator?: boolean;
  /** A small or free model: only the core tools, with the shortest descriptions. */
  core?: boolean;
  /** The page through the fast hands only: the ref-based page tools are left out (the product's choice). */
  lean?: boolean;
}): AgentTool[] {
  const tools = allTools(options.agentTools).map(t =>
    options.locator && t.source === 'layer'
      ? { ...t, parameters: withSee(t.parameters) as AgentTool['parameters'] }
      : t,
  );
  // The page is worked with the fast hands (look, point, key) for every model: the older ref-based page tools
  // (click, set, fill_form, type, press, hover, find, wait) do the same work and cost every request their schemas.
  // A small model gets only the core set; a larger one keeps its own tools (code, connectors, skills, jobs) too.
  const kept = options.core
    ? tools
        .filter(t => CORE_TOOLS.has(t.name))
        .map(t => ({ ...t, description: CORE_DESCRIPTIONS[t.name] ?? t.description }))
    : options.lean
      ? tools
          .filter(t => t.source !== 'layer' || CORE_TOOLS.has(t.name) || PAGE_EXTRAS.has(t.name))
          .map(t => ({ ...t, description: CORE_DESCRIPTIONS[t.name] ?? firstSentence(t.description) }))
      : tools;
  return kept.filter(
    t =>
      (t.required || !options.disabled?.includes(t.name)) &&
      // Eyes for every model: a provider that refuses the image is reported to the model, not decided for it.

      (!SEARCH_TOOL_NAMES.has(t.name) || !!options.search),
  );
}

/** The kind of a call, for the execution policy. `tabs select` is ordered as a mutation. */
/** page_js script that acts on the page (clicks, submits, sets values, sends writes) rather than reading it. */
export const ACTING_JS =
  /\.(click|submit|requestSubmit|dispatchEvent|focus)\s*\(|\.(value|checked|innerHTML|textContent|innerText)\s*=[^=]|method\s*:\s*['"`](POST|PUT|PATCH|DELETE)|\b(localStorage|sessionStorage)\.(setItem|removeItem|clear)|document\.cookie\s*=[^=]|\.remove\s*\(\)|location\s*(\.href)?\s*=[^=]/i;

/** Words of a control whose click sends, deletes or pays, as opposed to opening or showing something. */
const COMMAND_WORDS =
  /['"`][^'"`]*\b(send|submit|delete|remove|trash|discard|pay|buy|purchase|order|checkout|publish|post|reply|confirm|unsubscribe|transfer)\b[^'"`]*['"`]/i;

/**
 * Whether page_js code writes to the outside world: submits a form, sends a request that is not a read, or clicks a
 * control named like a send, delete or payment. Opening, reading, scrolling or clicking a row or a link is not.
 */
export function writesOut(code: string): boolean {
  if (
    /\.(submit|requestSubmit)\s*\(|method\s*:\s*['"`](POST|PUT|PATCH|DELETE)|\.open\s*\(\s*['"`](POST|PUT|PATCH|DELETE)|sendBeacon\s*\(/i.test(
      code,
    )
  )
    return true;
  return /\.click\s*\(|dispatchEvent\s*\(/.test(code) && COMMAND_WORDS.test(code);
}

export function kindOf(tool: string, args: Record<string, unknown>): ToolKind {
  if (tool === 'done' || tool === 'ask_user') return 'control';
  if (tool === 'wait') return 'wait';
  if (tool === 'save_file' || tool === 'remember' || tool === 'note_site') return 'state';
  if (tool === 'recall' || tool === 'note' || tool === 'consult') return 'read';
  if (tool === 'read_attachment' || tool === 'read_url' || SEARCH_TOOL_NAMES.has(tool)) return 'read';
  if (tool === 'fetch') return args.method && args.method !== 'GET' ? 'mutate' : 'read';
  if (tool === 'page_js') return ACTING_JS.test(String(args.code ?? '')) ? 'mutate' : 'read';
  if (tool === 'search') return 'read';
  if (tool === 'skill_view') return 'read';
  if (tool === 'skill_manage' || tool === 'memory' || tool === 'schedule' || tool === 'delegate') return 'state';
  // A program may act on pages through its tools; each of its calls is judged on its own as well.
  if (tool === 'run_code') return 'mutate';
  const custom = kindOfCustomizeTool(tool);
  if (custom) return custom;
  if (tool === 'tabs') return args.action === 'list' ? 'read' : 'mutate';
  const spec = TOOL_SPECS.find(s => s.name === tool);
  if (!spec) return 'mutate';
  return isReadOnly(spec, args) ? 'read' : 'mutate';
}

/** Page actions that create verification debt. */
export const PAGE_ACTIONS = new Set([
  'point',
  'key',
  'click',
  'set',
  'fill_form',
  'type',
  'press',
  'hover',
  'scroll',
  'navigate',
  'handle_dialog',
  'upload',
]);
