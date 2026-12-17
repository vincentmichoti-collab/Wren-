import { describe, expect, it } from 'vitest';
import { findConnectorTools, oneOfEach } from '../run';
import { sameSkill, withoutDuplicateSkills } from '../store';
import type { AgentTool } from '@src/agent/tools';
import type { CustomizeState, Skill } from '../types';

const tool = (name: string, description: string): AgentTool => ({
  name,
  source: 'agent',
  group: 'reading',
  description,
  parameters: { type: 'object', properties: { query: { type: 'string' } } },
});

describe('connector_find', () => {
  const schemas = new Map(
    [
      tool('Notion__notion_search', '[Notion] Search pages and databases'),
      tool('Notion__notion_create_pages', '[Notion] Create pages in a workspace'),
      tool('Google_Sheets__append_values', '[Google Sheets] Append rows to a sheet'),
    ].map(t => [t.name, t]),
  );

  it('ranks the tool whose name matches first, with its parameters', () => {
    const found = findConnectorTools(schemas, { query: 'create a page' }).text;
    expect(found.split('\n')[0]).toBe('Notion__notion_create_pages');
    expect(found).toContain('parameters: {');
  });

  it('keeps to the service named', () => {
    const found = findConnectorTools(schemas, { service: 'Google Sheets', query: 'append rows' }).text;
    expect(found).toContain('Google_Sheets__append_values');
    expect(found).not.toContain('Notion__');
  });
});

describe('duplicate skills', () => {
  const skill = (id: string, name: string, at: string, body = 'Do it.'): Skill =>
    ({
      id,
      name,
      description: 'd',
      body,
      files: {},
      enabled: true,
      source: { kind: 'created' },
      installedAt: at,
      updatedAt: at,
    }) as Skill;

  it('treats a -2 copy with the same text as the same skill, and a changed one as different', () => {
    expect(sameSkill(skill('a', 'figma-use', '1'), skill('b', 'figma-use-2', '2'))).toBe(true);
    expect(sameSkill(skill('a', 'figma-use', '1'), skill('b', 'figma-use-2', '2', 'Other.'))).toBe(false);
  });

  it('removes the later copies and drops them from their plugins', () => {
    const state = {
      skills: [skill('a', 'x', '2026-01-01'), skill('b', 'x-2', '2026-01-02'), skill('c', 'y', '2026-01-03')],
      plugins: [{ id: 'p', skillIds: ['b', 'c'] }],
      connectors: [],
    } as unknown as CustomizeState;
    const next = withoutDuplicateSkills(state);
    expect(next.skills.map(s => s.id)).toEqual(['a', 'c']);
    expect(next.plugins[0].skillIds).toEqual(['c']);
  });
});

describe('oneOfEach', () => {
  it('keeps one skill per name, the first', () => {
    const skill = (name: string) => ({ name }) as unknown as Skill;
    expect(
      oneOfEach([skill('figma-use'), skill('figma-use-2'), skill('canvas'), skill('figma-use-3')]).map(s => s.name),
    ).toEqual(['figma-use', 'canvas']);
  });
});
