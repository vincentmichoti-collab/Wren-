import { describe, expect, it } from 'vitest';
import { decodeEntities, htmlToText, judgeFetched, titleOf } from '../extract';
import type { FetchedPage } from '../extract';

const page = (body: string, over: Partial<FetchedPage> = {}): FetchedPage => ({
  url: 'https://news.example/story',
  finalUrl: 'https://news.example/story',
  status: 200,
  contentType: 'text/html; charset=utf-8',
  headers: {},
  body,
  ...over,
});

const ARTICLE = `<!doctype html><html><head><title>Rain &amp; shine</title><script>var x = "<p>not text</p>";</script>
<style>p{color:red}</style></head><body><nav><a href="/">Home</a> <a href="/about">About</a></nav>
<main><h1>Rain &amp; shine</h1><p>The forecast for <b>Nairobi</b> calls for rain on Tuesday &mdash; then sun.</p>
<p>${'Long paragraph text. '.repeat(15)}</p>
<ul><li>Tuesday: rain</li><li>Wednesday: sun</li></ul>
<table><tr><th>Day</th><th>High</th></tr><tr><td>Tue</td><td>21°</td></tr></table>
<p>Read <a href="/more?id=2">the full report</a> or <a href="javascript:void(0)">nothing</a>.</p>
<img src="map.png" alt="Rain map"></main><footer>© 2026 News</footer></body></html>`;

describe('htmlToText', () => {
  const text = htmlToText(ARTICLE, { baseUrl: 'https://news.example/story' });

  it('keeps headings, paragraphs, lists and table rows', () => {
    expect(text).toContain('# Rain & shine');
    expect(text).toContain('The forecast for Nairobi calls for rain on Tuesday — then sun.');
    expect(text).toContain('- Tuesday: rain');
    expect(text).toContain('Day | High');
    expect(text).toContain('Tue | 21°');
  });

  it('keeps links as absolute addresses and images as their alt text', () => {
    expect(text).toContain('[the full report](https://news.example/more?id=2)');
    expect(text).not.toContain('javascript:');
    expect(text).toContain('[image: Rain map]');
  });

  it('leaves out scripts, styles, navigation and the footer', () => {
    expect(text).not.toContain('not text');
    expect(text).not.toContain('color:red');
    expect(text).not.toContain('About');
    expect(text).not.toContain('© 2026');
  });

  it('reads the title', () => {
    expect(titleOf(ARTICLE)).toBe('Rain & shine');
  });
});

describe('decodeEntities', () => {
  it('decodes named and numeric entities and leaves unknown ones', () => {
    expect(decodeEntities('a&nbsp;b &#233; &#x1F600; &bogus;')).toBe('a b é 😀 &bogus;');
  });
});

describe('judgeFetched', () => {
  it('reads a public article', () => {
    const j = judgeFetched(page(ARTICLE));
    expect(j.kind).toBe('page');
    if (j.kind === 'page') expect(j.title).toBe('Rain & shine');
  });

  it('sends a bot check to a tab', () => {
    const j = judgeFetched(
      page('<html><head><title>Just a moment...</title></head><body>Checking your browser</body></html>', {
        status: 403,
        headers: { server: 'cloudflare', 'cf-mitigated': 'challenge' },
      }),
    );
    expect(j).toMatchObject({ kind: 'needs-tab', reason: 'bot-check' });
    expect(judgeFetched(page('<html>rate limited</html>', { status: 429 }))).toMatchObject({ reason: 'bot-check' });
  });

  it('sends a sign-in wall to a tab', () => {
    expect(judgeFetched(page('', { status: 401 }))).toMatchObject({ kind: 'needs-tab', reason: 'sign-in' });
    expect(
      judgeFetched(page('<html><body>Sign in</body></html>', { finalUrl: 'https://news.example/login?next=/story' })),
    ).toMatchObject({ kind: 'needs-tab', reason: 'sign-in' });
    const form = '<html><body><h1>Sign in</h1><form><input name=u><input type="password" name=p></form></body></html>';
    expect(judgeFetched(page(form))).toMatchObject({ kind: 'needs-tab', reason: 'sign-in' });
  });

  it('sends a page drawn by JavaScript to a tab', () => {
    const app = `<html><body><div id="root"></div><noscript>You need to enable JavaScript to run this app.</noscript>
      <script src="a.js"></script><script src="b.js"></script><script src="c.js"></script></body></html>`;
    expect(judgeFetched(page(app))).toMatchObject({ kind: 'needs-tab', reason: 'needs-javascript' });
  });

  it('reports errors and other content without learning anything', () => {
    expect(judgeFetched(page('nope', { status: 404 }))).toEqual({ kind: 'error', detail: 'the site answered 404' });
    expect(judgeFetched(page('%PDF', { contentType: 'application/pdf' }))).toMatchObject({ kind: 'error' });
  });

  it('passes plain text and JSON through', () => {
    expect(judgeFetched(page('{"a":1}', { contentType: 'application/json' }))).toEqual({
      kind: 'page',
      title: '',
      text: '{"a":1}',
    });
  });

  it('does not take a long article with a sign-in box in the corner for a sign-in wall', () => {
    const body = ARTICLE.replace('</main>', '<form><input type="password"></form></main>').replace(
      'Long paragraph text. '.repeat(15),
      'Long paragraph text. '.repeat(80),
    );
    expect(judgeFetched(page(body)).kind).toBe('page');
  });
});

describe('page furniture and long link lists', () => {
  const base = { baseUrl: 'https://example.org/a' };

  it('reads a tag whole when an attribute value holds ">"', () => {
    const html = `<main><div data-mw='{"x":"a > b <ref>"}'>Kept text that is long enough to be the main content of the page here.</div></main>`;
    const text = htmlToText(html, base);
    expect(text).toContain('Kept text');
    expect(text).not.toContain('data-mw');
    expect(text).not.toContain('<ref>');
  });

  it('drops menus and language lists inside the main content, with nested elements of the same tag', () => {
    const html = `<main><div class="vector-menu languages"><div><a href="/x">Deutsch</a></div><div>Français</div></div>
      <nav>Skip</nav><div role="navigation">Jump to</div>
      <p>The article starts here and goes on long enough to count as the main content of this page, surely.</p></main>`;
    const text = htmlToText(html, base);
    expect(text).toContain('The article starts here');
    for (const gone of ['Deutsch', 'Français', 'Skip', 'Jump to']) expect(text).not.toContain(gone);
  });

  it('collapses a long run of link-only list items', () => {
    const items = Array.from({ length: 12 }, (_, i) => `<li><a href="/l${i}">Link ${i}</a></li>`).join('');
    const html = `<main><p>Intro paragraph that is long enough to make this the main content of the page for sure.</p><ul>${items}</ul></main>`;
    const text = htmlToText(html, base);
    expect(text).toContain('[12 links left out]');
    expect(text).not.toContain('Link 3');
  });
});
