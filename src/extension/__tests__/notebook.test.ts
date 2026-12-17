import { describe, expect, it } from 'vitest';
import { editNotebook, NOTEBOOK_MAX } from '../notebook';

describe('notebook', () => {
  it('adds, replaces and removes lines', () => {
    let lines = editNotebook([], { action: 'add', text: 'Gmail is at mail.google.com/mail/u/0' }) as string[];
    lines = editNotebook(lines, { action: 'replace', old: 'Gmail', text: 'Gmail: account 0 is work' }) as string[];
    expect(lines).toEqual(['Gmail: account 0 is work']);
    expect(editNotebook(lines, { action: 'remove', old: 'account 0' })).toEqual([]);
  });

  it('refuses secrets and keeps the cap', () => {
    expect(editNotebook([], { action: 'add', text: 'password: hunter2' })).toMatch(/refused/);
    expect(editNotebook(['x'.repeat(NOTEBOOK_MAX - 5)], { action: 'add', text: 'one more line' })).toMatch(
      /would hold/,
    );
  });
});

describe('skill programs', () => {
  it('finds a program that needs no inputs', async () => {
    const { programOf } = await import('../skills');
    const code = "const r = await tools.fetch({ url: 'https://x.org/i.json' });\nreturn { v: r[0].version };";
    expect(programOf(`Steps.\n\n\`\`\`javascript\n${code}\n\`\`\``)).toBe(code);
    expect(programOf('```js\nreturn await tools.fetch({ url: "https://x.org/{repo}" });\n```')).toBeNull();
    expect(programOf('No code here.')).toBeNull();
  });
});
