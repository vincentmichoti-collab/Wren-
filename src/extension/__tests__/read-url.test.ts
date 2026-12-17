import { beforeEach, describe, expect, it } from 'vitest';
import { clearTextCache, PART_CHARS, readUrl, TEXT_CACHE_MS } from '../read-url';
import { TAB_ROUTE_TTL_MS } from '@src/store/sites';
import type { SiteRoutes } from '@src/store/sites';

function memoryRoutes(initial: SiteRoutes = {}) {
  let routes = initial;
  return {
    get: async () => routes,
    set: async (update: (previous: SiteRoutes) => SiteRoutes) => {
      routes = update(routes);
    },
    value: () => routes,
  };
}

function fakeFetch(
  answer: (url: string) => {
    status?: number;
    body: string;
    type?: string;
    finalUrl?: string;
    headers?: Record<string, string>;
  },
) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fn = (async (input: string, init: RequestInit) => {
    calls.push({ url: input, init });
    const a = answer(input);
    const response = new Response(a.body, {
      status: a.status ?? 200,
      headers: { 'content-type': a.type ?? 'text/html; charset=utf-8', ...(a.headers ?? {}) },
    });
    Object.defineProperty(response, 'url', { value: a.finalUrl ?? input });
    return response;
  }) as unknown as typeof fetch;
  return { fn, calls };
}

const deps = (fetchFn: typeof fetch, routes = memoryRoutes(), blocked: string[] = []) => ({
  blockedSites: () => blocked,
  wrap: (text: string, source: { site: string } | { attachment: string }) =>
    `<<<page ${'site' in source ? source.site : ''}>>>\n${text}\n<<<end>>>`,
  signal: new AbortController().signal,
  fetch: fetchFn,
  now: () => 1_000,
  routes,
});

const ARTICLE = `<html><head><title>Docs</title></head><body><main><h1>Install</h1><p>${'Run the installer and follow the steps. '.repeat(20)}</p></main></body></html>`;

describe('readUrl', () => {
  beforeEach(() => clearTextCache());

  it('reads a public page without cookies, wraps it, and learns the site', async () => {
    const net = fakeFetch(() => ({ body: ARTICLE }));
    const routes = memoryRoutes();
    const r = await readUrl({ url: 'https://docs.example/install' }, deps(net.fn, routes));
    expect(r.isError).toBe(false);
    expect(net.calls[0].init.credentials).toBe('omit');
    expect(r.text).toContain('read without a tab or cookies');
    expect(r.text).toContain('<<<page docs.example>>>');
    expect(r.text).toContain('# Install');
    expect(routes.value()['docs.example']).toMatchObject({ route: 'fetch', hits: 1 });
  });

  it('learns that a site needs the browser, and sends the next read to a tab without a request', async () => {
    const net = fakeFetch(() => ({
      status: 403,
      body: '<html><head><title>Just a moment...</title></head></html>',
      headers: { 'cf-mitigated': 'challenge' },
    }));
    const routes = memoryRoutes();
    const first = await readUrl({ url: 'https://shop.example/item/1' }, deps(net.fn, routes));
    expect(first).toMatchObject({ isError: true });
    expect(first.text).toMatch(/^error NEEDS_TAB/);
    expect(routes.value()['shop.example']).toMatchObject({ route: 'tab', reason: 'bot-check' });
    const second = await readUrl({ url: 'https://shop.example/item/2' }, deps(net.fn, routes));
    expect(second.text).toContain('Nothing was requested');
    expect(net.calls).toHaveLength(1);
  });

  it('refuses blocked sites and other schemes, before and after redirects', async () => {
    const net = fakeFetch(url => ({ body: ARTICLE, finalUrl: url.includes('go') ? 'https://blocked.example/x' : url }));
    const blocked = ['blocked.example'];
    expect((await readUrl({ url: 'https://blocked.example/' }, deps(net.fn, memoryRoutes(), blocked))).text).toMatch(
      /URL_NOT_ALLOWED/,
    );
    expect((await readUrl({ url: 'file:///etc/passwd' }, deps(net.fn))).text).toMatch(/URL_NOT_ALLOWED/);
    expect((await readUrl({ url: 'https://ok.example/go' }, deps(net.fn, memoryRoutes(), blocked))).text).toMatch(
      /redirected to https:\/\/blocked\.example\/x/,
    );
    expect(net.calls).toHaveLength(1);
  });

  it('gives long pages in parts, with the offset to read on', async () => {
    const long = `<html><body><main><p>${'word '.repeat(PART_CHARS)}</p></main></body></html>`;
    const net = fakeFetch(() => ({ body: long }));
    const first = await readUrl({ url: 'https://long.example/' }, deps(net.fn));
    const next = /Pass offset (\d+)/.exec(first.text);
    expect(next).not.toBeNull();
    const second = await readUrl({ url: 'https://long.example/', offset: Number(next![1]) }, deps(net.fn));
    expect(second.text).toContain(`this part: ${next![1]}–`);
  });

  it('reports a 404 without learning anything', async () => {
    const net = fakeFetch(() => ({ status: 404, body: 'missing' }));
    const routes = memoryRoutes();
    const r = await readUrl({ url: 'https://docs.example/missing' }, deps(net.fn, routes));
    expect(r.text).toMatch(/NOT_READABLE.*404/s);
    expect(routes.value()).toEqual({});
  });
});

