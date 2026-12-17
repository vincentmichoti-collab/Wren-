// Reading and writing SKILL.md: YAML front matter between `---` lines, then the Markdown body. The parser reads the
// subset skills use in practice: `key: value` scalars (plain, quoted, or folded with `>`/`|`) and nested maps it skips.

export interface ParsedSkillMd {
  name: string;
  description: string;
  body: string;
  /** Every top-level scalar of the front matter. */
  meta: Record<string, string>;
}

const NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
export const SKILL_NAME_MAX = 64;
export const SKILL_DESCRIPTION_MAX = 1024;

function unquote(value: string): string {
  const v = value.trim();
  if (v.startsWith('"') && v.endsWith('"') && v.length >= 2) {
    try {
      return JSON.parse(v) as string;
    } catch {
      return v.slice(1, -1);
    }
  }
  if (v.startsWith("'") && v.endsWith("'") && v.length >= 2) return v.slice(1, -1).replace(/''/g, "'");
  return v;
}

export function parseFrontMatter(text: string): { meta: Record<string, string>; body: string } {
  const unmarked = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const normalized = unmarked.replace(/\r\n?/g, '\n');
  const match = /^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(normalized);
  if (!match) return { meta: {}, body: normalized.trim() };
  const meta: Record<string, string> = {};
  const lines = match[1].split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(lines[i]);
    if (!m) continue;
    const [, key, raw] = m;
    if (raw === '>' || raw === '|' || raw === '>-' || raw === '|-') {
      // A block scalar: the indented lines that follow.
      const parts: string[] = [];
      while (i + 1 < lines.length && (/^\s+\S/.test(lines[i + 1]) || lines[i + 1] === ''))
        parts.push(lines[++i].trim());
      meta[key] = raw.startsWith('>') ? parts.join(' ').replace(/\s+/g, ' ').trim() : parts.join('\n').trim();
    } else if (raw === '') {
      // A nested map or list: skipped.
      while (i + 1 < lines.length && /^\s+/.test(lines[i + 1])) i++;
    } else {
      meta[key] = unquote(raw);
    }
  }
  return { meta, body: normalized.slice(match[0].length).trim() };
}

/** A name in the Agent Skills form: lowercase letters, digits and single hyphens. */
export function toSkillName(value: string): string {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, SKILL_NAME_MAX)
      .replace(/-+$/g, '') || 'skill'
  );
}

export function isSkillName(value: string): boolean {
  return NAME.test(value) && value.length <= SKILL_NAME_MAX;
}

/** Parses a SKILL.md; `fallbackName` (the folder's name) is used when the front matter has none. */
export function parseSkillMd(text: string, fallbackName = 'skill'): ParsedSkillMd | null {
  const { meta, body } = parseFrontMatter(text);
  const name = toSkillName(meta.name || fallbackName);
  const description = (meta.description ?? '').replace(/\s+/g, ' ').trim().slice(0, SKILL_DESCRIPTION_MAX);
  if (!body && !description) return null;
  return { name, description, body, meta };
}

function scalar(value: string): string {
  return /^[A-Za-z0-9][\w ./,()-]*$/.test(value) && !/: |\s$/.test(value) ? value : JSON.stringify(value);
}

export function toSkillMd(skill: { name: string; description: string; body: string }): string {
  return `---\nname: ${skill.name}\ndescription: ${scalar(skill.description.replace(/\s+/g, ' ').trim())}\n---\n\n${skill.body.trim()}\n`;
}
