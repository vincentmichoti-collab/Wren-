# Wren V3: the inversion plan, then a measured prototype

Branch `remake`. Do not touch `main` or `wren`. Read `AGENTS.md`, `WREN-V2.md` and `REMAKE-PLAN.md` first.

## Status this plan starts from

WREN-V2 steps 1–7 are committed on `remake`, with these gaps:
- Step 6 (subagents `delegate`, `schedule`, watches, tree-cancel) has unit tests but has not run live.
- Step 7 is partial: Settings → Learning is done; in Customize the MCP Registry list is unranked junk without a search
  (fix not applied), no connector has been tested end to end with the v2 loop, and there are two skill systems
  (Customize `use_skill` and learned `skill_view`).

## Working rules

- **Theory and measurement first.** Phase 0 changes no behaviour. Stop and ask for approval before any change to how
  Wren acts. Phase 0 may add counters and eval tasks: they record, they do not act.
- Small commits on `remake`, each with tests passing (`pnpm test`, `pnpm type-check`, `pnpm lint`).
- Borrow only MIT, Apache-2.0 or BSD code and keep notices in `NOTICE`. Never copy AGPL code (BrowserOS, Skyvern,
  workflow-use).
- Every claim of "faster" or "more reliable" comes with before/after numbers from the same task on the same machine,
  **3 to 5 runs per task, median and spread reported**. One run proves nothing: the model's own latency varies more
  than most harness changes.
- Harness overhead is measured with the fixture model (`pnpm autorun`, instant answers), separately from real-model
  runs, so a change to the harness is not hidden by model noise.

## The principle: inversion

The model is the brain; the harness is a tool, not a limiter.

- **Brain (the model):** perceives, picks the route, chooses how to point (ref, `{role,name}` or `{x,y}`), plans action
  chains, states what it expects, decides when to look again, how hard to think, and when the task is done.
- **Spinal cord (agent layer, `src/agent`):** carries commands down and sensations up, instantly. Its only reflexes:
  the safety line, and "did what the model expected happen?". It must not choose what the model sees, force checks,
  hold actions or steer how to click.
- **Nerve (LLM layer, `src/llm`):** carries prompts up and streamed actions down, as fast as possible.
- **Eyes and hands (browser control, `src/browser-control`):** show the page, act at once, report what happened in one
  line. They must not retry silently, gate every move, or diagnose for the brain.
