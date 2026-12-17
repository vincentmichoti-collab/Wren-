// Starts the bridge when the user has turned Claude Code access on, and answers its requests with Wren's own tools,
// plus the developer tools (src/bridge/dev.ts) that let Claude Code run whole tasks and read what went wrong.
import { bridgeTools, connectBridge, disconnectBridge, isBridgeTool, retryBridgeNow } from './client';
import { digestReport, readDigests } from './digest';
import { discover, problemsReport, readReported, reportProblem } from './discover';
import { addLog, DEV_TOOL_NAMES, DEV_TOOLS, readLogs, UI_TOOL_NAMES, UI_TOOLS } from './dev';
import { bridgeStorage } from './store';

/** A developer tool's answer: text, and pictures for wren_capture. */
export interface DevAnswer {
  text: string;
  isError: boolean;
  images?: Array<{ data: string; mimeType: string }>;
}

/** What the run manager offers the bridge. */
export interface BridgeRunner {
  /** One of Wren's tools, run in the bridge's conversation. */
  call(
    name: string,
    args: Record<string, unknown>,
  ): Promise<{ text: string; isError: boolean; images?: Array<{ data: string; mimeType: string }> }>;
  /** wren_run, wren_result, wren_stop and wren_status, answered as text. */
  dev?(name: string, args: Record<string, unknown>): Promise<DevAnswer>;
}

/** Answers the host's requests: the tool list, and calls to tools the list offers, run through the runner. */
export function createBridgeHandler(runner: BridgeRunner) {
  return async (method: string, params: Record<string, unknown>) => {
    // The screen tools are always listed, so the client's list never goes stale; they refuse while the switch is off.
    if (method === 'tools/list')
      return { tools: [...bridgeTools(), ...(runner.dev ? [...DEV_TOOLS, ...UI_TOOLS] : [])] };
    if (method === 'tools/call') {
      const name = String(params.name ?? '');
      const args = (params.arguments ?? {}) as Record<string, unknown>;
      if (name === 'wren_problems') {
        // Found again now, so the list is current even before the next run ends.
        const digests = await readDigests();
        return {
          content: [
            {
              type: 'text',
              text: problemsReport([...(await discover(digests)), ...(await readReported())], digests.length),
            },
          ],
          isError: false,
        };
      }
      if (name === 'wren_digests') {
        const limit = Number.isInteger(args.limit) ? (args.limit as number) : 30;
        const digests = (await readDigests()).slice(-limit);
        return {
          content: [{ type: 'text', text: digests.length ? digestReport(digests) : 'No runs recorded yet.' }],
          isError: false,
        };
      }
      if (name === 'wren_logs') {
        const since = Number.isInteger(args.since) ? (args.since as number) : 0;
        const limit = Number.isInteger(args.limit) ? (args.limit as number) : 200;
        return { content: [{ type: 'text', text: readLogs(since, limit) }], isError: false };
      }
      if (UI_TOOL_NAMES.has(name) && (await bridgeStorage.get().catch(() => null))?.devUi !== true) {
        return {
          content: [
            {
              type: 'text',
              text: "Developer access is off. The user turns it on in Wren's Settings → Customize → Connectors.",
            },
          ],
          isError: true,
        };
      }
      if (DEV_TOOL_NAMES.has(name) && runner.dev) {
        const result: DevAnswer = await runner.dev(name, args).catch(error => ({
          text: `${name} failed: ${String((error as Error)?.stack ?? error)}`,
          isError: true,
        }));
        return {
          content: [
            { type: 'text', text: result.text },
            ...(result.images ?? []).map(i => ({ type: 'image', data: i.data, mimeType: i.mimeType })),
          ],
          isError: result.isError,
        };
      }
      if (name === 'report_problem') {
        if (typeof args.title !== 'string' || !args.title.trim())
          return { content: [{ type: 'text', text: 'report_problem needs a title.' }], isError: true };
        const problem = await reportProblem({
          title: args.title,
          evidence: typeof args.evidence === 'string' ? args.evidence : undefined,
        });
        return {
          content: [
            {
              type: 'text',
              text: `Recorded${problem.runs > 1 ? ` (reported ${problem.runs} times now)` : ''}: ${problem.title}. Carry on with the task.`,
            },
          ],
          isError: false,
        };
      }
      // A batch: its steps run one after another in this one call, stopping at the first failure.
      if (name === 'batch') {
        const steps = Array.isArray(args.steps) ? (args.steps as Array<{ tool?: unknown; args?: unknown }>) : [];
        const content: Array<{ type: string; text?: string; data?: string; mimeType?: string }> = [];
        let failed = false;
        for (const [i, step] of steps.slice(0, 20).entries()) {
          const tool = String(step?.tool ?? '');
          if (tool === 'batch' || !isBridgeTool(tool)) {
            content.push({ type: 'text', text: `── ${i + 1}. ${tool}: not a page tool Wren offers; stopped here.` });
            failed = true;
            break;
          }
          const result = await runner.call(tool, (step.args ?? {}) as Record<string, unknown>);
          content.push({ type: 'text', text: `── ${i + 1}. ${tool}\n${result.text}` });
          for (const image of result.images ?? [])
            content.push({ type: 'image', data: image.data, mimeType: image.mimeType });
          if (result.isError) {
            failed = true;
            if (i + 1 < steps.length)
              content.push({ type: 'text', text: `stopped: steps ${i + 2}–${steps.length} not run.` });
            break;
          }
        }
        return { content, isError: failed };
      }
      if (!isBridgeTool(name)) {
        return {
          content: [{ type: 'text', text: `${name} is not a tool Wren offers to Claude Code.` }],
          isError: true,
        };
      }
      const result = await runner.call(name, args);
      return {
        content: [
          { type: 'text', text: result.text },
          ...(result.images ?? []).map(i => ({ type: 'image', data: i.data, mimeType: i.mimeType })),
        ],
        isError: result.isError,
      };
    }
    throw new Error(`Method not found: ${method}`);
  };
}

export function watchBridge(runner: BridgeRunner): void {
  const handle = createBridgeHandler(runner);
  let wasEnabled = false;
  const apply = () => {
    const enabled = bridgeStorage.getSnapshot()?.enabled === true;
    // Turning the switch on is a fresh start: it does not wait out an earlier failure.
    if (enabled && !wasEnabled) retryBridgeNow();
    wasEnabled = enabled;
    if (enabled) connectBridge(handle);
    else disconnectBridge();
  };
  bridgeStorage.subscribe(apply);
  // Errors from Wren's own pages, sent while Developer access is on (src/side-panel/test-hook.ts), for wren_logs.
  chrome.runtime.onMessage.addListener((message, sender) => {
    const log = message?.nbDevLog;
    if (!log || sender.id !== chrome.runtime.id || typeof log.text !== 'string') return;
    addLog(log.level === 'warn' ? 'warn' : 'error', log.text.slice(0, 4_000));
  });
  // Granting the permission makes connectNative available in the running worker: connect then, without a restart.
  chrome.permissions?.onAdded?.addListener(() => {
    retryBridgeNow();
    apply();
  });
  // A host that stopped (Chrome restarted it, or it crashed) is tried again every minute while the switch is on.
  setInterval(apply, 60_000);
  apply();
}
