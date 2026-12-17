<p align="center">
  <img src="public/brand/wren-mark.svg" width="96" alt="" />
</p>

<h1 align="center">Wren</h1>

<p align="center">An AI agent that works in your own browser, in a side panel beside the page.</p>

Wren reads the page you're on, clicks, types and moves between tabs to finish a task. It asks before it submits, sends, deletes or uploads anything. It runs entirely inside Chrome: bring your own model key, or point it at a local model.

## What it does

- **Chat in the side panel.** Say what you need in plain words. Each task gets its own tab group, so you can run several and keep browsing.
- **Reads pages the way a screen reader does.** Wren works from Chrome's accessibility tree, not raw HTML or screenshots. Pages are cheaper to send to the model, and every action points at the exact element the model was shown.
- **Reads public pages without a tab.** For pages it only needs to read, Wren fetches them directly, with none of your cookies, and turns them into compact text: much faster and cheaper than loading a tab. It learns which sites need the real browser (a sign-in wall, a bot check, a page drawn by JavaScript) and sends those to a tab straight away next time. See Settings → Data → Learned sites.
- **Several actions per step.** One model reply can fill a whole form or run a sequence of clicks. The batch stops by itself when the page changes underneath it.
- **You decide what it may do alone.** Ask mode (the default) asks before every write. Auto mode asks only on sites you set to Ask. Payments, access grants and secret fields are always your step.
- **Watches the network, not just the buttons.** A button labelled "Confirm" that quietly sends an order is still caught: Wren holds data-changing requests that follow its clicks until you approve them. See [Safety](#safety).
- **Skills, connectors and plugins.** Load Agent Skills, connect MCP servers (remote or local, through the companion app), and install plugin bundles. See [CUSTOMIZE.md](CUSTOMIZE.md).
- **Any model.** Anthropic, OpenAI, Google, Amazon Bedrock, OpenRouter, Ollama, LM Studio or any OpenAI-compatible server.

## Install (from source)

You need Node 24 and pnpm (through corepack).

```bash
corepack pnpm install
corepack pnpm build
```

Then open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and choose the `dist/` folder. Pin Wren to the toolbar and press <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>N</kbd> to open it.

On Windows, if the build fails with `ERR_SWC_NATIVE_CACHE`, set `SWC_NATIVE_BINDING_CACHE` to a folder you own (for example `$HOME\.swc-cache`).

## Safety

Wren's control layer is deterministic and has no model inside it. The agent can't switch off its rules.

1. **Refs fail closed.** An action targets the element the model was shown. If the page has replaced it, the action fails with a clear error instead of guessing.
2. **Writes are classified before they're sent.** Submit, send, delete and upload controls are detected from their name, the form they belong to, and money amounts next to them.
3. **Writes are also caught on the wire.** For a few seconds after each click on a site that isn't set to Allow, data-changing requests (POST, PUT, PATCH, DELETE, and GraphQL mutations) are held. If one looks like an order, a payment or a deletion, Wren shows you the request (method, address, the fields that matter) and sends it only if you approve. Anything else goes through untouched.
4. **Page text is data.** Text from pages reaches the model inside marked boundaries, and can't pose as instructions from you or from Wren.

## Develop

| Command | What it does |
| --- | --- |
| `corepack pnpm dev` | Development build with reload |
| `corepack pnpm test` | Unit tests |
| `corepack pnpm type-check` | TypeScript |
| `corepack pnpm lint` | ESLint, including the import rules |
| `corepack pnpm autorun <check>` | Browser checks in Chrome for Testing (set `CHROME_PATH` if it isn't found) |

`AGENTS.md` describes the architecture and the rules the code follows.

## Brand

The mark is `public/brand/wren-mark.svg`: a wren with its tail cocked, ivory on a clay tile (`#C25E3C`). Toolbar icons in `public/icon-*.png` are exported from it. The name and the links the extension uses are in `src/ui/brand.ts`.

## Credits and licence

Wren is built on [Nanobrowser](https://github.com/nanobrowser/nanobrowser) and keeps its Apache-2.0 licence. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
