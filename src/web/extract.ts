// Fetch-first reading: what Wren makes of a page it fetched over plain HTTP, without a tab and without cookies.
// Two pure parts, so they run in the service worker (which has no DOMParser) and in unit tests:
//  - judgeFetched decides whether the response is a readable public page, or something only a real tab can handle
//    (a sign-in wall, a bot check, a page that is empty without JavaScript), and says why;
//  - htmlToText turns HTML into compact Markdown-like text: headings, paragraphs, lists, table rows and links.

export interface FetchedPage {
  /** The address asked for, and the one the response came from after redirects. */
  url: string;
  finalUrl: string;
  status: number;
  contentType: string;
  /** Response headers, lower-case names. */
  headers: Record<string, string>;
  body: string;
}

/** Why a page needs the browser: the site store remembers it, so the next read goes to a tab at once. */
export type TabReason = 'sign-in' | 'bot-check' | 'needs-javascript';

export type Judgement =
  | { kind: 'page'; title: string; text: string }
  | { kind: 'needs-tab'; reason: TabReason; detail: string }
  /** Not a page Wren reads this way (a 404, a PDF), with nothing to learn about the site. */
  | { kind: 'error'; detail: string };

// ---------------------------------------------------------------------------------------------------------------
// HTML to text

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  copy: '©',
  reg: '®',
  trade: '™',
  euro: '€',
  pound: '£',
  yen: '¥',
  middot: '·',
  bull: '•',
  times: '×',
  laquo: '«',
  raquo: '»',
  deg: '°',
};

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code: string) => {
    if (code[0] === '#') {
      const n = code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : whole;
    }
    return ENTITIES[code.toLowerCase()] ?? whole;
  });
}

/** Removes whole elements, content included (script, style, …). Unclosed ones run to the end. */
function dropElements(html: string, tags: string[]): string {
  let out = html;
  for (const tag of tags) {
    out = out.replace(new RegExp(`<${tag}\\b[\\s\\S]*?(?:</${tag}\\s*>|$)`, 'gi'), ' ');
  }
  return out;
}

/**
 * Page furniture inside the content: menus, tables of contents, language lists, breadcrumbs, cookie and share bars.
 * Matched on role, or on a whole word of class or id.
 */
const FURNITURE_ROLE = /^(?:navigation|menu|menubar|banner|search|contentinfo|tablist)$/i;
const FURNITURE_NAME =
  /(?:^|[\s_-])(?:nav|navbar|navbox|navigation|menu|menus|sidebar|toc|breadcrumbs?|cookie|consent|share|sharing|social|lang|languages|language-list|interlanguage|skip|jump|mw-jump-link|vector-menu|catlinks|footer|header-nav|site-header|subscribe|newsletter|related-links|advert|ads?)(?:$|[\s_-])/i;

const VOID_TAGS = new Set([
  'br',
  'hr',
  'img',
  'input',
  'meta',
  'link',
  'source',
  'wbr',
  'area',
  'col',
  'embed',
  'track',
]);

/**
 * Removes elements that are page furniture (FURNITURE_ROLE, FURNITURE_NAME), with what they contain. Nesting of the same
 * tag is counted, so a menu's inner <div>s do not end it early. An element left unclosed is removed to the end.
 */
export function dropFurniture(html: string): string {
  const open = /<([a-z][a-z0-9]*)\b([^>]*)>/gi;
  let out = '';
  let from = 0;
  let m: RegExpExecArray | null;
  while ((m = open.exec(html))) {
    const tag = m[1].toLowerCase();
    if (VOID_TAGS.has(tag) || m[0].endsWith('/>')) continue;
    const attrs = m[2];
    const role = attr(`<x ${attrs}>`, 'role');
    const names = `${attr(`<x ${attrs}>`, 'class')} ${attr(`<x ${attrs}>`, 'id')}`;
    if (!FURNITURE_ROLE.test(role) && !FURNITURE_NAME.test(names)) continue;
    // Find the matching close, counting nested elements of the same tag.
    const scan = new RegExp(`<(/?)${tag}\\b[^>]*>`, 'gi');
    scan.lastIndex = open.lastIndex;
    let depth = 1;
    let end = html.length;
    let s: RegExpExecArray | null;
    while ((s = scan.exec(html))) {
      if (s[1]) depth--;
      else if (!s[0].endsWith('/>')) depth++;
      if (depth === 0) {
        end = scan.lastIndex;
        break;
      }
    }
    out += `${html.slice(from, m.index)} `;
    from = end;
    open.lastIndex = end;
  }
  return out + html.slice(from);
}

/** Runs of this many list lines that are only a link become one line saying how many were left out. */
const LINK_RUN = 8;

