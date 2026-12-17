// Runs the official Claude Code program for Wren's side panel: the user picks "Claude Code" as the model, the extension
// asks the bridge host to run a task, and this starts `claude -p` on the user's own computer, logged in with the user's
// own subscription. Wren never sees or handles the login: only the unmodified program does. Its events (stream-json)
// are passed back to the extension line by line, and Claude Code acts in the browser through Wren's own tools (the
// `wren` MCP server), so every approval Wren asks for still applies.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dataDir } from './bridge-host.mjs';

/** What Claude Code is told about its role here, added to its own system prompt. */
const ROLE = [
  "You are the brain of Wren, a browser agent in the user's own Chrome, talking to the user in Wren's side panel.",
  'Act in the browser only with the mcp__wren__ tools: look (page map with x/y, in milliseconds; look with wait waits',
  'for a change), point (mouse at x/y), key (text and keys), navigate, tabs, read, screenshot and batch. Be fast: several',
  'actions in one batch call when you know them (e.g. point, point, look with wait), a screenshot only when you need',
  'to see. Action results and look with wait report the new text that appeared. One turn per intent: when you know',
  'the next steps, send them all in one batch (a whole chess move is point, point, look with wait); never one action',
  'per turn when you could send several.',
  "The user's Gmail, Drive, Calendar, Docs, Sheets and Slides are available as connectors: find their tools with",
  'ToolSearch and prefer them to clicking through those sites. You may read and draft; sending, sharing and deleting',
  "are the user's step, so leave a draft and say so.",
  "A <wren-health> block before a task lists known faults of Wren's own tools: work around them. When a Wren tool",
  'itself misbehaves (a wrong or misleading result, a failure with no visible cause, a step far slower than it',
  "should be; not a site's own behaviour), call report_problem once with a short title and the evidence.",
  'Before each batch write a few words on what you are doing; the user reads them live. Finish with the result first,',
  'then a Markdown table when you compare things or list several facts, short headings or bullets for the rest, links',
  'to sources, and images by their web address in Markdown when they help.',
  "You work in the user's current tab: start with look (it shows the active tab), and open a new tab only when asked.",
  'Never type passwords, codes or card numbers; hand those, payments and CAPTCHAs to the user.',
].join(' ');

/** Tools Claude Code may use without asking: Wren's browser tools and read-only web research. Nothing on this computer. */
const CONNECTORS = [
  'Gmail',
  'Google_Drive',
  'Google_Calendar',
  'Google_Docs',
  'Google_Sheets',
  'Google_Slides',
  'Claude_Docs',
  'Meetings',
];
const ALLOWED = ['mcp__wren', 'WebSearch', 'WebFetch', 'ToolSearch', ...CONNECTORS.map(c => `mcp__claude_ai_${c}`)];
/**
 * Connector calls that send, share or delete for the user. A run here has no one to approve them, so they are not
 * offered: Claude drafts, and the user sends (Wren's rule: sends, shares and deletes are the user's step).
 */
const CONSEQUENTIAL = [
  'Gmail__send_message',
  'Gmail__reply',
  'Gmail__forward',
  'Gmail__trash_message',
  'Gmail__trash_thread',
  'Gmail__delete_draft',
  'Gmail__delete_label',
  'Gmail__mark_message_spam',
  'Gmail__mark_thread_spam',
  'Google_Calendar__create_event',
  'Google_Calendar__delete_event',
  'Google_Calendar__respond_to_event',
  'Google_Calendar__update_event',
  'Google_Drive__share_file',
  'Google_Drive__trash_file',
  'Claude_Docs__delete',
].map(t => `mcp__claude_ai_${t}`);
/**
 * The connector helper: any Wren model (Gemini, OpenRouter, local) asks it for the user's claude.ai connectors (Gmail,
 * Drive, Calendar, Docs, Sheets, Slides) in one call. It is Claude Code with only tool search and those connectors: no
 * browser, no files, no commands, and nothing that sends, shares or deletes.
 */
const HELPER_ROLE = [
  "You fetch and prepare data from the user's own connected services for Wren, a browser agent, which asks in one line.",
  'Find the tools with ToolSearch, call them (several at once when they are independent), and answer with the data',
  'itself, compact: the facts, ids and links asked for, a Markdown table for lists. Copy ids, addresses and links',
  'character for character from the tool results; never retype them. No greeting, no questions back: when',
  'the request is unclear, do the most likely reading and say which. You may read and write drafts; sending, sharing',
  'and deleting are not available, so leave a draft and say so.',
].join(' ');
const HELPER_MODEL = 'sonnet';

