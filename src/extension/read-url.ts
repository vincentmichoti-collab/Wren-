// Runs read_url (src/agent/read-url.ts): the site store first, then a plain request from the worker with no cookies,
// then the judgement of what came back (src/web/extract.ts). What a read finds is learned per site, so a site that
// needs the browser is sent to a tab at once next time, without spending a request on it.
//
// Rules this keeps:
//  - Public only: `credentials: 'omit'`, so no cookie or sign-in of the user's ever leaves with the request. Pages that
//    need a sign-in go through a real tab, where Chrome's own network stack and the user's session apply.
//  - Blocked sites and dangerous schemes are refused, as for navigate, before and after redirects.
//  - Bounded: a time budget and a size cap; a part of the text per call, with the offset to read on.
//  - Page text reaches the model inside the session's page-content boundary.
//  - A page read in parts is fetched once: its text is kept for a few minutes, so each `offset` costs no request.
//  - With a question and a fast model chosen in Settings, that model answers from the page and only its answer is
//    returned, still inside the boundary: what it says comes from the page.
import { isBlockedSite, isUrlAllowed, siteOf } from '@src/browser-control';
import type { ContentSource } from '@src/browser-control';
import { learn, routeFor, siteRoutesStorage, touch } from '@src/store/sites';
import type { SiteRoutes } from '@src/store/sites';
import { judgeFetched } from '@src/web/extract';

export const READ_TIMEOUT_MS = 8_000;
/** The fast model's answer from a page: past this, the page text itself is returned instead. */
export const EXTRACT_TIMEOUT_MS = 15_000;
export const READ_MAX_BYTES = 3 * 1024 * 1024;
export const PART_CHARS = 12_000;
/** How long a fetched page's text is kept for reading on with `offset` or asking another question. */
export const TEXT_CACHE_MS = 10 * 60 * 1000;
/** Pages kept at most; the oldest goes first. */
export const TEXT_CACHE_PAGES = 16;
/** The most page text the fast model is given to answer from. */
export const EXTRACT_CHARS = 60_000;

/** A page's text as it was read, kept briefly so its parts and questions need no new request. */
interface ReadPage {
  at: number;
  finalUrl: string;
  status: number;
  cut: boolean;
  full: string;
  ms: number;
}

/** Fetched texts by the address asked for. In the worker's memory only: a restart forgets them. */
const textCache = new Map<string, ReadPage>();

/** Empties the text cache; for tests. */
export function clearTextCache(): void {
  textCache.clear();
}

function cached(url: string, now: number): ReadPage | null {
  const page = textCache.get(url);
  if (!page) return null;
  if (now - page.at > TEXT_CACHE_MS) {
    textCache.delete(url);
    return null;
  }
  return page;
}

function keep(url: string, page: ReadPage): void {
  textCache.delete(url);
  textCache.set(url, page);
  while (textCache.size > TEXT_CACHE_PAGES) textCache.delete(textCache.keys().next().value!);
}

/**
 * Answers a question from a page's text with the fast model. The page text is passed inside its boundary; the answer
 * is plain text. Throws or returns empty when it could not answer, and read_url falls back to the text.
 */
export type ExtractFn = (
  input: { question: string; url: string; page: string },
  signal: AbortSignal,
) => Promise<string>;

export interface ReadUrlDeps {
  blockedSites: () => readonly string[];
  wrap: (text: string, source: ContentSource) => string;
  signal: AbortSignal;
  fetch?: typeof fetch;
  now?: () => number;
  routes?: { get(): Promise<SiteRoutes>; set(update: (previous: SiteRoutes) => SiteRoutes): Promise<void> };
  /** The fast model's answer step; absent when no fast model is chosen. */
  extract?: ExtractFn;
}

interface ToolText {
  text: string;
  isError: boolean;
}

const fail = (code: string, message: string): ToolText => ({ text: `error ${code}\n${message}`, isError: true });

function allowed(url: string, blocked: readonly string[]): boolean {
  return /^https?:\/\//i.test(url) && isUrlAllowed(url, [], []) && !isBlockedSite(url, blocked);
}

/** Reads the body as text, up to the cap; says whether it was cut. */
async function readBody(response: Response, charset: string): Promise<{ body: string; cut: boolean }> {
  let decoder: TextDecoder;
  try {
    decoder = new TextDecoder(charset || 'utf-8');
  } catch {
    decoder = new TextDecoder('utf-8');
  }
  if (!response.body) return { body: '', cut: false };
  const reader = response.body.getReader();
  let body = '';
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    body += decoder.decode(value, { stream: true });
    if (bytes >= READ_MAX_BYTES) {
      await reader.cancel().catch(() => undefined);
      return { body, cut: true };
    }
  }
  return { body: body + decoder.decode(), cut: false };
}

