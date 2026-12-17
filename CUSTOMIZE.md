# This fork: Claude-style look, Skills, Connectors and Plugins

This copy of Nanobrowser adds two things on top of the original:

1. **A Claude-style look.** Warm ivory and charcoal colours, a single clay accent, and bundled open fonts: Inter, Source Serif 4 and JetBrains Mono. All colours are variables in `src/ui/index.css`.
2. **Settings → Customize**, with three tabs. Each tab has a **Yours** and a **Discover** view.
   - **Skills.** Agent Skills folders, each with a `SKILL.md`. The agent sees each skill's name and description. When a task matches, it calls `use_skill` to load the instructions and `read_skill_file` to read the skill's other files. Skills can't run scripts.
   - **Connectors.** MCP servers. Remote servers connect over Streamable HTTP, falling back to SSE. Sign-in uses OAuth through Chrome's sign-in window. Local servers run through the companion app. Each tool can be set to *Always allow*, *Needs approval* or *Blocked*. With no choice set, read-only tools run, and other tools ask in Ask mode and run in Auto mode.
   - **Plugins.** Bundles in the Claude Code plugin format: `.claude-plugin/plugin.json`, `skills/`, `commands/` and `.mcp.json`. Commands become `/` shortcuts. Discover lists marketplaces, which are repositories with `.claude-plugin/marketplace.json`.

Discover reads these sources:

- **Skills:** GitHub repositories, by default `anthropics/skills`.
- **Connectors:** a hand-picked list plus the public MCP Registry.
- **Plugins:** marketplaces, by default `anthropics/claude-plugins-official`.

## Build

```bash
corepack pnpm install
corepack pnpm build
```

Load `dist/` in Chrome: open `chrome://extensions`, turn on Developer mode, and click Load unpacked.

If the build fails with `ERR_SWC_NATIVE_CACHE`, Windows permissions on the SWC cache folder are the cause. Point SWC at a folder you own, for example in PowerShell:

```powershell
$env:SWC_NATIVE_BINDING_CACHE = "$HOME\.swc-cache"
```

## Local connectors (companion app)

Local MCP servers, such as `npx -y @modelcontextprotocol/server-filesystem …`, are run by the companion app, a native-messaging host:

```bash
node companion/install.mjs <extension-id>
```

Then restart Chrome and click **Allow the companion app** in Customize → Connectors. The companion app listens on no port, and only the extension IDs you list can start it.

To remove it:

```bash
node companion/install.mjs --uninstall
```

A local connector that comes inside a plugin is installed switched off. Review its command before you turn it on.

## Where things are

| Path | What |
| --- | --- |
| `src/customize/` | Store, MCP client and OAuth (`mcp.ts`), importers, Discover sources, the run integration (`run.ts`) |
| `src/options/customize/` | The Customize page |
| `src/side-panel/Cards.tsx` | The connector approval card |
| `src/extension/run-manager.ts` | Adds skills and connectors to each run |
| `companion/` | The native-messaging host and its installer |

Secrets (connector headers, environment values and OAuth tokens) are kept in `chrome.storage.local` under `nb.customize.secrets`. They are never exported.

## Checks

The fixture server (`fixtures/server.mjs`) has an OAuth 2.1 authorization server in front of two MCP servers, one of revision 2025-11-25 and one of 2026-07-28, modelled on Notion's and Linear's: 401 with `resource_metadata`, protected-resource and authorization-server metadata, dynamic registration, PKCE S256, `iss` on the redirect, refresh-token rotation and revocation. Signing out revokes the tokens at the service when it offers revocation.

- `connector-signin-legacy`, `connector-signin-modern`: the sign-in end to end in the worker, with Chrome's sign-in window replaced by fetch following the redirect. `src/customize/__tests__/signin.test.ts` runs the same flow in Node.
- `connector-signin-ui`: one click on a catalogue card in Settings signs in; a closed window leaves Connect on the card.
- `customize-skill`, `customize-plugin`: a skill and a plugin from `fixtures/pages/customize/`, installed from a zip, as the agent and the panel see them.

```bash
corepack pnpm autorun connector-signin-legacy,connector-signin-modern,connector-signin-ui,customize-skill,customize-plugin
```
