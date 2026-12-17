import { describe, expect, it } from 'vitest';
import { looksLikeMarkdown, markdownToDocs } from '../markdown-docs';

describe('Markdown into a Google Doc', () => {
  it('removes the symbols and styles headings, bullets, bold and links at the right indices', () => {
    const w = markdownToDocs('# Chess\nIntro with **bold** text.\n- The [board](https://x.org)\n- Pieces', 1);
    expect(w.text).toBe('Chess\nIntro with bold text.\nThe board\nPieces\n');
    const at = (r: Record<string, unknown>) =>
      (Object.values(r)[0] as { range: { startIndex: number; endIndex: number } }).range;
    const heading = w.requests.find(
      r =>
        (r.updateParagraphStyle as { paragraphStyle?: { namedStyleType?: string } })?.paragraphStyle?.namedStyleType ===
        'HEADING_1',
    )!;
    expect(at(heading)).toEqual({ startIndex: 1, endIndex: 7 });
    const bold = w.requests.find(r => (r.updateTextStyle as { fields?: string })?.fields === 'bold')!;
    expect(w.text.slice(at(bold).startIndex - 1, at(bold).endIndex - 1)).toBe('bold');
    const link = w.requests.find(r => (r.updateTextStyle as { fields?: string })?.fields === 'link')!;
    expect(w.text.slice(at(link).startIndex - 1, at(link).endIndex - 1)).toBe('board');
    const bullets = w.requests.filter(r => r.createParagraphBullets);
    expect(bullets).toHaveLength(1);
    expect(w.text.slice(at(bullets[0]).startIndex - 1, at(bullets[0]).endIndex - 1)).toBe('The board\nPieces\n');
    expect(w.applied).toMatchObject({ headings: 1, bullets: 2, bold: 1, links: 1 });
    // Text styles come after every paragraph style: a named style set later would reset them.
    const lastParagraph = w.requests.map(r => Object.keys(r)[0]).lastIndexOf('updateParagraphStyle');
    const firstText = w.requests.map(r => Object.keys(r)[0]).indexOf('updateTextStyle');
    expect(firstText).toBeGreaterThan(lastParagraph);
  });

  it('tells Markdown from plain text', () => {
    expect(looksLikeMarkdown('## Rules\nplain')).toBe(true);
    expect(looksLikeMarkdown('A plain sentence - with a dash.')).toBe(false);
  });
});
