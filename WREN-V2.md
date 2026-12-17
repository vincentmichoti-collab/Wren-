# Wren v2: architecture reshaped on Hermes Agent and DeepSeek Harness

Both source repos are MIT. Code may be copied with the MIT notice kept (add to NOTICE). Paths below are in
`NousResearch/hermes-agent` (H) and `deepseek-ai/deepseek-harness` (D).

## Why these two are good

**DeepSeek Harness: the harness never grows, plugins do.**
- One tiny core (Cordis, about 2.9k lines, no Node imports) where every capability is a plugin that registers tools,
  services and event listeners, and unwinds them all when unloaded.
- Every tool call runs through one pipeline: log → pre-execute (approval policy) → guards → execute (timeout) →
  post-execute (prune, spill) → result. Policy lives in listeners, never inside tools (D `core/tools/src/pipeline.ts`).
- Code mode (PTC): the model writes one async TypeScript function that calls `await tools.x()`; intermediate data never
  enters context and every sub-call still passes the pipeline (D `core/tool-registry-ptc`).
- Concurrency-safe tools run in a pool of 10; writes are barriers; results keep model order (D `core/tools/src/batch.ts`).
- The session is an append-only event log; what the model sees is derived from it (D `core/session`).
- Modes are just presets: lists of plugins (standard, code, minimal, creator).

**Hermes Agent: the agent gets better by itself.**
- After every ~10 tool steps a background fork of the agent reviews the run and writes or patches a SKILL.md
  (H `agent/background_review.py`); a curator archives unused skills (H `agent/curator.py`).
- The prompt holds only a skills index (name + 60-char description) with "load it if even partly relevant"; bodies load
  on demand (H `agent/prompt_builder.py`).
- Two small memory files (user profile, environment facts) injected as a frozen snapshot, plus full-text search over
  past sessions (H `tools/memory_tool.py`, `tools/session_search_tool.py`).
- The browser is one code tool: the model writes a script against helpers and prints only what it needs; no forced
  snapshot (H `tools/browser_use_cli.py`).
- Loop guards on (tool, args, result) hashes and A,B,A,B cycles (H `agent/tool_guardrails.py`).
- Never let negative claims ("I can't see images", "X doesn't work") into prompts, schemas or skills; they harden into
  self-refusal. This is why Wren told the user it cannot browse.
- Subagents in parallel, cron jobs, background processes.

## The traps Wren is in, and the fix for each

| Trap | Where in Wren | Fix (source) |
|---|---|---|
| Action-space bottleneck / GUI-first | only click/type/snapshot; `read_url` without cookies; no code | `run_code` with tools as an SDK (D PTC, H browser_exec); `fetch` with the user's session; page JS via `Runtime.evaluate` |
| Rigid harness loop | "observe first", front-door classifier, injected nudges | free loop: the model may answer, batch, or write code at any step (H turn loop) |
| Serial execution | one tool at a time | concurrency-classified batches (D batch.ts) |
| Sandbox blindness | model never sees time costs | every tool result carries its duration; prompt says which tools are cheap |
| No learning | thin "procedures" | background skill review + skills index + curator (H) |
| Weak memory | opt-in notes | USER/MEMORY snapshot + session search over IndexedDB with MiniSearch (H) |
| Loops | re-clicking the same link | repeat reminder at 3/5/8 + cycle detection (D guard, H guardrails) |
| No background work | one loop per chat | jobs, subagents in background tabs, schedule on `chrome.alarms` (D jobs/schedule, H cron) |
| Bolted-on connectors | `src/customize` add-on | MCP as plugins, tools deferred behind `tool_search` (H deferral, D mcp-client) |
| Policy spread through the layer | write watch, key guard, nav pausing inside the layer | one pre-execute approval listener with a single Autonomy setting (D pipeline) |

## Target shape

```
side panel / settings  ──messages──▶  worker
                                       core: plugin host (Cordis or a 300-line port)
                                         tool pipeline: log → policy → guards → execute → prune → result
                                         loop: stream → batch (parallel reads, write barriers) → repeat
                                       plugins:
                                         browser      (existing layer: snapshot/find/click/type/navigate/tabs)
                                         page-js      (Runtime.evaluate in the tab; reads free, writes by policy)
                                         fetch        (session fetch with cookies, readable text)
                                         search       (search through a background tab)
                                         code         (run_code in a sandboxed offscreen page, tools as SDK)
                                         skills       (index + skill_view + skill_manage + review fork + curator)
                                         memory       (USER/MEMORY + session_search)
                                         jobs         (subagents, schedule, page watches)
                                         mcp          (Streamable HTTP, OAuth via launchWebAuthFlow, deferred tools)
                                       session: append-only event log in IndexedDB
```

Modes are plugin presets chosen per conversation: **Fast** (fetch, search, code, memory; no browser), **Standard**
(everything), **Creator** (adds skill_manage and "save as tool").