/** Wren's developer tools (for testing Wren itself) are no use to the brain of a run. */
const DEV_TOOLS = ['status', 'run', 'result', 'stop', 'logs', 'open_ui', 'ui', 'reload', 'capture', 'digests'];
const DENIED = [...DEV_TOOLS.map(t => `mcp__wren__wren_${t}`), ...CONSEQUENTIAL];

/**
 * Wren's own server, its tools always loaded. The user's other servers and claude.ai connectors (Gmail, Drive,
 * Calendar…) stay available but load on demand through tool search: all loaded they cost about 93,000 tokens a turn,
 * deferred about 11,000 (measured). Skills and commands are left out.
 */
function mcpConfig() {
  const file = path.join(dataDir(), 'claude-wren-mcp.json');
  const server = path.join(path.dirname(fileURLToPath(import.meta.url)), 'wren-mcp.mjs');
  fs.writeFileSync(
    file,
    JSON.stringify({
      mcpServers: { wren: { type: 'stdio', command: process.execPath, args: [server], alwaysLoad: true } },
    }),
  );
  return file;
}

/** The program: the user's own install, found where the installer puts it, else on the PATH. */
export function claudeProgram() {
  const home = os.homedir();
  const candidates =
    process.platform === 'win32'
      ? [path.join(home, '.local', 'bin', 'claude.exe'), path.join(home, 'AppData', 'Roaming', 'npm', 'claude.cmd')]
      : [path.join(home, '.local', 'bin', 'claude'), '/usr/local/bin/claude', '/opt/homebrew/bin/claude'];
  return candidates.find(p => fs.existsSync(p)) ?? 'claude';
}

/** The arguments of one turn: a new session, or the conversation's earlier one resumed. */
export function claudeArgs(prompt, sessionId) {
  return [
    '-p',
    prompt,
    '--output-format',
    'stream-json',
    '--verbose',
    '--include-partial-messages',
    // The user's own settings file may point the CLI at an API key or another server; Wren uses the login instead.
    '--setting-sources',
    'project,local',
    '--append-system-prompt',
    ROLE,
    '--tools',
    'WebSearch,WebFetch,ToolSearch',
    '--disable-slash-commands',
    '--mcp-config',
    mcpConfig(),
    '--allowedTools',
    ALLOWED.join(','),
    '--disallowedTools',
    DENIED.join(','),
    ...(sessionId ? ['--resume', sessionId] : []),
  ];
}

/** The connector helper's arguments: connectors through tool search only, on a fast model. */
export function helperArgs() {
  return [
    '-p',
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    '--verbose',
    '--setting-sources',
    'project,local',
    '--model',
    HELPER_MODEL,
    '--append-system-prompt',
    HELPER_ROLE,
    '--tools',
    'ToolSearch',
    '--disable-slash-commands',
    '--allowedTools',
    ['ToolSearch', ...CONNECTORS.map(c => `mcp__claude_ai_${c}`)].join(','),
    '--disallowedTools',
    ['mcp__wren', ...CONSEQUENTIAL].join(','),
  ];
}

/** The arguments of a kept-open process: messages arrive on stdin as stream-json, one task after another. */
export function claudeStreamArgs(sessionId) {
  const args = claudeArgs('', sessionId);
  args.splice(0, 2, '-p', '--input-format', 'stream-json');
  return args;
}

/**
 * Kept-open Claude Code processes. Starting one costs about 3–4 s (the program, its login, Wren's MCP server, the
 * connector list) before it can think, so a process stays open between tasks: the next message in the same
 * conversation goes to the process that already holds it, and a new conversation takes a spare started in advance.
 * A process idle for IDLE_MS closes; nothing is sent to the model until a message is written.
 */
const IDLE_MS = 15 * 60_000;
const workers = new Set();

