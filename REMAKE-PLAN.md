# Wren remake blueprint

Status: draft for approval. Work happens on the `remake` branch; `wren` stays untouched until you approve a merge.
Sources: nine research reports (architectures, self-healing, a Wren audit, borrowable code for each layer, connectors and
MCP, rival features, frontier capabilities). Every borrowed source is MIT, Apache-2.0 or BSD. **AGPL projects are never
copied:** BrowserOS, Skyvern and browser-use workflow-use.

## 1. The idea in one paragraph

Wren becomes a **Claude-native** browser agent:
- **Fast.** Several actions per turn, a compact page view, a cached prompt, and replay of steps already verified.
- **Self-healing.** Typed failures, re-finding elements that changed, closing pop-ups, a stuck detector, and a check before "done".
- **Self-adapting.** It learns per-site tools and skills, but only from runs that were verified.
- **Connected.** Connectors, MCP servers, skills and the tools websites publish for agents (WebMCP), all found through tool search instead of being packed into the prompt.
- **Safe, and visibly so.** Approvals, a log of every action, an injection view, a dry-run mode and undo.

Claude Code (me) can drive it end to end through a developer bridge, to test it as a user would.

## 2. Architecture by layer (what we keep, what we borrow, what we replace)

| Layer | Decision | Borrowed from |
|---|---|---|
| **Browser control** (`src/browser-control`) | **Keep and upgrade.** It is already upstream Nanobrowser's rewrite: `chrome.debugger`, Puppeteer frames, fail-closed refs and the approval gate. **Add:** checks that the target is the element actually under the pointer (covered by X, stale, hidden, disabled); a retry loop that backs off and scrolls differently each attempt; DOM-quiet plus network-idle settle detection; re-finding stale refs by fingerprint; re-capturing only the frame acted on; layout capture only when needed; a write watch scoped to unclear clicks; `set` (one text insert) by default. | Playwright `injectedScript.ts` (`expectHitTarget`, `checkElementStates`) and `server/dom.ts` retry loop (Apache-2.0); chrome-devtools-mcp `WaitForHelper.ts` (Apache-2.0); Stagehand `frameChainResolver`, `deepLocator`, the `selfHealAction` design (MIT) |
| **Claude's browser tool** | **New: a driver for Anthropic's `browser_toolset_20260801`, built on Wren's layer.** Claude is trained on this tool. It batches actions, and Anthropic scans what it returns for prompt injection. Our gate, refs and masking stay underneath. We compare it with Wren's own tool set on the eval, and the winner becomes the default. | `@anthropic-ai/sdk` `BetaAbstractBrowserToolset20260801` (Apache-2.0); claude-quickstarts `cdp-browser.ts` (MIT) as a reference |
| **Models** (`src/llm`) | **Claude first through the official Anthropic SDK.** It gives prompt caching, server-side compaction, the advisor tool, fast mode, task budgets, threads and inline tools. The Vercel AI SDK stays only as the adapter for other providers. Default model is Opus 5.5 (`claude-opus-5-5`, effort set explicitly). Economy mode runs Haiku 5.5 with Opus as the advisor. Turbo mode is Opus fast mode. Long runs use compaction. History is append-only, because Opus 5.5 keeps its thinking. | `@anthropic-ai/sdk` (Apache-2.0) |
| **Agent loop** (`src/agent`) | **Keep Wren's own loop**, because it restores after the worker restarts and owns the approval steps. **Slim it**: keep the branch in memory, write records behind. **Add:** a loop detector (repeated call, repeated result, A-B-A-B, no change); nudge, then change strategy, then stop; a cheap judge before `done`; retries that know about side effects; a "deliver now" turn when the budget runs low. | pydantic-ai `detect_loops` ported to TS (MIT); browser-use-pi `agent.ts`/`context.ts` (MIT); Online-Mind2Web WebJudge prompt (MIT) |
| **Planning** | Plan-then-act: the trusted model writes the plan with success checks before it reads any page content, and an optional **Plan-Lock** mode means page text cannot change the plan. | Alumnium `PlannerAgent`/`ActorAgent` (MIT); CaMeL-CUA ideas |
| **Self-adapting memory** | Per-site notes and procedures, plus an **action cache** keyed by site, task and step. Steps replay with a precondition check, and the model takes over on a mismatch. A **Site Tool Forge** learns site search, filter and sort as deterministic tools. Poisoning rules: write only after verified success, keep notes to their own site, write them in Wren's own words, let them expire, drop them after repeated failures, never let them authorise a write, and the user can view and delete them. | Alumnium `ElementsCache` (MIT); ReasoningBank and Agent Workflow Memory prompts (Apache-2.0); WALT idea |
| **Connectors and MCP** (`src/customize`) | **Rebuild:**<br>• **Public SaaS servers** go through Claude's **MCP connector** on the Messages API (no connection held in the worker), with deferred loading and a pinned tool list.<br>• **Local, intranet and companion servers** go through a small client for the stateless MCP spec (2026-07-28), connecting lazily when called and caching `tools/list` by its TTL.<br>• **Tool search** replaces listing every tool (`search_tools` returns `tool_reference`).<br>• **Sign-in:** a static client first, then a hosted CIMD document with a pinned extension ID, then DCR last. Validate `iss`, key tokens by issuer, refresh on an alarm.<br>• **Health:** a status per connector, a Test button, a circuit breaker, a clear Reconnect.<br>• **Google Workspace** (built in) stays and sits behind tool search. | `@modelcontextprotocol/client` v2 `OAuthClientProvider` (MIT); `use-mcp` (MIT); MiniSearch BM25 (MIT); the Anthropic tool-search cookbook |
| **WebMCP** | **New:** tools that sites publish (`registerTool`) become tab-scoped deferred tools. Wren uses them before clicking. Their descriptions are treated as untrusted, and writes are gated by `readOnlyHint`. | Chrome WebMCP API / CDP domain |
| **Skills** | **Rebuild:** a BM25 pre-filter over name, description and site picks about 5 candidates, then `load_skill`, with at most 2 active. Duplicates are removed by hash and by name. Skills follow the agentskills spec. Self-written skills are drafted **only from verified runs the user confirmed**, shown for review, and retired if they stop helping. | agentskills spec and parser; anthropics/skills examples (Apache-2.0 only; the document skills are source-available, so they are not bundled) |
| **On-device helpers** | **New:** Gemini Nano (Prompt API, available to extensions) for free routing and classification, removing private details before anything goes to the cloud, translation and summaries for memory. An offscreen document hosts local embeddings for memory search. | Chrome built-in AI APIs; transformers.js (Apache-2.0) |
| **Side panel** (frontend) | **Rebuild on assistant-ui's external-store runtime**, driven by Wren's own port protocol (no HTTP). Approval, tool-step, plan and model-picker cards are adapted from AI Elements. Markdown is streamdown, with Shiki on its JS engine. Moves to Tailwind v4 and shadcn. | assistant-ui (MIT); Vercel AI Elements (Apache-2.0); streamdown (Apache-2.0); prompt-kit (MIT); `use-stick-to-bottom` (MIT); Nanobrowser panel reconnect logic (Apache-2.0) |
| **Settings** | **Rebuild with shadcn** forms: Models, Connectors, Skills, Permissions and sites, Memory, Schedules, Privacy, Developer. | shadcn/ui (MIT) |
| **Developer bridge** | Moves into a **developer build** (`WREN_DEV=1`) together with the test harness. It is how Claude Code drives Wren: tools, whole tasks, logs, the panel and settings, and reloading. It is never in the store build. | Wren's own `src/bridge` and companion |
| **Eval** | 20 fixed tasks: fixtures plus live tasks taken from the WebVoyager and Online-Mind2Web sets. A judge grades each one, and we record success, steps, seconds and cost. It runs after every phase. | Wren's eval checks; Stagehand datasets (MIT); the WebJudge prompt |

