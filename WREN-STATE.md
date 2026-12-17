# Wren: state of the work

Read this first in every session. Update it at the end of every session.

## Direction (agreed 16 Dec 2026)
- **Claude is Wren's main brain for now**, using Wren through the bridge as eyes and hands. Other models (Gemini,
  OpenRouter :free, local ones) come later and use the same tools.
- What counts: **speed, and few tokens in Claude's context.** That means few tool calls, tiny results, rare screenshots.
- Inversion holds: the brain decides, and Wren sees, acts and reports. The safety gates stay inside Wren: payments,
  access grants, secrets, blocked sites, and pauses before send, submit and delete.
- **System fixes only.** A change goes in only if it:
  1. names no site, coordinate or page-specific text
  2. removes a failure seen on at least two sites, or across a kind of task
  3. improves the test set's numbers without lowering success anywhere
  Anything else is a patch and stays out.
- **Every change is measured** against the test set (below), before and after.

## Done (branch `wren-v4`)
- `look`: a page glance from the DOM in 10–120 ms (the old capture took 5–18 s). It lists controls with x/y, state
  and covers, puts what's in front first (dialogs, fixed panels), reads same-site frames, and names radios by their
  label and image links by their alt text.
- `point` / `key`: raw mouse and keyboard, 40–190 ms. They report what was hit and what changed (mutations and
  checked/selected/value state). Safety line in `core/tools/fast.ts`.
- A per-turn glance in the agent loop: one line when unchanged or right after a look.
- A core tool set and a short prompt for small models: the first request is 9.6K characters instead of about 30K.
- Escalation to the backup model after 2 misses in a row.
- No acting on partial-name guesses. Hidden radios and checkboxes are pressed through their label.
- Dev only: `globalThis.__wrenDev` exposes the bridge's dev tools to test rigs.

## Self-improving loop, rounds 1 and 2 (16 Dec 2026, see WREN-LOOP.md)

Built (uncommitted on `wren-v4`):
- **Run digests** (`src/bridge/digest.ts`): every run, every model, Claude Code included, records models, replies,
  calls (tool, ms, result size, error code, thinking gap), images, approval cards, tokens, how it ended and whether
  the user moved on or corrected it. Local only (`nb.runDigests`, last 300), no page text or typed text. Read with the
  bridge tool `wren_digests`, scored against P1–P7.
- **P2 batch** for bridge clients: `batch {steps:[{tool,args}]}`, runs in order, stops at the first failure.
- **P3 new text**: the probe notes text the page adds; `look` with `wait`, `point` and `key` report it
  ("new text: «…»") so the brain needn't read the page again.
- **P4 one tool set**: the bridge offers the core set (look, point, key, navigate, tabs, read, screenshot, scroll,
  snapshot, handle_dialog) plus batch; click/type/set/fill_form/find/wait/hover/press are no longer offered.
- **P6 cost visible**: Claude Code's usage report goes into the run's usage and the digest.
- **Claude Code context**: only Wren's MCP server, no claude.ai connectors, skills or slash commands, no dev tools
  (`--strict-mcp-config`, `--tools WebSearch,WebFetch`, `--disable-slash-commands`, `ENABLE_CLAUDEAI_MCP_SERVERS=false`).
  One "OK" turn: 137,020 tokens / 140 tools before, 9,680 tokens / 13 tools after.
- A probe read made while the page swaps its document is retried once instead of failing INTERNAL; the INVALID_ARGUMENT
  hint no longer claims a schema error when the message gives the real reason.

Measured, same task (lichess vs Stockfish 3, 6 moves as White, Claude Code):

| | before lean context | after |
|---|---|---|
| time | 61 s | 72 s |
| input tokens | 1,703,168 | 290,392 (−83%) |
| calls | 14 (8 batch) | 19 (8 batch, 4 screenshots) |
| replies with one call and no words | 64% | 83% |

Still open (from the digests): most replies still carry one call (P2), about 1.8 s of thinking between calls; the
side panel opening mid-run changes the viewport, which voids x/y read before it.

## Discovery (16 Dec 2026, afternoon)

- Wren finds its own problems after every run (`src/bridge/discover.ts`, `wren_problems`, `companion/discover.mjs`
  writes PROBLEMS.md). First real result: P2 (52% single-action replies), which turned out to be partly a counting
  fault: Claude Code streams one reply as several events. Digests v2 count a reply once by its own id.
- Claude Code: kept-open processes (first words 1.7 s, was 7.4 s); claude.ai connectors on demand (about 15k tokens a
  turn, was 93k), sends/shares/deletes not offered; result-first answers with tables.
