import { afterEach, describe, expect, it } from 'vitest';
import { createBridgeHandler } from '..';
import { clearLogs, installLogRing, readLogs, transcript } from '../dev';
import type { Entry } from '@src/store/types';

const base = { parentId: null, conversationId: 'c', at: '2026-12-03T00:00:00Z' };

describe('the developer tools', () => {
  afterEach(() => clearLogs());

  it('traces a run: the message, each call with its arguments, results and errors', () => {
    const branch = [
      {
        ...base,
        id: '1',
        type: 'message',
        message: { role: 'user', parts: [{ type: 'text', text: 'Open the sheet' }] },
      },
      {
        ...base,
        id: '2',
        type: 'message',
        message: {
          role: 'assistant',
          parts: [{ type: 'tool-call', toolCallId: 't', toolName: 'click', input: { target: 'e4' } }],
        },
      },
      {
        ...base,
        id: '3',
        type: 'message',
        message: {
          role: 'tool',
          parts: [{ type: 'tool-result', toolCallId: 't', toolName: 'click', text: 'error STALE_REF', isError: true }],
        },
      },
    ] as unknown as Entry[];
    expect(transcript(branch)).toBe('USER: Open the sheet\n→ click {"target":"e4"}\n✗ click: error STALE_REF');
  });

  it('keeps warnings, errors and tagged info lines for wren_logs, not plain info', () => {
    installLogRing({});
    console.warn('careful');
    console.info('plain');
    console.info('[timing] run 1');
    const text = readLogs();
    expect(text).toMatch(/WARN careful/);
    expect(text).toMatch(/INFO \[timing\] run 1/);
    expect(text).not.toMatch(/plain/);
  });

  it('offers the developer tools only with a runner that answers them', async () => {
    const plain = await createBridgeHandler({ call: async () => ({ text: '', isError: false }) })('tools/list', {});
    expect((plain as { tools: Array<{ name: string }> }).tools.some(t => t.name === 'wren_run')).toBe(false);
    const handle = createBridgeHandler({
      call: async () => ({ text: '', isError: false }),
      dev: async (name, args) => ({ text: `${name} ${JSON.stringify(args)}`, isError: false }),
    });
    const listed = (await handle('tools/list', {})) as { tools: Array<{ name: string }> };
    expect(listed.tools.map(t => t.name)).toEqual(expect.arrayContaining(['wren_run', 'wren_logs', 'wren_status']));
    const ran = (await handle('tools/call', { name: 'wren_run', arguments: { task: 'x' } })) as {
      content: Array<{ text: string }>;
    };
    expect(ran.content[0].text).toBe('wren_run {"task":"x"}');
  });
});