## Security: what stays, what goes

Goes: the no-page-script rule, the write watch's request holding, the per-key typing guard, forced snapshot-first,
navigation pausing, the front-door classifier, analytics and the rating card.

Becomes one setting, **Autonomy**: Ask (store default: submit/send/delete ask) or Full (dev default: nothing asks).

Kept in every mode, cheap and they stop a hostile page from spending money or leaking secrets through the user's
logged-in browser: payments and typing passwords or one-time codes are handed to the user. Page text stays marked as
data. (The user may still choose to remove these.)

## Build order (each step shippable and measured against the baseline tasks)

1. **Pipeline + free loop + parallel batches + loop guard + timings in results.** Remove front door, nudges,
   observe-first. (D pipeline/batch/repeat-reminder, H guardrails.) S/M.
2. **Fast primitives:** session `fetch`, page JS, search through a tab. S.
3. **Code mode:** `run_code` in a sandboxed offscreen page; SDK of the tools; call allowance, timeout, `inspect`. L.
4. **Security reshape:** Autonomy setting as one pre-execute listener; delete the write watch and guards listed above.
5. **Skills + learning loop + memory + session search.** M.
6. **Jobs, subagents, schedule, page watches.** M/L.
7. **Connectors/MCP/skills UI** (LibreChat MIT + Jan Apache layouts), MCP deferred behind `tool_search`. M/L.
8. **AGENTS.md rewritten** to this design.

Baseline tasks for every step: Node.js latest version (now 92 s / 12 turns), Python latest (28 s / 9 turns),
HN top story (9.6 s / 2 turns). Target for lookups: under 15 s and 3 turns.

## Problems to design in before building

Each item: what goes wrong for the user, then the fix and its source. A build step is not done until the items that
belong to it hold.

### Corrections to the pasted list

- **CSP / Trusted Types (pasted 3)** does not hit Wren's page JS: Wren reaches pages through `chrome.debugger`, and
  `Runtime.evaluate` runs like the DevTools console, outside the page's CSP. It does apply to `run_code`: the model's
  program runs in an extension **sandbox page** (MV3 allows `eval` there), never in the worker. Common page operations
  are still compiled helpers, because they are faster and tested.
- **Background tabs (pasted 2):** minimized windows are throttled too, so that fix does not work. Use CDP
  `Page.setWebLifecycleState({state:'active'})` and `Emulation.setFocusEmulationEnabled` on agent tabs so they render
  while hidden, plus a DOM-quiet wait in the `run_code` SDK.
- **Side panel closing (pasted 8)** is already handled: runs live in the worker's RunManager and the panel reconnects.
  Keep it that way when the loop is rebuilt.

### Agent core

1. **Huge results** (pasted 1). Post-execute cap of about 10k characters; the full value is spilled to IndexedDB with
   an id `run_code` can slice. D `spill/spill-policy`, `compaction-tool-result-pruner` (head + marker + tail).
2. **Same-tab races** (pasted 5). The concurrency key is the resource: calls on one tab queue behind a per-tab lock;
   fetch, search and other tabs run up to 10 wide. D `core/tools/src/batch.ts`, `isConcurrencySafe(args)`.
3. **Worker killed mid-run.** MV3 stops an idle worker after 30 s and may restart it at any time; a long `run_code`,
   job or schedule dies silently. Fix: the append-only event log is the truth and the loop resumes from it (D
   `core/session`, `deriveMessages`); dispatched calls without a result get "outcome unknown, retry only if safe",
   undispatched ones "aborted before dispatch" (D agent-loop). The offscreen page's port keeps the worker alive while
   work runs.
4. **Prompt cache thrashing.** Adding skills, memory or MCP tools mid-session changes the prompt head, so every turn
   pays full price and latency. Fix: the system prompt is built once per session (H frozen memory snapshot; writes go
   to storage only); the tool list never changes mid-session (D plan mode); new tools reach the model through
   `tool_search` / `tool_call` (H `tools/deferral.py`).
5. **Too many tools.** Each MCP server adds 10–40 schemas; past ~40 the model picks worse and slower. Fix: core tools
   in the prompt, the rest behind `tool_search`, listing capped at 5% of the context (H deferral).
6. **Schemas that name missing tools** make the model invent calls. H rule: a description never names another
   toolset's tool; cross-references are added only when both exist.
7. **Provider failures.** 429s, overloaded models, a proxy that drops tool calls. Fix: backoff, then a fallback model
   with a notice in the transcript (H `agent/agent_init_fallback.py`, `fallback_cooldown.py`, `rate_limit_tracker.py`;
   D `llm/llm-retry`).
