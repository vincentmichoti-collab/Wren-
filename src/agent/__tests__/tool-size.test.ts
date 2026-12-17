// Measures the fixed part of every request: the tool schemas and the system prompt, in characters as they are sent.
// The numbers are printed, and a budget keeps them from growing back. Before the compact schemas a vision run's tools
// came to 33,981 characters (wren at 959aa3e).
import { describe, expect, it } from 'vitest';
import { COMPACT_TARGET, kindOf, toolsForRun } from '../tools';
import { agentSystemPrompt } from '../prompt';

/** The tool characters a vision run sends, without the search tools. */
export const TOOL_BUDGET = 16_500; // +look, point, key (the fast path); small models get the core set instead

function measure(vision: boolean, search = false) {
  const tools = toolsForRun({ vision, search });
  const perTool = tools.map(t => ({
    name: t.name,
    chars: JSON.stringify({ name: t.name, description: t.description, parameters: t.parameters }).length,
  }));
  const total = JSON.stringify(
    tools.map(t => ({ name: t.name, description: t.description, parameters: t.parameters })),
  ).length;
  const system = agentSystemPrompt({ tools: tools.map(t => t.name) }).length;
  return { count: tools.length, total, system, perTool: perTool.sort((a, b) => b.chars - a.chars) };
}

const params = (name: string) =>
  toolsForRun({ vision: true }).find(t => t.name === name)!.parameters as {
    properties: Record<string, Record<string, unknown>>;
    required?: string[];
  };

describe('tool schema size', () => {
  it('prints the fixed prefix and keeps it within budget', () => {
    const v = measure(true);
    const n = measure(false);
    const s = measure(true, true);
    console.log(
      `[tool-size] vision: ${v.count} tools, ${v.total} chars; no vision: ${n.count} tools, ${n.total} chars; with search: ${s.count} tools, ${s.total} chars; system ${v.system} chars`,
    );
    console.log(`[tool-size] largest: ${v.perTool.map(t => `${t.name} ${t.chars}`).join(', ')}`);
    expect(v.total).toBeLessThan(TOOL_BUDGET);
    expect(s.total - v.total).toBeLessThan(1_000);
  });

  it('offers web_search and research only when search is set up, as reads', () => {
    const names = (search: boolean) => toolsForRun({ vision: false, search }).map(t => t.name);
    expect(names(false)).not.toContain('web_search');
    expect(names(false)).not.toContain('research');
    expect(names(true)).toEqual(expect.arrayContaining(['web_search', 'research']));
    expect(kindOf('web_search', {})).toBe('read');
    expect(kindOf('research', {})).toBe('read');
  });

  it('keeps every parameter the layer takes from the agent, with targets in one short form', () => {
    const click = params('click');
    expect(click.required).toEqual(['target']);
    expect(click.properties.target).toEqual(COMPACT_TARGET);
    expect(Object.keys(click.properties.expect.properties as object)).toEqual(
      expect.arrayContaining(['url', 'text', 'value']),
    );
    expect(click.properties).not.toHaveProperty('observe');
    expect(click.properties).not.toHaveProperty('timeoutMs');
    // wait is the one tool whose time budget the model sets.
    expect(params('wait').properties).toHaveProperty('timeoutMs');
    // A target with its own meaning keeps its description.
    expect(params('scroll').properties.target.description).toMatch(/container/);
    expect(params('fill_form').properties.submit.description).toMatch(/after every field/);
    // upload names the user's attachments by id, not by path.
    expect(params('upload').properties).toHaveProperty('attachmentIds');
    expect(params('upload').properties).not.toHaveProperty('paths');
  });

  it('describes target and expect once, in the system prompt', () => {
    const prompt = agentSystemPrompt({ tools: ['click', 'set'] });
    expect(prompt).toContain('target is {"ref":"e12"}');
    expect(prompt).toContain('expect is what you expect after the action');
    expect(agentSystemPrompt({ tools: ['snapshot'] })).not.toContain('target is {"ref"');
  });
});
