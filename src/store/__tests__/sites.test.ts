import { describe, expect, it } from 'vitest';
import { forget, learn, MAX_SITES, pinToTab, routeFor, TAB_ROUTE_TTL_MS } from '../sites';
import type { SiteRoutes } from '../sites';

describe('site routes', () => {
  it('learns a route and uses it', () => {
    const routes = learn({}, 'news.example', { route: 'fetch', detail: 'readable' }, 1000);
    expect(routeFor(routes, 'news.example', 2000)).toMatchObject({ route: 'fetch', hits: 1 });
    expect(routeFor(routes, 'other.example', 2000)).toBeNull();
  });

  it('lets a learned "tab" expire after a week, so the site is tried again', () => {
    const routes = learn({}, 'shop.example', { route: 'tab', reason: 'bot-check', detail: 'bot check' }, 0);
    expect(routeFor(routes, 'shop.example', TAB_ROUTE_TTL_MS - 1)?.route).toBe('tab');
    expect(routeFor(routes, 'shop.example', TAB_ROUTE_TTL_MS + 1)).toBeNull();
  });

  it('keeps a pinned route whatever is learned later', () => {
    let routes = pinToTab({}, 'bank.example', 0);
    routes = learn(routes, 'bank.example', { route: 'fetch', detail: 'readable' }, TAB_ROUTE_TTL_MS * 10);
    expect(routeFor(routes, 'bank.example', TAB_ROUTE_TTL_MS * 10)).toMatchObject({
      route: 'tab',
      reason: 'user',
      pinned: true,
      hits: 1,
    });
    expect(forget(routes, 'bank.example')).toEqual({});
  });

  it('drops the least recently used sites beyond the limit, never a pinned one', () => {
    let routes: SiteRoutes = pinToTab({}, 'pinned.example', 0);
    for (let i = 0; i <= MAX_SITES; i++) routes = learn(routes, `s${i}.example`, { route: 'fetch', detail: '' }, i + 1);
    expect(Object.keys(routes)).toHaveLength(MAX_SITES);
    expect(routes['pinned.example']).toBeDefined();
    expect(routes['s0.example']).toBeUndefined();
    expect(routes[`s${MAX_SITES}.example`]).toBeDefined();
  });
});
