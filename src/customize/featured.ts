// A short, hand-picked list of well-known remote MCP servers for the top of Discover → Connectors. Each is the service's
// own public endpoint; services that sign in do so through their own OAuth page. Some services accept only clients they
// have approved: their sign-in then fails, and the card says so.
import type { CatalogConnector } from './discover';

const remote = (
  key: string,
  title: string,
  description: string,
  url: string,
  website: string,
  transport: 'http' | 'sse' = 'http',
): CatalogConnector => ({
  key: `featured:${key}`,
  name: key,
  title,
  description,
  website,
  remote: { transport, url, headers: [] },
});

export interface Collection {
  id: string;
  title: string;
  subtitle: string;
  keys: string[];
}

export const FEATURED: CatalogConnector[] = [
  remote(
    'notion',
    'Notion',
    'Search, read and update pages and databases in your Notion workspace.',
    'https://mcp.notion.com/mcp',
    'https://www.notion.so',
  ),
  remote(
    'linear',
    'Linear',
    'Find, create and update issues, projects and comments.',
    'https://mcp.linear.app/mcp',
    'https://linear.app',
  ),
  remote(
    'atlassian',
    'Atlassian',
    'Work with Jira issues and Confluence pages.',
    'https://mcp.atlassian.com/v1/sse',
    'https://www.atlassian.com',
    'sse',
  ),
  remote(
    'asana',
    'Asana',
    'Look up and manage tasks, projects and goals.',
    'https://mcp.asana.com/sse',
    'https://asana.com',
    'sse',
  ),
  remote(
    'sentry',
    'Sentry',
    'Look into errors, issues and releases.',
    'https://mcp.sentry.dev/mcp',
    'https://sentry.io',
  ),
  remote(
    'stripe',
    'Stripe',
    'Look up customers, payments and invoices.',
    'https://mcp.stripe.com',
    'https://stripe.com',
  ),
  remote(
    'huggingface',
    'Hugging Face',
    'Search models, datasets, Spaces and papers.',
    'https://huggingface.co/mcp',
    'https://huggingface.co',
  ),
  remote(
    'deepwiki',
    'DeepWiki',
    'Ask questions about any public GitHub repository. No sign-in.',
    'https://mcp.deepwiki.com/mcp',
    'https://deepwiki.com',
  ),
  remote(
    'context7',
    'Context7',
    'Up-to-date documentation for libraries and frameworks. No sign-in.',
    'https://mcp.context7.com/mcp',
    'https://context7.com',
  ),
  remote(
    'cloudflare-docs',
    'Cloudflare Docs',
    "Search Cloudflare's documentation. No sign-in.",
    'https://docs.mcp.cloudflare.com/mcp',
    'https://developers.cloudflare.com',
  ),
];

export const COLLECTIONS: Collection[] = [
  {
    id: 'work',
    title: 'For teamwork',
    subtitle: 'Issues, docs and projects, where your team keeps them.',
    keys: ['notion', 'linear', 'atlassian', 'asana'],
  },
  {
    id: 'build',
    title: 'For builders',
    subtitle: 'Errors, payments, models and documentation.',
    keys: ['sentry', 'stripe', 'huggingface', 'context7'],
  },
  {
    id: 'start',
    title: 'Try without signing in',
    subtitle: 'Public sources that work straight away.',
    keys: ['deepwiki', 'context7', 'cloudflare-docs'],
  },
];
