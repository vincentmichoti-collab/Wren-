import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ResolvedModel } from '@src/agent/run';
import { searchConfigFrom } from '@src/store/search';
import type { SearchConfig } from '@src/web/search';
import { clearTextCache } from '../read-url';

// The helper model, as each research worker and read_url's answer step call it.
const helper = vi.hoisted(() => ({
  prompts: [] as Array<{ system: string; prompt: string }>,
  answer: (prompt: string): string => `Summary of ${prompt.split('\n')[0]}`,
}));
vi.mock('@src/agent/helper', () => ({
  HELPER_RULES: 'rules',
  askHelper: async (_model: unknown, system: string, prompt: string) => {
    helper.prompts.push({ system, prompt });
    return { text: helper.answer(prompt), usage: null };
  },
}));

const { extractWith, MAX_WORKERS, research, webSearch } = await import('../research');

const config: SearchConfig = { provider: 'perplexity', apiKey: 'sk-search', baseUrl: 'https://search.test' };
const wrap = (text: string, source: { site: string } | { attachment: string }) =>
  `<<<page ${'site' in source ? source.site : ''}>>>\n${text}\n<<<end>>>`;
const model = { ref: { providerId: 'p', model: 'fast-model' } } as unknown as ResolvedModel;

const PAGE = (word: string) =>
  `<html><head><title>${word}</title></head><body><main><p>${`All about ${word}. `.repeat(40)}</p></main></body></html>`;

/** A network with the search provider and the pages its results point at. */
function network(options: { refuse?: (query: string) => boolean; walled?: string } = {}) {
  const searches: string[] = [];
  const pages: string[] = [];
  const fn = (async (url: string, init: RequestInit) => {
    if (url === 'https://search.test/search') {
      const query = (JSON.parse(String(init.body)) as { query: string }).query;
      searches.push(query);
      if (options.refuse?.(query)) return new Response('{}', { status: 401 });
      const slug = query.replace(/\W+/g, '-');
      const results = [1, 2, 3, 4].map(i => ({
        title: `${query} ${i}`,
        url: `https://site${i}.test/${slug}`,
        snippet: `snippet ${i} for ${query}`,
      }));
      return new Response(JSON.stringify({ results }), { status: 200 });
    }
    pages.push(url);
    const walled = options.walled && url.includes(options.walled);
    const response = new Response(walled ? 'Not found' : PAGE(url), {
      status: walled ? 404 : 200,
      headers: { 'content-type': 'text/html' },
    });
    Object.defineProperty(response, 'url', { value: url });
    return response;
  }) as unknown as typeof fetch;
  return { fn, searches, pages };
}

const memoryRoutes = () => {
  let routes = {};
  return { get: async () => routes, set: async (u: (p: typeof routes) => typeof routes) => void (routes = u(routes)) };
};

beforeEach(() => {
  helper.prompts = [];
  clearTextCache();
});

describe('webSearch', () => {
  it('runs every query at once and returns the results inside the page boundary, without the key', async () => {
    const net = network();
    const r = await webSearch(
      { queries: ['wren song', 'robin song'] },
      { config, wrap, signal: new AbortController().signal, fetch: net.fn },
    );
    expect(r.isError).toBe(false);
    expect(net.searches).toEqual(['wren song', 'robin song']);
    expect(r.text).toMatch(/^web_search · perplexity · 2 queries in \d+ ms\n<<<page perplexity search>>>/);
    expect(r.text).toContain('## robin song\n1. robin song 1 — https://site1.test/robin-song');
    expect(r.text).not.toContain('sk-search');
  });

  it('is an error only when every query failed, and says why', async () => {
    const net = network({ refuse: () => true });
    const r = await webSearch(
      { queries: ['x'] },
      { config, wrap, signal: new AbortController().signal, fetch: net.fn },
    );
    expect(r.isError).toBe(true);
    expect(r.text).toContain('the key was refused');
    const none = await webSearch({ queries: [] }, { config, wrap, signal: new AbortController().signal });
    expect(none).toMatchObject({ isError: true, text: expect.stringContaining('INVALID_ARGUMENT') });
  });
});

