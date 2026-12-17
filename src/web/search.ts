// Web search through a hosted search API the user brings a key for: Exa, Parallel or Perplexity. Each provider is one
// POST that returns ranked results; this file turns each answer into the same short list (title, address, date and a
// snippet), so the agent gets compact results whatever the provider. Several queries in one call run at once.
//
// The key goes only to its provider, in the header that provider asks for, and is never part of what is returned.

export type SearchProviderId = 'exa' | 'parallel' | 'perplexity';

export const SEARCH_PROVIDERS: readonly SearchProviderId[] = ['exa', 'parallel', 'perplexity'];

export interface SearchProviderInfo {
  id: SearchProviderId;
  label: string;
  /** Where requests go; a check can point a provider at the fixture server instead. */
  baseUrl: string;
  /** Where the user gets a key. */
  keyUrl: string;
}

export const SEARCH_PROVIDER_INFO: Record<SearchProviderId, SearchProviderInfo> = {
  exa: { id: 'exa', label: 'Exa', baseUrl: 'https://api.exa.ai', keyUrl: 'https://dashboard.exa.ai/api-keys' },
  parallel: {
    id: 'parallel',
    label: 'Parallel',
    baseUrl: 'https://api.parallel.ai',
    keyUrl: 'https://platform.parallel.ai',
  },
  perplexity: {
    id: 'perplexity',
    label: 'Perplexity',
    baseUrl: 'https://api.perplexity.ai',
    keyUrl: 'https://www.perplexity.ai/account/api/keys',
  },
};

export interface SearchResult {
  title: string;
  url: string;
  date?: string;
  snippet: string;
}

export interface SearchConfig {
  provider: SearchProviderId;
  apiKey: string;
  /** Overrides the provider's address; only the checks set it. */
  baseUrl?: string;
}

export interface SearchOptions {
  /** Results per query. */
  limit?: number;
  signal?: AbortSignal;
  fetch?: typeof fetch;
}

/** A search call's time budget, per request. */
export const SEARCH_TIMEOUT_MS = 10_000;
/** Snippet length per result, so a call's results stay a few thousand characters. */
export const SNIPPET_CHARS = 400;
export const DEFAULT_RESULTS = 5;
export const MAX_RESULTS = 10;
export const MAX_QUERIES = 5;

export class SearchError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

const squash = (text: unknown): string =>
  typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : Array.isArray(text) ? squash(text.join(' … ')) : '';

const clip = (text: string, max = SNIPPET_CHARS) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);

/** The request one provider gets for one query. */
export function searchRequest(
  config: SearchConfig,
  query: string,
  limit: number,
): { url: string; headers: Record<string, string>; body: unknown } {
  const base = (config.baseUrl || SEARCH_PROVIDER_INFO[config.provider].baseUrl).replace(/\/+$/, '');
  const json = { 'content-type': 'application/json' };
  switch (config.provider) {
    case 'exa':
      return {
        url: `${base}/search`,
        headers: { ...json, 'x-api-key': config.apiKey },
        body: { query, numResults: limit, contents: { text: { maxCharacters: SNIPPET_CHARS * 2 } } },
      };
    case 'parallel':
      return {
        url: `${base}/v1beta/search`,
        headers: { ...json, 'x-api-key': config.apiKey },
        body: {
          objective: query,
          search_queries: [query],
          max_results: limit,
          max_chars_per_result: SNIPPET_CHARS * 3,
        },
      };
    case 'perplexity':
      return {
        url: `${base}/search`,
        headers: { ...json, authorization: `Bearer ${config.apiKey}` },
        body: { query, max_results: limit },
      };
  }
}

/** One provider's answer as the common list. Fields a provider leaves out are left out; nothing is guessed. */
export function parseResults(provider: SearchProviderId, body: unknown): SearchResult[] {
  const results = (body as { results?: unknown })?.results;
  if (!Array.isArray(results)) return [];
  const out: SearchResult[] = [];
  for (const r of results as Array<Record<string, unknown>>) {
    const url = typeof r.url === 'string' ? r.url : '';
    if (!/^https?:\/\//i.test(url)) continue;
    const snippet =
      provider === 'exa'
        ? squash(r.highlights) || squash(r.text) || squash(r.summary)
        : provider === 'parallel'
          ? squash(r.excerpts) || squash(r.excerpt)
          : squash(r.snippet) || squash(r.text);
    const date = r.publishedDate ?? r.publish_date ?? r.date ?? r.last_updated;
    out.push({
      title: clip(squash(r.title) || url, 200),
      url,
      ...(typeof date === 'string' && date ? { date: date.slice(0, 10) } : {}),
      snippet: clip(snippet),
    });
  }
  return out;
}

/** Runs one query. Throws a SearchError with the status on a refusal. */
export async function searchOnce(
  config: SearchConfig,
  query: string,
  options: SearchOptions = {},
): Promise<SearchResult[]> {
  const limit = Math.max(1, Math.min(MAX_RESULTS, options.limit ?? DEFAULT_RESULTS));
  const request = searchRequest(config, query, limit);
  const signals = [AbortSignal.timeout(SEARCH_TIMEOUT_MS), ...(options.signal ? [options.signal] : [])];
  let response: Response;
  try {
    response = await (options.fetch ?? fetch)(request.url, {
      method: 'POST',
      credentials: 'omit',
      headers: request.headers,
      body: JSON.stringify(request.body),
      signal: AbortSignal.any(signals),
    });
  } catch (error) {
    if (options.signal?.aborted) throw new SearchError('The search was cancelled.');
    const timedOut = (error as Error)?.name === 'TimeoutError';
    throw new SearchError(
      timedOut ? `the search did not answer within ${SEARCH_TIMEOUT_MS / 1000} s` : 'the search request failed',
    );
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    const why =
      response.status === 401 || response.status === 403
        ? 'the key was refused; check it in Settings → Research'
        : response.status === 429
          ? 'the provider is rate-limiting this key'
          : `the provider answered ${response.status}`;
    throw new SearchError(why, response.status);
  }
  const body = await response.json().catch(() => null);
  return parseResults(config.provider, body).slice(0, limit);
}

export interface QueryResults {
  query: string;
  results: SearchResult[];
  error?: string;
}

/** Runs up to MAX_QUERIES queries at once; a query that fails says why and does not fail the others. */
export async function search(
  config: SearchConfig,
  queries: string[],
  options: SearchOptions = {},
): Promise<QueryResults[]> {
  const unique = [...new Set(queries.map(q => q.trim()).filter(Boolean))].slice(0, MAX_QUERIES);
  return Promise.all(
    unique.map(query =>
      searchOnce(config, query, options).then(
        results => ({ query, results }),
        (error: unknown) => ({ query, results: [], error: (error as Error)?.message ?? 'the search failed' }),
      ),
    ),
  );
}

/** Results as the short text the model reads: one block per query, one line and a snippet per result. */
export function formatResults(groups: QueryResults[]): string {
  return groups
    .map(g => {
      const head = `## ${g.query}`;
      if (g.error) return `${head}\nerror: ${g.error}`;
      if (!g.results.length) return `${head}\nNo results.`;
      return [
        head,
        ...g.results.map(
          (r, i) =>
            `${i + 1}. ${r.title} — ${r.url}${r.date ? ` (${r.date})` : ''}${r.snippet ? `\n   ${r.snippet}` : ''}`,
        ),
      ].join('\n');
    })
    .join('\n\n');
}
