// The page border: while a run works, a soft glow around each page of its conversation tells the user where the agent
// acts. The worker puts one small function into the top frame of those pages; it draws an element the layer does not
// see (on <html>, no pointer events, hidden from accessibility, its content in a closed shadow root). The border goes
// away when the run stops working, fades out for the model's screenshots, and can be turned off in Settings.
//
// The same element carries the pointer: before a click, a typed text or another input, a cursor glides to the point the
// layer will use and the target's box is outlined with a short label ("Clicking «Send»"); a read of the page sweeps the
// view once. The pointer is drawn inside the shadow root only, so the page sees no change during an action, and it is
// never drawn while a screenshot is taken.
import { settingsStorage } from '@src/store/settings';
import type { RunStatus } from '@src/store/types';

/** on: the glow and the pointer; hidden: both faded for a screenshot; off: removed; pointer: the pointer layer alone,
 * made when the page has no border (the switch is off, or the document is new), so an action is always seen. */
export type BorderState = 'on' | 'hidden' | 'off' | 'pointer';

export interface BorderPorts {
  /** The conversation a tab belongs to, if any. */
  conversationOf(tabId: number): Promise<string | null>;
  /** A conversation's tabs. */
  tabsOf(conversationId: string): Promise<number[]>;
  /** Every tab that belongs to a conversation. */
  scopedTabs(): Promise<number[]>;
  /** The Settings switch. */
  enabled(): Promise<boolean>;
  /** Runs `setBorder(state)` in the tab's top frame, or in one document of it; resolves when it has. */
  inject(tabId: number, state: BorderState, documentId?: string): Promise<void>;
  /** Runs `showPointer(cue)` in the tab's top frame. */
  point?(tabId: number, cue: PointerCue): Promise<void>;
}

/** What the pointer shows: a cursor and the target's box with a label, or one sweep over the view for a read. */
export type PointerCue =
  | {
      kind: 'act';
      /** Top-frame viewport CSS pixels. */
      x: number;
      y: number;
      box: { x: number; y: number; width: number; height: number };
      label: string;
    }
  | { kind: 'read'; label: string };

/** How long a screenshot waits for the border to fade out; past it, the capture goes ahead. */
export const HIDE_WAIT_MS = 300;

export class PageBorder {
  /** Conversations whose run is working now. */
  #running = new Set<string>();
  /** Screenshots in progress, per tab. */
  #capturing = new Map<number, number>();
  /** The fade out of a tab with screenshots in progress: they all wait for the same one. */
  #hiding = new Map<number, Promise<void>>();
  /** Tabs where a pointer layer was made for an action; screenshots fade it out there too. */
  #pointered = new Set<number>();

  constructor(private readonly ports: BorderPorts) {}

  /** At worker start: no run is working yet, so no page keeps a border from before. */
  async start(): Promise<void> {
    for (const tabId of await this.ports.scopedTabs()) this.#send(tabId, 'off');
  }

  /** A run's status changed. Never waits on a page. */
  async status(conversationId: string, status: RunStatus): Promise<void> {
    if (status === 'running') this.#running.add(conversationId);
    else this.#running.delete(conversationId);
    for (const tabId of await this.ports.tabsOf(conversationId)) await this.#apply(tabId);
  }

  /** Tabs joined or left a conversation. */
  async tabsChanged(added: number[], removed: number[]): Promise<void> {
    for (const tabId of added) await this.#apply(tabId);
    for (const tabId of removed) this.#send(tabId, 'off');
  }

