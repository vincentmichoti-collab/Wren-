// Autonomy for the fast tools: the same rule the layer applies to clicks, applied to writes that do not go through a
// page click. A fetch that is not a read (POST, PUT, PATCH, DELETE) and a page_js script that acts on the page (clicks,
// submits, sets values, sends requests that change data) are writes. In Ask mode a write asks the user, unless its
// site is set to Allow; in Auto mode it runs, unless its site is set to Ask. A payment is the user's step in both modes.
// It runs as a stage before every call on the tool pipeline, so calls a run_code program makes are judged the same way.
import type { WriteDecision, WriteQuestion } from '@src/browser-control';
import type { PermissionMode } from '@src/store/types';
import type { ToolCallRequest } from '@src/llm';
import { writesOut } from '@src/agent/tools';

/** Addresses and code that look like paying. */
const PAYMENT = /checkout|\/pay(ment)?s?\b|billing|purchase|place[-_]?order|card[-_]?number|\bcvc\b|\bcvv\b/i;

export interface AutonomyWrite {
  tool: string;
  site: string;
  /** What the card shows: the request or the script. */
  detail: string;
  payment: boolean;
}

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
};

/** The write a call makes, if it is one. `tabUrl`: the page a page_js call runs in. */
export function writeOf(call: ToolCallRequest, tabUrl?: string): AutonomyWrite | null {
  const args = (call.input ?? {}) as Record<string, unknown>;
  if (call.toolName === 'fetch') {
    const method = String(args.method ?? 'GET').toUpperCase();
    if (method === 'GET' || method === 'HEAD') return null;
    const url = String(args.url ?? '');
    const body = args.body === undefined ? '' : `\n${String(args.body).slice(0, 1200)}`;
    return {
      tool: `fetch ${method}`,
      site: hostOf(url),
      detail: `${method} ${url}${body}`,
      payment: PAYMENT.test(url),
    };
  }
  // A new scheduled job is a standing rule: it runs the model later with no one watching.
  if (call.toolName === 'schedule' && args.action === 'create') {
    const when = args.every_minutes ? `every ${String(args.every_minutes)} min` : `in ${String(args.in_minutes)} min`;
    return {
      tool: 'schedule',
      site: '',
      detail: `${args.watch ? 'Watch' : 'Task'} ${when}: ${String(args.task ?? '').slice(0, 1200)}`,
      payment: false,
    };
  }
  if (call.toolName === 'page_js') {
    const code = String(args.code ?? '');
    if (!writesOut(code)) return null;
    return {
      tool: 'page_js',
      site: tabUrl ? hostOf(tabUrl) : '',
      detail: code.length > 1500 ? `${code.slice(0, 1500)}…` : code,
      payment: PAYMENT.test(code) || (!!tabUrl && PAYMENT.test(tabUrl)),
    };
  }
  return null;
}

export type Answer = 'allow' | 'always' | 'deny' | 'withdrawn';

export interface AutonomyDeps {
  mode: () => PermissionMode;
  decide: (mode: PermissionMode, question: WriteQuestion) => WriteDecision;
  allowSite: (site: string) => Promise<void>;
  /** The URL of the tab a page_js call names, or of the active tab. */
  tabUrl: (tabId: number | undefined) => Promise<string | undefined>;
  /** The approval card. */
  ask: (data: Record<string, unknown>) => Promise<Answer>;
}

/** The stage: undefined lets the call run; a string is the refusal the model reads. */
export async function judge(call: ToolCallRequest, deps: AutonomyDeps): Promise<string | undefined> {
  if (call.toolName !== 'fetch' && call.toolName !== 'page_js' && call.toolName !== 'schedule') return undefined;
  const args = (call.input ?? {}) as Record<string, unknown>;
  const tabUrl =
    call.toolName === 'page_js'
      ? await deps.tabUrl(typeof args.tabId === 'number' ? args.tabId : undefined)
      : undefined;
  const write = writeOf(call, tabUrl);
  if (!write) return undefined;
  if (write.payment)
    return `refused: this looks like a payment on ${write.site || 'this page'}, which is the user's step. Ask the user to do it (ask_user, kind "takeover").`;
  const mode = deps.mode();
  const decision = deps.decide(mode, { category: 'submit', site: write.site, tabId: -1 });
  if (decision.decision === 'run') return undefined;
  const answer = await deps.ask({
    connector: write.site || 'this page',
    tool: write.tool,
    destructive: /DELETE|\.remove\s*\(/i.test(write.detail),
    args: write.detail,
  });
  if (answer === 'withdrawn') return 'stopped: the run ended before the user answered.';
  if (answer === 'deny') return `refused: the user declined ${write.tool} on ${write.site}. Nothing was sent.`;
  if (answer === 'always' && write.site && decision.canRemember) await deps.allowSite(write.site);
  return undefined;
}
