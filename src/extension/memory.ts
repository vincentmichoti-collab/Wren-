// Memory in the worker: what a run is given at its start (the Memory section and the memory tools), the tools it runs
// (remember through the confirmation card, recall over the stored conversations, note_site for a tab's own site), and
// what is learned when the run ends (a procedure after outcome success; a demotion for an offered procedure that did not
// lead to success). The rules: profile memory is written only after the user confirms on the card, whatever the mode;
// a note is written only for the site of the tab named, read by the extension from the tab; procedures are recorded by
// code from the run's own successful actions, never from page text.
import { siteOf } from '@src/browser-control';
import type { ContentSource } from '@src/browser-control';
import type { ToolCallRequest } from '@src/llm';
import {
  MEMORY_TOOL_NAMES,
  NOTE_SITE_TOOL,
  RECALL_TOOL,
  REMEMBER_TOOL,
  looksSecret,
  memorySection,
  procedureFrom,
  recallDocs,
  siteMemoryText,
  userWords,
} from '@src/agent/memory';
import type { SiteMemoryView } from '@src/agent/memory';
import type { AgentTool } from '@src/agent/tools';
import { activeBranch, branchFrom, getEntries, listConversations } from '@src/store/conversations';
import type { Entry, RunStatus } from '@src/store/types';
import {
  NOTE_TEXT_MAX,
  PROFILE_TEXT_MAX,
  addProfileItem,
  addSiteNote,
  cleanText,
  matchProcedures,
  memorySwitchesStorage,
  notesFor,
  procedureFailed,
  profileStorage,
  pruneSites,
  recordProcedure,
  siteMemoryStorage,
  sourceOf,
} from '@src/store/memory';
import type { MemorySource } from '@src/store/memory';
import { bm25 } from '@src/store/memory-search';

