// The probe: the only code that runs in the page. It runs in an isolated world, so the page cannot see or alter it, and
// it never computes accessible names.
//
// `probeMain` must stay self-contained: it is turned into a string with Function.prototype.toString and evaluated
// in the page, so it may not reference anything outside its own body (no imports, no module constants).

/* eslint-disable @typescript-eslint/no-explicit-any */

export interface ProbeState {
  connected: boolean;
  tag: string;
  type: string;
  role: string;
  visible: boolean;
  /** Not disabled, aria-disabled or inert, including through ancestors and fieldsets. */
  enabled: boolean;
  /** An input, textarea or contenteditable that is not read-only (and not disabled). */
  editable: boolean;
  contentEditable: boolean;
  checked: boolean | 'mixed' | null;
  value: string | null;
  inShadow: boolean;
  /** For masking decisions in core. */
  autocomplete: string;
  name: string;
  id: string;
  /** A native select: whether several options can be selected. */
  multiple: boolean;
  /** The element has focus (through shadow roots). */
  focused: boolean;
}

/** Structural facts for the sensitivity classifier; the probe never decides the category. */
export interface FormFacts {
  tag: string;
  type: string;
  /** class and test IDs (data-testid, data-test, data-qa), for the delete vocabulary. */
  classes: string;
  isLink: boolean;
  /** A button with no type or type=submit, or an input of type submit or image, that has a form owner. */
  submitter: boolean;
  /** A field Enter can submit from: an input that takes text, or a select. */
  field: boolean;
  form: null | {
    /** The submitter's method and address (its formmethod and formaction, else the form's). */
    method: string;
    action: string;
    /** role=search, a type=search input, or a single-field form submitted with GET. */
    search: boolean;
    fields: number;
    /** Fields that block implicit submission in Chrome: text, search, url, tel, email, password, number. */
    blockingFields: number;
    hasSubmitButton: boolean;
    /** The button Enter in this element submits through: for a text field the form's default button (its first
     *  submit button in tree order, wherever it sits), for any other control the first one that is not disabled.
     *  `name` is the probe's approximation; the gate adds Chrome's accessible name. */
    defaultButton: null | { name: string; disabled: boolean; accessibleName?: string };
  };
  /** A money amount in the element or its parent (huashu's rule: wider containers gave false positives). */
  money: string;
  /** A place to type text: a textarea, a contenteditable element, or an input that takes text. */
  textEntry: boolean;
  /**
   * A search field: type=search, role searchbox or combobox, inside role=search or a <search> element, or a name,
   * placeholder or label that is search vocabulary.
   */
  searchField: boolean;
}

/** Where activating an element (or pressing Enter in it) would navigate (policy layer 2). */
export interface NavigationTarget {
  kind: 'link' | 'form';
  url: string;
  method: string;
  newTab: boolean;
}

export interface OptionResult {
  ok: boolean;
  error?: 'NO_SUCH_OPTION' | 'AMBIGUOUS_OPTION';
  /** Every option, for error messages; the controller decides what of it may be printed. */
  options: SelectedOption[];
  /** Labels of the options selected when the events had run (a synchronous change handler included). */
  selected: string[];
  /** The options the request matched, by index and value (their identity), with labels for display. */
  requested?: SelectedOption[];
  /** Requested values that matched more than one option, or none. */
  problem?: string;
}

/** A select option: its index and value identify it; its label is for display. */
export interface SelectedOption {
  index: number;
  value: string;
  label: string;
}

export interface HitVerdict {
  accepted: boolean;
  /** inside: the target or a node inside it; label: a label of the target, off its interactive content;
   *  nested: a separate control inside the target (a button inside a clickable card), which would take the click;
   *  ancestor: an ancestor of the target would receive the click; other: anything else. */
  kind: 'inside' | 'label' | 'nested' | 'ancestor' | 'other';
}

export interface GuardReport {
  /** none: no press reached this document; passed: the press hit the target; cancelled: it did not, and the
   *  sequence was cancelled before any page handler ran. */
  verdict: 'none' | 'passed' | 'cancelled';
  /** What was at the press point, when the guard cancelled. */
  hit: string;
  /** Trusted event types seen while armed, in order (the first 100). */
  seen: string[];
  /** Text mode: keydown and beforeinput events accepted at the target, so the controller can tell that each key or
   *  insertion of a sequence arrived there. Pointer mode: press events (pointerdown, mousedown) accepted. */
  accepted?: number;
  /** Text mode: keyups that arrived elsewhere after their key was accepted (the key's own default action, such as
   *  Tab or a submission, moved focus); they are withheld from the page, and are not a failure. */
  strayKeyups?: number;
  /** Text mode: the page itself moved focus from the target to another text editor during the sequence (a
   *  spreadsheet's cell editor), and the keys followed it there; what it moved to. */
  followed?: string;
}

/** The text guard between two keys of a sequence. */
export interface GuardStep extends GuardReport {
  /** The guard is still installed (it lapses 4 s after the last step). */
  armed: boolean;
  /** Focus is on the target now. */
  focusOk: boolean;
  /** What has focus now. */
  focus: string;
}

export interface ScrollInfo {
  top: number;
  left: number;
  height: number;
  width: number;
  clientHeight: number;
  clientWidth: number;
}

/** Page-level facts for effect evidence version 2. */
export interface PageFacts {
  /** Text of alert and live regions. */
  alerts: string[];
  /** Validation messages of invalid fields. */
  invalid: string[];
  /** Open dialogs and modal layers, described. */
  layers: string[];
}

export interface ProbeApi {
  version: number;
  state(el: Element): ProbeState;
  textDigest(el: Element, max?: number): string;
  nameSources(el: Element): string;
  mutations(): number;
  hitAccepts(target: Element, hit: Node): HitVerdict;
  describe(el: Node): string;
  armGuard(target: Element, mode: 'pointer' | 'text', lifetimeMs?: number, unfocused?: boolean): void;
  armAncestorGuard(lifetimeMs?: number): void;
  armAwayGuard(lifetimeMs?: number): void;
  armDocumentGuard(lifetimeMs?: number): void;
  armBlockGuard(kind: 'pointer' | 'text', lifetimeMs?: number): void;
  stepGuard(lifetimeMs?: number): GuardStep;
  renewGuard(lifetimeMs?: number): boolean;
  readGuard(): GuardReport;
  disarm(): void;
  scrollInfo(el: Element | null): ScrollInfo;
  glance(max?: number): Glance;
  pointFacts(x: number, y: number): PointFacts;
  where(): Where;
  addedSince(mark: number): string[];
  viewport(): { width: number; height: number };
  signature(): string;
  selectOption(el: Element, values: string[]): OptionResult;
  selectedOptions(el: Element): SelectedOption[];
  selectContents(el: Element): boolean;
  watchBlock(el: Element): string;
  blockMutations(): number;
  hasText(text: string): boolean;
  navigationTarget(el: Element, mode: 'activate' | 'enter'): NavigationTarget | null;
  focused(): Element | null;
  activeIn(root: Node): Element | null;
  documentFocused(): boolean;
  formFacts(el: Element): FormFacts;
  defaultButtonOf(el: Element): Element | null;
  approximateName(el: Element): string;
  labelFor(input: Element): Element | null;
  labelPoint(input: Element): { fx: number; fy: number } | null;
  pageFacts(): PageFacts;
  contextOf(container: Element, target: Element): { inside: boolean; text: string; shown: string };
  setNativeValue(el: Element, value: string): string;
  fileInputFacts(el: Element): FileInputFacts;
  fileChunk(el: Element, key: string, chunk: string): number;
  setFiles(el: Element, specs: Array<{ key: string; name: string; mimeType: string }>): FileInfo[];
  fileList(el: Element): FileInfo[];
}

/** One thing a person could act on, as a glance lists it: its center point in CSS pixels of the viewport. */
export interface GlanceItem {
  role: string;
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** checked, disabled, a field's value (masked for secrets) */
  state?: string;
  /** What is drawn over its center instead, when something is. */
  covered?: string;
  /** The visible control that stands in for a hidden one (a label for a hidden radio). */
  via?: string;
}

/** A glance at the viewport: what can be acted on, and what is in the way. Milliseconds, no accessibility tree. */
export interface Glance {
  ms: number;
  url: string;
  title: string;
  viewport: { width: number; height: number; scrollY: number; scrollHeight: number };
  items: GlanceItem[];
  /** How many more items there were beyond the limit. */
  more: number;
  /** Layers over most of the page: dialogs, cookie banners, overlays. */
  layers: string[];
  /** Frames on screen, with their box; their content is reached with x/y (the browser routes input into them). */
  frames: string[];
  focus: string;
}

