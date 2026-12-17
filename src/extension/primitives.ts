// The fast primitives: three tools that answer in one call what the page tools need many turns for. A plugin on the
// agent's tool pipeline (src/agent/tool-core): it declares its tools, answers their calls, and says which may run in
// parallel and on what.
//
//  - fetch: an HTTP request from the extension with the user's cookies, the answer as JSON or readable text. For APIs
//    and pages the user is signed in to, without a tab.
//  - page_js: JavaScript in a tab's page, through the debugger connection the browser layer already holds
//    (Runtime.evaluate, as the DevTools console runs it, so the page's CSP does not block it). For reading data the
//    page has: tables, embedded JSON, the page's own API with its session.
//  - search: web results as a list of title, address, date and snippet. With a search key it uses the provider; without
//    one it reads a search engine's results page in a background tab that it reuses. A bot check goes to the user.
import type { AgentTool } from '@src/agent/tools';
import type { ToolProvider } from '@src/agent/tool-core';
import type { ContentSource, Session } from '@src/browser-control';
import type { ToolCallRequest } from '@src/llm';
import { htmlToText, titleOf } from '@src/web/extract';

export const PRIMITIVE_TOOLS: AgentTool[] = [
  {
    name: 'fetch',
    source: 'agent',
    group: 'reading',
    description:
      'An HTTP request with the user’s cookies, no tab: JSON APIs (api.github.com, a site’s own /api/ endpoints) and pages the user is signed in to. Returns JSON, or the page as readable text. Much faster than opening a tab.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string' },
        method: { type: 'string', enum: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] },
        headers: { type: 'object', additionalProperties: { type: 'string' } },
        body: { type: 'string' },
      },
      required: ['url'],
      additionalProperties: false,
    },
  },
  {
    name: 'page_js',
    source: 'agent',
    group: 'reading',
    description:
      'Runs JavaScript in a tab’s page and returns its value as JSON. `code` is the body of an async function: `return [...document.querySelectorAll("tr")].map(r => r.innerText)`, or `return (await fetch("/api/x")).json()` to use the site’s own API with the user’s session. Runs in the top document, or with `frame` (part of a frame’s address) inside that frame, cross-site frames included; an empty result lists the page’s frames. About 0.1 s.',
    parameters: {
      type: 'object',
      properties: {
        tabId: { type: 'integer' },
        code: { type: 'string' },
        frame: { type: 'string', description: 'Part of the address of the frame to run in' },
      },
      required: ['code'],
      additionalProperties: false,
    },
  },
  {
    name: 'search',
    source: 'agent',
    group: 'reading',
    description:
      'Searches the web; returns results with title, address, date and snippet. Snippets point to sources and are often out of date: read the official page before answering with a fact that changes.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        limit: { type: 'integer', minimum: 1, maximum: 10 },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
];

const NAMES = new Set(PRIMITIVE_TOOLS.map(t => t.name));
const MAX_BODY = 2_000_000;

export interface PrimitiveDeps {
  session: Session;
  wrap: (text: string, source: ContentSource) => string;
  blockedSites: () => readonly string[];
  /** A search provider with a key, when one is set. */
  apiSearch?: (query: string, limit: number, signal: AbortSignal) => Promise<{ text: string; isError: boolean }>;
}

interface Outcome {
  text: string;
  isError: boolean;
  /** The data itself, for programs (run_code): parsed JSON, the script's value, the result list. */
  data?: unknown;
}

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
};

function blocked(url: string, sites: readonly string[]): boolean {
  const host = hostOf(url);
  return sites.some(s => host === s || host.endsWith(`.${s}`));
}

/** Requests in flight per host, and when the last one started: a program's Promise.all stays polite to one site. */
const PER_HOST = 3;
const STAGGER_MS = 150;
const hosts = new Map<string, { busy: number; last: number; queue: (() => void)[] }>();

async function hostSlot(host: string): Promise<() => void> {
  let h = hosts.get(host);
  if (!h) hosts.set(host, (h = { busy: 0, last: 0, queue: [] }));
  const slot = h;
  if (slot.busy >= PER_HOST) await new Promise<void>(resolve => slot.queue.push(resolve));
  slot.busy++;
  const wait = slot.last + STAGGER_MS - Date.now();
  slot.last = Math.max(Date.now(), slot.last + STAGGER_MS);
  if (wait > 0) await new Promise(r => setTimeout(r, wait));
  return () => {
    slot.busy--;
    slot.queue.shift()?.();
    if (!slot.busy && !slot.queue.length) hosts.delete(host);
  };
}