/** How many past conversations recall searches, newest first. */
const RECALL_CONVERSATIONS = 200;
const RECALL_HITS = 5;
/** Site names in the user's task, such as "shop.example" or "https://shop.example/cart". */
const SITE_IN_TEXT = /\b(?:https?:\/\/)?((?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?)\b/gi;

export type RememberAnswer = 'withdrawn' | 'discard' | { outcome: 'save'; text?: string };

export interface MemoryHost {
  /** Opens the confirmation card in the conversation's panel and waits for the answer. */
  confirm(data: { fact: string; source: MemorySource }, signal: AbortSignal): Promise<RememberAnswer>;
  /** Wraps text as untrusted content with the session's nonce. */
  wrap(text: string, source: ContentSource): string;
  /** The address of one of the conversation's tabs, or null for a tab it does not hold. */
  tabUrl(tabId: number): Promise<string | null>;
}

interface Offered {
  site: string;
  id: string;
}

/** The task a run works on: the user's newest message on the branch. */
function taskOf(branch: Entry[]): string {
  return userWords(branch).at(-1) ?? '';
}

/** The sites a run starts on: its tabs', and the site names the task mentions. */
export function startSites(tabUrls: string[], task: string): string[] {
  const sites = tabUrls.filter(u => /^https?:/i.test(u)).map(siteOf);
  for (const m of task.matchAll(SITE_IN_TEXT)) sites.push(siteOf(`https://${m[1]}`));
  return [...new Set(sites.filter(Boolean))].slice(0, 6);
}

/** Memory for one run: built once at its start, so the run's tools and prompt stay the same until it ends. */
export class RunMemory {
  private constructor(
    readonly conversationId: string,
    readonly tools: AgentTool[],
    readonly section: string | undefined,
    readonly offered: Offered[],
    readonly task: string,
    /** The branch's leaf when the run started: the run's own entries come after it. */
    readonly startLeaf: string | null,
  ) {}

  static async prepare(input: {
    conversationId: string;
    startLeaf: string | null;
    tabUrls: string[];
    wrap: (text: string, source: ContentSource) => string;
    now?: number;
  }): Promise<RunMemory> {
    const now = input.now ?? Date.now();
    const switches = await memorySwitchesStorage.get();
    const branch = await activeBranch(input.conversationId).catch(() => [] as Entry[]);
    const task = taskOf(branch);
    const tools: AgentTool[] = [
      ...(switches.profile ? [REMEMBER_TOOL] : []),
      ...(switches.recall || switches.sites ? [RECALL_TOOL] : []),
      ...(switches.sites ? [NOTE_SITE_TOOL] : []),
    ];
    const profile = switches.profile ? await profileStorage.get() : [];
    const views: SiteMemoryView[] = [];
    const offered: Offered[] = [];
    if (switches.sites) {
      const sites = pruneSites(await siteMemoryStorage.get(), now);
      for (const site of startSites(input.tabUrls, task)) {
        const procedures = task ? matchProcedures(sites, site, task, now).map(m => m.procedure) : [];
        offered.push(...procedures.map(p => ({ site, id: p.id })));
        views.push({ site, notes: notesFor(sites, site, now).slice(0, 8), procedures });
      }
    }
    const section = memorySection({ profile, sites: views, tools: tools.map(t => t.name), wrap: input.wrap });
    return new RunMemory(input.conversationId, tools, section, offered, task, input.startLeaf);
  }

  handles(tool: string): boolean {
    return MEMORY_TOOL_NAMES.has(tool) && this.tools.some(t => t.name === tool);
  }

  async call(
    call: ToolCallRequest,
    signal: AbortSignal,
    host: MemoryHost,
  ): Promise<{ text: string; isError: boolean }> {
    const args = (call.input ?? {}) as Record<string, unknown>;
    switch (call.toolName) {
      case 'remember':
        return this.#remember(args, signal, host);
      case 'recall':
        return this.#recall(args, host);
      case 'note_site':
        return this.#noteSite(args, host);
      default:
        return { text: `error: ${call.toolName} is not available.`, isError: true };
    }
  }

  /**
   * Proposes a fact for the profile. It is saved only when the user presses Save on the card, in every mode; the card
   * says whether the fact is in the user's own messages or came from a page.
   */
  async #remember(
    args: Record<string, unknown>,
    signal: AbortSignal,
    host: MemoryHost,
  ): Promise<{ text: string; isError: boolean }> {
    if (!(await memorySwitchesStorage.get()).profile) {
      return { text: 'remember · memory about the user is turned off in Settings; nothing was kept.', isError: true };
    }
    const fact = cleanText(args.fact, PROFILE_TEXT_MAX);
    if (!fact) return { text: 'error INVALID_ARGUMENT (nothing kept)\nfact is empty.', isError: true };
    if (looksSecret(fact)) {
      return { text: 'remember · this looks like a secret, which Wren never keeps; nothing was kept.', isError: true };
    }
    const branch = await activeBranch(this.conversationId).catch(() => [] as Entry[]);
    const source = sourceOf(fact, userWords(branch).join('\n'));
    const answer = await host.confirm({ fact, source }, signal);
    if (answer === 'withdrawn' || answer === 'discard' || answer?.outcome !== 'save') {
      return { text: 'remember · the user chose not to keep this; nothing was kept.', isError: false };
    }
    const text = cleanText(answer.text ?? fact, PROFILE_TEXT_MAX) || fact;
    if (looksSecret(text)) return { text: 'remember · nothing was kept.', isError: true };
    await profileStorage.set(items => addProfileItem(items, { text, source, edited: text !== fact }, Date.now()));
    return { text: `remember · the user confirmed it; kept: «${text}»`, isError: false };
  }

  /** Keyword search over past conversations, and a site's notes and procedures. Results are wrapped as data. */
  async #recall(args: Record<string, unknown>, host: MemoryHost): Promise<{ text: string; isError: boolean }> {
    const switches = await memorySwitchesStorage.get();
    const query = typeof args.query === 'string' ? args.query.slice(0, 300) : '';
    const site =
      typeof args.site === 'string' ? siteOf(/^https?:/i.test(args.site) ? args.site : `https://${args.site}`) : '';
    if (!query && !site) return { text: 'error INVALID_ARGUMENT\nGive query, site, or both.', isError: true };
    const out: string[] = [];
    if (site) {
      if (!switches.sites) out.push(`Site memory is turned off in Settings.`);
      else {
        const now = Date.now();
        const sites = pruneSites(await siteMemoryStorage.get(), now);
        const procedures = query || this.task ? matchProcedures(sites, site, query || this.task, now) : [];
        const view: SiteMemoryView = {
          site,
          notes: notesFor(sites, site, now),
          procedures: procedures.map(m => m.procedure),
        };
        for (const p of view.procedures)
          if (!this.offered.some(o => o.id === p.id)) this.offered.push({ site, id: p.id });
        const text = siteMemoryText(view);
        out.push(text ? `Kept for ${site}:\n${host.wrap(text, { site })}` : `Nothing is kept for ${site}.`);
      }
    }
    if (query) {
      if (!switches.recall) out.push('Search over past conversations is turned off in Settings.');
      else {
        const hits = await searchConversations(query, this.conversationId);
        if (!hits.length) out.push(`No past conversation matches «${query}».`);
        else {
          const lines = hits.map(h => `- «${h.title}» (${h.at.slice(0, 10)}): ${h.excerpt}`);
          out.push(
            `Past conversations that match, best first:\n${host.wrap(lines.join('\n'), { attachment: 'past conversations' })}`,
          );
        }
      }
    }
    return { text: `recall · ${out.join('\n\n')}`, isError: false };
  }

  /** A note for the site open in one of the conversation's tabs; the site is read from the tab, not from the model. */
  async #noteSite(args: Record<string, unknown>, host: MemoryHost): Promise<{ text: string; isError: boolean }> {
    if (!(await memorySwitchesStorage.get()).sites) {
      return { text: 'note_site · site memory is turned off in Settings; nothing was kept.', isError: true };
    }
    const tabId = Number(args.tabId);
    const url = Number.isInteger(tabId) ? await host.tabUrl(tabId) : null;
    const site = url ? siteOf(url) : '';
    if (!site || !/^https?:/i.test(url ?? '')) {
      return {
        text: 'error NOT_FOUND (nothing kept)\nThat is not a web page in this conversation’s tabs.',
        isError: true,
      };
    }
    const note = cleanText(args.note, NOTE_TEXT_MAX);
    if (!note) return { text: 'error INVALID_ARGUMENT (nothing kept)\nnote is empty.', isError: true };
    if (looksSecret(note)) return { text: 'note_site · this looks like a secret; nothing was kept.', isError: true };
    await siteMemoryStorage.set(sites => addSiteNote(pruneSites(sites, Date.now()), site, note, 'agent', Date.now()));
    return { text: `note_site · kept a note for ${site}.`, isError: false };
  }

  /**
   * What the run teaches, when it ends: after outcome success, its actions as a procedure for the site; after a run
   * that did not succeed (and was not stopped by the user), each procedure it was offered is demoted.
   */
  async learn(end: { status: RunStatus; outcome?: 'success' | 'partial' | 'failed' }): Promise<void> {
    if (!(await memorySwitchesStorage.get()).sites) return;
    const now = Date.now();
    if (end.status === 'done' && end.outcome === 'success') {
      if (!this.task) return;
      const branch = await activeBranch(this.conversationId);
      const start = this.startLeaf ? branch.findIndex(e => e.id === this.startLeaf) + 1 : 0;
      const found = procedureFrom(branch.slice(start), this.task);
      if (found)
        await siteMemoryStorage.set(sites =>
          recordProcedure(pruneSites(sites, now), found.site, { task: this.task, ...found }, now),
        );
      return;
    }
    if (end.status === 'stopped' || !this.offered.length) return;
    await siteMemoryStorage.set(sites =>
      this.offered.reduce((s, o) => procedureFailed(s, o.site, o.id, now), pruneSites(sites, now)),
    );
  }
}

