import { describe, expect, it } from 'vitest';
import { formatResults, parseResults, search, searchOnce, searchRequest, SNIPPET_CHARS } from '../search';
import type { SearchConfig } from '../search';

function fakeFetch(answer: (url: string, body: unknown) => { status?: number; json: unknown }) {
  const calls: Array<{ url: string; init: RequestInit; body: unknown }> = [];
  const fn = (async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    calls.push({ url, init, body });
    const a = answer(url, body);
    return new Response(JSON.stringify(a.json), { status: a.status ?? 200 });
  }) as unknown as typeof fetch;
  return { fn, calls };
}

describe('searchRequest', () => {
  it('sends each provider its own shape, with the key in its own header', () => {
    const exa = searchRequest({ provider: 'exa', apiKey: 'k1' }, 'q', 3);
    expect(exa.url).toBe('https://api.exa.ai/search');
    expect(exa.headers['x-api-key']).toBe('k1');
    expect(exa.body).toMatchObject({ query: 'q', numResults: 3 });
    const parallel = searchRequest({ provider: 'parallel', apiKey: 'k2' }, 'q', 3);
    expect(parallel.url).toBe('https://api.parallel.ai/v1beta/search');
    expect(parallel.body).toMatchObject({ objective: 'q', search_queries: ['q'], max_results: 3 });
    const pplx = searchRequest({ provider: 'perplexity', apiKey: 'k3', baseUrl: 'http://localhost:8787/' }, 'q', 3);
    expect(pplx.url).toBe('http://localhost:8787/search');
    expect(pplx.headers.authorization).toBe('Bearer k3');
  });
});

describe('parseResults', () => {
  it('reads each provider into the same short list, dropping results without a web address', () => {
    expect(
      parseResults('exa', {
        results: [{ title: 'A', url: 'https://a.example', publishedDate: '2026-01-02T00:00:00Z', text: 'alpha  text' }],
      }),
    ).toEqual([{ title: 'A', url: 'https://a.example', date: '2026-01-02', snippet: 'alpha text' }]);
    expect(
      parseResults('parallel', { results: [{ title: 'B', url: 'https://b.example', excerpts: ['one', 'two'] }] }),
    ).toEqual([{ title: 'B', url: 'https://b.example', snippet: 'one … two' }]);
    expect(
      parseResults('perplexity', {
        results: [
          { title: 'C', url: 'https://c.example', snippet: 'gamma', date: '2026-03-04' },
          { title: 'D', url: 'javascript:alert(1)', snippet: 'x' },
        ],
      }),
    ).toEqual([{ title: 'C', url: 'https://c.example', date: '2026-03-04', snippet: 'gamma' }]);
    expect(parseResults('exa', { nothing: true })).toEqual([]);
  });

  it('cuts long snippets', () => {
    const [r] = parseResults('perplexity', {
      results: [{ title: 'L', url: 'https://l.example', snippet: 'x'.repeat(5000) }],
    });
    expect(r.snippet.length).toBe(SNIPPET_CHARS);
  });
});

describe('search', () => {
  const config: SearchConfig = { provider: 'perplexity', apiKey: 'sk-secret-123', baseUrl: 'http://localhost:8787' };

  it('runs the queries at once, drops duplicates, and keeps a failed query from failing the others', async () => {
    const { fn, calls } = fakeFetch((_url, body) => {
      const q = (body as { query: string }).query;
      if (q === 'bad') return { status: 401, json: {} };
      return { json: { results: [{ title: q.toUpperCase(), url: `https://${q}.example`, snippet: q }] } };
    });
    const groups = await search(config, ['one', ' one ', 'bad', 'two', ''], { fetch: fn });
    expect(calls.map(c => (c.body as { query: string }).query)).toEqual(['one', 'bad', 'two']);
    expect(calls.every(c => c.init.credentials === 'omit')).toBe(true);
    expect(groups[0]).toEqual({
      query: 'one',
      results: [{ title: 'ONE', url: 'https://one.example', snippet: 'one' }],
    });
    expect(groups[1].error).toMatch(/key was refused/);
    const text = formatResults(groups);
    expect(text).toContain('## one\n1. ONE — https://one.example');
    expect(text).toContain('## bad\nerror:');
    expect(text).not.toContain('sk-secret-123');
  });

  it('keeps at most the limit asked for', async () => {
    const many = Array.from({ length: 8 }, (_, i) => ({ title: `T${i}`, url: `https://t${i}.example`, snippet: 's' }));
    const { fn } = fakeFetch(() => ({ json: { results: many } }));
    expect(await searchOnce(config, 'q', { fetch: fn, limit: 3 })).toHaveLength(3);
  });

  it('says a query that found nothing', () => {
    expect(formatResults([{ query: 'q', results: [] }])).toBe('## q\nNo results.');
  });
});