- Open: one Wikipedia run had every action 5–20× slower than the same actions a minute later (look 23 s vs 25 ms);
  cause not found yet. Discovery reports it as `speed:<tool>` if it repeats.

## Measured problems (from the 15 Dec runs)
Tokens:
- T1: fixed prompt and tools resent every turn (~30K characters)
- T2: history resent and growing (9.6K → 14.5K in 3 turns)
- T3: duplicate observations
- T4: screenshots of 44–148 KB
- T5: unranked page lists

Speed:
- S1: full accessibility-tree capture (17 s on Wikipedia)
- S2: `find` at 24 s
- S3: checked click at 8.5 s
- S4: screenshots of 1–17 s
- S5: 67 fixed waits in the code
- S6: first-use warm-up per tab (~0.9 s)
- S7: acting before the page is usable
- S8: one action per model call

Correctness:
- C4: frames from other sites
- C7: model abilities guessed from the provider type
- C8: Ask mode forced by how a run starts
- C9: safety checks in 4 places
- C10: 4 different ways to name a target (the root cause of stale targets)

Infrastructure:
- I1: a reload kept the old cached worker
- I2: work is lost when the bridge drops

## Plan: five system-wide fixes, in order, each measured
0. **Recorder + test set + baseline.** No behaviour change. Claude does the test tasks through today's bridge and
   records calls, characters returned, images, seconds and success.
1. **Context = the world now** (T1–T3). Goal, current world and changes since last time; history stays in storage;
   each fact sent once; a small fixed prefix that stays identical.
2. **One perception path** (S1–S4, C10, T4–T5, C4). One fast reader serves see, find, click and checks; one way to
   name targets (a number plus x/y); the accessibility tree only on request; images only on request, small or
   cropped.
3. **Batched actions behind one checkpoint** (S8, C8, C9). A `do` call runs several steps, each with an expectation,
   and stops at the first surprise. One safety checkpoint, with read-back before risky steps and a check against the
   page (or the network response) after.
4. **Events instead of timers** (S5–S7). Wait for "page usable", "control ready", "something changed"; keep tabs
   attached and ready.
5. **Self-knowledge and memory** (C7, I1, I2). Routes saved and replayed, abilities measured per model, a build-ID
   check at startup, and runs that resume after a dropped connection.

Bridge core, for Claude as the brain: `see` (the world, or only what changed), `do` (a batch with expectations),
`wait` (until a condition, returning only the change), `read` (a targeted extract), `shot` (on request, small or
cropped), `route` (save and replay).

## Test set (baseline not run yet)
1. Wikipedia: Magnus Carlsen's birth date
2. A public demo form, filled in and not submitted
3. Excalidraw: a rectangle, a circle and an arrow between them
4. A search with 2 filters on a demo shopping or flight site
5. lichess against the computer: the first 10 moves
6. 3 tabs: compare one fact across them

Record per task: tool calls, characters returned, images, seconds, success, and whether a "done" was false.

## Environment notes
- Build in a Linux container: `WREN_DEV=1 WREN_OUT_DIR=<out> npx wxt build --mode dev`. Building in the PC's Linux
  workspace fails with an SWC native-cache error.
- Load in Chrome as an unpacked extension (pinned ID okiknbnfochclokbgelcljdnakffnhpg). After a rebuild, use a fresh
  test profile or check the worker's build, because an old worker can stay cached.
- The type check and the agent and browser-control tests (438) passed on these changes on 15 Dec.

## Next
Step 0: load `wren-v4` into Chrome with the bridge, then run the test set as Claude to set the baseline.

## Connectors: the user's Claude connectors for every model (2026-12-16)

Wren's own Google sign-in needs a Google Cloud OAuth client (Google does not let an unverified app reach Gmail without
one), so it never worked without setup. Claude Code's connectors work because Anthropic is the verified Google app and
the user signed in once on claude.ai. Wren now uses those for every model: a built-in connector "Claude connectors"
(`src/customize/claude-connectors.ts`) with one tool, `ask`, that sends a request in words to the companion's
connector helper (`companion/claude-runner.mjs`, kind `helper`): Claude Code on Sonnet with only tool search and the
claude.ai Gmail/Drive/Calendar/Docs/Sheets/Slides connectors, no browser, files or commands, and no send, share or
delete. Each request runs in a fresh process (context never grows); a spare is kept warm. Measured with Gemini as the
brain: "3 latest emails" 1 call, 14 s; "calendar tomorrow + draft to myself" 1 call, 18 s. Wren's own Google card stays
as an option; its missing sign-in is no longer reported while Claude connectors are there.
