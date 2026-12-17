// Local keyword search for memory: words of a text, how close two short texts are, and BM25 ranking over documents
// with a short excerpt around the best match. Pure, with no dependency, so it runs in the worker and in tests.

/** Common English words that say little about a task. */
const STOP = new Set(
  (
    'a an and are as at be by can could do does for from get go has have how i if in into is it its me my of on or ' +
    'our please so than that the their them then there these this to us was we were what when where which who why ' +
    'will with would you your'
  ).split(' '),
);

const HAN = /[぀-ヿ㐀-鿿豈-﫿가-힯]/u;

/**
 * The words of a text, lowercased, without stop words. Runs of Chinese, Japanese or Korean characters, which have no
 * spaces, give their single characters and their pairs.
 */
export function terms(text: string): string[] {
  const out: string[] = [];
  for (const match of text.toLowerCase().matchAll(/[\p{L}\p{N}]+/gu)) {
    const word = match[0];
    if (HAN.test(word)) {
      const chars = [...word];
      chars.forEach((c, i) => {
        out.push(c);
        if (i + 1 < chars.length) out.push(c + chars[i + 1]);
      });
      continue;
    }
    if (word.length < 2 && !/\d/.test(word)) continue;
    if (STOP.has(word)) continue;
    out.push(word);
  }
  return out;
}

/** How alike two short texts are by their words: the Dice coefficient of their word sets, 0 to 1. */
export function similarity(a: string, b: string): number {
  const x = new Set(terms(a));
  const y = new Set(terms(b));
  if (!x.size || !y.size) return 0;
  let both = 0;
  for (const w of x) if (y.has(w)) both++;
  return (2 * both) / (x.size + y.size);
}

export interface SearchDoc {
  id: string;
  text: string;
}

export interface SearchHit {
  id: string;
  score: number;
  excerpt: string;
}

/** BM25 over the documents, best first. Documents with no query word are left out. */
export function bm25(
  docs: SearchDoc[],
  query: string,
  options: { limit?: number; k1?: number; b?: number; excerpt?: number } = {},
): SearchHit[] {
  const { limit = 5, k1 = 1.2, b = 0.75 } = options;
  const wanted = [...new Set(terms(query))];
  if (!wanted.length || !docs.length) return [];
  const tokenised = docs.map(d => terms(d.text));
  const avg = tokenised.reduce((n, t) => n + t.length, 0) / docs.length || 1;
  const df = new Map<string, number>();
  for (const words of tokenised)
    for (const w of new Set(words)) if (wanted.includes(w)) df.set(w, (df.get(w) ?? 0) + 1);
  const hits: SearchHit[] = [];
  tokenised.forEach((words, i) => {
    const tf = new Map<string, number>();
    for (const w of words) if (df.has(w)) tf.set(w, (tf.get(w) ?? 0) + 1);
    if (!tf.size) return;
    let score = 0;
    for (const [w, f] of tf) {
      const n = df.get(w)!;
      const idf = Math.log(1 + (docs.length - n + 0.5) / (n + 0.5));
      score += (idf * f * (k1 + 1)) / (f + k1 * (1 - b + (b * words.length) / avg));
    }
    hits.push({ id: docs[i].id, score, excerpt: excerptOf(docs[i].text, wanted, options.excerpt ?? 240) });
  });
  return hits.sort((x, y) => y.score - x.score).slice(0, limit);
}

/** A window of the text around the first query word found, on one line. */
export function excerptOf(text: string, wanted: string[], size: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= size) return flat;
  const lower = flat.toLowerCase();
  const at = Math.min(...wanted.map(w => lower.indexOf(w)).filter(i => i >= 0), flat.length);
  const start = at >= flat.length ? 0 : Math.max(0, at - Math.floor(size / 3));
  const piece = flat.slice(start, start + size).trim();
  return `${start > 0 ? '…' : ''}${piece}${start + size < flat.length ? '…' : ''}`;
}