/** `fetch`: the request from the worker, with the user's cookies. */
export async function runFetch(args: Record<string, unknown>, deps: PrimitiveDeps, signal: AbortSignal) {
  const url = String(args.url ?? '');
  if (!/^https?:\/\//i.test(url)) return { text: 'error INVALID_ARGUMENT\nGive an http(s) address.', isError: true };
  if (blocked(url, deps.blockedSites()))
    return { text: `error BLOCKED\n${hostOf(url)} is blocked in Settings.`, isError: true };
  const method = String(args.method ?? 'GET').toUpperCase();
  const release = await hostSlot(hostOf(url));
  try {
    return await request(url, method, args, deps, signal);
  } finally {
    release();
  }
}

async function request(
  url: string,
  method: string,
  args: Record<string, unknown>,
  deps: PrimitiveDeps,
  signal: AbortSignal,
): Promise<Outcome> {
  const response = await fetch(url, {
    method,
    credentials: 'include',
    headers: (args.headers as Record<string, string> | undefined) ?? {},
    ...(args.body !== undefined && method !== 'GET' ? { body: String(args.body) } : {}),
    signal,
  });
  const type = response.headers.get('content-type') ?? '';
  const raw = (await response.text()).slice(0, MAX_BODY);
  let body: string;
  let data: unknown = undefined;
  if (/json/i.test(type) || /^\s*[[{]/.test(raw)) {
    try {
      data = JSON.parse(raw);
      body = JSON.stringify(data, null, 1);
    } catch {
      body = raw;
    }
  } else if (/html/i.test(type)) {
    const title = titleOf(raw);
    body = `${title ? `# ${title}\n\n` : ''}${htmlToText(raw, { baseUrl: response.url || url })}`;
  } else {
    body = raw;
  }
  const head = `fetch · ${method} ${response.url || url} · ${response.status} · ${type.split(';')[0] || 'unknown type'} · ${body.length} characters`;
  return {
    text: [head, deps.wrap(body, { site: hostOf(response.url || url) })].join('\n'),
    isError: !response.ok,
    data: data !== undefined ? data : body,
  };
}

/** The tab a call names, or the session's active tab. */
function tabFor(args: Record<string, unknown>, session: Session): number | null {
  return typeof args.tabId === 'number' ? args.tabId : session.activeTabId;
}

/** `page_js`: the code as the body of an async function, run in the page; its value returned as JSON. */
export async function runPageJs(
  args: Record<string, unknown>,
  deps: PrimitiveDeps,
  _signal: AbortSignal,
): Promise<Outcome> {
  const tabId = tabFor(args, deps.session);
  if (tabId === null) return { text: 'error NO_TAB\nOpen a page first, or give a tabId.', isError: true };
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab?.url || !/^https?:/i.test(tab.url))
    return { text: 'error PAGE_NOT_SUPPORTED\nThe tab does not show a web page.', isError: true };
  if (blocked(tab.url, deps.blockedSites()))
    return { text: `error BLOCKED\n${hostOf(tab.url)} is blocked in Settings.`, isError: true };
  const attachment = await deps.session.controller.attach(tabId);
  const expression = `(async () => {\n${String(args.code ?? '')}\n})()`;
  const frames = await attachment.topology.frames().catch(() => []);
  const mainId = attachment.topology.mainFrameId();
  // With `frame`, the script runs in that frame's document (its own session when it is cross-site), in a world of its
  // own: it sees the frame's DOM and can fetch with its origin, but not the frame's script variables.
  let target: { session: (typeof frames)[number]['sessionId'] | undefined; contextId?: number } = {
    session: undefined,
  };
  if (typeof args.frame === 'string' && args.frame) {
    const wanted = args.frame;
    const frame = frames.find(f => f.frameId !== mainId && f.url.includes(wanted));
    if (!frame)
      return {
        text: `error NO_FRAME\nNo frame's address contains "${wanted}". Frames: ${frames.map(f => f.url).join(' · ') || 'none'}`,
        isError: true,
      };
    const world = await attachment.cdp.send<{ executionContextId: number }>(
      frame.sessionId,
      'Page.createIsolatedWorld',
      {
        frameId: frame.frameId,
        worldName: 'wren-page-js',
      },
    );
    target = { session: frame.sessionId, contextId: world.executionContextId };
  }
  // A navigation can destroy the page's context mid-call: the script runs once more in the new document.
  const evaluate = () =>
    attachment.cdp.send<{
      result?: { value?: unknown; type?: string; description?: string };
      exceptionDetails?: { text?: string; exception?: { description?: string } };
    }>(target.session, 'Runtime.evaluate', {
      expression,
      ...(target.contextId !== undefined ? { contextId: target.contextId } : {}),
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
      timeout: 20_000,
    });
  let reply = await evaluate().catch(async (error: unknown) => {
    if (!/context was destroyed|Cannot find context|Target closed/i.test(String(error))) throw error;
    await new Promise(r => setTimeout(r, 600));
    return evaluate();
  });
  if (/context was destroyed/i.test(reply.exceptionDetails?.exception?.description ?? '')) {
    await new Promise(r => setTimeout(r, 600));
    reply = await evaluate();
  }
  if (reply.exceptionDetails) {
    const why = reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text ?? 'error';
    return { text: `error SCRIPT_ERROR\n${why.split('\n').slice(0, 4).join('\n')}`, isError: true };
  }
  const value = reply.result?.value;
  const text = value === undefined ? '(no value returned)' : JSON.stringify(value, null, 1);
  // Nothing found: the data may be in a frame, a shadow root, or not rendered yet. The frames are the first lead.
  const empty =
    value === undefined ||
    value === null ||
    value === '' ||
    (Array.isArray(value) && !value.length) ||
    (typeof value === 'object' && !Array.isArray(value) && !Object.keys(value as object).length);
  const others = frames.filter(f => f.frameId !== mainId && /^https?:/.test(f.url));
  const lead = !empty
    ? ''
    : others.length
      ? `\n[empty result] This page has ${others.length} frame${others.length === 1 ? '' : 's'}: ${others
          .slice(0, 8)
          .map(f => f.url.slice(0, 120))
          .join(' · ')}`
      : '\n[empty result] The data may be in a shadow root, rendered later, or loaded from the site’s API.';
  return {
    text: [`page_js · tab ${tabId} · ${tab.url}`, deps.wrap(text, { site: hostOf(tab.url) })].join('\n') + lead,
    isError: false,
    data: value ?? null,
  };
}

/** One search result, as the results page shows it. */
export interface SearchItem {
  title: string;
  url: string;
  date?: string;
  snippet: string;
}

/** Runs in the results page: Bing's, then DuckDuckGo's result layout; whether the page is a bot check. */
const EXTRACT_RESULTS = `(() => {
  const text = el => (el ? el.innerText.replace(/\\s+/g, ' ').trim() : '');
  const items = [];
  for (const li of document.querySelectorAll('li.b_algo')) {
    const a = li.querySelector('h2 a');
    if (!a) continue;
    const cite = li.querySelector('.news_dt, .b_attribution + span');
    const p = li.querySelector('.b_caption p, p');
    let url = a.href;
    const m = url.match(/[?&]u=a1([^&]+)/);
    if (m) { try { url = atob(m[1].replace(/-/g, '+').replace(/_/g, '/')); } catch {} }
    items.push({ title: text(a), url, date: text(cite) || undefined, snippet: text(p) });
  }
  for (const r of document.querySelectorAll('[data-testid="result"], .result:not(.result--ad)')) {
    const a = r.querySelector('[data-testid="result-title-a"], a.result__a');
    if (!a) continue;
    const s = r.querySelector('[data-result="snippet"], .result__snippet');
    items.push({ title: text(a), url: a.href, snippet: text(s) });
  }
  const body = document.body ? document.body.innerText.slice(0, 3000) : '';
  const check = !items.length && /captcha|verify you are human|unusual traffic|are you a robot|challenge/i.test(body + document.title);
  return { items, check };
})()`;

const ENGINES = [
  (q: string) => `https://www.bing.com/search?q=${encodeURIComponent(q)}&setlang=en`,
  (q: string) => `https://duckduckgo.com/?q=${encodeURIComponent(q)}&ia=web`,
];

/** The reused background tab for searches. */
let searchTab: number | null = null;

async function loadInSearchTab(url: string, signal: AbortSignal): Promise<number> {
  const existing = searchTab !== null ? await chrome.tabs.get(searchTab).catch(() => null) : null;
  const tab = existing
    ? await chrome.tabs.update(existing.id!, { url })
    : await chrome.tabs.create({ url, active: false });
  searchTab = tab!.id!;
  const id = searchTab;
  await new Promise<void>((resolve, reject) => {
    const done = () => {
      chrome.tabs.onUpdated.removeListener(listen);
      clearTimeout(timer);
      resolve();
    };
    const listen = (tabId: number, info: { status?: string }) => {
      if (tabId === id && info.status === 'complete') done();
    };
    const timer = setTimeout(done, 15_000);
    chrome.tabs.onUpdated.addListener(listen);
    signal.addEventListener('abort', () => {
      chrome.tabs.onUpdated.removeListener(listen);
      clearTimeout(timer);
      reject(new Error('stopped'));
    });
  });
  return id;
}

/** Waits until the results page has results or a check page, at most a few seconds (scripts may render them). */
async function readResults(tabId: number, session: Session) {
  const attachment = await session.controller.attach(tabId);
  for (let i = 0; i < 12; i++) {
    const reply = await attachment.cdp.send<{ result?: { value?: { items: SearchItem[]; check: boolean } } }>(
      undefined,
      'Runtime.evaluate',
      { expression: EXTRACT_RESULTS, returnByValue: true },
    );
    const value = reply.result?.value;
    if (value && (value.items.length || value.check)) return value;
    await new Promise(r => setTimeout(r, 250));
  }
  return { items: [] as SearchItem[], check: false };
}

export function formatResults(query: string, items: SearchItem[], engine: string): string {
  if (!items.length) return `## ${query}\nNo results.`;
  return [
    `## ${query} (${engine})`,
    ...items.map(
      (r, i) => `${i + 1}. ${r.title} — ${r.url}${r.date ? ` · ${r.date}` : ''}${r.snippet ? `\n   ${r.snippet}` : ''}`,
    ),
  ].join('\n');
}

/** `search`: the provider with a key, else a results page in the reused background tab. */
export async function runSearch(args: Record<string, unknown>, deps: PrimitiveDeps, signal: AbortSignal) {
  const query = String(args.query ?? '').trim();
  if (!query) return { text: 'error INVALID_ARGUMENT\nGive a query.', isError: true };
  const limit = Math.max(1, Math.min(10, Number(args.limit ?? 6) || 6));
  if (deps.apiSearch) return deps.apiSearch(query, limit, signal);
  const checked: string[] = [];
  for (const engine of ENGINES) {
    const url = engine(query);
    const tabId = await loadInSearchTab(url, signal);
    // The layer reads only tabs of the session: the search tab joins it, and the agent's active tab stays.
    if (!deps.session.hasTab(tabId)) deps.session.adoptTab(tabId);
    const { items, check } = await readResults(tabId, deps.session);
    // A bot check on one engine: the next engine is tried, and the model hears of it only when all of them check.
    if (check) {
      checked.push(`${hostOf(url)} (tab ${tabId})`);
      continue;
    }
    // Results without titles are the decoy lists an engine serves to rapid queries: then the next engine is tried.
    const kept = items
      .filter(r => r.title && /^https?:\/\//i.test(r.url) && !blocked(r.url, deps.blockedSites()))
      .slice(0, limit);
    if (kept.length >= Math.min(2, items.length || 1) && kept.length) {
      return {
        text: [
          `search · ${hostOf(url)} · ${kept.length} results`,
          deps.wrap(formatResults(query, kept, hostOf(url)), { site: hostOf(url) }),
        ].join('\n'),
        isError: false,
        data: kept,
      };
    }
  }
  if (checked.length) {
    return {
      text: `error BOT_CHECK\nEvery search engine showed a "verify you are human" page: ${checked.join(', ')}. Go to the site you need directly (navigate, read_url or fetch to its address or API); ask the user to solve a check (ask_user, kind "takeover") only when there is no other way.`,
      isError: true,
    };
  }
  return { text: `search · no results for ${query}`, isError: false, data: [] };
}

/** The plugin's provider for the tool pipeline. */
export function primitivesProvider(deps: PrimitiveDeps): ToolProvider<ToolCallRequest, Outcome> {
  const run = { fetch: runFetch, page_js: runPageJs, search: runSearch } as const;
  return {
    name: 'primitives',
    handles: name => NAMES.has(name),
    // Reads; page_js calls on one tab queue behind each other, and the search tab serves one search at a time.
    mode: () => 'parallel',
    resource: call => {
      const args = (call.input ?? {}) as Record<string, unknown>;
      if (call.toolName === 'search') return 'search-tab';
      if (call.toolName === 'page_js') return `tab:${tabFor(args, deps.session) ?? 'active'}`;
      return undefined;
    },
    timeoutMs: call => (call.toolName === 'search' ? 40_000 : 30_000),
    async execute(call, signal) {
      const args = (call.input ?? {}) as Record<string, unknown>;
      const fn = run[call.toolName as keyof typeof run];
      return fn(args, deps, signal);
    },
  };
}
