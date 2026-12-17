// Learned skills, the agent's side: the two tools, the index in the prompt, the run's own trace for the review, and the
// review's instructions. Pure: the store and the model call are the extension's (src/extension/skills.ts).
// Modeled on Hermes Agent's skills index, skill_view/skill_manage and background review (MIT; see NOTICE).
import type { AgentTool } from './tools';
import type { Entry } from '@src/store/types';

export const SKILL_VIEW_TOOL: AgentTool = {
  name: 'skill_view',
  source: 'agent',
  group: 'reading',
  description:
    'Reads a skill in full: one you learned (its steps or program, and how often it worked) or one the user installed. About 10 ms.',
  parameters: {
    type: 'object',
    properties: { name: { type: 'string' } },
    required: ['name'],
    additionalProperties: false,
  },
};

export const SKILL_MANAGE_TOOL: AgentTool = {
  name: 'skill_manage',
  source: 'agent',
  group: 'working',
  description:
    'Saves what you worked out so later runs can reuse it: create a skill, patch one that is wrong or out of date (same name), or archive one. The body is Markdown: when it applies, its inputs as {parameters}, and the steps or the run_code program. No dates, IDs, tokens or personal data that are only true today.',
  parameters: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['create', 'patch', 'archive'] },
      name: { type: 'string', description: 'lowercase-words-with-hyphens' },
      description: { type: 'string', description: 'At most 60 characters' },
      domains: { type: 'array', items: { type: 'string' } },
      body: { type: 'string' },
    },
    required: ['action', 'name'],
    additionalProperties: false,
  },
};

export const SKILL_TOOL_NAMES = new Set([SKILL_VIEW_TOOL.name, SKILL_MANAGE_TOOL.name]);

export interface SkillLine {
  name: string;
  description: string;
  domains: string[];
  status: string;
  successCount: number;
  failCount: number;
}

/** The prompt's index: one line per skill, built once at the start of a run so the prompt stays the same. */
export function skillsSection(skills: SkillLine[]): string {
  const lines = skills.map(
    s =>
      `- ${s.name}: ${s.description}${s.domains.length ? ` (${s.domains.join(', ')})` : ''}${s.successCount ? ` · worked ${s.successCount}×` : ''}`,
  );
  return [
    '## Learned skills',
    '',
    lines.length
      ? 'Ways you worked out before. If one looks even partly relevant, read it with skill_view first and follow or adapt it.'
      : 'None for this task yet.',
    ...lines,
    '',
    'When a skill fails or the site changed, work out the new way and patch the skill (skill_manage, same name). When you find a faster way to do something you are likely to do again, save it as a skill.',
  ].join('\n');
}

const cut = (text: string, n: number) => (text.length > n ? `${text.slice(0, n)}…` : text);

/** What a run did, compactly, for the review: the task, every call with a short result, and the answer. */
export function runTrace(entries: Entry[]): { text: string; calls: number; errors: number; unmet: number } {
  const out: string[] = [];
  let calls = 0;
  let errors = 0;
  // Actions whose stated expectation did not hold: the run's path was not proven, so it is not learned from.
  let unmet = 0;
  for (const e of entries) {
    if (e.type !== 'message') continue;
    const receipt = (e.result as { receipt?: { postcondition?: { status?: string } } } | undefined)?.receipt;
    if (receipt?.postcondition?.status === 'unmet') unmet++;
    for (const p of e.message.parts) {
      if (p.type === 'text' && e.message.role === 'user' && !e.appOwned) out.push(`USER: ${cut(p.text, 600)}`);
      else if (p.type === 'text' && e.message.role === 'assistant' && p.text.trim())
        out.push(`AGENT: ${cut(p.text, 600)}`);
      else if (p.type === 'tool-call') {
        calls++;
        out.push(`→ ${p.toolName} ${cut(JSON.stringify(p.input ?? {}), 1_500)}`);
      } else if (p.type === 'tool-result') {
        if (p.isError) errors++;
        // The time a call took is kept even when its text is cut: the review prefers the way that was fast.
        const took = p.text.match(/\[took ([^\]]+)\]\s*$/)?.[1];
        out.push(
          `← ${p.toolName}${p.isError ? ' ERROR' : ''}${took ? ` (${took})` : ''}: ${cut(p.text.replace(/\[took [^\]]+\]\s*$/, '').replace(/\s+/g, ' '), 400)}`,
        );
      }
    }
  }
  return { text: out.join('\n'), calls, errors, unmet };
}

export const REVIEW_SYSTEM = `You maintain a library of reusable skills for a browser agent. You read the trace of one finished run and decide whether it taught something worth keeping for next time.

Keep a skill only for a way of doing a kind of task that is likely to come up again and that was faster or more reliable than the obvious way: a direct data source (an API, a JSON file, a page's own data), a run_code program, or the steps that worked on a hard page.
- Each result shows how long it took. When the run tried several ways, keep the fastest one that gave the answer, and say which ways failed or were slow on that site so they are not tried first next time.
- Patch, do not duplicate: if an existing skill covers the same site or task, return a patch with its exact name, merging what is new.
- Parameterize: put the task's own values as {parameters}. Never keep dates, version numbers, IDs, tokens, prices or personal data that are only true today.
- Keep the body short and exact: when it applies, its inputs, then the program or steps, then how to check the answer.
- If the run taught nothing reusable (a simple lookup, a one-off), keep nothing.

Answer with one JSON object and nothing else:
{"action":"none"}
or {"action":"create"|"patch","name":"lowercase-words-with-hyphens","description":"at most 60 characters","domains":["site.example"],"body":"markdown"}`;

/** The review's answer, or null when there is none or it is not valid. */
export function parseReview(
  text: string,
): { action: 'create' | 'patch'; name: string; description: string; domains: string[]; body: string } | null {
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    const v = JSON.parse(match[0]) as Record<string, unknown>;
    if (v.action !== 'create' && v.action !== 'patch') return null;
    if (typeof v.name !== 'string' || typeof v.body !== 'string' || typeof v.description !== 'string') return null;
    if (!v.name.trim() || v.body.trim().length < 20) return null;
    const domains = Array.isArray(v.domains) ? v.domains.filter((d): d is string => typeof d === 'string') : [];
    return { action: v.action, name: v.name, description: v.description, domains, body: v.body };
  } catch {
    return null;
  }
}
