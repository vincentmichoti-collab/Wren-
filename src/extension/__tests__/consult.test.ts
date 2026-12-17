import { describe, expect, it, vi } from 'vitest';
import { consultProvider, consultTool, shortName } from '../consult';

vi.mock('@src/agent/helper', () => ({
  askHelper: vi.fn(async (_m: unknown, _s: string, prompt: string, _sig: unknown, _max: number, image?: unknown) => ({
    text: `answer to ${prompt}${image ? ' with image' : ''}`,
    usage: null,
  })),
}));

const model = { ref: { provider: 'p', model: 'google/gemini-flash' }, profile: { vision: true } } as never;
const call = (input: unknown) => ({ toolCallId: 'c', toolName: 'consult', input });

describe('consult', () => {
  it('names the other model and offers a screenshot only for a vision model', () => {
    expect(shortName('meta/muse-ember-1.1:free')).toBe('muse-ember-1.1:free');
    const seeing = consultTool({ model: 'google/gemini-flash', vision: true });
    expect(seeing.description).toContain('gemini-flash');
    expect(JSON.stringify(seeing.parameters)).toContain('screenshot');
    expect(JSON.stringify(consultTool({ model: 'x', vision: false }).parameters)).not.toContain('screenshot');
  });

  it("returns the other model's answer, with a screenshot when asked", async () => {
    const shot = vi.fn(async () => ({ data: 'b64', mediaType: 'image/jpeg' }));
    const p = consultProvider(async () => model, shot);
    const a = await p.execute(call({ question: 'why?' }) as never, new AbortController().signal);
    expect(a).toEqual({ text: 'gemini-flash: answer to why?', isError: false });
    expect(shot).not.toHaveBeenCalled();
    const b = await p.execute(call({ question: 'look', screenshot: true }) as never, new AbortController().signal);
    expect(b.text).toBe('gemini-flash: answer to look with image');
  });

  it('reports an empty question and a missing model as errors', async () => {
    const none = consultProvider(
      async () => null,
      async () => undefined,
    );
    expect((await none.execute(call({ question: '' }) as never, new AbortController().signal)).isError).toBe(true);
    expect((await none.execute(call({ question: 'q' }) as never, new AbortController().signal)).isError).toBe(true);
  });
});