/** BM25 over the messages of the newest past conversations; the best hit per conversation. */
export async function searchConversations(
  query: string,
  exclude: string | null,
): Promise<Array<{ conversationId: string; title: string; at: string; excerpt: string }>> {
  const conversations = (await listConversations()).filter(c => c.id !== exclude).slice(0, RECALL_CONVERSATIONS);
  const docs: Array<{ id: string; text: string; at: string }> = [];
  for (const c of conversations) docs.push(...recallDocs(c.id, branchFrom(await getEntries(c.id), c.leafId)));
  const hits = bm25(docs, query, { limit: RECALL_HITS * 4 });
  const byId = new Map(conversations.map(c => [c.id, c]));
  const at = new Map(docs.map(d => [d.id, d.at]));
  const seen = new Set<string>();
  const out: Array<{ conversationId: string; title: string; at: string; excerpt: string }> = [];
  for (const h of hits) {
    const conversationId = h.id.slice(0, h.id.indexOf(':'));
    if (seen.has(conversationId)) continue;
    seen.add(conversationId);
    out.push({
      conversationId,
      title: byId.get(conversationId)?.title || '(untitled)',
      at: at.get(h.id) ?? '',
      excerpt: h.excerpt,
    });
    if (out.length >= RECALL_HITS) break;
  }
  return out;
}
