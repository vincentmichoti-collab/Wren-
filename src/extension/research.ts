// Runs web_search and research (src/agent/web-search.ts), and builds read_url's answer step.
//
//  - web_search: the user's search provider, several queries at once; the results, which come from the web, reach the
//    model inside the page-content boundary.
//  - research: one worker per question, all at once. A worker searches, reads the best few results with read_url (no
//    tab, no cookies, blocked sites refused) and has the helper model write a short summary with its sources. Only the
//    summaries reach the main conversation, each inside the boundary, since what they say comes from pages.
//  - extract: read_url's question answered by the helper model from the page text.
//
// Every step has a budget: a worker that runs out of time returns what it has, and a failed step is named, not hidden.
import { askHelper, HELPER_RULES } from '@src/agent/helper';
import type { ResolvedModel } from '@src/agent/run';
import { siteOf } from '@src/browser-control';
import type { ContentSource } from '@src/browser-control';
import { formatResults, search } from '@src/web/search';
import type { SearchConfig, SearchResult } from '@src/web/search';
import type { ExtractFn, ReadUrlDeps } from './read-url';
import { readUrl } from './read-url';

interface ToolText {
  text: string;
  isError: boolean;
}

/** Workers at most per research call. */
export const MAX_WORKERS = 5;
/** Pages each worker reads. */
export const PAGES_PER_WORKER = 3;
/** A worker's whole budget: search, reads and summary. */
export const WORKER_BUDGET_MS = 45_000;
/** The most source text a worker's summary is written from. */
export const WORKER_SOURCE_CHARS = 24_000;

export interface SearchDeps {
  config: SearchConfig;
  wrap: (text: string, source: ContentSource) => string;
  signal: AbortSignal;
  fetch?: typeof fetch;
}

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string' && !!v.trim()).map(v => v.trim()) : [];

/** The label results from a search provider carry in their boundary. */
const searchSource = (config: SearchConfig): ContentSource => ({ site: `${config.provider} search` });

export async function webSearch(args: Record<string, unknown>, deps: SearchDeps): Promise<ToolText> {
  const queries = strings(args.queries);
  if (!queries.length) return { text: 'error INVALID_ARGUMENT\nweb_search needs at least one query.', isError: true };
  const limit = Number.isInteger(args.limit) ? (args.limit as number) : undefined;
  const started = performance.now();
  const groups = await search(deps.config, queries, { limit, signal: deps.signal, fetch: deps.fetch });
  if (deps.signal.aborted) return { text: 'error CANCELLED\nThe search was cancelled.', isError: true };
  const ms = Math.round(performance.now() - started);
  const failed = groups.every(g => g.error);
  const head = `web_search · ${deps.config.provider} · ${groups.length} ${groups.length === 1 ? 'query' : 'queries'} in ${ms} ms`;
  return {
    text: [head, deps.wrap(formatResults(groups), searchSource(deps.config))].join('\n'),
    isError: failed,
  };
}

export interface ResearchDeps extends SearchDeps {
  /** The model that writes each worker's summary: the fast model, or the conversation's. */
  model: ResolvedModel;
  /** What read_url needs, without its answer step: a worker reads the text itself. */
  read: Omit<ReadUrlDeps, 'signal' | 'extract'>;
  now?: () => number;
}

interface WorkerReport {
  question: string;
  summary: string;
  sources: string[];
  notes: string[];
}