function spawnWorker(sessionId, kind = 'brain') {
  const cwd = path.join(dataDir(), 'claude-work');
  fs.mkdirSync(cwd, { recursive: true });
  // The subscription, not an API key: with ANTHROPIC_API_KEY set, `claude -p` would bill the API instead.
  const env = { ...process.env };
  delete env.ANTHROPIC_API_KEY;
  delete env.ANTHROPIC_AUTH_TOKEN;
  delete env.ANTHROPIC_BASE_URL;
  delete env.ANTHROPIC_MODEL;
  // Connectors load on demand (tool search); Wren's own tools are always loaded (alwaysLoad in mcpConfig).
  env.ENABLE_TOOL_SEARCH = 'true';
  const program = claudeProgram();
  const child = spawn(program, kind === 'helper' ? helperArgs() : claudeStreamArgs(sessionId), {
    cwd,
    env,
    windowsHide: true,
    shell: program.endsWith('.cmd'),
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const worker = { child, sessionId, kind, busy: null, send: null, errors: '', idle: null };
  workers.add(worker);
  const end = (code, error) => {
    const { busy, send } = worker;
    worker.busy = null;
    worker.send = null;
    if (busy !== null && send) send({ type: 'claude-end', id: busy, code, ...(error ? { error } : {}) });
  };
  let buffer = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    buffer += chunk;
    let i;
    while ((i = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, i).trim();
      buffer = buffer.slice(i + 1);
      if (!line) continue;
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        // Not JSON: a warning the program printed; kept with the errors.
        worker.errors = (worker.errors + line + '\n').slice(-4000);
        continue;
      }
      if (worker.busy !== null && worker.send) worker.send({ type: 'claude-event', id: worker.busy, event });
      if (event.type === 'result') {
        if (typeof event.session_id === 'string') worker.sessionId = event.session_id;
        end(0);
        if (worker.kind === 'helper') {
          // Each request starts clean, so its context (and tokens) never grows: this process ends, a spare takes over.
          workers.delete(worker);
          worker.child.kill();
          warmClaude('helper');
        } else {
          idleLater(worker);
          warmClaude();
        }
      }
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => {
    worker.errors = (worker.errors + chunk).slice(-4000);
  });
  child.on('error', error => {
    workers.delete(worker);
    end(
      -1,
      error.code === 'ENOENT'
        ? 'Claude Code is not installed on this computer (claude was not found).'
        : `Claude Code could not start: ${error.message}`,
    );
  });
  child.on('close', code => {
    workers.delete(worker);
    clearTimeout(worker.idle);
    end(code ?? -1, worker.errors.trim().slice(-800) || `Claude Code stopped (exit ${code}).`);
  });
  child.stdin.on('error', () => undefined);
  return worker;
}

function idleLater(worker) {
  clearTimeout(worker.idle);
  worker.idle = setTimeout(() => worker.child.kill(), IDLE_MS);
  worker.idle.unref?.();
}

/** Keeps one unused process ready, so a new conversation's first message does not wait for Claude Code to start. */
export function warmClaude(kind = 'brain') {
  for (const w of workers) if (w.kind === kind && !w.sessionId && w.busy === null && !w.used) return;
  try {
    const spare = spawnWorker(undefined, kind);
    idleLater(spare);
  } catch {
    // Not installed or not startable: the next task reports it.
  }
}

/**
 * Starts a task. `send` gets { type: 'claude-event', id, event } for each line Claude Code writes, then one
 * { type: 'claude-end', id, code, error? }.
 */
export function startClaude(id, { prompt, sessionId, kind = 'brain' }, send) {
  const helper = kind === 'helper';
  let worker = [...workers].find(
    w =>
      w.kind === (helper ? 'helper' : 'brain') &&
      w.busy === null &&
      (sessionId && !helper ? w.sessionId === sessionId : !w.sessionId && !w.used),
  );
  try {
    worker ??= spawnWorker(helper ? undefined : sessionId, helper ? 'helper' : 'brain');
  } catch (error) {
    send({ type: 'claude-end', id, code: -1, error: `Claude Code could not start: ${error.message}` });
    return;
  }
  clearTimeout(worker.idle);
  worker.used = true;
  worker.busy = id;
  worker.send = send;
  worker.child.stdin.write(
    JSON.stringify({
      type: 'user',
      message: { role: 'user', content: [{ type: 'text', text: String(prompt ?? '') }] },
    }) + '\n',
  );
}

export function stopClaude(id) {
  for (const w of workers) {
    if (w.busy !== id) continue;
    const send = w.send;
    w.busy = null;
    w.send = null;
    workers.delete(w);
    w.child.kill();
    send?.({ type: 'claude-end', id, code: -1, error: 'Stopped.' });
  }
}