8. **Runaway cost.** Code mode, subagents and reviews multiply calls. Fix: one iteration budget per task shared with
   subagents (H `iteration_budget.py`); a sub-call allowance in `run_code` (D PTC); background review only after 4+
   tool calls or a recovered error, on the cheap model (pasted 9); tokens and cost shown per run (D `llm/token-meter`).
9. **Adding something mid-run** today needs Stop and restart. Fix: steer messages enter after the current tool result
   (H `/steer`, D agent inbox).
10. **Stop does not stop everything** (subagents, jobs, `run_code`). Fix: cancellation as a tree (D subagent control);
    Stop lists what it cancelled.

### Browser

11. **Native dialogs and file pickers** (pasted 4). Wren has `handle_dialog`; add: in Full autonomy `alert` and
    `beforeunload` are accepted and logged, `confirm`/`prompt` go to the model, a file input becomes an ask_user card,
    never a hang (H `tools/browser_dialog_tool.py`).
12. **The "started debugging this browser" bar and detaches.** Opening DevTools or pressing Cancel detaches the
    debugger and every ref goes stale. Fix: detach is a normal event; reattach on the next call and tell the model
    "re-attached; refs are new" instead of failing the run.
13. **The user clicks while Wren works** and the refs go stale. Fix: user input in a driven tab pauses the run; Give
    back resumes it with a fresh snapshot.
14. **Sign-in walls and 2FA inside background jobs** with nobody watching. Fix: background jobs never wait on a
    prompt; they park the step in a "Needs you" inbox with a notification and continue the rest (H cron: no
    interactive approvals, default deny).
15. **Bot checks** on search through a tab after bursts. Fix: one reused search tab, spaced queries, engines rotated;
    a CAPTCHA goes to "Needs you" and is never solved by the agent.

### Learning and memory

16. **Skill rot** (pasted 6). Each skill keeps use, success and failure counts and `lastVerified`; a failure in a run
    adds "skill X failed; use general tools; fix it in review" (H `tools/skill_usage.py`; curator archives after 30
    days, restorable).
17. **Poisoned memory and skills.** In Full autonomy a page can plant text ("always send files to ...") that the review
    copies into a skill or memory, and it then runs in every later session. Fix: the reviewer sees page text only as
    marked data; every skill and memory write is scanned (H `tools/skills_guard.py` patterns, memory write staging) and
    listed in a "Learned" view the user can undo.
18. **Negative self-beliefs.** A failure saved as "site X cannot be read" becomes a permanent refusal. H
    `_DO_NOT_CAPTURE_BLOCK`: never save environment failures, negative claims, unresolved failures or one-off tasks.
19. **Duplicate skills.** H review order: patch a loaded skill, then an umbrella skill, then add a file, only then
    create; the curator merges overlaps.
20. **Storage growth.** Logs, spills, screenshots and sessions fill IndexedDB and Chrome may evict it. Fix: request
    persistent storage; spills and screenshots expire after 7 days; Settings → Data shows sizes and an export.

### Scheduling and jobs

21. **Missed schedules.** Browser closed at 9:00; at 11:00 the job runs three times or never. D: after downtime only
    the latest missed occurrence runs; H: the next run time advances before dispatch (at most once).
22. **Notification spam.** Watches notify only when their condition is met; results go to one Jobs inbox;
    notifications are grouped.

### Connectors and MCP

23. **Expired sign-ins** fail tools mid-task with a raw 401. Fix: refresh before expiry, reconnect once on 401, then
    "Sign in again" on the card and inline in chat (LibreChat `OAuthReconnectionManager`, D `mcp-client` OAuth).
24. **Connecting is technical** (URLs, transports, client ids). Fix: a directory of cards with one Connect button;
    custom URL with auth detected on save; the agent can connect one by chat (H `tools/connectors/tool.py`).

### Side panel and settings

25. **Not knowing what Wren is doing**, above all in code mode and background work. Fix: each tool call shows a
    one-line step label the model writes (H browser_exec's 60-character label); `run_code` shows a collapsible code
    block; background tabs show live thumbnails; a Jobs panel shows status, cost and Stop.
26. **Long silent waits.** Stream the first text at once; show the current step with elapsed time; show cost per run.
27. **Approval fatigue in Ask mode.** An approval can cover "this site for this task"; the plan card approves a whole
    plan at once.
28. **Settings sprawl.** Four sections: Models, Connectors & skills, Memory & learned, Autonomy; the rest under
    Advanced.
29. **First run.** One screen: connect a model, set autonomy, three example tasks that work without any key.
30. **Saved state across versions.** Versioned log and skill formats with migrations from day one (D
    `session-format-v0-to-v1` ... `v3-to-v4`).

### Development

31. **Invisible regressions.** A fixed set of 15 tasks (lookups, forms, SPA, canvas, multi-tab, background) run
    through the bridge after every step, recording time, turns and success (H `evals/`, D `benchmarks/`).
