// Discover: what can be added. Skills from skill repositories (folders with SKILL.md), connectors from the public MCP
// Registry, plugins from plugin marketplaces (`.claude-plugin/marketplace.json`).
import { label, listTree, parseGitHub, pool, rawText } from './github';
import type { GitHubRef } from './github';
import { parseSkillMd } from './skill-md';
import type { Marketplace } from './types';

export interface CatalogSkill {
  key: string;
  name: string;
  description: string;
  repo: string;
  location: GitHubRef;
}

export interface CatalogConnector {
  key: string;
  name: string;
  title: string;
  description: string;
  icon?: string;
  website?: string;
  remote?: {
    transport: 'http' | 'sse';
    url: string;
    headers: Array<{ name: string; description?: string; secret?: boolean; required?: boolean }>;
  };
  local?: {
    command: string;
    args: string[];
    env: Array<{ name: string; description?: string; secret?: boolean; required?: boolean }>;
  };
}

export interface CatalogPlugin {
  key: string;
  name: string;
  description: string;
  author?: string;
  category?: string;
  marketplace: string;
  /** Where the plugin's files are, or null when its source is not on GitHub. */
  location: GitHubRef | null;
  homepage?: string;
}

const SKILL_TTL = 6 * 60 * 60 * 1000;

async function sessionCache<T>(key: string, ttl: number, load: () => Promise<T>): Promise<T> {
  try {
    const hit = (await chrome.storage.session.get(key))[key] as { at: number; value: T } | undefined;
    if (hit && Date.now() - hit.at < ttl) return hit.value;
  } catch {
    // No session storage (tests).
  }
  const value = await load();
  try {
    await chrome.storage.session.set({ [key]: { at: Date.now(), value } });
  } catch {
    // Too large: not cached.
  }
  return value;
}

/** The skills of a repository: every SKILL.md, with its name and description read from the front matter. */
export async function listRepoSkills(location: string): Promise<CatalogSkill[]> {
  const r = parseGitHub(location);
  if (!r) throw new Error(`Not a GitHub repository: ${location}`);
  return sessionCache(`discover.skills.${location}`, SKILL_TTL, async () => {
    const prefix = r.path ? `${r.path}/` : '';
    const paths = (await listTree(r))
      .filter(e => e.type === 'blob' && e.path.startsWith(prefix) && /(^|\/)SKILL\.md$/.test(e.path))
      .map(e => e.path)
      .slice(0, 120);
    const found = await pool(paths, 8, async (path): Promise<CatalogSkill | null> => {
      const folder = path.slice(0, path.lastIndexOf('/'));
      try {
        const parsed = parseSkillMd(await rawText(r, path), folder.split('/').pop());
        if (!parsed) return null;
        return {
          key: `${label(r)}:${folder}`,
          name: parsed.name,
          description: parsed.description,
          repo: `${r.owner}/${r.repo}`,
          location: { ...r, path: folder || undefined },
        };
      } catch {
        return null;
      }
    });
    return found.filter((s): s is CatalogSkill => !!s);
  });
}

interface RegistryServer {
  name: string;
  title?: string;
  description?: string;
  websiteUrl?: string;
  icons?: Array<{ src: string; mimeType?: string }>;
  remotes?: Array<{
    type: string;
    url: string;
    headers?: Array<{ name: string; description?: string; isSecret?: boolean; isRequired?: boolean }>;
  }>;
  packages?: Array<{
    registryType?: string;
    identifier?: string;
    version?: string;
    runtimeHint?: string;
    transport?: { type?: string };
    environmentVariables?: Array<{ name: string; description?: string; isSecret?: boolean; isRequired?: boolean }>;
  }>;
}

function prettyName(name: string): string {
  const last = name.split('/').pop() ?? name;
  return last
    .replace(/^(mcp-server-|server-|mcp-)/, '')
    .replace(/[-_]mcp$/, '')
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, c => c.toUpperCase());
}