/** One worker: search, read the best results, summarise. Never throws; what failed is in its notes. */
async function worker(question: string, deps: ResearchDeps, signal: AbortSignal): Promise<WorkerReport> {
  const notes: string[] = [];
  const [group] = await search(deps.config, [question], { limit: PAGES_PER_WORKER + 2, signal, fetch: deps.fetch });
  if (group?.error) notes.push(`search failed: ${group.error}`);
  const results: SearchResult[] = group?.results ?? [];
  if (!results.length) return { question, summary: '', sources: [], notes: notes.length ? notes : ['no results'] };
  // Each result read at once; a page that cannot be read without a tab keeps its snippet.
  const reads = await Promise.all(
    results.slice(0, PAGES_PER_WORKER).map(async r => {
      // Read unwrapped, then cut and wrapped here: cutting wrapped text could cut off the boundary's end marker.
      const read = await readUrl({ url: r.url }, { ...deps.read, wrap: text => text, signal }).catch(() => null);
      return { result: r, text: read && !read.isError ? read.text : '' };
    }),
  );
  const perPage = Math.floor(WORKER_SOURCE_CHARS / Math.max(1, reads.length));
  const sources = reads.map(({ result, text }, i) => {
    const body = text
      ? deps.wrap(text.slice(0, perPage), { site: siteOf(result.url) })
      : deps.wrap(result.snippet, searchSource(deps.config));
    return `[${i + 1}] ${result.title} — ${result.url}\n${body}`;
  });
  const unread = reads.filter(r => !r.text).length;
  if (unread)
    notes.push(`${unread} of ${reads.length} pages could not be read without a tab; their snippets were used`);
  if (signal.aborted) return { question, summary: '', sources: [], notes: [...notes, 'out of time'] };
  const { text } = await askHelper(
    deps.model,
    `${HELPER_RULES}\nYou are one research worker. Answer the question from the numbered sources in at most 200 words, citing them as [1], [2]. Say where the sources disagree.`,
    `Question: ${question}\n\nSources:\n\n${sources.join('\n\n')}`,
    signal,
  );
  if (!text) notes.push('the summary could not be written; snippets follow');
  const summary =
    text ||
    results
      .slice(0, PAGES_PER_WORKER)
      .map((r, i) => `[${i + 1}] ${r.snippet}`)
      .join('\n');
  return { question, summary, sources: reads.map(r => r.result.url), notes };
}

export async function research(args: Record<string, unknown>, deps: ResearchDeps): Promise<ToolText> {
  const questions = [...new Set(strings(args.questions))].slice(0, MAX_WORKERS);
  if (!questions.length)
    return { text: 'error INVALID_ARGUMENT\nresearch needs at least one question.', isError: true };
  const started = performance.now();
  const budget = AbortSignal.any([deps.signal, AbortSignal.timeout(WORKER_BUDGET_MS)]);
  const reports = await Promise.all(questions.map(q => worker(q, deps, budget)));
  if (deps.signal.aborted) return { text: 'error CANCELLED\nThe research was cancelled.', isError: true };
  const ms = Math.round(performance.now() - started);
  const blocks = reports.map((r, i) => {
    const lines = [`## ${i + 1}. ${r.question}`];
    if (r.notes.length) lines.push(`(${r.notes.join('; ')})`);
    if (r.summary) {
      // What a worker wrote comes from pages: it stays inside the boundary.
      lines.push(deps.wrap(r.summary, { site: 'research worker' }));
      if (r.sources.length) lines.push(`Sources: ${r.sources.map((s, j) => `[${j + 1}] ${s}`).join(' ')}`);
    }
    return lines.join('\n');
  });
  const answered = reports.filter(r => r.summary).length;
  return {
    text: [
      `research · ${questions.length} workers in ${ms} ms · ${answered} answered · summaries by ${deps.model.ref.model}`,
      ...blocks,
    ].join('\n\n'),
    isError: answered === 0,
  };
}

/** read_url's answer step on the helper model. */
export function extractWith(model: ResolvedModel): ExtractFn {
  return async ({ question, url, page }, signal) => {
    const { text } = await askHelper(
      model,
      `${HELPER_RULES}\nYou answer one question about one web page for another assistant. Quote short exact phrases as evidence.`,
      `Page: ${url}\nQuestion: ${question}\n\n${page}`,
      signal,
    );
    return text;
  };
}