export async function readUrl(args: Record<string, unknown>, deps: ReadUrlDeps): Promise<ToolText> {
  const now = deps.now ?? Date.now;
  const routes = deps.routes ?? siteRoutesStorage;
  const url = typeof args.url === 'string' ? args.url.trim() : '';
  const offset = Number.isInteger(args.offset) && (args.offset as number) > 0 ? (args.offset as number) : 0;
  const question = typeof args.question === 'string' ? args.question.trim().slice(0, 1_000) : '';
  if (!url) return fail('INVALID_ARGUMENT', 'read_url needs a url.');
  if (!allowed(url, deps.blockedSites())) {
    return fail('URL_NOT_ALLOWED', `${url} is not an http(s) address Wren may read (blocked site or scheme).`);
  }
  const site = siteOf(url);

  // The store first: a site known to need the browser costs no request.
  const known = routeFor(await routes.get().catch(() => ({})), site, now());
  if (known?.route === 'tab') {
    // Counted, not learned again: the verdict keeps its age, so it expires a week after a request found it.
    await routes.set(r => touch(r, site, now()));
    return fail(
      'NEEDS_TAB',
      `${site} needs the browser: ${known.detail}. Nothing was requested. Navigate a tab to ${url} instead.`,
    );
  }

  const kept = cached(url, now());
  if (kept) return answer(kept, offset, question, deps, true);

  const started = performance.now();
  let response: Response;
  try {
    response = await (deps.fetch ?? fetch)(url, {
      method: 'GET',
      credentials: 'omit',
      redirect: 'follow',
      headers: { accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,application/json;q=0.8,*/*;q=0.5' },
      signal: AbortSignal.any([deps.signal, AbortSignal.timeout(READ_TIMEOUT_MS)]),
    });
  } catch (error) {
    if (deps.signal.aborted) return fail('CANCELLED', 'The read was cancelled.');
    const timedOut = (error as Error)?.name === 'TimeoutError';
    return fail(
      'FETCH_FAILED',
      timedOut
        ? `${site} did not answer within ${READ_TIMEOUT_MS / 1000} s. Navigate a tab to ${url} if you still need it.`
        : `The request to ${site} failed (${(error as Error)?.message ?? 'network error'}). Navigate a tab to ${url} if you still need it.`,
    );
  }
  const finalUrl = response.url || url;
  if (!allowed(finalUrl, deps.blockedSites())) {
    await response.body?.cancel().catch(() => undefined);
    return fail('URL_NOT_ALLOWED', `${url} redirected to ${finalUrl}, which Wren may not read.`);
  }
  const contentType = response.headers.get('content-type') ?? '';
  const charset = /charset=([^;]+)/i.exec(contentType)?.[1]?.trim() ?? 'utf-8';
  const { body, cut } = await readBody(response, charset).catch(() => ({ body: '', cut: false }));
  const headers: Record<string, string> = {};
  response.headers.forEach((value, name) => (headers[name.toLowerCase()] = value));
  const judged = judgeFetched({ url, finalUrl, status: response.status, contentType, headers, body });
  const ms = Math.round(performance.now() - started);

  if (judged.kind === 'needs-tab') {
    await routes.set(r => learn(r, site, { route: 'tab', reason: judged.reason, detail: judged.detail }, now()));
    return fail(
      'NEEDS_TAB',
      `${site} needs the browser: ${judged.detail}. Wren will remember this for ${site}. Navigate a tab to ${url} instead.`,
    );
  }
  if (judged.kind === 'error') return fail('NOT_READABLE', `${url} could not be read this way: ${judged.detail}.`);

  await routes.set(r => learn(r, site, { route: 'fetch', detail: 'public pages read without a tab' }, now()));
  const full = judged.title ? `# ${judged.title}\n\n${judged.text}` : judged.text;
  const page: ReadPage = { at: now(), finalUrl, status: response.status, cut, full, ms };
  keep(url, page);
  return answer(page, offset, question, deps, false);
}

/** The result for a read page: the fast model's answer to the question, or a part of the text. */
async function answer(
  page: ReadPage,
  offset: number,
  question: string,
  deps: ReadUrlDeps,
  fromCache: boolean,
): Promise<ToolText> {
  const { finalUrl, full, cut } = page;
  const how = fromCache
    ? 'from the text read a moment ago, without a new request'
    : `read without a tab or cookies in ${page.ms} ms`;
  const head = `read_url · ${finalUrl} · ${page.status} · ${how}`;
  const site = siteOf(finalUrl);
  if (question && deps.extract && full.trim()) {
    const given = full.slice(0, EXTRACT_CHARS);
    const said = await deps
      .extract(
        { question, url: finalUrl, page: deps.wrap(given, { site }) },
        AbortSignal.any([deps.signal, AbortSignal.timeout(EXTRACT_TIMEOUT_MS)]),
      )
      .catch(() => '');
    if (said.trim()) {
      return {
        text: [
          head,
          `The fast model answered the question from ${given.length} of the page's ${full.length} characters. Read without question for the text itself.`,
          deps.wrap(said.trim(), { site }),
        ].join('\n'),
        isError: false,
      };
    }
  }
  const part = full.slice(offset, offset + PART_CHARS);
  const end = offset + part.length;
  const lines = [
    head,
    `${full.length} characters${cut ? ` (the page was cut at ${READ_MAX_BYTES / 1024 / 1024} MB)` : ''}; this part: ${offset}–${end}.${
      end < full.length ? ` Pass offset ${end} to read on.` : ''
    }`,
  ];
  if (!part.trim()) lines.push(offset ? 'Nothing after this offset.' : 'The page has no text.');
  else lines.push(deps.wrap(part, { site }));
  return { text: lines.join('\n'), isError: false };
}
