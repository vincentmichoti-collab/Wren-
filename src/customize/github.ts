// Reading public GitHub repositories without a token: one tree listing per repository (the API allows 60 an hour
// without a token, so listings are cached), and file contents from raw.githubusercontent.com, which has no such limit.

export interface GitHubRef {
  owner: string;
  repo: string;
  /** A branch, tag or commit; HEAD (the default branch) when absent. */
  ref?: string;
  /** A folder inside the repository. */
  path?: string;
}

export interface TreeEntry {
  path: string;
  type: 'blob' | 'tree';
  size?: number;
}

/** owner/repo, owner/repo@ref, owner/repo/path, or a github.com URL (repository, tree, blob or .git). */
export function parseGitHub(location: string): GitHubRef | null {
  const text = location.trim();
  let m =
    /^https?:\/\/(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:\/(?:tree|blob)\/([^/]+)(?:\/(.*?))?)?\/?(?:[?#].*)?$/i.exec(
      text,
    );
  if (m) return clean({ owner: m[1], repo: m[2], ref: m[3], path: m[4] });
  m = /^([\w.-]+)\/([\w.-]+?)(?:@([\w.-]+))?(?:\/(.+))?$/.exec(text);
  if (m && !text.includes('://')) return clean({ owner: m[1], repo: m[2], ref: m[3], path: m[4] });
  return null;
}

function clean(r: GitHubRef): GitHubRef {
  const path = r.path?.replace(/^\/+|\/+$/g, '') || undefined;
  return { owner: r.owner, repo: r.repo, ref: r.ref || undefined, path };
}

export function label(r: GitHubRef): string {
  return `${r.owner}/${r.repo}${r.path ? `/${r.path}` : ''}`;
}

export function repoUrl(r: GitHubRef): string {
  return `https://github.com/${r.owner}/${r.repo}${r.path ? `/tree/${r.ref ?? 'HEAD'}/${r.path}` : ''}`;
}

const TTL = 6 * 60 * 60 * 1000;
const memory = new Map<string, { at: number; entries: TreeEntry[] }>();

async function cached(key: string): Promise<TreeEntry[] | null> {
  const hit = memory.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.entries;
  try {
    const stored = (await chrome.storage.session.get(key))[key] as { at: number; entries: TreeEntry[] } | undefined;
    if (stored && Date.now() - stored.at < TTL) {
      memory.set(key, stored);
      return stored.entries;
    }
  } catch {
    // No session storage (tests): memory only.
  }
  return null;
}

/** Every file and folder of a repository at its ref. */
export async function listTree(r: GitHubRef, fetchFn: typeof fetch = fetch): Promise<TreeEntry[]> {
  const ref = r.ref ?? 'HEAD';
  const key = `gh.tree.${r.owner}/${r.repo}@${ref}`;
  const hit = await cached(key);
  if (hit) return hit;
  const res = await fetchFn(
    `https://api.github.com/repos/${r.owner}/${r.repo}/git/trees/${encodeURIComponent(ref)}?recursive=1`,
    { headers: { Accept: 'application/vnd.github+json' } },
  );
  if (res.status === 403 || res.status === 429) {
    throw new Error('GitHub refused the listing for now (its limit is 60 an hour without sign-in). Try again later.');
  }
  if (!res.ok) throw new Error(`GitHub could not list ${r.owner}/${r.repo} (${res.status}).`);
  const data = (await res.json()) as { tree?: Array<{ path: string; type: string; size?: number }> };
  const entries = (data.tree ?? [])
    .filter(e => e.type === 'blob' || e.type === 'tree')
    .map(e => ({ path: e.path, type: e.type as TreeEntry['type'], size: e.size }));
  const value = { at: Date.now(), entries };
  memory.set(key, value);
  try {
    await chrome.storage.session.set({ [key]: value });
  } catch {
    // Too large or no session storage: memory only.
  }
  return entries;
}

export async function rawText(r: GitHubRef, path: string, fetchFn: typeof fetch = fetch): Promise<string> {
  const url = `https://raw.githubusercontent.com/${r.owner}/${r.repo}/${r.ref ?? 'HEAD'}/${path
    .split('/')
    .map(encodeURIComponent)
    .join('/')}`;
  const res = await fetchFn(url);
  if (!res.ok) throw new Error(`Could not read ${path} from ${r.owner}/${r.repo} (${res.status}).`);
  return res.text();
}

/** Runs `work` over `items`, `limit` at a time. */
export async function pool<T, R>(items: T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await work(items[i]);
      }
    }),
  );
  return out;
}
