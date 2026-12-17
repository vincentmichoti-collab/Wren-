import { describe, expect, it } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import { parseFrontMatter, parseSkillMd, toSkillMd, toSkillName } from '../skill-md';
import { parseGitHub } from '../github';
import { connectorsFromMcpJson, filesFromZip, pluginFromFiles, skillsFromFiles } from '../importers';
import { kindOfCustomizeTool } from '../names';

let n = 0;
const id = () => `id${++n}`;
const NOW = '2026-11-20T00:00:00.000Z';

describe('SKILL.md', () => {
  it('reads plain, quoted and folded front matter, and skips nested maps', () => {
    const text = [
      '---',
      'name: PDF Tools',
      'description: >',
      '  Fill and merge PDFs.',
      '  Use for any .pdf task.',
      'license: "Apache-2.0"',
      'metadata:',
      '  owner: x',
      '---',
      '',
      '# Steps',
      'Do it.',
    ].join('\r\n');
    const parsed = parseSkillMd(text)!;
    expect(parsed.name).toBe('pdf-tools');
    expect(parsed.description).toBe('Fill and merge PDFs. Use for any .pdf task.');
    expect(parsed.meta.license).toBe('Apache-2.0');
    expect(parsed.meta.owner).toBeUndefined();
    expect(parsed.body).toBe('# Steps\nDo it.');
  });

  it('falls back to the folder name and round-trips', () => {
    const parsed = parseSkillMd('Just a body', 'My Folder')!;
    expect(parsed.name).toBe('my-folder');
    const again = parseSkillMd(toSkillMd({ name: 'a-b', description: 'Says: hi', body: 'x' }))!;
    expect(again).toMatchObject({ name: 'a-b', description: 'Says: hi', body: 'x' });
    expect(parseFrontMatter('no front matter').meta).toEqual({});
    expect(toSkillName('***')).toBe('skill');
  });
});

describe('GitHub locations', () => {
  it('reads short forms and URLs', () => {
    expect(parseGitHub('anthropics/skills')).toEqual({ owner: 'anthropics', repo: 'skills' });
    expect(parseGitHub('anthropics/skills@main/skills/pdf')).toEqual({
      owner: 'anthropics',
      repo: 'skills',
      ref: 'main',
      path: 'skills/pdf',
    });
    expect(parseGitHub('https://github.com/a/b/tree/dev/plugins/x/')).toEqual({
      owner: 'a',
      repo: 'b',
      ref: 'dev',
      path: 'plugins/x',
    });
    expect(parseGitHub('https://github.com/a/b.git')).toEqual({ owner: 'a', repo: 'b' });
    expect(parseGitHub('not a repo')).toBeNull();
  });
});

describe('skills from files', () => {
  it('finds each skill folder with its own files only', () => {
    const files = {
      'pdf/SKILL.md': '---\nname: pdf\ndescription: PDFs\n---\nBody',
      'pdf/reference.md': 'ref',
      'docx/SKILL.md': '---\ndescription: Word\n---\nBody 2',
      'docx/templates/a.md': 'tpl',
      'README.md': 'ignored',
    };
    const skills = skillsFromFiles(files, { kind: 'upload' }, NOW, id);
    expect(skills.map(s => s.name).sort()).toEqual(['docx', 'pdf']);
    expect(skills.find(s => s.name === 'pdf')!.files).toEqual({ 'reference.md': 'ref' });
    expect(skills.find(s => s.name === 'docx')!.files).toEqual({ 'templates/a.md': 'tpl' });
  });

  it('reads a zip and drops the archive folder', () => {
    const zip = zipSync({
      'repo-main/skills/a/SKILL.md': strToU8('---\nname: a\ndescription: A\n---\nx'),
      'repo-main/skills/a/img.png': new Uint8Array([1, 2, 3]),
    });
    const files = filesFromZip(zip);
    expect(Object.keys(files)).toEqual(['skills/a/SKILL.md']);
  });
});

describe('connectors and plugins', () => {
  it('reads .mcp.json entries and notes values still missing', () => {
    const drafts = connectorsFromMcpJson(
      {
        mcpServers: {
          docs: { type: 'http', url: 'https://mcp.example.com/mcp', headers: { Authorization: 'Bearer ${TOKEN}' } },
          files: { command: 'npx', args: ['-y', 'server-files'], env: { ROOT: '/tmp' } },
        },
      },
      { kind: 'plugin' },
    );
    expect(drafts).toHaveLength(2);
    expect(drafts[0].connector.config).toMatchObject({ transport: 'http', headerNames: ['Authorization'] });
    expect(drafts[0].missing).toEqual(['Authorization']);
    expect(drafts[0].connector.enabled).toBe(false);
    expect(drafts[1].connector.config).toMatchObject({ transport: 'stdio', command: 'npx', envNames: ['ROOT'] });
    expect(drafts[1].secrets.env).toEqual({ ROOT: '/tmp' });
  });

  it('reads a Claude Code plugin folder', () => {
    const bundle = pluginFromFiles(
      {
        '.claude-plugin/plugin.json': JSON.stringify({
          name: 'Team Tools',
          description: 'D',
          version: '1.2.0',
          author: { name: 'Me' },
        }),
        'skills/review/SKILL.md': '---\nname: review\ndescription: Review things\n---\nSteps',
        'commands/standup.md': '---\ndescription: Daily standup\n---\nWrite my standup for $ARGUMENTS',
        '.mcp.json': JSON.stringify({ mcpServers: { wiki: { url: 'https://wiki.example.com/mcp' } } }),
      },
      { kind: 'github' },
      NOW,
      id,
    )!;
    expect(bundle).toMatchObject({ name: 'team-tools', version: '1.2.0', author: 'Me' });
    expect(bundle.skills.map(s => s.name)).toEqual(['review']);
    expect(bundle.shortcuts).toEqual([{ name: 'standup', description: 'Daily standup', text: 'Write my standup for' }]);
    expect(bundle.connectors.map(c => c.connector.name)).toEqual(['wiki']);
    expect(pluginFromFiles({ 'README.md': 'x' }, { kind: 'upload' }, NOW, id)).toBeNull();
  });

  it('classifies Customize tools for the loop', () => {
    expect(kindOfCustomizeTool('use_skill')).toBe('read');
    expect(kindOfCustomizeTool('Notion__search')).toBe('state');
    expect(kindOfCustomizeTool('click')).toBeNull();
  });
});