function collapseLinkRuns(lines: string[]): string[] {
  const out: string[] = [];
  let run: string[] = [];
  const flush = () => {
    if (run.length >= LINK_RUN) out.push(`- [${run.length} links left out]`);
    else out.push(...run);
    run = [];
  };
  for (const line of lines) {
    if (/^- \[[^\]]{0,120}\]\([^)]*\)$/.test(line)) run.push(line);
    else if (line === '' && run.length) continue;
    else {
      flush();
      out.push(line);
    }
  }
  flush();
  return out;
}

/** Attributes the conversion reads; every other attribute is dropped first (see slimTags). */
const KEPT_ATTRIBUTES = new Set(['href', 'alt', 'role', 'class', 'id']);

/**
 * Rewrites every tag with only the attributes in KEPT_ATTRIBUTES. Attribute values may hold ">" (Wikipedia's data-mw
 * JSON does), which would end a tag early for the simple patterns used after this; here quoted values are read whole.
 */
export function slimTags(html: string): string {
  return html.replace(
    /<([a-zA-Z][a-zA-Z0-9-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g,
    (_whole, name: string, attrs: string) => {
      const kept: string[] = [];
      for (const a of attrs.matchAll(/([^\s=/"'<>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) {
        const key = a[1].toLowerCase();
        if (!KEPT_ATTRIBUTES.has(key)) continue;
        const value = (a[2] ?? a[3] ?? a[4] ?? '').replace(/"/g, '&quot;').replace(/>/g, '&gt;');
        kept.push(`${key}="${value}"`);
      }
      const selfClosing = /\/\s*$/.test(attrs) ? ' /' : '';
      return `<${name}${kept.length ? ` ${kept.join(' ')}` : ''}${selfClosing}>`;
    },
  );
}

/** The inner HTML of the first element with this tag, or null. */
function innerOf(html: string, tag: string): string | null {
  const m = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}\\s*>`, 'i').exec(html);
  return m ? m[1] : null;
}

function attr(tag: string, name: string): string {
  const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag);
  return decodeEntities(m ? (m[1] ?? m[2] ?? m[3] ?? '') : '').trim();
}

function absolute(href: string, base: string): string | null {
  if (!href || href.startsWith('#') || /^(?:javascript|data|mailto|tel):/i.test(href)) return null;
  try {
    const url = new URL(href, base);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

/** Plain text of an HTML fragment, tags removed and whitespace collapsed. */
export function plainText(html: string): string {
  return decodeEntities(html.replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

export interface TextOptions {
  /** The page's address, for resolving links. */
  baseUrl: string;
  /** Keep links as [text](url). Default true. */
  links?: boolean;
}

/** The page's title: <title>, else the first h1. */
export function titleOf(html: string): string {
  const title = innerOf(html, 'title');
  if (title && plainText(title)) return plainText(title);
  const h1 = innerOf(html, 'h1');
  return h1 ? plainText(h1) : '';
}

/**
 * Converts HTML to compact text. Prefers <main> or <article> when they hold most of the content, and leaves out
 * scripts, styles, navigation, page footers, forms' hidden parts and inline images (an image keeps its alt text).
 */
export function htmlToText(html: string, options: TextOptions): string {
  const links = options.links ?? true;
  let body = slimTags(html.replace(/<!--[\s\S]*?-->/g, ' '));
  body = dropElements(body, ['head', 'script', 'style', 'noscript', 'template', 'svg', 'iframe', 'canvas', 'object']);
  const inner = innerOf(body, 'body') ?? body;
  // The main content, when the page marks it and it is substantial; otherwise the body without its chrome.
  const main = innerOf(inner, 'main') ?? innerOf(inner, 'article');
  let content =
    main && plainText(main).length >= 200 ? main : dropElements(inner, ['nav', 'footer', 'aside', 'dialog']);
  // Inside the content too: menus, language lists and the like, then the elements that are never content.
  content = dropElements(dropFurniture(content), ['nav', 'select', 'button', 'dialog']);

  content = content
    // Headings become "#" lines.
    .replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1\s*>/gi, (_m, level: string, text: string) => {
      const t = plainText(text);
      return t ? `\n\n${'#'.repeat(Number(level))} ${t}\n\n` : '\n';
    })
    // Links keep their address, made absolute.
    .replace(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi, (_m, attrs: string, text: string) => {
      const t = plainText(text);
      if (!t) return ' ';
      const href = links ? absolute(attr(`<a ${attrs}>`, 'href'), options.baseUrl) : null;
      return href ? ` [${t.slice(0, 120)}](${href}) ` : ` ${t} `;
    })
    .replace(/<img\b[^>]*>/gi, tag => {
      const alt = attr(tag, 'alt');
      return alt ? ` [image: ${alt.slice(0, 120)}] ` : ' ';
    })
    .replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(/<\/(?:td|th)\s*>/gi, ' | ')
    .replace(/<(?:br|hr)\b[^>]*>/gi, '\n')
    .replace(
      /<\/?(?:p|div|section|tr|table|ul|ol|dl|dt|dd|blockquote|pre|figure|figcaption|header|form|fieldset)\b[^>]*>/gi,
      '\n',
    )
    .replace(/<[^>]*>/g, ' ');

  return collapseLinkRuns(
    decodeEntities(content)
      .split('\n')
      // Any run of whitespace in a line (no-break spaces included) becomes one space.
      .map(line => line.replace(/\s+/g, ' ').trim())
      .map(line => line.replace(/(?:\s*\|\s*)+$/, '').trim())
      .filter((line, i, all) => line !== '-' && !(line === '' && all[i - 1] === '')),
  )
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// ---------------------------------------------------------------------------------------------------------------
// Judging a response

const CHALLENGE_MARKERS = [
  /<title>\s*just a moment/i,
  /cf-browser-verification|challenge-platform|cf_chl_|cf-turnstile/i,
  /captcha-delivery\.com|datadome/i,
  /px-captcha|perimeterx/i,
  /g-recaptcha|hcaptcha\.com|recaptcha\/api/i,
  /are you a (?:robot|human)|verify (?:that )?you are (?:a )?human|unusual traffic from your computer/i,
  /<title>\s*(?:access denied|attention required|security check)/i,
];

const SIGN_IN_PATH =
  /(?:^|\/)(?:login|log-in|signin|sign-in|sign_in|auth|sso|oauth|account\/login|session\/new)(?:[/?#.]|$)/i;

const NEEDS_JS_MARKERS =
  /(?:please |you need to )?enable javascript|javascript (?:is )?(?:required|disabled)|requires javascript|doesn'?t work properly without javascript/i;

/** The share of a page's text that a sign-in form would leave: too little real content around a password field. */
const SIGN_IN_TEXT_MAX = 1200;
/** Below this much text, a page heavy with script is taken to be drawn by JavaScript. */
const THIN_TEXT = 200;

function header(page: FetchedPage, name: string): string {
  return page.headers[name] ?? '';
}

export function judgeFetched(page: FetchedPage): Judgement {
  const { status, body } = page;
  const type = page.contentType.toLowerCase();
  const finalPath = (() => {
    try {
      const u = new URL(page.finalUrl);
      return u.pathname;
    } catch {
      return '';
    }
  })();
  const finalHost = (() => {
    try {
      return new URL(page.finalUrl).hostname;
    } catch {
      return '';
    }
  })();

  if (status === 401 || status === 407) {
    return { kind: 'needs-tab', reason: 'sign-in', detail: `the site answered ${status}: it needs a sign-in` };
  }
  const challenged =
    header(page, 'cf-mitigated') === 'challenge' || CHALLENGE_MARKERS.some(m => m.test(body.slice(0, 200_000)));
  if (challenged || status === 429 || (status === 403 && /cloudflare|akamai|datadome/i.test(header(page, 'server')))) {
    return {
      kind: 'needs-tab',
      reason: 'bot-check',
      detail: challenged ? 'the site showed a bot check' : `the site refused a plain request (${status})`,
    };
  }
  if (status >= 400) return { kind: 'error', detail: `the site answered ${status}` };
  if (
    page.finalUrl !== page.url &&
    (SIGN_IN_PATH.test(finalPath) || /^(?:accounts?|login|auth|sso)\./i.test(finalHost))
  ) {
    return {
      kind: 'needs-tab',
      reason: 'sign-in',
      detail: `the site redirected to a sign-in page (${finalHost}${finalPath})`,
    };
  }

  if (/^(?:text\/plain|text\/markdown|application\/json|text\/csv)/.test(type)) {
    return { kind: 'page', title: '', text: body.trim() };
  }
  if (!/html|xml/.test(type) && type) return { kind: 'error', detail: `it is not a web page (${type.split(';')[0]})` };

  const text = htmlToText(body, { baseUrl: page.finalUrl });
  const title = titleOf(body);
  const words = plainText(text);
  if (/<input\b[^>]*type\s*=\s*["']?password/i.test(body) && words.length < SIGN_IN_TEXT_MAX) {
    return { kind: 'needs-tab', reason: 'sign-in', detail: 'the page is a sign-in form' };
  }
  const scripts = (body.match(/<script\b/gi) ?? []).length;
  if (words.length < THIN_TEXT && (NEEDS_JS_MARKERS.test(body) || scripts >= 3 || body.length > 20_000)) {
    return {
      kind: 'needs-tab',
      reason: 'needs-javascript',
      detail: `the page has almost no text without JavaScript (${words.length} characters)`,
    };
  }
  return { kind: 'page', title, text };
}
