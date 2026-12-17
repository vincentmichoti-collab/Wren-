// Learned skills in the worker: the index a run starts with, the plugin that answers skill_view and skill_manage, the
// health of the skills a run read, and the review after a run that may keep what it taught.
// Modeled on Hermes Agent's agent/background_review.py and agent/curator.py (MIT; see NOTICE).
import { addReplay, chainFrom, matchReplays, replaySection } from '@src/agent/replay';
import { replayStorage } from '@src/store/replays';
import {
  REVIEW_SYSTEM,
  SKILL_MANAGE_TOOL,
  SKILL_VIEW_TOOL,
  parseReview,
  runTrace,
  skillsSection,
} from '@src/agent/skills';
import { askHelper } from '@src/agent/helper';
import { datesIn } from '@src/agent/grounding';
import type { AgentTool } from '@src/agent/tools';
import type { ToolProvider } from '@src/agent/tool-core';
import type { ToolCallRequest } from '@src/llm';
import type { ResolvedModel } from '@src/agent/run';
import { activeBranch } from '@src/store/conversations';
import { archiveSkill, getSkill, listSkills, matchSkills, recordSkillUse, saveSkill } from '@src/store/skills';
import type { Skill } from '@src/store/skills';

type Outcome = { text: string; isError: boolean };

