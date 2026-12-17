// Markdown into a Google Doc as real formatting. Docs inserts exactly the characters it is sent, so a model that writes
// "## Rules" or "**bold**" (as every model does in chat) left those symbols in the document, and the call still
// "succeeded". This turns Markdown into plain text plus the Docs requests that style it: headings, bullets and numbered
// lists, bold, italic, code and links. Indices are UTF-16 code units, as in JavaScript strings and the Docs API.

type Request = Record<string, unknown>;

export interface DocsWrite {
  /** The text to insert, without Markdown symbols, ending with a newline. */
  text: string;
  /** Style requests to send after the insert, with indices from `start`. */
  requests: Request[];
  /** What was applied, for the tool's answer. */
  applied: { headings: number; bullets: number; numbered: number; bold: number; italic: number; links: number };
}

const HEADINGS = ['HEADING_1', 'HEADING_2', 'HEADING_3', 'HEADING_4', 'HEADING_5', 'HEADING_6'];

/** Whether the text uses Markdown that Docs would otherwise show as symbols. */
export function looksLikeMarkdown(text: string): boolean {
  return /^(#{1,6} |\s*[-*+] |\s*\d+[.)] )|\*\*[^*\n]+\*\*|\[[^\]\n]+\]\([^)\s]+\)/m.test(text);
}

/** Inline Markdown of one line: the plain text and its spans (offsets within the line). */
function inline(line: string): {
  text: string;
  spans: Array<{ from: number; to: number; style: Request; field: string }>;
} {
  const spans: Array<{ from: number; to: number; style: Request; field: string }> = [];
  let out = '';
  const re = /\*\*(.+?)\*\*|__(.+?)__|\[([^\]]+)\]\(([^)\s]+)\)|`([^`]+)`|\*([^*\s][^*]*?)\*|_([^_\s][^_]*?)_/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(line))) {
    out += line.slice(last, m.index);
    last = m.index + m[0].length;
    const from = out.length;
    if (m[1] !== undefined || m[2] !== undefined) {
      out += m[1] ?? m[2];
      spans.push({ from, to: out.length, style: { bold: true }, field: 'bold' });
    } else if (m[3] !== undefined) {
      out += m[3];
      spans.push({ from, to: out.length, style: { link: { url: m[4] } }, field: 'link' });
    } else if (m[5] !== undefined) {
      out += m[5];
      spans.push({
        from,
        to: out.length,
        style: { weightedFontFamily: { fontFamily: 'Roboto Mono' } },
        field: 'weightedFontFamily',
      });
    } else {
      out += m[6] ?? m[7];
      spans.push({ from, to: out.length, style: { italic: true }, field: 'italic' });
    }
  }
  out += line.slice(last);
  return { text: out, spans };
}

/** The text and style requests for Markdown inserted at `start`. */
export function markdownToDocs(markdown: string, start: number): DocsWrite {
  const applied = { headings: 0, bullets: 0, numbered: 0, bold: 0, italic: 0, links: 0 };
  const styles: Request[] = [];
  const paragraphs: Request[] = [];
  const lists: Array<{ from: number; to: number; numbered: boolean }> = [];
  let text = '';
  for (const raw of markdown.replace(/\r\n/g, '\n').replace(/\n+$/, '').split('\n')) {
    let line = raw;
    let heading = 0;
    let list: 'bullet' | 'number' | null = null;
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    const b = /^\s*[-*+]\s+(.*)$/.exec(line);
    const n = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (h) {
      heading = h[1].length;
      line = h[2];
    } else if (b) {
      list = 'bullet';
      line = b[1];
    } else if (n) {
      list = 'number';
      line = n[1];
    }
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(raw)) line = '';
    const { text: plain, spans } = inline(line);
    const from = start + text.length;
    text += `${plain}\n`;
    const to = start + text.length;
    for (const s of spans) {
      styles.push({
        updateTextStyle: {
          range: { startIndex: from + s.from, endIndex: from + s.to },
          textStyle: s.style,
          fields: s.field,
        },
      });
      if (s.field === 'bold') applied.bold++;
      else if (s.field === 'italic') applied.italic++;
      else if (s.field === 'link') applied.links++;
    }
    // Every paragraph gets its style: a new paragraph would otherwise take the style of the one it was split from.
    paragraphs.push({
      updateParagraphStyle: {
        range: { startIndex: from, endIndex: to },
        paragraphStyle: { namedStyleType: heading ? HEADINGS[heading - 1] : 'NORMAL_TEXT' },
        fields: 'namedStyleType',
      },
    });
    if (heading) applied.headings++;
    if (list) {
      const numbered = list === 'number';
      const prev = lists[lists.length - 1];
      if (prev && prev.to === from && prev.numbered === numbered) prev.to = to;
      else lists.push({ from, to, numbered });
      if (numbered) applied.numbered++;
      else applied.bullets++;
    }
  }
  const bullets = lists.map(l => ({
    createParagraphBullets: {
      range: { startIndex: l.from, endIndex: l.to },
      bulletPreset: l.numbered ? 'NUMBERED_DECIMAL_ALPHA_ROMAN' : 'BULLET_DISC_CIRCLE_SQUARE',
    },
  }));
  // Paragraph styles and bullets first: setting a paragraph's named style resets its text, so bold and links go last.
  return { text, requests: [...paragraphs, ...bullets, ...styles], applied };
}

/** A short account of what the write applied, so the model knows the result without reading the doc back. */
export function appliedSummary(a: DocsWrite['applied']): string {
  const parts = [
    a.headings && `${a.headings} heading${a.headings > 1 ? 's' : ''}`,
    a.bullets && `${a.bullets} bullet${a.bullets > 1 ? 's' : ''}`,
    a.numbered && `${a.numbered} numbered item${a.numbered > 1 ? 's' : ''}`,
    a.bold && `${a.bold} bold`,
    a.italic && `${a.italic} italic`,
    a.links && `${a.links} link${a.links > 1 ? 's' : ''}`,
  ].filter(Boolean);
  return parts.length ? `Formatted from Markdown: ${parts.join(', ')}.` : 'Plain text, no formatting.';
}
