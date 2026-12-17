// Layers 3 and 4 of the navigation policy, per attached tab.
//  3. Block at the network: with a list configured, Fetch pauses every document request of the main frame at the
//     request stage, redirect hops included; a disallowed one is failed with `Aborted` before it is sent, so the page
//     stays (BlockedByClient would commit an error page).
//  4. Detect afterwards: a committed main-frame URL that is not allowed (a back-forward cache restore issues no
//     request) is replaced with about:blank and reported.
// The guard also owns the write watch, because Fetch has one set of patterns per session: while a click is being
// watched (armWrites), XHR, fetch and document requests are paused too, and a write that request-classify.ts judges
// a payment, a deletion or a send is held until the decider answers. The watch covers the tab's own target; requests
// from out-of-process frames and service workers are not seen, and the README says so.
import type { TabAttachment } from './ports';
import { quote } from './text';
import { classifyRequest } from './interaction/request-classify';
import type { RequestJudgement } from './interaction/request-classify';

export const SAFE_URL = 'about:blank';

export interface PolicyEvent {
  /** 2: a tab the page opened for a disallowed URL; 3: blocked at the network; 4: detected after commit. */
  layer: 2 | 3 | 4;
  url: string;
  at: number;
  detail: string;
}

interface RequestPaused {
  requestId: string;
  request: { url: string; method: string; postData?: string };
  frameId: string;
  resourceType: string;
}

/** What to do with a held write: send it on, or stop it before it leaves the browser. */
export type WriteDecider = (judgement: RequestJudgement) => Promise<'continue' | 'fail'>;

/** One held write and what became of it, for the action's receipt. */
export interface HeldWrite {
  judgement: RequestJudgement;
  outcome: 'sent' | 'stopped';
}

interface WriteWatch {
  decide: WriteDecider;
  open: boolean;
  pending: Promise<void>[];
  held: HeldWrite[];
}

const WATCHED_TYPES = ['XHR', 'Fetch', 'Document'] as const;

export class NavigationGuard {
  #events: PolicyEvent[] = [];
  #intercepting = false;
  /** The patterns Fetch was last enabled with, as a key; '' when off. */
  #patternsKey = '';
  #watch: WriteWatch | null = null;
  #offs: Array<() => void> = [];

  constructor(
    private readonly attachment: TabAttachment,
    /** Whether a URL is allowed for the main frame of this tab, under every session that holds it. */
    private readonly allowed: (url: string) => boolean,
    /** Whether layer 3 must run: a list is configured in a session that holds the tab. */
    private readonly listsConfigured: () => boolean,
  ) {
    const { cdp, topology } = attachment;
    this.#offs.push(
      cdp.on('Fetch.requestPaused', params => void this.#onPaused(params as RequestPaused), { sessionId: undefined }),
      topology.onFrameEvent(event => {
        if (event.type === 'navigated' && event.frameId === topology.mainFrameId()) void this.#onCommitted(event.url);
      }),
    );
  }

  get intercepting(): boolean {
    return this.#intercepting;
  }

  /** Switches layer 3 and the write watch on or off to match the policy and any watched action. */
  async sync(): Promise<void> {
    const lists = this.listsConfigured();
    const types: string[] = this.#watch ? [...WATCHED_TYPES] : lists ? ['Document'] : [];
    const key = types.join(',');
    if (key === this.#patternsKey) return;
    if (types.length) {
      await this.attachment.cdp.send(undefined, 'Fetch.enable', {
        patterns: types.map(resourceType => ({ resourceType, requestStage: 'Request' })),
      });
    } else {
      await this.attachment.cdp.send(undefined, 'Fetch.disable').catch(() => undefined);
    }
    this.#patternsKey = key;
    this.#intercepting = lists;
  }

  /**
   * Starts watching writes for one action. Call before dispatching its input, so a request the input sets off at once
   * is already paused. Returns false when a watch is already running (the earlier action keeps it).
   */
  async armWrites(decide: WriteDecider): Promise<boolean> {
    if (this.#watch) return false;
    this.#watch = { decide, open: true, pending: [], held: [] };
    try {
      await this.sync();
    } catch (error) {
      this.#watch = null;
      throw error;
    }
    return true;
  }

  /** Stops watching: no new requests are held, the held ones are decided, and interception returns to the policy. */
  async disarmWrites(): Promise<HeldWrite[]> {
    const watch = this.#watch;
    if (!watch) return [];
    watch.open = false;
    // A decision can add another pending one only while open, so one pass is enough.
    await Promise.all(watch.pending);
    this.#watch = null;
    await this.sync().catch(() => undefined);
    return watch.held;
  }

  /** Records an event found elsewhere (a tab the page opened), reported with the others. */
  report(event: PolicyEvent): void {
    this.#events.push(event);
  }

  /** Events since the last drain, oldest first. */
  drain(): PolicyEvent[] {
    const events = this.#events;
    this.#events = [];
    return events;
  }

  dispose(): void {
    this.#offs.forEach(off => off());
  }

  /** Holds a write the watch judges worth asking about; resolves whether it may go on. */
  async #held(event: RequestPaused): Promise<boolean> {
    const watch = this.#watch;
    if (!watch?.open) return true;
    const judgement = classifyRequest(event.request);
    if (!judgement) return true;
    let release!: () => void;
    watch.pending.push(new Promise<void>(resolve => (release = resolve)));
    try {
      // A decider that fails stops the request: the watch fails closed, like the rest of the policy.
      const answer = await watch.decide(judgement).catch(() => 'fail' as const);
      watch.held.push({ judgement, outcome: answer === 'continue' ? 'sent' : 'stopped' });
      return answer === 'continue';
    } finally {
      release();
    }
  }

  async #onPaused(event: RequestPaused): Promise<void> {
    const { cdp, topology } = this.attachment;
    const mainFrame = event.frameId === topology.mainFrameId();
    let allow = true;
    let navigationStopped = false;
    try {
      allow = !mainFrame || event.resourceType !== 'Document' || this.allowed(event.request.url);
      navigationStopped = !allow;
    } catch {
      allow = false; // fail closed
      navigationStopped = true;
    }
    // Only a running watch waits here, so requests outside a watched action are answered in the order they came.
    if (allow && this.#watch?.open) allow = await this.#held(event);
    try {
      if (allow) {
        await cdp.send(undefined, 'Fetch.continueRequest', { requestId: event.requestId });
      } else if (!navigationStopped) {
        // A held write the user (or the policy) stopped: it is reported in the action's receipt.
        await cdp.send(undefined, 'Fetch.failRequest', { requestId: event.requestId, errorReason: 'Aborted' });
      } else {
        this.#events.push({
          layer: 3,
          url: event.request.url,
          at: Date.now(),
          detail: `The request to ${quote(event.request.url)} was stopped before it was sent.`,
        });
        await cdp.send(undefined, 'Fetch.failRequest', { requestId: event.requestId, errorReason: 'Aborted' });
      }
    } catch {
      // The request went away (navigation replaced, tab closed); nothing to answer.
    }
  }

  async #onCommitted(url: string): Promise<void> {
    if (!url || url === SAFE_URL || this.allowed(url)) return;
    this.#events.push({
      layer: 4,
      url,
      at: Date.now(),
      detail: `${quote(url)} was loaded although it is not allowed; the tab was sent to ${SAFE_URL}.`,
    });
    await this.attachment.cdp.send(undefined, 'Page.navigate', { url: SAFE_URL }).catch(() => undefined);
  }
}
