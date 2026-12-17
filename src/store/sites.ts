// The site store: what Wren has learned about reading each site. A site whose pages came back readable over a plain
// request is "fetch"; one that showed a sign-in wall, a bot check or an empty page without JavaScript is "tab", with
// the reason. read_url asks the store first, so a site known to need the browser costs no request at all. A learned
// "tab" expires a week after it was learned and is tried again; a refusal from the store counts the hit but does not
// restart that week. A route the user pinned in Settings never expires.
import { createStorage } from './storage';

export type SiteRouteKind = 'fetch' | 'tab';
export type SiteTabReason = 'sign-in' | 'bot-check' | 'needs-javascript' | 'user';

export interface SiteRoute {
  route: SiteRouteKind;
  /** For "tab": why. */
  reason?: SiteTabReason;
  /** Plain words shown in Settings and to the agent. */
  detail: string;
  /** When it was last learned or used: the least recently used sites are dropped first. */
  at: number;
  /** When a request last found this route; a learned "tab" expires from here. Older entries have only `at`. */
  learnedAt?: number;
  /** Reads that took this route. */
  hits: number;
  /** Set by the user in Settings: kept until they change it. */
  pinned?: boolean;
}

export type SiteRoutes = Record<string, SiteRoute>;

/** How long a learned "tab" holds before the site is tried over a plain request again. */
export const TAB_ROUTE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** The most sites kept; the least recently used go first. */
export const MAX_SITES = 500;

export const siteRoutesStorage = createStorage<SiteRoutes>('nb.siteRoutes', {}, { liveUpdate: true });

/** The route to use for a site now: a pinned or fresh entry, else none (try a plain request). */
export function routeFor(routes: SiteRoutes, site: string, now: number): SiteRoute | null {
  const entry = routes[site];
  if (!entry) return null;
  if (entry.pinned) return entry;
  if (entry.route === 'tab' && now - (entry.learnedAt ?? entry.at) > TAB_ROUTE_TTL_MS) return null;
  return entry;
}

/** Records what a read found. A pinned entry only counts the hit. Keeps the store within MAX_SITES. */
export function learn(
  routes: SiteRoutes,
  site: string,
  found: { route: SiteRouteKind; reason?: SiteTabReason; detail: string },
  now: number,
): SiteRoutes {
  const before = routes[site];
  const next: SiteRoutes = { ...routes };
  next[site] = before?.pinned
    ? { ...before, at: now, hits: before.hits + 1 }
    : { ...found, at: now, learnedAt: now, hits: (before?.hits ?? 0) + 1 };
  const sites = Object.keys(next);
  if (sites.length > MAX_SITES) {
    const oldest = sites
      .filter(s => !next[s].pinned)
      .sort((a, b) => next[a].at - next[b].at)
      .slice(0, sites.length - MAX_SITES);
    for (const s of oldest) delete next[s];
  }
  return next;
}

/**
 * A read that took a known route without a request: the hit is counted and the site is marked as recently used, but
 * the route's age is kept, so a "tab" learned once still expires on time however often it is used.
 */
export function touch(routes: SiteRoutes, site: string, now: number): SiteRoutes {
  const before = routes[site];
  if (!before) return routes;
  return { ...routes, [site]: { ...before, at: now, learnedAt: before.learnedAt ?? before.at, hits: before.hits + 1 } };
}

/** The user's choice in Settings: always use the browser for a site, or forget what was learned. */
export function pinToTab(routes: SiteRoutes, site: string, now: number): SiteRoutes {
  return {
    ...routes,
    [site]: {
      route: 'tab',
      reason: 'user',
      detail: 'you chose to always use the browser',
      at: now,
      hits: 0,
      pinned: true,
    },
  };
}

export function forget(routes: SiteRoutes, site: string): SiteRoutes {
  const next = { ...routes };
  delete next[site];
  return next;
}
