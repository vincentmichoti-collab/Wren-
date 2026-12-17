// Turning files into skills, connectors and plugin bundles. The input is a flat file set (path → text), whatever it came
// from: a zip, a folder the user picked, or a GitHub folder. The layouts read are the Agent Skills one (a folder with
// SKILL.md) and the Claude Code plugin one (.claude-plugin/plugin.json, skills/, commands/, .mcp.json).
import { strFromU8, unzipSync } from 'fflate';
import { parseFrontMatter, parseSkillMd, toSkillName } from './skill-md';
import { listTree, pool, rawText } from './github';
import type { GitHubRef } from './github';
import type { Connector, ConnectorConfig, ConnectorSecrets, Skill, Source } from './types';

export type FileSet = Record<string, string>;

const TEXT =
  /\.(md|mdx|txt|json|jsonc|ya?ml|toml|csv|tsv|xml|html?|css|js|mjs|cjs|ts|tsx|py|sh|ps1|rb|go|rs|sql|ini|cfg|env\.example)$/i;
const FILE_MAX = 200_000;
const SKILL_FILES_MAX = 1_500_000;
const GITHUB_FILES_MAX = 200;

export function isTextPath(path: string): boolean {
  const base = path.split('/').pop() ?? '';
  return TEXT.test(base) || /^(LICENSE|README|SKILL)(\.\w+)?$/i.test(base) || base === '.mcp.json';
}

/** The text files of a zip, with a single top-level folder (as GitHub's archives have) removed. */
export function filesFromZip(bytes: Uint8Array): FileSet {
  const entries = unzipSync(bytes, { filter: f => !f.name.endsWith('/') && f.originalSize <= FILE_MAX });
  const files: FileSet = {};
  for (const [path, data] of Object.entries(entries)) {
    if (path.startsWith('__MACOSX/') || !isTextPath(path)) continue;
    files[path.replace(/\\/g, '/')] = strFromU8(data);
  }
  return stripCommonRoot(files);
}

export function stripCommonRoot(files: FileSet): FileSet {
  const paths = Object.keys(files);
  if (!paths.length) return files;
  const first = paths[0].split('/')[0];
  if (!paths.every(p => p.includes('/') && p.split('/')[0] === first)) return files;
  // Keep the root when the files are a single skill folder itself: its name is the skill's.
  if (paths.some(p => p === `${first}/SKILL.md`)) return files;
  return Object.fromEntries(Object.entries(files).map(([p, t]) => [p.slice(first.length + 1), t]));
}

/** The text files of a GitHub folder (or the whole repository), at most GITHUB_FILES_MAX. */
export async function filesFromGitHub(r: GitHubRef): Promise<FileSet> {
  const prefix = r.path ? `${r.path}/` : '';
  const entries = (await listTree(r)).filter(
    e => e.type === 'blob' && e.path.startsWith(prefix) && isTextPath(e.path) && (e.size ?? 0) <= FILE_MAX,
  );
  if (!entries.length) throw new Error(`Nothing readable at ${r.owner}/${r.repo}${r.path ? `/${r.path}` : ''}.`);
  const chosen = entries.slice(0, GITHUB_FILES_MAX);
  const texts = await pool(chosen, 8, e => rawText(r, e.path));
  // Paths relative to the folder; a skill folder keeps its own name, which names the skill when SKILL.md has none.
  const isSkillFolder = !!r.path && entries.some(x => x.path === `${r.path}/SKILL.md`);
  const keep = isSkillFolder ? `${r.path!.split('/').pop()}/` : '';
  const files: FileSet = {};
  chosen.forEach((e, i) => {
    files[keep + e.path.slice(prefix.length)] = texts[i];
  });
  return files;
}

function dirname(path: string): string {
  const i = path.lastIndexOf('/');
  return i < 0 ? '' : path.slice(0, i);
}

/** Every skill in a file set: each folder with a SKILL.md, with the text files under it. */
export function skillsFromFiles(files: FileSet, source: Source, nowIso: string, id: () => string): Skill[] {
  const skillFiles = Object.keys(files).filter(p => /(^|\/)SKILL\.md$/i.test(p));
  return skillFiles.flatMap(path => {
    const folder = dirname(path);
    const parsed = parseSkillMd(files[path], folder.split('/').pop() || 'skill');
    if (!parsed) return [];
    const extra: Record<string, string> = {};
    let total = 0;
    const others = skillFiles.filter(p => p !== path).map(dirname);
    for (const [p, text] of Object.entries(files)) {
      if (p === path || (folder && !p.startsWith(`${folder}/`))) continue;
      // Files of a nested skill belong to it.
      if (others.some(o => o !== folder && o.startsWith(folder ? `${folder}/` : '') && p.startsWith(`${o}/`))) continue;
      if (!folder && p.includes('/') && others.length) continue;
      total += text.length;
      if (total > SKILL_FILES_MAX) break;
      extra[folder ? p.slice(folder.length + 1) : p] = text;
    }
    return [
      {
        id: id(),
        name: parsed.name,
        description: parsed.description,
        body: parsed.body,
        files: extra,
        enabled: true,
        source,
        installedAt: nowIso,
        updatedAt: nowIso,
      } satisfies Skill,
    ];
  });
}