describe('research', () => {
  const deps = (net: ReturnType<typeof network>) => ({
    config,
    wrap,
    signal: new AbortController().signal,
    fetch: net.fn,
    model,
    read: { blockedSites: () => [] as string[], wrap, fetch: net.fn, routes: memoryRoutes() },
  });

  it('runs one worker per question at once: each searches, reads three pages and writes a summary', async () => {
    const net = network();
    const r = await research({ questions: ['What do wrens eat?', 'When do robins sing?'] }, deps(net));
    expect(r.isError).toBe(false);
    expect(net.searches.sort()).toEqual(['What do wrens eat?', 'When do robins sing?']);
    // Three pages per worker, read without a tab.
    expect(net.pages).toHaveLength(6);
    expect(helper.prompts).toHaveLength(2);
    // Each summary is written from its pages, each inside its own boundary.
    const prompt = helper.prompts.find(p => p.prompt.includes('wrens'))!.prompt;
    expect(prompt).toContain('[1] What do wrens eat? 1 — https://site1.test/What-do-wrens-eat-');
    expect(prompt).toContain('<<<page site1.test>>>');
    expect(r.text).toContain('2 workers');
    expect(r.text).toContain('2 answered · summaries by fast-model');
    expect(r.text).toContain('<<<page research worker>>>\nSummary of Question: What do wrens eat?');
    expect(r.text).toContain('Sources: [1] https://site1.test/What-do-wrens-eat-');
  });

  it('keeps at most five workers and drops repeated questions', async () => {
    const net = network();
    const questions = ['a', 'b', 'a', 'c', 'd', 'e', 'f', 'g'];
    await research({ questions }, deps(net));
    expect(net.searches).toHaveLength(MAX_WORKERS);
    expect(new Set(net.searches)).toEqual(new Set(['a', 'b', 'c', 'd', 'e']));
  });

  it('says what a worker could not do, and does not fail the others', async () => {
    const net = network({ refuse: q => q === 'bad', walled: 'site2' });
    const r = await research({ questions: ['good', 'bad'] }, deps(net));
    expect(r.isError).toBe(false);
    expect(r.text).toContain('1 answered');
    expect(r.text).toContain('search failed: the key was refused');
    // A page with no text keeps its snippet.
    expect(r.text).toContain('1 of 3 pages could not be read without a tab');
    expect(helper.prompts[0].prompt).toContain('snippet 2 for good');
  });

  it('falls back to the snippets when the summary could not be written', async () => {
    helper.answer = () => '';
    try {
      const r = await research({ questions: ['q'] }, deps(network()));
      expect(r.text).toContain('the summary could not be written');
      expect(r.text).toContain('[1] snippet 1 for q');
    } finally {
      helper.answer = prompt => `Summary of ${prompt.split('\n')[0]}`;
    }
  });
});

describe('extractWith', () => {
  it('asks the helper model one question about one page', async () => {
    const answer = await extractWith(model)(
      { question: 'Price?', url: 'https://shop.test/p', page: '<<<page shop.test>>>\n€12\n<<<end>>>' },
      new AbortController().signal,
    );
    expect(answer).toBe('Summary of Page: https://shop.test/p');
    expect(helper.prompts[0].prompt).toContain('Question: Price?');
  });
});

describe('searchConfigFrom', () => {
  it('is set up only with a provider and its key', () => {
    expect(searchConfigFrom({ provider: null }, { exa: 'k' })).toBeNull();
    expect(searchConfigFrom({ provider: 'exa' }, { parallel: 'k' })).toBeNull();
    expect(searchConfigFrom({ provider: 'exa' }, { exa: '  ' })).toBeNull();
    expect(searchConfigFrom({ provider: 'exa' }, { exa: ' k ' })).toEqual({ provider: 'exa', apiKey: 'k' });
    expect(
      searchConfigFrom({ provider: 'exa', baseUrls: { exa: 'http://localhost:8787/__search' } }, { exa: 'k' }),
    ).toEqual({ provider: 'exa', apiKey: 'k', baseUrl: 'http://localhost:8787/__search' });
  });
});
