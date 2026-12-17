// The agent's notebook (Hermes Agent's MEMORY.md, MIT; see NOTICE): durable notes the agent keeps for itself about
// the user's environment and the ways things work, at most 2,000 characters. Read once at the start of a run into the
// prompt, so the prompt stays the same during the run; a change shows from the next run. Facts about the user
// themselves stay in profile memory, which the user confirms on a card.
import type { AgentTool } from '@src/agent/tools';
import { looksSecret } from '@src/agent/memory';
import type { ToolProvider } from '@src/agent/tool-core';
import type { ToolCallRequest } from '@src/llm';

import { NOTEBOOK_MAX, notebookStorage } from '@src/store/notebook';

export { NOTEBOOK_MAX, notebookStorage };

export const MEMORY_TOOL: AgentTool = {
  name: 'memory',
  source: 'agent',
  group: 'working',
  description: `Your notebook, kept across conversations (at most ${NOTEBOOK_MAX} characters, shown to you at the start of every run): facts about the user's setup and ways things work that you will need again. add a line, replace a line (old → text), or remove one (old).`,
  parameters: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['add', 'replace', 'remove'] },
      text: { type: 'string' },
      old: { type: 'string', description: 'Part of the line to replace or remove' },
    },
    required: ['action'],
    additionalProperties: false,
  },
};

/** The notebook's lines after one edit, or a refusal. */
export function editNotebook(lines: string[], args: Record<string, unknown>): string[] | string {
  const action = String(args.action ?? '');
  const text = typeof args.text === 'string' ? args.text.replace(/\s+/g, ' ').trim() : '';
  const old = typeof args.old === 'string' ? args.old.trim() : '';
  if ((action === 'add' || action === 'replace') && !text) return 'error: give the line in text.';
  if (text && looksSecret(text)) return 'refused: the notebook keeps no passwords, codes or card numbers.';
  const at = old ? lines.findIndex(l => l.includes(old)) : -1;
  let next: string[];
  if (action === 'add') next = [...lines.filter(l => l !== text), text];
  else if (action === 'replace' || action === 'remove') {
    if (at < 0) return `error: no line contains "${old}".`;
    next = action === 'replace' ? lines.map((l, i) => (i === at ? text : l)) : lines.filter((_, i) => i !== at);
  } else return 'error: action is add, replace or remove.';
  const size = next.join('\n').length;
  if (size > NOTEBOOK_MAX)
    return `error: the notebook would hold ${size} of ${NOTEBOOK_MAX} characters. Replace or remove a line first.`;
  return next;
}

const linesOf = (text: string) => text.split('\n').filter(l => l.trim());

/** The prompt section: the notebook as it was when the run started. */
export async function notebookSection(): Promise<string> {
  const text = await notebookStorage.get().catch(() => '');
  return [
    '## Your notebook',
    '',
    text.trim()
      ? `What you noted in earlier conversations (edit it with memory):\n${linesOf(text)
          .map(l => `- ${l}`)
          .join('\n')}`
      : 'Empty. Keep what you will need again with memory.',
  ].join('\n');
}

export function notebookProvider(): ToolProvider<ToolCallRequest, { text: string; isError: boolean }> {
  return {
    name: 'notebook',
    handles: name => name === 'memory',
    mode: () => 'exclusive',
    async execute(call) {
      const lines = linesOf(await notebookStorage.get());
      const next = editNotebook(lines, (call.input ?? {}) as Record<string, unknown>);
      if (typeof next === 'string')
        return { text: next, isError: next.startsWith('error') || next.startsWith('refused') };
      await notebookStorage.set(next.join('\n'));
      return {
        text: `notebook saved: ${next.length} lines, ${next.join('\n').length} of ${NOTEBOOK_MAX} characters. It shows from the next run.`,
        isError: false,
      };
    },
  };
}