/** An MCP server entry, as `.mcp.json`, Claude Desktop's config or a plugin's `mcpServers` write it. */
export interface McpServerEntry {
  type?: string;
  url?: string;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  headers?: Record<string, string>;
}

export interface ConnectorDraft {
  connector: Omit<Connector, 'id' | 'installedAt' | 'updatedAt'>;
  secrets: ConnectorSecrets;
  /** Values the user still has to give: `${VAR}` placeholders and empty values. */
  missing: string[];
}

const PLACEHOLDER = /\$\{([^}]+)\}/;

export function connectorFromEntry(
  name: string,
  entry: McpServerEntry,
  source: Source,
  description = '',
): ConnectorDraft | null {
  const missing: string[] = [];
  const keep = (values: Record<string, string> | undefined) => {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(values ?? {})) {
      if (!v || PLACEHOLDER.test(v)) missing.push(k);
      else out[k] = v;
    }
    return out;
  };
  let config: ConnectorConfig;
  const secrets: ConnectorSecrets = {};
  if (entry.url && !PLACEHOLDER.test(entry.url)) {
    const transport = entry.type === 'sse' ? 'sse' : 'http';
    secrets.headers = keep(entry.headers);
    config = { transport, url: entry.url, headerNames: Object.keys(entry.headers ?? {}) };
  } else if (entry.command) {
    secrets.env = keep(entry.env);
    config = {
      transport: 'stdio',
      command: entry.command,
      args: entry.args ?? [],
      envNames: Object.keys(entry.env ?? {}),
    };
  } else {
    return null;
  }
  return {
    connector: {
      name,
      description,
      config,
      enabled: missing.length === 0,
      source,
      toolPolicies: {},
      tools: [],
    },
    secrets,
    missing,
  };
}

/** Connector drafts from a `.mcp.json`-style object: `{ mcpServers: { name: entry } }` or `{ name: entry }`. */
export function connectorsFromMcpJson(json: unknown, source: Source): ConnectorDraft[] {
  const root = (json ?? {}) as Record<string, unknown>;
  const servers = (root.mcpServers ?? root) as Record<string, McpServerEntry>;
  if (!servers || typeof servers !== 'object') return [];
  return Object.entries(servers).flatMap(([name, entry]) => {
    if (!entry || typeof entry !== 'object') return [];
    const draft = connectorFromEntry(name, entry, source);
    return draft ? [draft] : [];
  });
}

export interface ShortcutDraft {
  name: string;
  description: string;
  text: string;
}

export interface PluginBundle {
  name: string;
  description: string;
  version?: string;
  author?: string;
  skills: Skill[];
  connectors: ConnectorDraft[];
  shortcuts: ShortcutDraft[];
}

function parseJson(text: string | undefined): unknown {
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** A plugin bundle from its files, or null when the files hold no plugin, skill, command or server. */
export function pluginFromFiles(
  files: FileSet,
  source: Source,
  nowIso: string,
  id: () => string,
  fallbackName = 'plugin',
): PluginBundle | null {
  const manifest = (parseJson(files['.claude-plugin/plugin.json']) ?? parseJson(files['plugin.json']) ?? {}) as {
    name?: string;
    description?: string;
    version?: string;
    author?: { name?: string } | string;
    mcpServers?: unknown;
  };
  const name = toSkillName(manifest.name || fallbackName);
  const skills = skillsFromFiles(files, { ...source }, nowIso, id);
  const shortcuts: ShortcutDraft[] = Object.entries(files)
    .filter(([p]) => /^commands\/[^/]+\.md$/i.test(p))
    .map(([p, text]) => {
      const { meta, body } = parseFrontMatter(text);
      return {
        name: toSkillName(p.split('/').pop()!.replace(/\.md$/i, '')),
        description: (meta.description ?? '').slice(0, 1024),
        // Claude Code's $ARGUMENTS has no counterpart: the user types after the shortcut instead.
        text: body.replace(/\$ARGUMENTS/g, '').trim(),
      };
    })
    .filter(s => s.text);
  let mcp: unknown = parseJson(files['.mcp.json']);
  if (typeof manifest.mcpServers === 'object' && manifest.mcpServers) mcp = { mcpServers: manifest.mcpServers };
  else if (typeof manifest.mcpServers === 'string')
    mcp = parseJson(files[manifest.mcpServers.replace(/^\.\//, '')]) ?? mcp;
  const connectors = connectorsFromMcpJson(mcp, source);
  if (!skills.length && !shortcuts.length && !connectors.length) return null;
  return {
    name,
    description: manifest.description ?? skills[0]?.description ?? '',
    version: manifest.version,
    author: typeof manifest.author === 'string' ? manifest.author : manifest.author?.name,
    skills,
    connectors,
    shortcuts,
  };
}