describe('readUrl: reading on, questions and the site store', () => {
  beforeEach(() => clearTextCache());
  const LONG = `<html><head><title>Long</title></head><body><main><p>${'A sentence about installing things. '.repeat(1200)}</p></main></body></html>`;

  it('fetches a long page once: the next part comes from the text it read', async () => {
    const net = fakeFetch(() => ({ body: LONG }));
    const d = deps(net.fn);
    const first = await readUrl({ url: 'https://docs.example/long' }, d);
    const second = await readUrl({ url: 'https://docs.example/long', offset: PART_CHARS }, d);
    expect(net.calls).toHaveLength(1);
    expect(second.isError).toBe(false);
    expect(second.text).toContain('without a new request');
    expect(second.text).toContain(`this part: ${PART_CHARS}–`);
    expect(first.text).not.toContain('without a new request');
  });

  it('fetches again once the kept text is too old', async () => {
    const net = fakeFetch(() => ({ body: LONG }));
    let now = 1_000;
    const d = { ...deps(net.fn), now: () => now };
    await readUrl({ url: 'https://docs.example/long' }, d);
    now += TEXT_CACHE_MS + 1;
    await readUrl({ url: 'https://docs.example/long', offset: PART_CHARS }, d);
    expect(net.calls).toHaveLength(2);
  });

  it('answers a question with the fast model, from the page inside its boundary, and keeps the answer in one too', async () => {
    const net = fakeFetch(() => ({ body: ARTICLE }));
    const asked: Array<{ question: string; page: string }> = [];
    const extract = async (input: { question: string; url: string; page: string }) => {
      asked.push(input);
      return 'Run the installer.';
    };
    const r = await readUrl(
      { url: 'https://docs.example/install', question: 'How do I install it?' },
      {
        ...deps(net.fn),
        extract,
      },
    );
    expect(asked[0].question).toBe('How do I install it?');
    expect(asked[0].page).toMatch(/^<<<page docs.example>>>/);
    expect(r.text).toContain('The fast model answered the question');
    expect(r.text).toContain('<<<page docs.example>>>\nRun the installer.\n<<<end>>>');
    expect(r.text).not.toContain('follow the steps');
  });

  it('gives the page text when there is no fast model, or it could not answer', async () => {
    const net = fakeFetch(() => ({ body: ARTICLE }));
    const plain = await readUrl({ url: 'https://docs.example/install', question: 'How?' }, deps(net.fn));
    expect(plain.text).toContain('follow the steps');
    const failing = await readUrl(
      { url: 'https://docs.example/install', question: 'How?' },
      { ...deps(net.fn), extract: async () => Promise.reject(new Error('down')) },
    );
    expect(failing.isError).toBe(false);
    expect(failing.text).toContain('follow the steps');
  });

  it('lets a learned "tab" expire a week after it was learned, however often it refused a read since', async () => {
    const challenge =
      '<html><head><title>Just a moment...</title></head><body>Checking your browser before accessing. cf-chl</body></html>';
    const net = fakeFetch(() => ({ body: challenge, status: 403 }));
    const routes = memoryRoutes();
    let now = 1_000;
    const d = { ...deps(net.fn, routes), now: () => now };
    await readUrl({ url: 'https://walled.example/a' }, d);
    expect(routes.value()['walled.example']?.route).toBe('tab');
    // Refused from the store every day: each counts a hit, none restarts the week.
    for (let day = 1; day <= 6; day++) {
      now = 1_000 + day * 24 * 3600 * 1000;
      const r = await readUrl({ url: 'https://walled.example/b' }, d);
      expect(r.text).toContain('Nothing was requested');
    }
    expect(net.calls).toHaveLength(1);
    expect(routes.value()['walled.example']).toMatchObject({ hits: 7, learnedAt: 1_000 });
    now = 1_000 + TAB_ROUTE_TTL_MS + 1;
    await readUrl({ url: 'https://walled.example/c' }, d);
    expect(net.calls).toHaveLength(2);
  });
});
