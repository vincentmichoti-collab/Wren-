// Customize: skills, connectors and plugins. Everything here is plain data kept in chrome.storage.local; secrets
// (connector headers, environment values and OAuth tokens) sit under a key of their own and are never exported.

/** What a connector tool may do without the user: run, ask first, or never run. */
export type ToolPolicy = 'allow' | 'ask' | 'block';

export type SourceKind = 'created' | 'upload' | 'github' | 'url' | 'catalog' | 'plugin' | 'marketplace' | 'registry';

export interface Source {
  kind: SourceKind;
  /** Where it came from: a repository, a URL, a registry entry. */
  url?: string;
  /** For items a plugin installed: the plugin's id. */
  pluginId?: string;
  /** A display line, such as "anthropics/skills" or "MCP Registry". */
  label?: string;
}

/** An Agent Skills skill: `SKILL.md` front matter (name, description) and its body, with small text files beside it. */
export interface Skill {
  id: string;
  /** Lowercase letters, digits and hyphens. */
  name: string;
  description: string;
  /** The body of SKILL.md, after the front matter. */
  body: string;
  /** Other text files of the skill folder, by path relative to the folder (references, templates). */
  files: Record<string, string>;
  enabled: boolean;
  source: Source;
  installedAt: string;
  updatedAt: string;
}

export interface RemoteConfig {
  transport: 'http' | 'sse';
  url: string;
  /** Header names; their values are secrets. */
  headerNames?: string[];
}

export interface LocalConfig {
  transport: 'stdio';
  command: string;
  args: string[];
  /** Environment variable names; their values are secrets. */
  envNames?: string[];
}

export type ConnectorConfig = RemoteConfig | LocalConfig;

/** A tool a connector offers, as it last listed it. */
export interface ConnectorTool {
  name: string;
  title?: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  /** From the server's annotations: it does not change anything. */
  readOnly?: boolean;
  /** From the server's annotations: it may delete or overwrite. */
  destructive?: boolean;
}

/** A connector: an MCP server, remote (Streamable HTTP or SSE) or local (a command, through the companion app). */
export interface Connector {
  id: string;
  name: string;
  description: string;
  /** An image URL, or none for the letter tile. */
  icon?: string;
  config: ConnectorConfig;
  enabled: boolean;
  source: Source;
  /** Per-tool choices; a tool with no choice follows the default: read-only tools run, others follow the mode. */
  toolPolicies: Record<string, ToolPolicy>;
  /** The tools as last listed, so the settings page and the agent have them without connecting first. */
  tools: ConnectorTool[];
  installedAt: string;
  updatedAt: string;
}

/** A plugin: a bundle of skills, connectors and shortcuts, installed and switched as one. */
export interface Plugin {
  id: string;
  name: string;
  description: string;
  version?: string;
  author?: string;
  icon?: string;
  enabled: boolean;
  source: Source;
  skillIds: string[];
  connectorIds: string[];
  /** Shortcut ids in the shortcuts store. */
  shortcutIds: string[];
  installedAt: string;
  updatedAt: string;
}

/** A plugin marketplace: a repository with `.claude-plugin/marketplace.json`, or a URL to such a file. */
export interface Marketplace {
  id: string;
  /** owner/repo, owner/repo@ref, or an https URL to a marketplace.json. */
  location: string;
  name?: string;
}

export interface CustomizeState {
  version: 1;
  skills: Skill[];
  connectors: Connector[];
  plugins: Plugin[];
  marketplaces: Marketplace[];
  /** Repositories (owner/repo or owner/repo@ref) whose `skills/` folders Discover lists. */
  skillRepos: string[];
}

export interface ConnectorSecrets {
  headers?: Record<string, string>;
  env?: Record<string, string>;
  oauth?: {
    tokens?: Record<string, unknown>;
    client?: Record<string, unknown>;
    /** Left by an older version: the verifier of a sign-in in progress. */
    verifier?: string;
    /** The sign-in in progress, kept so a restart between the sign-in window and the token request finishes it. */
    pending?: PendingSignIn;
    discovery?: Record<string, unknown>;
  };
}

export interface PendingSignIn {
  state: string;
  verifier?: string;
  /** The code, once the sign-in window gave it back. */
  code?: string;
  /** The transport the sign-in started on. */
  via?: 'http' | 'sse';
  startedAt: number;
}

/**
 * Where a connector stands: connected; connecting; needs the user to sign in; an error the server or the companion app
 * gave (with the reason); or unreachable (no answer, a network failure or a timeout).
 */
export type ConnectorState = 'connected' | 'connecting' | 'needs-auth' | 'error' | 'unreachable' | 'off';

export interface ConnectorStatus {
  state: ConnectorState;
  error?: string;
  checkedAt: string;
  /** The remote transport that worked last, tried first next time. */
  via?: 'http' | 'sse';
  /** When the tool list was last read from the server, and how long the server said it stays fresh. */
  listedAt?: string;
  ttlMs?: number;
}

export const DEFAULT_MARKETPLACES: Marketplace[] = [
  { id: 'official', location: 'anthropics/claude-plugins-official', name: 'Plugin directory' },
];

export const DEFAULT_SKILL_REPOS = ['anthropics/skills'];

export const EMPTY_STATE: CustomizeState = {
  version: 1,
  skills: [],
  connectors: [],
  plugins: [],
  marketplaces: DEFAULT_MARKETPLACES,
  skillRepos: DEFAULT_SKILL_REPOS,
};