function fromRegistry(s: RegistryServer): CatalogConnector | null {
  const remote = s.remotes?.find(r => (r.type === 'streamable-http' || r.type === 'sse') && !/\{/.test(r.url));
  const pkg = s.packages?.find(
    p =>
      (p.registryType === 'npm' || p.registryType === 'pypi') &&
      p.identifier &&
      (p.transport?.type ?? 'stdio') === 'stdio',
  );
  if (!remote && !pkg) return null;
  const icon = s.icons?.find(i => /^https:/.test(i.src))?.src;
  return {
    key: s.name,
    name: s.name,
    title: s.title || prettyName(s.name),
    description: s.description ?? '',
    icon,
    website: s.websiteUrl,
    remote: remote
      ? {
          transport: remote.type === 'sse' ? 'sse' : 'http',
          url: remote.url,
          headers: (remote.headers ?? []).map(h => ({
            name: h.name,
            description: h.description,
            secret: h.isSecret,
            required: h.isRequired,
          })),
        }
      : undefined,
    local: pkg
      ? {
          command: pkg.registryType === 'pypi' ? 'uvx' : 'npx',
          args: pkg.registryType === 'pypi' ? [pkg.identifier!] : ['-y', pkg.identifier!],
          env: (pkg.environmentVariables ?? []).map(e => ({
            name: e.name,
            description: e.description,
            secret: e.isSecret,
            required: e.isRequired,
          })),
        }
      : undefined,
  };
}

/** A page of the MCP Registry's latest servers that can be added, optionally matching a search. */
export async function searchRegistry(
  search: string,
  cursor?: string,
): Promise<{ servers: CatalogConnector[]; next?: string }> {
  const params = new URLSearchParams({ limit: '60', version: 'latest' });
  if (search.trim()) params.set('search', search.trim());
  if (cursor) params.set('cursor', cursor);
  return sessionCache(`discover.registry.${params}`, 30 * 60 * 1000, async () => {
    const res = await fetch(`https://registry.modelcontextprotocol.io/v0/servers?${params}`);
    if (!res.ok) throw new Error(`The MCP Registry did not answer (${res.status}).`);
    const data = (await res.json()) as {
      servers?: Array<{ server: RegistryServer }>;
      metadata?: { nextCursor?: string };
    };
    const seen = new Set<string>();
    const servers = (data.servers ?? [])
      .map(e => fromRegistry(e.server))
      .filter((s): s is CatalogConnector => !!s && !seen.has(s.key) && !!seen.add(s.key));
    return { servers, next: data.metadata?.nextCursor };
  });
}

interface MarketplaceJson {
  name?: string;
  plugins?: Array<{
    name: string;
    description?: string;
    category?: string;
    homepage?: string;
    author?: { name?: string } | string;
    source?: string | { source?: string; repo?: string; url?: string; path?: string; ref?: string };
  }>;
}

function resolveSource(
  source: NonNullable<MarketplaceJson['plugins']>[number]['source'],
  home: GitHubRef | null,
): GitHubRef | null {
  if (typeof source === 'string') {
    if (!home) return parseGitHub(source);
    const path = source.replace(/^\.\//, '').replace(/\/+$/, '');
    return { ...home, path: [home.path, path].filter(Boolean).join('/') || undefined };
  }
  if (!source) return null;
  const base = source.repo ? parseGitHub(source.repo) : source.url ? parseGitHub(source.url) : null;
  if (!base) return null;
  return { ...base, ref: source.ref ?? base.ref, path: source.path?.replace(/^\.\//, '') || base.path };
}

/** The plugins a marketplace lists. */
export async function listMarketplace(m: Marketplace): Promise<{ name: string; plugins: CatalogPlugin[] }> {
  return sessionCache(`discover.market.${m.location}`, SKILL_TTL, async () => {
    let json: MarketplaceJson;
    let home: GitHubRef | null = null;
    if (/^https?:\/\/.*\.json(\?.*)?$/i.test(m.location)) {
      const res = await fetch(m.location);
      if (!res.ok) throw new Error(`Could not read ${m.location} (${res.status}).`);
      json = (await res.json()) as MarketplaceJson;
    } else {
      home = parseGitHub(m.location);
      if (!home) throw new Error(`Not a marketplace: ${m.location}`);
      const root = { ...home, path: undefined };
      const file = [home.path, '.claude-plugin/marketplace.json'].filter(Boolean).join('/');
      json = JSON.parse(await rawText(root, file)) as MarketplaceJson;
      home = root;
    }
    const name = json.name ?? m.name ?? m.location;
    const plugins = (json.plugins ?? []).map(p => ({
      key: `${m.location}:${p.name}`,
      name: p.name,
      description: p.description ?? '',
      author: typeof p.author === 'string' ? p.author : p.author?.name,
      category: p.category,
      marketplace: name,
      location: resolveSource(p.source, home),
      homepage: p.homepage,
    }));
    return { name, plugins };
  });
}