/** The skill's run_code program, when it has one that needs no inputs ({parameters}). */
export function programOf(body: string): string | null {
  const m = body.match(/```(?:javascript|js|ts|typescript)?\s*\n([\s\S]*?)```/);
  if (!m || !/\btools\.|\breturn\b/.test(m[1])) return null;
  if (/\{[A-Za-z_][\w-]*\}/.test(m[1].replace(/\$\{/g, ''))) return null;
  return m[1].trim();
}

/** One review at a time: a second run that ends meanwhile is not reviewed. */
let reviewing = false;

export class RunSkills {
  readonly tools: AgentTool[] = [SKILL_VIEW_TOOL, SKILL_MANAGE_TOOL];
  /** Skills the run read, with when: their health follows the run's outcome. */
  readonly #viewed = new Map<string, number>();
  /** Skills the run wrote: not judged by the same run. */
  readonly #written = new Set<string>();
  /** Runs a program through the tool pipeline (run_code), set once the run's loop exists. */
  #runCode: ((code: string, signal: AbortSignal) => Promise<Outcome>) | null = null;

  setRunner(run: (code: string, signal: AbortSignal) => Promise<Outcome>): void {
    this.#runCode = run;
  }

  /** Installed skills (Customize), read by the same skill_view: one skill system for the model. */
  #installed: (name: string) => string | null = () => null;

  setInstalled(lookup: (name: string) => string | null): void {
    this.#installed = lookup;
  }

  private constructor(
    readonly conversationId: string,
    readonly section: string,
    readonly startLeaf: string | null,
  ) {}

  /** The run's task, for the replay cache. */
  task = '';

  static async prepare(input: {
    conversationId: string;
    startLeaf: string | null;
    sites: string[];
    task: string;
  }): Promise<RunSkills> {
    const all = await listSkills().catch(() => [] as Skill[]);
    const index = matchSkills(all, { sites: input.sites, task: input.task });
    // What worked before on these sites for a similar task, built once with the index so the prompt stays the same.
    const replays = matchReplays(await replayStorage.get().catch(() => []), input.sites, input.task);
    const section = [skillsSection(index), replaySection(replays)].filter(Boolean).join('\n\n');
    const run = new RunSkills(input.conversationId, section, input.startLeaf);
    run.task = input.task;
    return run;
  }

  provider(): ToolProvider<ToolCallRequest, Outcome> {
    return {
      name: 'skills',
      handles: name => name === 'skill_view' || name === 'skill_manage',
      mode: call => (call.toolName === 'skill_view' ? 'parallel' : 'exclusive'),
      execute: async (call, signal) => this.#run(call, signal),
    };
  }

  async #run(call: ToolCallRequest, signal: AbortSignal): Promise<Outcome> {
    const args = (call.input ?? {}) as Record<string, unknown>;
    const name = String(args.name ?? '');
    if (call.toolName === 'skill_view') {
      const skill = await getSkill(name);
      if (!skill) {
        const installed = this.#installed(name);
        return installed
          ? { text: installed, isError: false }
          : { text: `error: no skill named ${name}.`, isError: true };
      }
      this.#viewed.set(skill.name, Date.now());
      // A skill with a program that needs no inputs is run at once, through the pipeline like any run_code call:
      // the answer comes with the skill, in the same call.
      const program = programOf(skill.body);
      const ran = program && this.#runCode ? await this.#runCode(program, signal).catch(() => null) : null;
      return {
        text: [
          `skill ${skill.name} · v${skill.version} · ${skill.status} · worked ${skill.successCount}×, failed ${skill.failCount}×${skill.avgDurationMs ? ` · about ${(skill.avgDurationMs / 1000).toFixed(1)} s` : ''}`,
          skill.domains.length ? `sites: ${skill.domains.join(', ')}` : '',
          '',
          skill.body,
          ...(ran
            ? [
                '',
                `The skill's program was run now (${ran.isError ? 'it failed: work out the new way and patch the skill' : 'its result is current; answer from it'}):`,
                ran.text,
              ]
            : []),
        ]
          .filter((l, i) => l || i > 1)
          .join('\n'),
        isError: false,
      };
    }
    const action = String(args.action ?? '');
    if (action === 'archive') {
      return (await archiveSkill(name))
        ? { text: `skill ${name} archived.`, isError: false }
        : { text: `error: no skill named ${name}.`, isError: true };
    }
    if (action !== 'create' && action !== 'patch')
      return { text: 'error: action is create, patch or archive.', isError: true };
    const old = await getSkill(name);
    if (action === 'create' && old && old.status !== 'archived')
      return { text: `error: ${old.name} exists; patch it instead.`, isError: true };
    const body = typeof args.body === 'string' ? args.body : old?.body;
    const description = typeof args.description === 'string' ? args.description : old?.description;
    if (!body || !description) return { text: 'error: a new skill needs a description and a body.', isError: true };
    // A skill is reused later: a date in it is a value that was only true when it was written.
    const dated = [...datesIn(body)];
    if (dated.length)
      return {
        text: `error: the body names ${dated.join(', ')}. A skill keeps the way to get an answer, not today's answer: take out dates and results, and say how to read them from the source.`,
        isError: true,
      };
    const saved = await saveSkill({
      name,
      description,
      body,
      domains: Array.isArray(args.domains) ? (args.domains as string[]) : old?.domains,
    });
    this.#written.add(saved.name);
    this.#viewed.delete(saved.name);
    return { text: `skill ${saved.name} saved (v${saved.version}).`, isError: false };
  }

  /**
   * When the run ends: the skills it read get its outcome (a success verifies them, failures in a row archive them);
   * then, after a run that took several calls or got past an error, the review may keep what it taught.
   */
  async end(end: { ok: boolean; stopped: boolean; startedAt: number; model: () => Promise<ResolvedModel | null> }) {
    if (end.stopped) return;
    for (const [name, at] of this.#viewed) await recordSkillUse(name, end.ok, Date.now() - at).catch(() => undefined);
    if (!end.ok || reviewing) {
      console.info(`[skills] no review: ${!end.ok ? 'the run did not succeed' : 'a review is running'}`);
      return;
    }
    const branch = await activeBranch(this.conversationId).catch(() => []);
    const start = this.startLeaf ? branch.findIndex(e => e.id === this.startLeaf) + 1 : 0;
    const trace = runTrace(branch.slice(start));
    // Skills come only from proven paths: a run where an action's expectation did not hold is not learned from.
    if (trace.unmet === 0 && this.task) {
      const chain = chainFrom(branch.slice(start));
      if (chain) {
        await replayStorage
          .set(all => addReplay(all, { ...chain, task: this.task.slice(0, 300), at: new Date().toISOString() }))
          .catch(() => undefined);
        console.info(`[skills] replay kept: ${chain.host}, ${chain.steps.length} steps`);
      }
    }
    if (trace.unmet > 0) {
      console.info(`[skills] no review: ${trace.unmet} action(s) did not match what was expected`);
      return;
    }
    if (trace.calls < 3 && trace.errors === 0) {
      console.info(`[skills] no review: ${trace.calls} calls, no error`);
      return;
    }
    reviewing = true;
    try {
      const model = await end.model();
      if (!model) return;
      const existing = (await listSkills()).filter(s => s.status !== 'archived');
      const related = matchSkills(existing, { sites: [], task: trace.text.slice(0, 2_000) }, 5);
      const prompt = [
        'Existing skills:',
        existing.length
          ? existing.map(s => `- ${s.name}: ${s.description} (${s.domains.join(', ')})`).join('\n')
          : '(none)',
        ...related.map(s => `\nSkill ${s.name} in full:\n${s.body}`),
        `\nThe run took ${Math.round((Date.now() - end.startedAt) / 1000)} s. Its trace:\n${trace.text.slice(-12_000)}`,
      ].join('\n');
      const { text } = await askHelper(model, REVIEW_SYSTEM, prompt, AbortSignal.timeout(60_000), 2_000);
      const found = parseReview(text);
      if (found && datesIn(found.body).size) {
        console.info(`[skills] review kept nothing: ${found.name} names a date`);
        return;
      }
      if (!found) {
        console.info(`[skills] review kept nothing: ${text.slice(0, 200)}`);
        return;
      }
      const old = await getSkill(found.name);
      if (found.action === 'create' && old && old.status !== 'archived') return;
      const saved = await saveSkill({ ...found, status: 'draft' });
      console.info(`[skills] review ${found.action}: ${saved.name} v${saved.version}`);
    } catch (error) {
      console.warn('[skills] review failed', error);
    } finally {
      reviewing = false;
    }
  }
}