  /** A new document committed in a tab's top frame (a back-forward cache restore included). */
  async committed(tabId: number, documentId?: string): Promise<void> {
    if (await this.#wanted(tabId)) this.#send(tabId, this.#capturing.get(tabId) ? 'hidden' : 'on', documentId);
  }

  /** The Settings switch changed. */
  async settingChanged(): Promise<void> {
    for (const tabId of await this.ports.scopedTabs()) await this.#apply(tabId);
  }

  /**
   * A screenshot of a tab: the border fades out first, waiting at most HIDE_WAIT_MS, and comes back after. A tab with
   * no border is captured at once. Screenshots of one tab that overlap share one fade: a second 'hidden' would return
   * at once while the first is still fading.
   */
  async around<T>(tabId: number, capture: () => Promise<T>): Promise<T> {
    // A tab with a pointer layer is faded too, border or not: the model's screenshot never shows the pointer.
    if (!(await this.#wanted(tabId)) && !this.#pointered.has(tabId)) return capture();
    const count = this.#capturing.get(tabId) ?? 0;
    this.#capturing.set(tabId, count + 1);
    if (!count) this.#hiding.set(tabId, this.#hide(tabId));
    try {
      await this.#hiding.get(tabId);
      return await capture();
    } finally {
      const left = (this.#capturing.get(tabId) ?? 1) - 1;
      if (left > 0) this.#capturing.set(tabId, left);
      else {
        this.#capturing.delete(tabId);
        this.#hiding.delete(tabId);
        void this.#apply(tabId);
      }
    }
  }

  /**
   * Shows a pointer cue on a tab whose border is wanted, unless a screenshot is being taken there. Never waits on the
   * page: the action goes on whether or not the cue was drawn.
   */
  async cue(tabId: number, cue: PointerCue): Promise<void> {
    // Every action is shown where it happens, whether or not the border switch is on and whoever drives the tab (a run
    // in the panel, or Claude Code through the bridge): the pointer layer is made first when the page has none.
    if (!this.ports.point || this.#capturing.get(tabId)) return;
    this.#pointered.add(tabId);
    await this.ports.inject(tabId, 'pointer').catch(() => undefined);
    // A screenshot may have begun while the layer was made.
    if (this.#capturing.get(tabId)) return;
    void this.ports.point(tabId, cue).catch(() => undefined);
  }

  async #hide(tabId: number): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      this.ports.inject(tabId, 'hidden').catch(() => undefined),
      new Promise<void>(resolve => (timer = setTimeout(resolve, HIDE_WAIT_MS))),
    ]);
    clearTimeout(timer);
  }

  async #wanted(tabId: number): Promise<boolean> {
    const conversationId = await this.ports.conversationOf(tabId);
    return conversationId !== null && this.#running.has(conversationId) && (await this.ports.enabled());
  }

  async #apply(tabId: number): Promise<void> {
    if (!(await this.#wanted(tabId))) return this.#send(tabId, 'off');
    if (!this.#capturing.get(tabId)) this.#send(tabId, 'on');
  }

  /** Started and not waited for: a page with a dialog open holds an injection until the dialog closes. */
  #send(tabId: number, state: BorderState, documentId?: string): void {
    if (state === 'off') this.#pointered.delete(tabId);
    void this.ports.inject(tabId, state, documentId).catch(() => undefined);
  }
}

/**
 * Runs in the page, in the extension's isolated world, passed whole to chrome.scripting.executeScript: it must not use
 * anything from outside its own body. It keeps its element on the isolated world's globalThis, which page script
 * cannot see, so later calls find it (a closed shadow root cannot be reached from its host).
 */
export function setBorder(state: BorderState): Promise<void> | void {
  const KEY = '__nanobrowserBorder';
  type Border = {
    host: HTMLElement;
    glow: HTMLElement;
    ptr: HTMLElement;
    root: ShadowRoot;
    timer: ReturnType<typeof setInterval>;
    onHide: () => void;
  };
  const g = globalThis as unknown as Record<string, Border | undefined>;
  const remove = () => {
    const b = g[KEY];
    if (!b) return;
    clearInterval(b.timer);
    removeEventListener('pagehide', b.onHide);
    b.host.remove();
    g[KEY] = undefined;
  };
  if (state === 'off') return remove();
  let b = g[KEY];
  // The pointer layer for an action: an existing border (on, or faded for a screenshot) is left as it is.
  if (state === 'pointer' && b && b.host.isConnected) {
    if (b.host.dataset.mode !== 'hidden') b.ptr.style.opacity = '1';
    return;
  }
  if (!b || !b.host.isConnected) {
    remove();
    const host = document.createElement('div');
    host.setAttribute('aria-hidden', 'true');
    host.setAttribute('data-nanobrowser-border', '');
    host.style.cssText =
      'all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483647;display:block;contain:strict';
    const root = host.attachShadow({ mode: 'closed' });
    const blue = 'rgb(0 115 220 / 0.6)';
    const violet = 'rgb(124 92 255 / 0.6)';
    const clay = '217 119 87';
    const along = (side: string) => `linear-gradient(${side}, ${violet}, ${blue} 25%, ${blue} 75%, ${violet})`;
    root.innerHTML = `<style>
      * { pointer-events: none; box-sizing: border-box; }
      .glow, .ptr { position: absolute; inset: 0; transition: opacity 150ms ease; }
      .pulse { position: absolute; inset: 0; animation: breathe 2s ease-in-out infinite alternate; }
      @keyframes breathe { from { opacity: 0.6; } to { opacity: 1; } }
      .edge { position: absolute; }
      .t, .b { left: 0; right: 0; height: 16px; background: ${along('to right')}; }
      .l, .r { top: 0; bottom: 0; width: 16px; background: ${along('to bottom')}; }
      .t { top: 0; mask-image: linear-gradient(to bottom, #000, transparent); }
      .b { bottom: 0; mask-image: linear-gradient(to top, #000, transparent); }
      .l { left: 0; mask-image: linear-gradient(to right, #000, transparent); }
      .r { right: 0; mask-image: linear-gradient(to left, #000, transparent); }
      .box { position: absolute; left: 0; top: 0; border: 2px solid rgb(${clay}); border-radius: 6px;
        background: rgb(${clay} / 0.12); box-shadow: 0 0 0 4px rgb(${clay} / 0.18); opacity: 0;
        transition: opacity 160ms ease; }
      .label { position: absolute; left: 0; top: 0; max-width: min(320px, 80vw); padding: 3px 8px; border-radius: 999px;
        background: rgb(${clay}); color: #fff; font: 600 12px/16px system-ui, -apple-system, sans-serif;
        white-space: nowrap; overflow: hidden; text-overflow: ellipsis; box-shadow: 0 2px 6px rgb(0 0 0 / 0.25);
        opacity: 0; transition: opacity 160ms ease; }
      .cursor { position: absolute; left: 0; top: 0; width: 22px; height: 22px; opacity: 0;
        filter: drop-shadow(0 1px 2px rgb(0 0 0 / 0.35));
        transition: transform 320ms cubic-bezier(0.22, 1, 0.36, 1), opacity 160ms ease; }
      .sweep { position: absolute; left: 0; right: 0; top: 0; height: 96px; opacity: 0;
        background: linear-gradient(to bottom, transparent, rgb(${clay} / 0.16), transparent); }
      .sweep.on { animation: sweep 700ms ease-in-out 1; }
      @keyframes sweep { 0% { opacity: 0; transform: translateY(-96px); } 15% { opacity: 1; }
        85% { opacity: 1; } 100% { opacity: 0; transform: translateY(100vh); } }
      @media (prefers-reduced-motion: reduce) {
        .pulse { animation: none; }
        .cursor, .box, .label { transition: none; }
        .sweep.on { animation: none; opacity: 1; transform: none; height: 100%; background: rgb(${clay} / 0.06); }
      }
    </style><div class="glow"><div class="pulse"><div class="edge t"></div><div class="edge b"></div><div class="edge l"></div><div class="edge r"></div></div></div><div class="ptr"><div class="sweep"></div><div class="box"></div><div class="label"></div><svg class="cursor" viewBox="0 0 22 22"><path d="M3 2 L3 18 L7.5 13.8 L10.6 20.4 L13.4 19.1 L10.4 12.7 L16.6 12.4 Z" fill="rgb(${clay})" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg></div>`;
    document.documentElement.appendChild(host);
    // A page kept in the back-forward cache keeps its DOM, and its timers wait: it must not keep a border.
    const onHide = () => remove();
    addEventListener('pagehide', onHide);
    // When the extension is updated, reloaded, turned off or removed, its id is gone, and the border goes with it.
    const timer = setInterval(() => {
      if (!globalThis.chrome?.runtime?.id) remove();
    }, 2000);
    b = {
      host,
      glow: root.querySelector('.glow') as HTMLElement,
      ptr: root.querySelector('.ptr') as HTMLElement,
      root,
      timer,
      onHide,
    };
    g[KEY] = b;
    if (state === 'pointer') {
      // Made for the pointer alone: no glow, and the switch for the border stays the user's.
      b.glow.style.opacity = '0';
      host.dataset.mode = 'pointer';
      return;
    }
  }
  const glow = b.glow;
  const ptr = b.ptr;
  if (state === 'on' || state === 'pointer') {
    glow.style.opacity = state === 'on' ? '1' : glow.style.opacity;
    ptr.style.opacity = '1';
    b.host.dataset.mode = state;
    return;
  }
  if (b.host.dataset.mode === 'hidden') return;
  b.host.dataset.mode = 'hidden';
  // A hidden tab paints nothing until the capture, so the border can go at once.
  if (document.visibilityState === 'hidden') {
    glow.style.transition = 'none';
    ptr.style.transition = 'none';
    glow.style.opacity = '0';
    ptr.style.opacity = '0';
    return;
  }
  glow.style.transition = '';
  ptr.style.transition = '';
  return new Promise<void>(resolve => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      // One frame so the faded state is painted before the capture.
      requestAnimationFrame(() => resolve());
    };
    ptr.addEventListener('transitionend', finish, { once: true });
    setTimeout(finish, 200);
    glow.style.opacity = '0';
    ptr.style.opacity = '0';
  });
}

/**
 * Runs in the page like `setBorder`, and draws a pointer cue inside the border's shadow root. It never creates the
 * border: on a page without one (the switch is off, the document is new, a screenshot is being taken) it does nothing,
 * so an action never changes the page's own DOM. The label is set as text.
 */
export function showPointer(cue: PointerCue): void {
  type Border = { host: HTMLElement; glow: HTMLElement; root?: ShadowRoot };
  type Pointer = { hideTimer?: ReturnType<typeof setTimeout>; placed?: boolean };
  const g = globalThis as unknown as Record<string, unknown>;
  const b = g.__nanobrowserBorder as Border | undefined;
  // Nothing is drawn while a screenshot is being taken (the layer is faded out for it).
  if (!b || !b.root || !b.host.isConnected || b.host.dataset.mode === 'hidden') return;
  const p = (g.__nanobrowserPointer as Pointer | undefined) ?? {};
  g.__nanobrowserPointer = p;
  const root = b.root;
  const box = root.querySelector('.box') as HTMLElement;
  const label = root.querySelector('.label') as HTMLElement;
  const cursor = root.querySelector('.cursor') as SVGElement;
  const sweep = root.querySelector('.sweep') as HTMLElement;
  clearTimeout(p.hideTimer);
  const width = innerWidth;
  const height = innerHeight;
  label.textContent = cue.label;
  if (cue.kind === 'read') {
    box.style.opacity = '0';
    sweep.classList.remove('on');
    // Reading the layout restarts the animation.
    void sweep.offsetWidth;
    sweep.classList.add('on');
    label.style.transform = `translate(${Math.max(8, Math.round(width / 2 - 80))}px, 12px)`;
    label.style.opacity = '1';
    p.hideTimer = setTimeout(() => {
      label.style.opacity = '0';
      sweep.classList.remove('on');
    }, 900);
    return;
  }
  const pad = 3;
  const x = Math.round(cue.box.x - pad);
  const y = Math.round(cue.box.y - pad);
  const h = Math.round(cue.box.height + 2 * pad);
  box.style.width = `${Math.round(cue.box.width + 2 * pad)}px`;
  box.style.height = `${h}px`;
  box.style.transform = `translate(${x}px, ${y}px)`;
  box.style.opacity = '1';
  // The label sits above the box, or below it near the top of the view, and inside the view.
  const ly = y - 26 >= 4 ? y - 26 : Math.min(height - 24, y + h + 6);
  const lx = Math.max(4, Math.min(x, width - 330));
  label.style.transform = `translate(${lx}px, ${ly}px)`;
  label.style.opacity = '1';
  // The cursor's tip is at the point. The first cue on a page starts it a little away, so it is seen to move.
  if (!p.placed) {
    cursor.style.transition = 'none';
    cursor.style.transform = `translate(${Math.round(cue.x + 60)}px, ${Math.round(cue.y + 60)}px)`;
    void cursor.getBoundingClientRect();
    cursor.style.transition = '';
    p.placed = true;
  }
  cursor.style.opacity = '1';
  cursor.style.transform = `translate(${Math.round(cue.x - 3)}px, ${Math.round(cue.y - 2)}px)`;
  p.hideTimer = setTimeout(() => {
    box.style.opacity = '0';
    label.style.opacity = '0';
  }, 1600);
}

/** Puts `setBorder(state)` into the top frame of a tab, or into one document of it. */
export async function injectBorder(tabId: number, state: BorderState, documentId?: string): Promise<void> {
  await chrome.scripting.executeScript({
    target: documentId ? { tabId, documentIds: [documentId] } : { tabId },
    func: setBorder,
    args: [state],
    injectImmediately: true,
  });
}

/** Puts `showPointer(cue)` into the top frame of a tab. */
export async function injectPointer(tabId: number, cue: PointerCue): Promise<void> {
  await chrome.scripting.executeScript({ target: { tabId }, func: showPointer, args: [cue], injectImmediately: true });
}

/** New documents in a tab's top frame, and the Settings switch. Registered at worker start. */
export function listenForBorder(border: PageBorder): void {
  chrome.webNavigation.onCommitted.addListener(details => {
    if (details.frameId === 0) void border.committed(details.tabId, details.documentId).catch(() => undefined);
  });
  let enabled: boolean | undefined;
  settingsStorage.subscribe(() => {
    const next = settingsStorage.getSnapshot()?.pageBorder;
    if (next === undefined || next === enabled) return;
    const changed = enabled !== undefined;
    enabled = next;
    if (changed) void border.settingChanged().catch(() => undefined);
  });
  void settingsStorage.get().then(settings => (enabled ??= settings?.pageBorder));
}