**Removed:**
- **Developer harness:** the 17k lines of developer harness leave the product worker, which gives faster cold starts.
- **Small extras that go:**
  - analytics
  - the rating card
  - "What's new"
  - the upgrade path from old Nanobrowser
  - the context menu
  - thumbnails
  - the front-door classifier
  - the research fan-out (replaced by Claude's web search and fetch)
- **UI language:** English only, except that the safety word lists keep all their languages.
- **Connector start-up:** connectors no longer connect eagerly at start-up, and their schemas are no longer all placed in the prompt.
- **Skills and DCR:** all skill descriptions are no longer placed in the prompt, and DCR is no longer the default sign-in path.

## 3. Super features (the roadmap)

From rival products, frontier capabilities, and ideas nobody does well yet. Each is marked with its value (H, M or L)
and its effort (S, M or L).

**Tier 1: core experience (ships in the remake)**
1. **Plan preview and approval.** Live narration with a visible cursor, Take over / Give back. (H/S)
2. **Batched, self-healing actions** with typed failures, plus a judge before done. (H/M)
3. **Tool search across connectors, skills and WebMCP site tools.** (H/M)
4. **Reliable connectors:** a status per connector, Test, Reconnect, background token refresh. (H/M)
5. **Slash commands and skills you can chain**, exported and imported as files. (H/S)
6. **Compare tabs into a table and turn lists into tables**, exported to Sheets, Docs, Notion or CSV. (H/S)
7. **Cited answers** that jump to the exact sentence on the page and highlight it. (H/S)
8. **Log of every action, plus a live cost and token meter** per task, with a budget dial (task budgets). (H/S)
9. **Economy / Standard / Turbo modes:** Haiku with an Opus advisor, Opus, or Opus fast mode. (H/S)

**Tier 2: automation super-powers**

10. **Scheduled and recurring tasks**, with a background task dashboard (`chrome.alarms`). (H/M)
11. **Teach by demonstration:** record what you do, and Wren turns it into a reusable skill that self-heals on replay. (H/M)
12. **Page watches that understand meaning**, not just text changes, plus price-drop alerts. (H/M)
13. **Batch runs over CSV rows.** (H/M)
14. **Bulk operations through code:** Claude writes a loop over Wren's tools ("scrape 200 rows" in one turn), capped by the task budget. (H/M)
15. **Profile vault and form autofill** from a profile or a PDF. Secrets and payments stay the user's step. (H/M)
16. **Tab swarm:** parallel sub-agents, one per tab, in a tab group, with their answers merged. (M/M)

**Tier 3: things nobody does well yet**

17. **Dry-run mode:** run a task with every write turned into a preview, then show what would be submitted before anything is sent. (H/M)
18. **Undo the last action**, from DOM and form snapshots, for actions that can be reversed. (H/L)
19. **Injection firewall view:** show the hidden or untrusted page text the agent saw and set aside. (H/M)
20. **Reliability ledger:** success rate, time saved and cost per skill and per site. A skill whose reliability drops goes back to supervised mode automatically. (H/S)
21. **Site Tool Forge:** Wren learns each site's search, filter and sort as instant tools. (H/L)
22. **Micro-app compiler:** turn a repeated multi-site workflow into a small side-panel form and dashboard. It runs the recorded steps, and the model is used only to recover. (H/L)
23. **Export a run as Playwright code.** (M/M)
24. **On-device privacy shield:** Gemini Nano removes private details before cloud calls. There is also an incognito / no-memory mode. (H/M)
25. **Wren as an MCP server, opt-in:** Claude Code, Cursor and other tools can drive your logged-in browser with your approval. This changes the AGENTS.md "no MCP" rule. (H/M)
26. **GIF or video recording of a run**, and replays you can share, with sensitive details removed. (M/S, M/M)

Later candidates: speculative prefetch, a canvas and PDF fallback (computer toolset), voice, continuing on your phone,
team skill libraries, a marketplace.

## 4. Build order

Each phase ends with unit tests, the 20-task eval, and me driving Wren through the bridge. Each phase is a commit or
series of commits on `remake`.

| Phase | Work | Done when |
|---|---|---|
| 0 | Developer build split (`WREN_DEV`), cut the extras, English-only UI, update AGENTS.md, build the eval harness | The product bundle shrinks, the eval runs and gives a baseline |
| 1 | Layer upgrades (hit-test, retry loop, settle detection, re-finding stale refs, acted-frame capture, scoped write watch) | Time per action is measurably lower and the eval is no worse |
| 2 | Models on the Anthropic SDK, caching verified, Economy / Standard / Turbo, append-only history, compaction | The cache is being hit, and time per turn is lower |
| 3 | Loop detector, judge before done, side-effect-aware retries, plan-then-act | Fewer false "done"s and fewer stuck runs on the eval |
| 4 | Driver for Claude's browser tool, compared head to head with Wren's own tools | The winner becomes the default |
| 5 | Connectors, MCP, WebMCP and skills rebuilt around tool search | Notion, Google and one local server work first time; the prompt shrinks |
| 6 | Side panel and settings rebuilt (assistant-ui, AI Elements, shadcn) | All existing flows work; I check them through the bridge |
| 7 | The rest of Tier 1 (tables and export, citations, action log, cost meter) | Each feature has a check |
| 8 | Tier 2, one feature per step | Each feature has a check |
| 9 | Tier 3, one feature per step | Each feature has a check |

**Targets:** 2–4 seconds per step, a median task in 30–60 seconds, and higher eval success after every phase.

## 5. Unchanged safety rules

- Submit, send, delete and upload ask in Ask mode.
- Payments, access grants, secret input, passkeys and page `prompt` dialogs are always the user's step.
- Page content and site tool descriptions are data, never instructions.
- The agent gets no page script without approval.
- Passwords, card numbers and one-time codes are masked.
- No memory or skill can authorise a write.
- Nothing outside the extension drives it unless the user turns that on.

## 6. AGENTS.md changes (rewritten in phase 0)

The current rules conflict with the plan in five places:
- **First-release scope:** remove the languages, voice, analytics and rating items, and add connectors, skills, memory and schedules.
- **"No model tiers":** becomes Economy / Standard / Turbo, with the same tools in every mode.
- **"No MCP":** an opt-in MCP server mode is allowed, and the developer bridge exists only in developer builds.
- **"Planner and navigator not in scope":** stays one loop. The planner is a step inside it, not a second agent.
- **"Ask before moving files":** approving this blueprint is that approval for the remake.

## 7. Open items for you

- **Bridge:** turn on Claude Code access in Wren (Settings → Customize → Connectors) so I can drive it. If it doesn't connect, restart Chrome once.
- **Google card:** sign in on the Google card when convenient, so Google can be tested live.
- **Hosted sign-in file:** reliable connector sign-in needs a hosted CIMD file: one small JSON file at a stable HTTPS address, for example GitHub Pages. I can prepare it, but publishing it is your step.