/** What is at a point, for the fast path: its description, name, form facts and where it leads. */
export interface PointFacts {
  desc: string;
  role: string;
  name: string;
  frame: boolean;
  secret: boolean;
  editable: boolean;
  facts: FormFacts | null;
  nav: NavigationTarget | null;
  mutations: number;
  url: string;
}

/** Where the page is now: address, mutations so far, the focused element. */
export interface Where {
  url: string;
  title: string;
  mutations: number;
  /** Counts of checked, expanded, selected, pressed and open things: a change a mutation count misses. */
  states?: string;
  /** The viewport's size in CSS pixels, "WxH": x/y read at another size point somewhere else. */
  viewport?: string;
  focus: string;
  focusSecret: boolean;
  focusEditable: boolean;
  focusFacts: FormFacts | null;
}

/** A file input, for `upload`. */
export interface FileInputFacts {
  isFileInput: boolean;
  multiple: boolean;
  accept: string;
  disabled: boolean;
}

export interface FileInfo {
  name: string;
  size: number;
  type: string;
}

export function probeMain(): void {
  const g = globalThis as any;
  if (g.__nbProbe) return;

  let mutationCount = 0;
  /**
   * The text the page added, with the mutation count when it came: after an action the model is told what appeared
   * ("Stockfish played Nf6", "Message sent") instead of reading the page again. The last 80 pieces only.
   */
  const added: Array<{ n: number; t: string }> = [];
  const noteAdded = (node: Node) => {
    if (added.length && added.length > 120) added.splice(0, 40);
    const el = node instanceof Element ? node : node.parentElement;
    if (!el || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|svg)$/i.test(el.tagName)) return;
    const t = (node.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 160);
    if (!t || added[added.length - 1]?.t === t) return;
    added.push({ n: mutationCount, t });
  };
  /** File bytes for `upload`, as base64 chunks by key, until the files are built. */
  const fileChunks = new Map<string, string[]>();
  try {
    // Wren's own page border (an element marked data-nanobrowser-border) changes around every look; it is not the
    // page changing, so it is not counted.
    const own = (n: Node | null) => n instanceof Element && n.hasAttribute('data-nanobrowser-border');
    new MutationObserver(records => {
      for (const r of records) {
        if (own(r.target)) continue;
        if (r.type === 'childList' && [...r.addedNodes, ...r.removedNodes].every(own)) continue;
        mutationCount++;
        try {
          if (r.type === 'characterData') noteAdded(r.target);
          else if (r.type === 'childList') for (const n of [...r.addedNodes].slice(0, 12)) if (!own(n)) noteAdded(n);
        } catch {
          // Noting text is best effort; the count is what decides a change.
        }
      }
    }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  } catch {
    // A document without a root yet; counting starts with the next document.
  }
  // Scrolls (of the page or any element) and resizes change what is in view without a DOM mutation.
  let scrollCount = 0;
  try {
    addEventListener('scroll', () => scrollCount++, { capture: true, passive: true });
    addEventListener('resize', () => scrollCount++, { passive: true });
  } catch {
    // Counting is best effort; a missing count only means a capture is not reused.
  }
  const focusIds = new WeakMap<Element, number>();
  let nextFocusId = 1;

  const disabledByAncestor = (el: Element): boolean => {
    for (let node: Element | null = el; node;) {
      if ((node as HTMLElement).inert) return true;
      if (node.getAttribute('aria-disabled') === 'true') return true;
      // A disabled fieldset disables its controls, except those in its first legend.
      if (node.tagName === 'FIELDSET' && node !== el) {
        if ((node as HTMLFieldSetElement).disabled) {
          const legend = node.querySelector(':scope > legend');
          if (!legend || !legend.contains(el)) return true;
        }
      } else if ((node as any).disabled === true && 'disabled' in node) return true;
      const parent: Node | null = node.parentNode;
      node = parent instanceof ShadowRoot ? parent.host : (parent as Element | null);
      if (node && node.nodeType !== 1) node = null;
    }
    return false;
  };

  /** Parent in the composed tree: a shadow root's host, otherwise the parent node. */
  const composedParent = (n: Node): Node | null => {
    const p = n.parentNode;
    return p instanceof ShadowRoot ? p.host : p;
  };
  const INTERACTIVE =
    'a[href], button, input, select, textarea, summary, [contenteditable=""], [contenteditable="true"], [tabindex]';
  /**
   * A control of its own inside a target: native controls, links and the widget roles that activate. Content of an
   * editing host is text, not a control (Chrome does not follow a link there), and controls inside a shadow tree are
   * parts of their host.
   */
  const NESTED_CONTROL =
    'a[href], button, input:not([type=hidden]), select, textarea, summary, iframe, frame, object, embed, [role=button], [role=link], [role=checkbox], [role=radio], [role=switch], [role=tab], [role=menuitem], [role=menuitemcheckbox], [role=menuitemradio], [role=option]';
  /**
   * A form's own property or attribute. A control named `action`, `method`, `target` or `elements` shadows the
   * property of that name on its form (`form.action` is then the control), so they are read through the prototype.
   */
  const formProp = <K extends 'action' | 'method' | 'target' | 'elements'>(form: HTMLFormElement, name: K) =>
    Object.getOwnPropertyDescriptor(HTMLFormElement.prototype, name)!.get!.call(form) as HTMLFormElement[K];
  const formAttr = (form: HTMLFormElement, name: string) => Element.prototype.getAttribute.call(form, name);
  /** Fields that block implicit submission in Chrome when a form has no submit button (dates and times do not). */
  const BLOCKING = ['text', 'search', 'url', 'tel', 'email', 'password', 'number'];
  const isTextField = (e: Element) =>
    e.tagName === 'INPUT' && BLOCKING.includes((e as HTMLInputElement).type || 'text');
  const isSubmitterEl = (e: Element) =>
    (e.tagName === 'BUTTON' && ((e as HTMLButtonElement).type || 'submit') === 'submit') ||
    (e.tagName === 'INPUT' && ['submit', 'image'].includes((e as HTMLInputElement).type));
  /**
   * A form's submit buttons in tree order. `form.elements` leaves out image buttons, which are submit buttons too
   * (and can be the default button), so they are added from the form's tree.
   */
  const submittersOf = (owner: HTMLFormElement): Element[] => {
    const root = owner.getRootNode() as Document | ShadowRoot;
    const images = [...root.querySelectorAll('input[type=image]')].filter(i => (i as HTMLInputElement).form === owner);
    const all = [...new Set([...(formProp(owner, 'elements') as unknown as Element[]), ...images])].filter(
      isSubmitterEl,
    );
    return all.sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
  };

  /**
   * The button Enter in `el` submits its form through. In a text field it is the form's default button, its first
   * submit button, and a disabled one means no submission. In any other control (a checkbox, a radio, a select, a
   * date or range field) Chrome clicks the first submit button that is not disabled.
   */
  const enterButtonOf = (el: Element, owner: HTMLFormElement): Element | undefined => {
    const all = submittersOf(owner);
    return isTextField(el) ? all[0] : all.find(b => !b.matches(':disabled'));
  };

  /**
   * Elements whose content is never quoted in a message: a select's or a listbox's options and a textarea's text can be
   * secrets.
   */
  const UNQUOTED = new Set(['SELECT', 'TEXTAREA', 'DATALIST', 'OPTION', 'OPTGROUP', 'SCRIPT', 'STYLE', 'TEMPLATE']);

  /**
   * An element's rendered text for messages and evidence, whitespace collapsed, without the content of selects,
   * textareas and options, as the layout's display text. Stops once it has more than `max` characters.
   */
  const unquoted = (el: Element) => UNQUOTED.has(el.tagName) || el.getAttribute('role') === 'option';
  const shownText = (el: Element, max: number): string => {
    if (unquoted(el)) return '';
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode: n =>
        n.nodeType !== Node.ELEMENT_NODE
          ? NodeFilter.FILTER_ACCEPT
          : unquoted(n as Element) || (n as Element).checkVisibility?.() === false
            ? NodeFilter.FILTER_REJECT
            : NodeFilter.FILTER_SKIP,
    });
    let out = '';
    for (let n = walker.nextNode(); n && out.length <= max * 2; n = walker.nextNode()) out += ` ${n.nodeValue ?? ''}`;
    out = out.replace(/\s+/g, ' ').trim();
    return out.length > max ? `${out.slice(0, max - 1)}…` : out;
  };

  /** A control that holds a value: a text-like input, a textarea or a select (a button's value is its caption). */
  const holdsValue = (e: Element) =>
    e.tagName === 'TEXTAREA' ||
    e.tagName === 'SELECT' ||
    (e.tagName === 'INPUT' &&
      !['checkbox', 'radio', 'button', 'submit', 'reset', 'image'].includes((e as HTMLInputElement).type));

  /**
   * An approximation of an element's name, for the classifier only: never compared with Chrome's. A control that holds
   * a value is named by its labels, never by what it holds.
   */
  const nameOf = (e: Element) =>
    (
      e.getAttribute('aria-label') ||
      (holdsValue(e)
        ? [...((e as HTMLInputElement).labels ?? [])].map(l => shownText(l, 100)).join(' ')
        : (e as HTMLElement).innerText || (e as HTMLInputElement).value) ||
      e.getAttribute('alt') ||
      e.getAttribute('title') ||
      ''
    ).trim();

  const POINTER_EVENTS = [
    'pointerdown',
    'mousedown',
    'pointerup',
    'mouseup',
    'click',
    'auxclick',
    'dblclick',
    'contextmenu',
  ];
  const PRESSES = ['pointerdown', 'mousedown'];
  const TEXT_EVENTS = ['keydown', 'keypress', 'beforeinput', 'input', 'keyup'];
  let guard: {
    report: GuardReport;
    remove: () => void;
    renew: (lifetimeMs: number) => void;
    /** For the text guard: the element keys must go to, and its chain of shadow roots. */
    text?: { target: Element; roots: ShadowRoot[]; accepts: (hit: Element | null) => boolean };
  } | null = null;
  /** The report of the last guard armed in this world, kept after it is removed so it can still be read. */
  let lastReport: GuardReport = { verdict: 'none', hit: '', seen: [] };

  /** Shadow roots from the document down to the target's own root, so closed roots can be entered. */
  const rootsOf = (el: Element): ShadowRoot[] => {
    const roots: ShadowRoot[] = [];
    for (let root = el.getRootNode(); root instanceof ShadowRoot; root = root.host.getRootNode()) roots.unshift(root);
    return roots;
  };
  /** The element at a point, descending through the target's chain of shadow hosts (closed ones included). */
  const deepElementFromPoint = (x: number, y: number, roots: ShadowRoot[]): Element | null => {
    let el = document.elementFromPoint(x, y);
    for (const root of roots) {
      if (!el || el !== root.host) break;
      el = root.elementFromPoint(x, y) ?? el;
    }
    return el;
  };
  /** The focused element, through the target's chain of shadow roots. */
  const deepActiveElement = (roots: ShadowRoot[]): Element | null => {
    let el = document.activeElement;
    for (const root of roots) {
      if (!el || el !== root.host) break;
      el = root.activeElement ?? el;
    }
    return el;
  };

  const install = (
    types: string[],
    handler: (e: Event) => void,
    lifetimeMs: number,
    report: GuardReport,
    text?: { target: Element; roots: ShadowRoot[]; accepts: (hit: Element | null) => boolean },
  ) => {
    for (const type of types) window.addEventListener(type, handler, true);
    const remove = () => {
      for (const type of types) window.removeEventListener(type, handler, true);
      clearTimeout(timer);
      if (guard?.remove === remove) guard = null;
    };
    // A guard never outlives its action, even if the controller cannot disarm it (a dialog blocks the page). A key
    // sequence renews it before every key, so it lasts as long as the sequence does.
    let timer = setTimeout(remove, lifetimeMs);
    const renew = (ms: number) => {
      clearTimeout(timer);
      timer = setTimeout(remove, ms);
    };
    guard = { report, remove, renew, text };
    lastReport = report;
  };
  const note = (report: GuardReport, type: string) => {
    if (report.seen.length < 100) report.seen.push(type);
  };

  let blockCount = 0;
  let blockObserver: MutationObserver | null = null;
  const BLOCKS =
    'form, dialog, [role=dialog], [role=alertdialog], [role=menu], [role=listbox], article, section, li, tr, table, main, nav';

  const api = {
    version: 1,

    state(el: Element) {
      const tag = el.tagName.toLowerCase();
      const input = el as HTMLInputElement;
      const type = tag === 'input' ? (input.type || 'text').toLowerCase() : '';
      const textInput =
        tag === 'textarea' ||
        (tag === 'input' &&
          !['checkbox', 'radio', 'button', 'submit', 'reset', 'image', 'file', 'hidden', 'range', 'color'].includes(
            type,
          ));
      const contentEditable = (el as HTMLElement).isContentEditable === true;
      const enabled = !disabledByAncestor(el);
      const readOnly = textInput && (input.readOnly || el.getAttribute('aria-readonly') === 'true');
      const editable = enabled && ((textInput && !readOnly) || contentEditable);
      let checked: boolean | 'mixed' | null = null;
      if (tag === 'input' && (type === 'checkbox' || type === 'radio'))
        checked = input.indeterminate ? 'mixed' : input.checked;
      else if (el.hasAttribute('aria-checked')) {
        const a = el.getAttribute('aria-checked');
        checked = a === 'mixed' ? 'mixed' : a === 'true';
      }
      let value: string | null = null;
      if (tag === 'input' || tag === 'textarea' || tag === 'select') value = (el as HTMLInputElement).value;
      else if (contentEditable) value = (el as HTMLElement).innerText;
      // visibility: hidden counts as not visible; opacity 0 does not (Playwright's rule).
      const visible =
        typeof (el as any).checkVisibility === 'function'
          ? (el as any).checkVisibility({ visibilityProperty: true, checkVisibilityCSS: true })
          : true;
      return {
        connected: el.isConnected,
        tag,
        type,
        role: el.getAttribute('role') ?? '',
        visible,
        enabled,
        editable,
        contentEditable,
        checked,
        value,
        inShadow: el.getRootNode() instanceof ShadowRoot,
        autocomplete: (el.getAttribute('autocomplete') ?? '').toLowerCase(),
        name: el.getAttribute('name') ?? '',
        id: el.id,
        multiple: tag === 'select' && (el as HTMLSelectElement).multiple,
        focused: (() => {
          let a: Element | null = document.activeElement;
          while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement;
          // Closed roots hide their active element from shadowRoot; compare through the target's own root too.
          const own = el.getRootNode() as Document | ShadowRoot;
          return a === el || own.activeElement === el;
        })(),
      };
    },

    /**
     * A native select: each requested value matches an option by value, then by label, then by normalized text. None is
     * NO_SUCH_OPTION, several is AMBIGUOUS_OPTION; both list the options and change nothing. Otherwise the options are
     * selected and input and change are dispatched.
     */
    selectOption(el: Element, values: string[]) {
      const select = el as HTMLSelectElement;
      const options = [...select.options];
      const norm = (t: string) => t.replace(/\s+/g, ' ').trim().toLowerCase();
      const listing = options.map(o => ({ index: o.index, value: o.value, label: o.label }));
      const picked: HTMLOptionElement[] = [];
      for (const value of values) {
        let matches = options.filter(o => o.value === value);
        if (!matches.length) matches = options.filter(o => o.label === value);
        if (!matches.length) matches = options.filter(o => norm(o.text) === norm(value));
        if (!matches.length)
          return { ok: false, error: 'NO_SUCH_OPTION' as const, options: listing, selected: [], problem: value };
        if (matches.length > 1)
          return { ok: false, error: 'AMBIGUOUS_OPTION' as const, options: listing, selected: [], problem: value };
        picked.push(matches[0]);
      }
      if (!select.multiple && picked.length > 1) {
        return {
          ok: false,
          error: 'AMBIGUOUS_OPTION' as const,
          options: listing,
          selected: [],
          problem: values.join(', '),
        };
      }
      // What was asked for is read before the events: a change handler may rewrite the option itself.
      const requested = picked.map(o => ({ index: o.index, value: o.value, label: o.label }));
      for (const o of options) o.selected = picked.includes(o);
      select.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      select.dispatchEvent(new Event('change', { bubbles: true }));
      return {
        ok: true,
        options: listing,
        selected: [...select.selectedOptions].map(o => o.label),
        requested,
      };
    },

    /** Whether the element is a file input, and what it takes. */
    fileInputFacts(el: Element) {
      const input = el as HTMLInputElement;
      const isFileInput = el instanceof HTMLInputElement && input.type === 'file';
      return {
        isFileInput,
        multiple: isFileInput && input.multiple,
        accept: isFileInput ? input.accept : '',
        disabled: isFileInput && input.disabled,
      };
    },

    /** Holds one base64 chunk of a file: a large file arrives in several calls. */
    fileChunk(_el: Element, key: string, chunk: string) {
      const chunks = fileChunks.get(key) ?? [];
      chunks.push(chunk);
      fileChunks.set(key, chunks);
      return chunks.reduce((n, c) => n + c.length, 0);
    },

    /**
     * Builds the files from their chunks, puts them in the input through a DataTransfer and dispatches input and
     * change, as a user's choice would. Returns what the input then holds.
     */
    setFiles(el: Element, specs: Array<{ key: string; name: string; mimeType: string }>) {
      const input = el as HTMLInputElement;
      const transfer = new DataTransfer();
      for (const spec of specs) {
        const binary = atob((fileChunks.get(spec.key) ?? []).join(''));
        fileChunks.delete(spec.key);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        transfer.items.add(new File([bytes], spec.name, { type: spec.mimeType }));
      }
      input.files = transfer.files;
      input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return [...(input.files ?? [])].map(f => ({ name: f.name, size: f.size, type: f.type }));
    },

    /** The files a file input holds, for the read-back. */
    fileList(el: Element) {
      return [...((el as HTMLInputElement).files ?? [])].map(f => ({ name: f.name, size: f.size, type: f.type }));
    },

    /** A select's selected options, by index and value, for the read-back after settle. */
    selectedOptions(el: Element) {
      return [...((el as HTMLSelectElement).selectedOptions ?? [])].map(o => ({
        index: o.index,
        value: o.value,
        label: o.label,
      }));
    },

    /** Counts mutations inside the target's enclosing block (evidence version 1). */
    watchBlock(el: Element) {
      blockObserver?.disconnect();
      blockCount = 0;
      let block: Element | null = el.closest(BLOCKS);
      if (!block) {
        const root = el.getRootNode();
        block = root instanceof ShadowRoot ? root.host : document.body;
      }
      blockObserver = new MutationObserver(records => {
        blockCount += records.length;
      });
      blockObserver.observe(block ?? document.documentElement, {
        subtree: true,
        childList: true,
        attributes: true,
        characterData: true,
      });
      return api.describe(block ?? document.documentElement);
    },

    blockMutations() {
      return blockCount;
    },

    /**
     * Where the element would navigate: the href of the link it is or sits inside (javascript: links do not
     * navigate), the formaction of a submit button with a form owner, or, for Enter in a field, its form's action.
     */
    navigationTarget(el: Element, mode: 'activate' | 'enter') {
      for (let n: Node | null = el; n; n = composedParent(n)) {
        if (n.nodeType !== 1) continue;
        const e = n as HTMLAnchorElement;
        if ((e.tagName === 'A' || e.tagName === 'AREA') && e.hasAttribute('href')) {
          const url = e.href;
          if (url.toLowerCase().startsWith('javascript:')) return null;
          return { kind: 'link' as const, url, method: 'GET', newTab: !!e.target && e.target !== '_self' };
        }
      }
      const control = el as HTMLButtonElement;
      const form = (control as any).form as HTMLFormElement | null | undefined;
      if (!form) return null;
      const submitter = isSubmitterEl(el);
      if (mode === 'activate' && !submitter) return null;
      // Enter in a field submits through the default button, whose formaction, formmethod and formtarget apply.
      const via = (submitter ? el : mode === 'enter' ? enterButtonOf(el, form) : undefined) as
        HTMLButtonElement | undefined;
      // formAction reflects the document URL when the attribute is absent, so read it only when it is set.
      const url = via?.hasAttribute('formaction') ? via.formAction : formProp(form, 'action');
      const method = (via?.getAttribute('formmethod') || formProp(form, 'method') || 'get').toUpperCase();
      const target = via?.getAttribute('formtarget') || formProp(form, 'target');
      return { kind: 'form' as const, url, method, newTab: !!target && target !== '_self' };
    },

    /** The default button of the element's form owner (its first submit button in tree order), for its AX name. */
    defaultButtonOf(el: Element) {
      const owner = (el as any).form as HTMLFormElement | null | undefined;
      return owner ? (enterButtonOf(el, owner) ?? null) : null;
    },

    /**
     * The name the classifier falls back on when Chrome gives the element none because it is left out of the
     * accessibility tree (aria-hidden): hiding a control from accessibility does not hide its name from the gate.
     */
    approximateName(el: Element) {
      return nameOf(el);
    },

    /** Facts the confirmation gate's classifier needs about the element and its form owner. */
    formFacts(el: Element) {
      const tag = el.tagName.toLowerCase();
      const type = ((el as HTMLInputElement).type ?? '').toLowerCase();
      const testIds = ['data-testid', 'data-test', 'data-qa', 'data-test-id']
        .map(a => el.getAttribute(a) ?? '')
        .join(' ');
      const classes = `${typeof el.className === 'string' ? el.className : ''} ${testIds} ${el.id}`.trim();
      const DATES = ['date', 'month', 'week', 'time', 'datetime-local'];
      const owner = (el as any).form as HTMLFormElement | null | undefined;
      const field = (tag === 'input' && [...BLOCKING, ...DATES].includes(type || 'text')) || tag === 'select';
      let form: FormFacts['form'] = null;
      if (owner) {
        const elements = [...formProp(owner, 'elements')] as Element[];
        const fieldEls = elements.filter(
          e =>
            ['INPUT', 'SELECT', 'TEXTAREA'].includes(e.tagName) &&
            !['hidden', 'submit', 'image', 'button', 'reset'].includes((e as HTMLInputElement).type),
        );
        const blocking = elements.filter(isTextField);
        const submitters = submittersOf(owner);
        const first = enterButtonOf(el, owner) as HTMLButtonElement | HTMLInputElement | undefined;
        // The submission's method and address are the submitter's: the element itself when it is a submit button,
        // otherwise the default button, through which Enter submits. Its formmethod and formaction override the
        // form's (a "Continue" button with formmethod="post" in a GET form posts).
        const via = (isSubmitterEl(el) ? el : first) as HTMLButtonElement | HTMLInputElement | undefined;
        const method = (via?.getAttribute('formmethod') || formAttr(owner, 'method') || 'get').toLowerCase();
        const action = via?.hasAttribute('formaction') ? via.formAction : formProp(owner, 'action');
        const search =
          formAttr(owner, 'role') === 'search' ||
          !!owner.closest('[role=search], search') ||
          elements.some(e => e.tagName === 'INPUT' && (e as HTMLInputElement).type === 'search') ||
          // A single-field GET form is a search form, unless its one field is a textarea (a message, not a query).
          (method === 'get' && fieldEls.length === 1 && fieldEls[0].tagName !== 'TEXTAREA');
        form = {
          method,
          action,
          search,
          fields: fieldEls.length,
          blockingFields: blocking.length,
          hasSubmitButton: submitters.length > 0,
          defaultButton: first ? { name: nameOf(first), disabled: first.matches(':disabled') } : null,
        };
      }
      // A money amount: a number with a currency sign before it or a currency code or word after it.
      const findMoney = (text: string): string => {
        const signs = '$€£¥￥₹₩';
        const codes = ['USD', 'EUR', 'GBP', 'JPY', 'CNY', 'RMB', '元', '円'];
        const number = '\\d[\\d.,]*';
        const before = new RegExp(`[${signs}]\\s?${number}`);
        const after = new RegExp(`${number}\\s?(?:${codes.join('|')})`, 'i');
        return (before.exec(text) ?? after.exec(text))?.[0] ?? '';
      };
      let money = '';
      // Only the element and its parent: a wider container picks up amounts that belong to something else.
      for (const box of [el, el.parentElement]) {
        if (!money && box) money = findMoney(((box as HTMLElement).innerText ?? '').trim());
      }
      const html = el as HTMLElement;
      const textEntry =
        tag === 'textarea' ||
        html.isContentEditable === true ||
        (tag === 'input' && [...BLOCKING, ''].includes(type) && type !== 'password');
      const role = (el.getAttribute('role') ?? '').toLowerCase();
      const words = [el.getAttribute('name'), el.getAttribute('placeholder'), el.getAttribute('aria-label'), el.id]
        .filter(Boolean)
        .join(' ');
      const searchField =
        type === 'search' ||
        role === 'searchbox' ||
        role === 'combobox' ||
        !!el.closest('[role=search], search') ||
        /\b(search|query|find|lookup)\b|^q$|搜索|查找|検索/i.test(words);
      return {
        tag,
        type,
        classes,
        textEntry,
        searchField,
        isLink: !!el.closest('a[href], area[href]'),
        submitter: isSubmitterEl(el) && !!owner,
        field,
        form,
        money,
      };
    },

    /** The first rendered label of a checkbox or radio (a wrapping label, or one whose for names it). */
    labelFor(input: Element) {
      const labels = [...((input as HTMLInputElement).labels ?? [])];
      return labels.find(l => l.getClientRects().length > 0 && l.getBoundingClientRect().width > 0) ?? null;
    },

    /**
     * A point in the label, as fractions of its box, where a click activates the input: the hit rule must accept
     * it, so it is never on a link, button or other control inside the label.
     */
    labelPoint(input: Element) {
      const label = api.labelFor(input);
      if (!label) return null;
      const r = label.getBoundingClientRect();
      const roots = rootsOf(label);
      for (const fy of [0.5, 0.3, 0.7]) {
        for (const fx of [0.5, 0.1, 0.2, 0.3, 0.4, 0.6, 0.7, 0.8, 0.9, 0.05, 0.95]) {
          const hit = deepElementFromPoint(r.left + fx * r.width, r.top + fy * r.height, roots);
          if (hit && api.hitAccepts(input, hit).accepted) return { fx, fy };
        }
      }
      return null;
    },

    /** Alert and live-region text, validation messages and open dialogs or modal layers (evidence version 2). */
    pageFacts() {
      const text = (el: Element) => shownText(el, 120);
      const visible = (el: Element) => (el as HTMLElement).getClientRects().length > 0;
      const alerts = [
        ...document.querySelectorAll('[role=alert], [role=status], [aria-live=assertive], [aria-live=polite], output'),
      ]
        .filter(visible)
        .map(text)
        .filter(Boolean);
      const invalid = [...document.querySelectorAll(':invalid')]
        .filter(el => 'validationMessage' in el && (el as HTMLInputElement).validationMessage && el.tagName !== 'FORM')
        .map(el => (el as HTMLInputElement).validationMessage);
      const layers = [
        ...document.querySelectorAll('dialog[open], [role=dialog], [role=alertdialog], [aria-modal=true]'),
      ]
        .filter(visible)
        .map(
          el =>
            `${el.getAttribute('role') ?? el.tagName.toLowerCase()} "${el.getAttribute('aria-label') ?? shownText(el, 60)}"`,
        );
      return { alerts, invalid, layers };
    },

    /**
     * The record context check: is the target still inside the container, and what is the container's text: its digest,
     * compared and never printed, and the text a message may quote (`shownText`).
     */
    contextOf(container: Element, target: Element) {
      let inside = false;
      for (let n: Node | null = target; n; n = composedParent(n)) if (n === container) inside = true;
      return { inside, text: api.textDigest(container, 2000), shown: shownText(container, 80) };
    },

    /** The focused element of this document, through open and closed shadow roots it can reach. */
    focused() {
      let a: Element | null = document.activeElement;
      while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement;
      return a;
    },

    /** This document has focus and no element in it does (keys go to the body). */
    documentFocused() {
      const active = document.activeElement;
      return document.hasFocus() && (!active || active === document.body || active === document.documentElement);
    },

    /** The focused element inside a shadow root, closed ones included (the controller resolves the root). */
    activeIn(root: Node) {
      return (root as ShadowRoot).activeElement ?? null;
    },

    /** Whether the page's visible text contains `text` (whitespace collapsed). */
    hasText(text: string) {
      const norm = (t: string) => t.replace(/\s+/g, ' ').trim();
      return norm(document.body?.innerText ?? '').includes(norm(text));
    },

    /** Selects the whole content of a focused field or editor, so the next insertion replaces it. */
    selectContents(el: Element) {
      const tag = el.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') {
        try {
          (el as HTMLInputElement).select();
          return true;
        } catch {
          return false;
        }
      }
      const selection = (el.getRootNode() as Document).getSelection?.() ?? document.getSelection();
      if (!selection) return false;
      const range = document.createRange();
      range.selectNodeContents(el);
      selection.removeAllRanges();
      selection.addRange(range);
      return true;
    },

    /** Date, time, colour and range inputs: the native prototype value setter, then input and change. */
    setNativeValue(el: Element, value: string) {
      const proto = Object.getPrototypeOf(el);
      const setter =
        Object.getOwnPropertyDescriptor(proto, 'value')?.set ??
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(el, value);
      el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return (el as HTMLInputElement).value;
    },

    /**
     * The text digest: descendant text nodes in tree order, excluding shadow trees and frame content, whitespace
     * collapsed, first `max` characters (80 by default).
     */
    textDigest(el: Element, max = 80) {
      let out = '';
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      // Whitespace is collapsed as text is added, and reading stops once more than `max` characters are held: the
      // same steps as the capture's digest (`digestOf` in layout.ts), so indentation cannot make the two differ.
      for (let n = walker.nextNode(); n && out.length <= max; n = walker.nextNode())
        out = (out + (n.nodeValue ?? '')).replace(/\s+/g, ' ').trimStart();
      return out.trim().slice(0, max);
    },

    /**
     * What a layout ref's name can come from besides its text: its `aria-label`, `aria-labelledby` and `title`
     * attributes as written, and the text digests of a field's labels, sorted. One definition, shared with capture
     * (`nameSources` in layout.ts); fields separated by U+001F.
     */
    nameSources(el: Element) {
      const attrs = ['aria-label', 'aria-labelledby', 'title'].map(a => el.getAttribute(a) ?? '');
      const labelled = ['INPUT', 'SELECT', 'TEXTAREA'].includes(el.tagName)
        ? [...((el as HTMLInputElement).labels ?? [])].map(l => api.textDigest(l)).sort()
        : [];
      return [...attrs, ...labelled].join('\u001f');
    },

    mutations() {
      return mutationCount;
    },

    /** The hit rule: whether a hit-test result counts as a hit on the target. */
    hitAccepts(target: Element, hit: Node) {
      // A hit inside the target is accepted unless it is on a separate control inside it: that control would take
      // the click, and nobody classified it.
      let nested: Element | null = null;
      for (let n: Node | null = hit; n; n = composedParent(n)) {
        if (n === target) {
          return nested ? { accepted: false, kind: 'nested' as const } : { accepted: true, kind: 'inside' as const };
        }
        if (n.nodeType === 1) {
          const el = n as Element;
          if (!nested && el.matches(NESTED_CONTROL) && !(el as HTMLElement).isContentEditable) nested = el;
        }
        if (n.parentNode instanceof ShadowRoot) nested = null;
      }
      // A label whose control is the target activates it, unless the hit is on interactive content in the label.
      for (let n: Node | null = hit; n; n = composedParent(n)) {
        if (n.nodeType !== 1) continue;
        const el = n as Element;
        if (el.tagName === 'LABEL') {
          if ((el as HTMLLabelElement).control === target) return { accepted: true, kind: 'label' as const };
          break;
        }
        if (el.matches(INTERACTIVE)) break;
      }
      for (let n: Node | null = target; n; n = composedParent(n)) {
        if (n === hit) return { accepted: false, kind: 'ancestor' as const };
      }
      return { accepted: false, kind: 'other' as const };
    },

    /**
     * The dispatch-time guard. Listens on the window in the capture phase; when the trusted press arrives it re-applies
     * the hit rule at the event's coordinates. A failed check cancels the press and every later event of the sequence,
     * so no page handler runs and no default action happens.
     * In text mode it checks that every key and insertion of the sequence goes to the target, since a page handler
     * can move focus between two keys. Keys go to the element that has focus, so only the target itself is accepted:
     * a control inside it (a button in an editor) is another element, which nothing classified.
     */
    armGuard(target: Element, mode: 'pointer' | 'text', lifetimeMs = 4000, unfocused = false) {
      guard?.remove();
      const roots = rootsOf(target);
      // The document guard's target is the body: no focused element at all also counts as the body.
      const accepts = (hit: Element | null) =>
        hit === target || (unfocused && (!hit || hit === document.documentElement));
      // Text editors such as a spreadsheet's grid move focus themselves, on purpose, from the cell that was typed in to
      // their own cell editor. Keys may follow such a move once, by rule: from a plain text editor to another plain
      // text editor in the same document and the same form (or none), never to or from a secret field. The move is
      // reported, and every later key must go to the new editor.
      const plainText = (el: Element) => {
        const html = el as HTMLElement;
        const auto = (el.getAttribute('autocomplete') ?? '').toLowerCase();
        if (/password|one-time-code|cc-/.test(auto)) return false;
        if (el.tagName === 'INPUT') {
          const type = ((el as HTMLInputElement).type ?? 'text').toLowerCase();
          return ['text', 'search', 'url', 'tel', 'email', 'number', ''].includes(type);
        }
        return el.tagName === 'TEXTAREA' || html.isContentEditable === true;
      };
      const formOf = (el: Element) => (el as HTMLInputElement).form ?? el.closest('form');
      const follows = (hit: Element | null): hit is Element =>
        mode === 'text' &&
        !unfocused &&
        report.followed === undefined &&
        !!hit &&
        hit !== target &&
        hit.isConnected &&
        hit.ownerDocument === target.ownerDocument &&
        hit.getRootNode() === target.getRootNode() &&
        plainText(target) &&
        plainText(hit) &&
        formOf(hit) === formOf(target);
      const report: GuardReport =
        mode === 'text'
          ? { verdict: 'none', hit: '', seen: [], accepted: 0, strayKeyups: 0 }
          : { verdict: 'none', hit: '', seen: [], accepted: 0 };
      const cancel = (e: Event) => {
        e.preventDefault();
        e.stopImmediatePropagation();
      };
      const textGuard = mode === 'text' ? { target, roots, accepts } : undefined;
      const handler = (e: Event) => {
        if (!e.isTrusted) return;
        note(report, e.type);
        if (report.verdict === 'cancelled') return cancel(e);
        let hit: Element | null = null;
        if (mode === 'pointer') {
          if (!PRESSES.includes(e.type)) return;
          const m = e as MouseEvent;
          hit = deepElementFromPoint(m.clientX, m.clientY, roots);
        } else {
          hit = deepActiveElement(roots);
        }
        let accepted = mode === 'pointer' ? !!hit && api.hitAccepts(target, hit).accepted : accepts(hit);
        // Only a key's first event moves the guard to a new editor; a keyup elsewhere stays a stray keyup.
        if (!accepted && e.type === 'keydown' && follows(hit)) {
          report.followed = api.describe(hit);
          target = hit;
          if (textGuard) textGuard.target = hit;
          accepted = true;
        }
        if (accepted) {
          report.verdict = 'passed';
          // Keys and insertions the target took, or, for the pointer, presses (each press is checked).
          if (mode === 'pointer' || e.type === 'keydown' || e.type === 'beforeinput') report.accepted!++;
          return;
        }
        // A keyup elsewhere follows a key the target accepted, whose default action moved focus (Tab, a
        // submission): withheld from the page, but not a failure. Any other event elsewhere cancels the sequence.
        if (mode === 'text' && e.type === 'keyup') {
          report.strayKeyups!++;
          return cancel(e);
        }
        report.verdict = 'cancelled';
        report.hit = hit ? api.describe(hit) : 'nothing';
        cancel(e);
      };
      install(mode === 'pointer' ? POINTER_EVENTS : TEXT_EVENTS, handler, lifetimeMs, report, textGuard);
    },

    /**
     * The text guard for keys sent with nothing focused: they go to the body, and must keep going there; a page that
     * moves focus to a control gets none of them.
     */
    armDocumentGuard(lifetimeMs = 4000) {
      api.armGuard(document.body ?? document.documentElement, 'text', lifetimeMs, true);
    },

    /**
     * In every frame other than the target's, during a key sequence: a correctly routed key never arrives here, so
     * any key or insertion is cancelled (a stray keyup is withheld, as in the text guard). Focus moved by the page into
     * another frame, out-of-process ones included, then gets none of the text.
     */
    armAwayGuard(lifetimeMs = 4000) {
      guard?.remove();
      const report: GuardReport = { verdict: 'none', hit: '', seen: [], strayKeyups: 0 };
      const handler = (e: Event) => {
        if (!e.isTrusted) return;
        note(report, e.type);
        if (report.verdict === 'none' && e.type !== 'keyup') {
          report.verdict = 'cancelled';
          report.hit = document.activeElement ? api.describe(document.activeElement) : 'nothing';
        }
        if (report.verdict !== 'cancelled') report.strayKeyups!++;
        e.preventDefault();
        e.stopImmediatePropagation();
      };
      install(TEXT_EVENTS, handler, lifetimeMs, report);
    },

    /**
     * Withholds every trusted event of a kind from the page: for the release of a key or a mouse button that has to be
     * sent, so the browser does not keep it down, but must not take effect. A release is what activates (a click, Space
     * on a button), and no handler and no default action runs for a cancelled one.
     */
    armBlockGuard(kind: 'pointer' | 'text', lifetimeMs = 4000) {
      guard?.remove();
      const report: GuardReport = { verdict: 'cancelled', hit: 'withheld', seen: [] };
      const handler = (e: Event) => {
        if (!e.isTrusted) return;
        note(report, e.type);
        e.preventDefault();
        e.stopImmediatePropagation();
      };
      install(kind === 'pointer' ? POINTER_EVENTS : TEXT_EVENTS, handler, lifetimeMs, report);
    },

    /** Between two keys of a sequence: renews the text guard and says where focus is now. */
    stepGuard(lifetimeMs = 4000) {
      const g = guard;
      const copy = (r: GuardReport) => ({ ...r, seen: [...r.seen] });
      if (!g?.text) return { ...copy(lastReport), armed: false, focusOk: false, focus: '' };
      g.renew(lifetimeMs);
      const hit = deepActiveElement(g.text.roots);
      const focusOk = g.text.accepts(hit);
      return { ...copy(g.report), armed: true, focusOk, focus: hit ? api.describe(hit) : 'nothing' };
    },

    /** Renews whatever guard is armed in this world; false when none is. */
    renewGuard(lifetimeMs = 4000) {
      if (!guard) return false;
      guard.renew(lifetimeMs);
      return true;
    },

    /** In an ancestor frame of the target: a correctly routed press never arrives here, so any press is cancelled. */
    armAncestorGuard(lifetimeMs = 4000) {
      guard?.remove();
      const report: GuardReport = { verdict: 'none', hit: '', seen: [] };
      const handler = (e: Event) => {
        if (!e.isTrusted) return;
        note(report, e.type);
        if (report.verdict === 'none' && PRESSES.includes(e.type)) {
          report.verdict = 'cancelled';
          const m = e as MouseEvent;
          const hit = document.elementFromPoint(m.clientX, m.clientY);
          report.hit = hit ? api.describe(hit) : 'nothing';
        }
        if (report.verdict === 'cancelled') {
          e.preventDefault();
          e.stopImmediatePropagation();
        }
      };
      install(POINTER_EVENTS, handler, lifetimeMs, report);
    },

    readGuard() {
      return { ...lastReport, seen: [...lastReport.seen] };
    },

    disarm() {
      guard?.remove();
    },

    /**
     * What a capture depends on that can change without an action: DOM mutations, scrolls and resizes, the focused
     * element, and the values of form fields (typing by hand changes no DOM). Equal signatures mean the last capture
     * still shows this document. Values are hashed here and never leave the page.
     */
    signature() {
      let hash = 0;
      const add = (text: string) => {
        for (let i = 0; i < text.length; i++) hash = (Math.imul(hash, 31) + text.charCodeAt(i)) | 0;
      };
      for (const el of document.querySelectorAll('input, textarea, select')) {
        const f = el as HTMLInputElement & HTMLSelectElement;
        add(`${f.value ?? ''}\u0001${f.checked ? 1 : 0}${f.selectedIndex ?? ''}\u0002`);
      }
      const active = document.activeElement;
      let focus = 0;
      if (active) {
        focus = focusIds.get(active) ?? nextFocusId++;
        focusIds.set(active, focus);
      }
      return `${mutationCount}|${scrollCount}|${focus}|${hash}|${document.hasFocus() ? 1 : 0}`;
    },

    /** The frame's viewport in CSS pixels, scrollbars included (the layout viewport leaves them out). */
    viewport() {
      return { width: window.innerWidth, height: window.innerHeight };
    },

    /**
     * A glance at the viewport, as a person takes one: the visible things that can be acted on, each with its center
     * point, what covers it if something does, the visible stand-in of a hidden control, layers over the page and the
     * frames on screen. Plain DOM and layout reads, so it takes milliseconds even on very large pages.
     */
    glance(max = 60) {
      const t0 = performance.now();
      const frameItems: GlanceItem[] = [];
      const vw = innerWidth;
      const vh = innerHeight;
      const SEL =
        'a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=checkbox],' +
        '[role=radio],[role=tab],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=option],' +
        '[role=switch],[role=textbox],[role=combobox],[role=slider],[role=searchbox],[role=treeitem],' +
        '[contenteditable=""],[contenteditable=true],[onclick],[tabindex]:not([tabindex="-1"]),canvas,iframe,video';
      const roleOf = (el: Element): string => {
        const r = el.getAttribute('role');
        if (r) return r;
        const t = el.tagName.toLowerCase();
        if (t === 'a') return 'link';
        if (t === 'input') {
          const ty = ((el as HTMLInputElement).type || 'text').toLowerCase();
          if (ty === 'checkbox' || ty === 'radio' || ty === 'range') return ty === 'range' ? 'slider' : ty;
          if (ty === 'submit' || ty === 'button' || ty === 'reset' || ty === 'image') return 'button';
          return 'textbox';
        }
        if (t === 'select') return 'combobox';
        if (t === 'textarea') return 'textbox';
        if (t === 'summary') return 'button';
        if ((el as HTMLElement).isContentEditable) return 'textbox';
        return t === 'button' || t === 'canvas' || t === 'iframe' || t === 'video' ? t : 'clickable';
      };
      const onScreen = (r: DOMRect) =>
        r.width >= 3 && r.height >= 3 && r.bottom > 0 && r.right > 0 && r.top < vh && r.left < vw;
      const shown = (el: Element) => {
        const cs = getComputedStyle(el);
        return cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0.05;
      };
      const short = (el: Element | null) => (el ? api.describe(el).slice(0, 60) : 'nothing');
      // The words a person reads on or beside the control: a radio's label, not its value "on"; an image link's alt.
      const glanceName = (el: Element, role: string): string => {
        const clean = (t: string | null | undefined) => (t ?? '').replace(/\s+/g, ' ').trim();
        let name = '';
        if (role === 'radio' || role === 'checkbox' || role === 'switch') {
          name = clean(el.getAttribute('aria-label')) || clean(api.labelFor(el)?.textContent);
        }
        if (!name) name = clean(api.approximateName(el));
        if ((!name || name === 'on') && (role === 'radio' || role === 'checkbox'))
          name = clean(el.parentElement?.textContent);
        if (!name) {
          const img = el.querySelector('img[alt],svg title,[aria-label]');
          name = clean(img?.getAttribute('alt') ?? img?.getAttribute('aria-label') ?? img?.textContent);
        }
        if (!name) name = clean((el as HTMLElement).title);
        if (!name && el.tagName === 'A') {
          try {
            const u = new URL((el as HTMLAnchorElement).href, location.href);
            name = u.host === location.host ? u.pathname.slice(0, 40) || '/' : u.host;
          } catch {
            name = '';
          }
        }
        return name.slice(0, 50);
      };
      const items: GlanceItem[] = [];
      const boxes: Element[] = [];
      let total = 0;
      // What is in front comes first, as a person sees it: an open dialog, or a fixed panel over the middle of the
      // page. Behind a modal dialog nothing can be pressed, so only the dialog is listed.
      let front: Element | null = null;
      let modal = false;
      for (const d of document.querySelectorAll(
        'dialog[open], [aria-modal="true"], [role="dialog"], [role="alertdialog"]',
      )) {
        const r = d.getBoundingClientRect();
        if (!onScreen(r) || !shown(d)) continue;
        front = d;
        let isModal = d.getAttribute('aria-modal') === 'true';
        try {
          isModal = isModal || d.matches(':modal');
        } catch {
          // an older engine without :modal
        }
        modal = isModal;
      }
      if (!front) {
        let e = document.elementFromPoint(vw / 2, vh / 2);
        while (e && e !== document.body && e !== document.documentElement) {
          const pos = getComputedStyle(e).position;
          if (pos === 'fixed') break;
          e = e.parentElement;
        }
        if (e && e !== document.body && e !== document.documentElement) {
          const r = e.getBoundingClientRect();
          if (r.width * r.height > vw * vh * 0.12 && r.width * r.height < vw * vh * 0.95) front = e;
        }
      }
      const candidates = new Set<Element>(front ? front.querySelectorAll(SEL) : []);
      if (!modal) for (const el of document.querySelectorAll(SEL)) candidates.add(el);
      for (const el of candidates) {
        let box: Element = el;
        let via: string | undefined;
        let r = el.getBoundingClientRect();
        const role = roleOf(el);
        // A hidden radio or checkbox is acted on through what a person sees: its label.
        if ((role === 'radio' || role === 'checkbox') && (!onScreen(r) || !shown(el) || r.width < 6)) {
          const label = api.labelFor(el);
          if (!label) continue;
          const lr = label.getBoundingClientRect();
          if (!onScreen(lr) || !shown(label)) continue;
          box = label;
          r = lr;
          via = 'label';
        } else if (!onScreen(r) || !shown(el)) continue;
        // One entry per visible control: a control inside another one with almost the same box is the same thing.
        if (boxes.some(b => b.contains(box) && Math.abs(b.getBoundingClientRect().width - r.width) < 8)) continue;
        total++;
        if (items.length >= max) continue;
        boxes.push(box);
        const cx = Math.min(Math.max(r.left + r.width / 2, 1), vw - 1);
        const cy = Math.min(Math.max(r.top + r.height / 2, 1), vh - 1);
        const top = document.elementFromPoint(cx, cy);
        // Its own label drawn over it (a toggle button styled on the label) is not a cover: the press lands right.
        const ownLabel = role === 'radio' || role === 'checkbox' ? api.labelFor(el) : null;
        if (!via && ownLabel && top && (top === ownLabel || ownLabel.contains(top))) via = 'label';
        const covered =
          top &&
          top !== box &&
          !box.contains(top) &&
          !top.contains(box) &&
          !(via && (top === el || (ownLabel && (top === ownLabel || ownLabel.contains(top)))))
            ? short(top)
            : undefined;
        const input = el as HTMLInputElement;
        let state = '';
        if ('checked' in input && (role === 'checkbox' || role === 'radio' || role === 'switch'))
          state = input.checked ? 'checked' : 'unchecked';
        if ((el as HTMLButtonElement).disabled || el.getAttribute('aria-disabled') === 'true')
          state += (state ? ', ' : '') + 'disabled';
        if (role === 'textbox' && 'value' in input && input.value) {
          const secret = input.type === 'password' || /one-time-code|cc-/.test(input.autocomplete || '');
          state += (state ? ', ' : '') + 'value «' + (secret ? '••••' : String(input.value).slice(0, 30)) + '»';
        }
        if (el.getAttribute('aria-expanded'))
          state += (state ? ', ' : '') + (el.getAttribute('aria-expanded') === 'true' ? 'expanded' : 'collapsed');
        const name = glanceName(el, role);
        items.push({
          role,
          name,
          x: Math.round(cx),
          y: Math.round(cy),
          w: Math.round(r.width),
          h: Math.round(r.height),
          ...(state ? { state } : {}),
          ...(covered ? { covered } : {}),
          ...(via ? { via } : {}),
        });
      }
      // Layers over the page: an open dialog, or one positioned element under most of a 3×3 grid of points.
      const layers: string[] = [];
      if (front)
        layers.push(
          (modal
            ? 'dialog in front (the page behind cannot be pressed; its controls are listed first): '
            : 'panel in front, listed first: ') + short(front),
        );
      for (const d of document.querySelectorAll('dialog[open], [aria-modal="true"]')) {
        const r = d.getBoundingClientRect();
        if (onScreen(r) && d !== front) layers.push('dialog ' + short(d));
      }
      const counts = new Map<Element, number>();
      for (const fx of [0.2, 0.5, 0.8])
        for (const fy of [0.2, 0.5, 0.8]) {
          let e = document.elementFromPoint(vw * fx, vh * fy);
          while (e && e !== document.body) {
            const pos = getComputedStyle(e).position;
            if (pos === 'fixed' || pos === 'sticky') break;
            e = e.parentElement;
          }
          if (e && e !== document.body) counts.set(e, (counts.get(e) ?? 0) + 1);
        }
      for (const [e, n] of counts) if (n >= 5) layers.push('layer over the page: ' + short(e));
      const frames: string[] = [];
      for (const f of document.querySelectorAll('iframe, frame')) {
        const r = f.getBoundingClientRect();
        if (!onScreen(r) || r.width < 40 || r.height < 30) continue;
        let src = '';
        try {
          src = new URL((f as HTMLIFrameElement).src, location.href).host;
        } catch {
          src = '';
        }
        frames.push(
          `frame ${src || '(inline)'} at (${Math.round(r.left)},${Math.round(r.top)}) ${Math.round(r.width)}×${Math.round(r.height)}`,
        );
        // A same-origin frame is read like the page: its controls, at page x/y. A cross-origin one stays a box.
        let doc: Document | null = null;
        try {
          doc = (f as HTMLIFrameElement).contentDocument;
        } catch {
          doc = null;
        }
        if (!doc) {
          frames[frames.length - 1] += ' (another site: screenshot it, then point into it)';
          continue;
        }
        const ox = r.left + (f as HTMLElement).clientLeft;
        const oy = r.top + (f as HTMLElement).clientTop;
        let inner = 0;
        for (const el of doc.querySelectorAll(SEL)) {
          if (frameItems.length >= Math.max(10, Math.floor(max / 2))) break;
          const er = el.getBoundingClientRect();
          if (er.width < 3 || er.height < 3 || er.bottom < 0 || er.right < 0 || er.top > r.height || er.left > r.width)
            continue;
          const role = roleOf(el);
          const cx = Math.round(ox + er.left + er.width / 2);
          const cy = Math.round(oy + er.top + er.height / 2);
          if (cx < 0 || cy < 0 || cx > vw || cy > vh) continue;
          inner++;
          frameItems.push({
            role,
            name: glanceName(el, role),
            x: cx,
            y: cy,
            w: Math.round(er.width),
            h: Math.round(er.height),
            via: 'frame ' + (src || 'inline'),
          });
        }
        if (!inner) frames[frames.length - 1] += ' (nothing to press inside yet)';
      }
      items.push(...frameItems);
      // Surfaces: a large drawn area that takes input but has no controls of its own (a board, a canvas, a map, an
      // editor). Found by sampling the viewport, so the model learns its box and points inside it by geometry.
      const surfaces = new Set<Element>();
      for (const fx of [0.15, 0.35, 0.5, 0.65, 0.85])
        for (const fy of [0.2, 0.4, 0.6, 0.8]) {
          let e = document.elementFromPoint(vw * fx, vh * fy);
          let best: Element | null = null;
          while (e && e !== document.body && e !== document.documentElement) {
            const t = e.tagName.toLowerCase();
            if (t === 'canvas' || t === 'svg' || t.includes('-')) {
              const r = e.getBoundingClientRect();
              const area = r.width * r.height;
              if (area >= vw * vh * 0.04 && area <= vw * vh * 0.9 && r.width >= 120 && r.height >= 120) best = e;
            }
            e = e.parentElement;
          }
          if (
            best &&
            !surfaces.has(best) &&
            !items.some(i => i.role === 'surface' && best!.contains(document.elementFromPoint(i.x, i.y)))
          )
            surfaces.add(best);
        }
      for (const el of [...surfaces].slice(0, 3)) {
        const r = el.getBoundingClientRect();
        const already = items.findIndex(
          i =>
            i.role === 'canvas' &&
            Math.abs(i.x - (r.left + r.width / 2)) < 4 &&
            Math.abs(i.y - (r.top + r.height / 2)) < 4,
        );
        if (already >= 0) items.splice(already, 1);
        items.unshift({
          role: 'surface',
          name: short(el),
          x: Math.round(r.left),
          y: Math.round(r.top),
          w: Math.round(r.width),
          h: Math.round(r.height),
        });
      }
      const se = (document.scrollingElement ?? document.documentElement) as Element;
      return {
        ms: Math.round(performance.now() - t0),
        url: location.href,
        title: document.title,
        viewport: { width: vw, height: vh, scrollY: Math.round(se.scrollTop), scrollHeight: se.scrollHeight },
        items,
        more: Math.max(0, total - items.length),
        layers: layers.slice(0, 4),
        frames: frames.slice(0, 6),
        focus:
          document.activeElement && document.activeElement !== document.body ? short(document.activeElement) : 'none',
      };
    },

    /** What would receive a press at this point, and the facts the safety line needs about it. */
    pointFacts(x: number, y: number) {
      const el = document.elementFromPoint(x, y);
      const base = { mutations: mutationCount, url: location.href };
      if (!el)
        return {
          desc: 'nothing',
          role: '',
          name: '',
          frame: false,
          secret: false,
          editable: false,
          facts: null,
          nav: null,
          ...base,
        };
      const tag = el.tagName.toLowerCase();
      if (tag === 'iframe' || tag === 'frame' || tag === 'embed' || tag === 'object')
        return {
          desc: api.describe(el),
          role: 'frame',
          name: '',
          frame: true,
          secret: false,
          editable: false,
          facts: null,
          nav: null,
          ...base,
        };
      const control =
        el.closest(
          'a[href],button,input,select,textarea,label,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=tab],[role=menuitem],[role=option],[role=switch],[onclick]',
        ) ?? el;
      const input = control as HTMLInputElement;
      const secret =
        control.tagName === 'INPUT' &&
        (input.type === 'password' || /one-time-code|cc-/.test(input.autocomplete || ''));
      return {
        desc: api.describe(control),
        role: control.getAttribute('role') || control.tagName.toLowerCase(),
        name: api.approximateName(control).slice(0, 80),
        frame: false,
        secret,
        editable:
          (control as HTMLElement).isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(control.tagName),
        facts: api.formFacts(control),
        nav: api.navigationTarget(control, 'activate'),
        ...base,
      };
    },

    /** The address, the mutation count and the focused element: read before and after a fast action. */
    where() {
      const f = document.activeElement && document.activeElement !== document.body ? document.activeElement : null;
      const input = f as HTMLInputElement | null;
      const n = (q: string) => document.querySelectorAll(q).length;
      const states = [
        n('input:checked, option:checked'),
        n('[aria-checked="true"]'),
        n('[aria-expanded="true"]'),
        n('[aria-selected="true"]'),
        n('[aria-pressed="true"]'),
        n('dialog[open], [aria-modal="true"]'),
        input && 'value' in input ? String(input.value ?? '').length : 0,
      ].join(',');
      return {
        url: location.href,
        title: document.title,
        mutations: mutationCount,
        states,
        viewport: innerWidth + 'x' + innerHeight,
        focus: f ? api.describe(f).slice(0, 80) : 'none',
        focusSecret:
          !!input &&
          input.tagName === 'INPUT' &&
          (input.type === 'password' || /one-time-code|cc-/.test(input.autocomplete || '')),
        focusEditable:
          !!f && ((f as HTMLElement).isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(f.tagName)),
        focusFacts: f ? api.formFacts(f) : null,
      };
    },

    /** The text added since a mutation count, newest last, without repeats: at most 8 pieces, 600 characters. */
    addedSince(mark: number) {
      const out: string[] = [];
      let size = 0;
      for (let i = added.length - 1; i >= 0 && out.length < 8; i--) {
        const a = added[i];
        if (a.n < mark) break;
        if (out.some(o => o.includes(a.t))) continue;
        if (size + a.t.length > 600) break;
        size += a.t.length;
        out.unshift(a.t);
      }
      return out;
    },

    /** Scroll offsets and sizes of an element, or of the document when el is null. */
    scrollInfo(el: Element | null) {
      const e = (el ?? document.scrollingElement ?? document.documentElement) as Element;
      return {
        top: e.scrollTop,
        left: e.scrollLeft,
        height: e.scrollHeight,
        width: e.scrollWidth,
        clientHeight: e.clientHeight,
        clientWidth: e.clientWidth,
      };
    },

    /** A short description of an element for messages: tag, id, classes, role and text (`shownText`). */
    describe(node: Node) {
      const el = (node.nodeType === 1 ? node : node.parentElement) as Element | null;
      if (!el) return node.nodeName.toLowerCase();
      let out = el.tagName.toLowerCase();
      if (el.id) out += `#${el.id}`;
      const classes = typeof el.className === 'string' ? el.className.trim().split(/\s+/).filter(Boolean) : [];
      if (classes.length) out += `.${classes.slice(0, 3).join('.')}`;
      const role = el.getAttribute('role');
      if (role) out += `[role=${role}]`;
      const text = shownText(el, 60);
      if (text) out += ` "${text}"`;
      return out;
    },
  };

  Object.defineProperty(g, '__nbProbe', { value: api, enumerable: false, configurable: false, writable: false });
}