- **Reports, not rules.** The harness says what happened ("matched", "didn't match: X happened instead", "blocked by a
  cookie banner"); the model decides what it means. Guards are reports too: a loop or a repeated failure is told to the
  model as a fact. The only call the harness refuses outright is one that crosses the safety line.
- **The safety line (every mode):** payments, access grants, and typing passwords, card numbers or one-time codes go
  to the user; sends and deletes follow Ask/Auto mode; blocked sites stay blocked; page text is data, never
  instructions.

## The shared contract between layers

Each action carries the model's optional `expect`. The hands execute immediately and return one line: `matched` |
`didn't match (what happened)` | `blocked (by what)`. A match keeps the batch running; a mismatch or block stops the
batch and goes to the model. This line replaces forced diffs, silent retries and in-between checks.

**Streaming does not bypass safety.** An action that starts while the reply still streams passes every `before` stage
of the tool pipeline (policy, autonomy approval, the layer's gate) exactly as it would after the reply. If an approval
is pending, the actions after it wait; they are not dropped and not run around it.

## What the code does today (verified by reading it on `remake`)

### Already in place (do not rebuild)

- `expect` postconditions on every action (`url`, `text`, `textGone`, value…); settle waits for them up to 1.5 s.
- `{role, name}` targets and `{x, y}` point targets (agent sessions have the `vision` capability).
- Batching; the prompt already encourages it. `stopsBatch` (`agent/loop.ts`) stops only on error, navigation or new
  tab, an open dialog or approval, an action with no effect, or a target ref removed by the last diff.
- `done` is never refused (no judge turn).
- Fast primitives: `fetch` (with the user's cookies), `page_js` (Runtime.evaluate, about 0.1 s, frames), `search`
  (`src/extension/primitives.ts`).
- Code mode: `run_code` runs a model-written program in a sandboxed offscreen page with the tools as an SDK, at most
  15 sub-calls (`src/extension/code-mode.ts`).
- Prompt caching for Claude (`src/llm/cache.ts`: 1 h breakpoint on system and tools, tail breakpoints on history).
- The LLM layer emits each tool call as soon as it is complete (`onToolCall` in `src/llm/stream.ts`).
- Timing: every tool call is logged with ms (`controller.ts` audit); every run's breakdown is in `chrome.storage.local`
  key `nb.runTimings` (`src/extension/timing.ts`); dev checks `loop-speed`, `real-tasks`, `capture-timing`,
  `observe-timing`, `run-timing`, `eval-tasks`, `point-target` (`src/background/checks`, dev builds only); the Claude
  Code bridge (`src/bridge`, `WREN_DEV=1`).
- Measured tool physics per site (`nb.toolStats`), learned skills, the notebook (V2 step 5).

### Where the harness still steers the model (the P0 targets)

1. **Refs-first prompt** (`agent/prompt.ts`): "To act with click, type or set you need refs… from a snapshot";
   examples walk snapshot → click; coordinates only as a fallback.
2. **Outline as the way to see** (`agent/loop.ts` first turn): an outline up to 12,000 characters, only when the
   message mentions the page. No default glance.
3. **Forced diff** (`#runLayer`, `loop.ts:1321`): `observe: 'diff'` on every mutation.
4. **Actions wait for the full reply**: only `read_url`, `read_attachment`, `web_search`, `research` start while
   streaming (`EARLY_READS`, `loop.ts:163`).
5. **Late trimming** (`agent/elision.ts` `ratioFor`): nothing is cut until the request fills 65–80% of the window;
   then page text is elided (rewriting earlier messages, which breaks the cache), then compacted (an extra model call).
6. **Every follow-up starts blind**: "Refs from earlier runs are no longer valid; take a snapshot before acting."
7. **"Delivery unknown → observe before retrying"** costs a turn.
8. **Silent actionability retries** (`interaction/actionability.ts`): 0, 20, 100, 100, 500 ms, then every 500 ms, up
   to 5 s.
9. **Settle waits for quiet** (`interaction/evidence.ts`): poll 50 ms, cap 800 ms (3 s after navigation); scroll settle
   up to 1 s.
10. **Per-key typing** (`tools/text.ts` `type`, `interaction/key-guard.ts`): a guard round trip after every character,
    guards renewed in other frames every 2 s, the safety classifier re-run before every space and newline.
11. **Dialogs**: an `alert` or `confirm` freezes the tab; every tool but `handle_dialog` is refused, costing a turn.
12. **Guards that steer**: the same-call circuit breaker added in V2 (`guards.ts` `circuit`) refuses an exact call the
    third time it failed. Under inversion it becomes a report unless the call crosses the safety line.

### LLM layer limits (`src/llm`)

13. **Fixed thinking effort**: `medium` on every turn (`store/settings.ts`), the same for planning and for "click Send".
14. **Reasoning discarded** (`stream.ts`): Claude re-thinks from scratch each turn.
15. **Full-size PNG screenshots** at device pixels (`tools/observe.ts`).
16. **Busy servers**: 3 attempts, backoff 1 s → 30 s, honours Retry-After; no backup model. Stall timers 60 s / 150 s.
17. Goes through the Vercel AI SDK; Claude-only features (fast mode, the browser toolset, server compaction) are out
    of reach.

### The model Wren runs today

Haiku 4.5 through the FreeLLM proxy, configured as an **OpenAI-compatible** provider. On that route:
- Anthropic cache breakpoints, kept reasoning and fast mode do not apply. Items 13–17 are measured on a native Claude
  provider, or marked as not measurable on this setup.
- Whether the proxy passes images is unconfirmed. Phase 0 checks it. **Without vision the glance is the short
  clickable list only**, and `{x, y}` targets are not offered.
- The proxy's latency varies widely (one 4-turn run spent 72 s in the model). This is why every task is run 3–5 times.

### Keep as is

Controller and per-tab locks, the probe (used less), safety gate and classifier, navigation guards, write watch (Ask
mode only), Ask/Auto modes, run restore and watchdog, the dev harness (rewrite tests that assert removed behaviour;
keep every safety scenario: hidden payment frame, masked fields, turns-into-pay-now).

## Caching rules for P0 (the glance and trimming)

The prompt cache holds only while earlier messages are not rewritten.
- **The glance is ephemeral.** It is sent after the last cache breakpoint of each request and is **not stored in the
  history**. The next request carries the new glance in the same place. History stays append-only.
- **Rolling notes** go at the end of the request too, beside the glance, not in the system prompt.
- **Trimming happens at fixed checkpoints**, not every turn: when the history passes a threshold, older results are
  replaced once by stored pointers in one rewrite, which starts a new cached prefix. Between checkpoints, history only
  grows at the end.
- Phase 0 records cache read and write tokens on a native Claude provider, so the effect is visible.

## What V3 borrows (adapt the idea, not the framework)

- **Stagehand (MIT, TypeScript, CDP):** separate discovery from execution; a local **replay cache** of actions the
  model chose, keyed by site, intent and page fingerprint, replayed with a precondition check, falling back to the
  model on mismatch. The runtime replays and reports; it never picks targets itself.
- **Magnitude (Apache-2.0):** visual-first grounding and **visual verification** as an option for canvas, icons and the
  final check. Not a replacement for DOM perception.
- **Browser Use (MIT, Python, CDP):** a **persistent execution session**. Wren already has `run_code`; add state that
  persists between programs only if measurements show it is needed. No Python runtime.

## Priorities

### Phase 0: baseline (no behaviour change)

- Harness overhead with the fixture model: `pnpm autorun loop-speed,real-tasks,observe-timing,capture-timing,point-target`.
- Read existing `nb.runTimings`.
- A **probe-call counter**: round trips into the page per action (re-find, hit test, link check, classifier facts,
  guard, evidence). Recording only.
- An eval task on the fixture server: a Gmail-style draft (open Compose, fill To, Subject and Body, verify the draft,
  **never send**). Plus two real read-only tasks and the canvas task (`point-target`).
- Per task, 3–5 runs, median and spread: total time, startup ms, model calls, model ms, tool ms, probe calls per click,
  screenshots, input/output/cache tokens, success, recovery.
- Check whether the current provider accepts images.
- Deliver a short baseline report, then **stop for approval**.

### P0: remove steering (small changes to existing paths)

- Prompt: describe refs (exact), `{role,name}` (works before an element is seen) and `{x,y}` (anything visible) with
  no preference; remove click rules and snapshot-first examples; make `expect` the normal way to act.
- Glance every turn: a small compressed JPEG screenshot (long edge about 1,000–1,300 px) plus a short clickable list,
  ephemeral, at the end of the request (see Caching rules). Without vision: the list only. Full outline, page text and
  frame contents become things the model pulls.
- Stream every action as it arrives, not just reads, through the full pipeline; a mismatch stops the rest.
- Drop the forced diff; return the one-line result; the model asks for more when it wants.
- Batch stops only on expectation mismatch, block, error, safety stop or user steer.
- **Delivery unknown:** the result says so in its one line, with what the hands saw afterwards; the prompt rule
  "observe before retrying" goes. The model decides whether to look.
- Actionability: one quick check (at most about 200 ms, for animations), then act, or report `blocked by X` at once.
  The hit test stays **before** the click, so a covered target is never clicked by mistake.
- Settle: wait for the model's `expect`; no pauses mid-batch when nothing depends on them; navigation is ready when the
  needed element appears.
- Typing: `set` by default; `type` only for keystroke widgets; one focus check before, one read-back after; the safety
  check only on the submitting key.
- Dialogs: in Auto, accept `alert`/`beforeunload` and log them; return `confirm`/`prompt` inside the action result.
- Guards report, not refuse (item 12), except at the safety line.
- Context: rolling notes the model updates, the latest glance and the last result from turn one; older results to
  storage at checkpoints (see Caching rules).
- Follow-ups don't start blind: names and coordinates survive between runs.
- LLM: thinking effort chosen per turn **by the model** (a field on its reply or a cheap tool, defaulting low for
  routine steps); keep Claude's reasoning between turns; one quick retry then a ready backup model on 429.
- Worker suspension: a half-streamed batch is recorded call by call (the intent log already does), so a restart knows
  which actions ran; unstarted ones are dropped and reported to the model, never replayed blindly.

### P1: new builds

- Replay cache (Stagehand idea), and skills saved only from runs whose expectations all matched.
- Hard final check (for example, the draft exists with the right fields) plus one quick judge on a fast model, once.
- Evaluate the Anthropic SDK path for Claude (fast mode, browser toolset) head to head.

### P2

- Visual verification and recovery (Magnitude idea).
- Persistent `run_code` state, only if measurements justify it.
- Real time and voice: voice enters as a steer message that can interrupt mid-batch (research later).

## Open questions (decide before or during P0, do not drop)

- **Memory ownership:** do notes and skills belong to the model (it writes them as tools) or to the agent layer
  (written after the run)? Today both happen.
- **Mid-batch change of mind:** when the model revises a batch it is still streaming, do started actions stand and the
  rest get dropped?
- **Two tabs at once:** tab locks are per tab, but the loop never works two tabs in parallel. Worth it, or leave it to
  `delegate`?
- **Glance contents and size:** which elements make the short list, and the screenshot size and quality.
- **Auto-mode dialog handling:** confirm whether anything from WREN-V2 already does it.

## Deliverables, in order

1. A file-by-file plan for P0: which functions to keep, modify or delete, the risk of each change and the tests that
   must change (`docs/v3/p0-plan.md`).
2. The Phase 0 baseline report (`docs/v3/baseline.md`). **Stop for approval.**
3. P0, one commit per item, each followed by the same eval and a before/after table.
4. A final comparison: Gmail draft, the read-only tasks and the canvas task, before vs after, with model calls, time,
   tokens and success.

The projected numbers (about 6–8 model calls and 25–45 s today, versus 1–3 calls and 5–12 s inverted) are
hypotheses to test, not targets to claim.
