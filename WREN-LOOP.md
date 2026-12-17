# Wren's self-improving loop

Wren is improved from evidence of how it is really used, judged against a short list of principles, not by patching
the task that failed last. Claude Code is the engineer in the loop: it reads what Wren recorded, finds where the
harness broke a principle, changes the harness, rebuilds, reloads Wren and measures again.

## 1. The principles (the yardstick for every run)

| # | Principle | What breaking it looks like in a run |
|---|---|---|
| P1 | **The model decides.** The harness never refuses, swaps the model, hides tools or tells the model how to work. | A model swap mid-run, a cut tool set, a refusal, a guard telling the model what to do |
| P2 | **One intent, one call.** Anything the model already knows it will do can be sent at once. | Tool calls back to back with no thinking between them; round trips per visible outcome |
| P3 | **Perception reports change, not state.** After acting, the model is told what changed, not given the whole page again. | Large observation results; the same page read again; reads after waits |
| P4 | **One way to do each thing.** No two tools for the same job. | Old and new tools mixed in one run; a tool failing where its twin works |
| P5 | **Honest reports.** A result says what really happened; "done" means done. | Success claimed with no effect; the user's next message corrects or repeats the task |
| P6 | **Cost is visible.** Time and tokens are recorded for every run and every model, Claude Code included. | Runs with no token or time record |
| P7 | **Gates only at consequential edges.** Sends, payments, deletes, secrets: the user's. Nothing else stops the model. | Approvals asked for reads, opens, navigation |

The principles change only when the user changes them. Fixes are judged by them.

## 2. The loop

```
 Wren (every run, local)          Claude Code (on request)                    Wren again
 ───────────────────────          ────────────────────────                    ──────────
 1 Record a run digest   ──►  2 Analyse digests against P1–P7   ──►  4 Rebuild, hot-reload (pnpm dev)
                              3 Find the harness cause, change it      5 Replay the bench + the
                                (tests, type-check, lint)                 user's read-only tasks
                                         ▲                                      │
                                         └────── 6 Keep if the metrics improve, else revert ◄─┘
                                                 Record the result in WREN-STATE.md
```

1. **Record (Wren, always on, on this computer only).** After each run, a *digest*: the model(s), turns, each call
   (tool, ms, result size, error code, whether it changed the page), the gaps between calls, images, tokens, how the
   run ended, and the user's next move (stopped it, corrected it, repeated it, moved on). No page text, no typed text,
   no addresses beyond the site's name.
2. **Discover (Wren, after every run, no model).** `src/bridge/discover.ts` reads the last 40 digests and turns
   each principle break that keeps happening into a problem: evidence, cost in seconds across the runs, the harness
   stage to look at, and new / known / resolved (a fixed problem shows as resolved for a week). Thresholds need a
   pattern (3 or more occurrences, 2 or more runs), not one bad run. Claude Code reads it with `wren_problems`;
   `node companion/discover.mjs [--watch]` writes `PROBLEMS.md` and prints when a problem appears or goes. The raw
   digests stay readable with `wren_digests`.
3. **Change.** Each finding is traced to the harness stage that causes it (prompt, tool contract, perception, loop,
   guards, model routing, connectors) and fixed there, for every task.
4. **Reload.** `node companion/live.mjs` builds on save and reloads Wren through the bridge (about 20–30 s; WXT's
   own dev mode stalls on this background script).
5. **Measure.** The scripted bench (`companion/brain-bench.mjs`) plus read-only replays of the user's real tasks;
   before/after per principle.
6. **Keep or revert.** Only a change that improves the numbers stays. The user approves what goes onto the main branch.

## 3. What the chess game showed, as principles

| Measured | Principle | System change |
|---|---|---|
| 5 round trips per move, each about 1.8 s of thinking | P2 | A `batch` call for every client (Claude Code, API models): actions in order, stops at the first failure or surprise |
| `wait` then `read` (thousands of characters) to see the reply | P3 | `look` with `wait` returns the text that appeared, and every action's result says what changed |
| `click`, `wait`, `find`, `read` mixed with `point`, `look` | P4 | Every client gets the same small set: look, point, key, navigate, tabs, read, screenshot, batch |
| "tokens 0" for Claude Code | P6 | Claude Code's own usage report is recorded with the run |
