// Starting a local MCP server on Windows without handing an unquoted command line to a shell.
//
// npx, uvx and other launchers are .cmd or .bat files on Windows, and Node runs those only through cmd.exe. Passing
// `shell: true` with an argument list joins the arguments with spaces and no quoting, so an argument such as
// `x & calc` would start a second program. Instead:
//  - the command is looked up on PATH (with PATHEXT) here;
//  - an .exe or .com is started directly, with no shell at all;
//  - a .cmd or .bat is started through `cmd.exe /d /s /c "..."`, with the command and every argument quoted for the
//    program's own argument parser and every cmd.exe metacharacter escaped with ^.
// The escaping follows the rules cmd.exe and the Microsoft C runtime use; it is written for this file.
import { existsSync, statSync } from 'node:fs';
import { delimiter, extname, isAbsolute, join } from 'node:path';

/** Characters cmd.exe treats specially; each gets a ^ in front. */
const CMD_META = /([()\][%!^"`<>&|;, *?])/g;

/** Quotes one argument for the Microsoft C runtime parser (backslashes before quotes doubled, quotes escaped). */
export function quoteArgument(arg) {
  let s = String(arg);
  // Backslashes that end up before a quote are doubled, and the quote itself is escaped.
  s = s.replace(/(\\*)"/g, '$1$1\\"');
  // Trailing backslashes are doubled, because the closing quote follows them.
  s = s.replace(/(\\*)$/, '$1$1');
  return `"${s}"`;
}

/** Escapes a quoted argument for cmd.exe; npm-style .cmd shims re-parse their arguments, so those get it twice. */
export function escapeForCmd(arg, twice) {
  const once = quoteArgument(arg).replace(CMD_META, '^$1');
  return twice ? once.replace(CMD_META, '^$1') : once;
}

/** The full path of a command on PATH, with its extension, or null. */
export function resolveCommand(command, env = process.env) {
  const pathext = (env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean);
  const candidates = extname(command) ? [command] : pathext.map(ext => command + ext.toLowerCase());
  const isFile = p => {
    try {
      return existsSync(p) && statSync(p).isFile();
    } catch {
      return false;
    }
  };
  if (isAbsolute(command) || /[\\/]/.test(command)) return candidates.find(isFile) ?? null;
  const dirs = (env.PATH || env.Path || '').split(delimiter).filter(Boolean);
  for (const dir of dirs) {
    for (const name of candidates) {
      const full = join(dir, name);
      if (isFile(full)) return full;
    }
  }
  return null;
}

/**
 * What to pass to child_process.spawn for a command and its arguments on Windows: the file, the argument list, and
 * whether the arguments must be passed verbatim. Throws when the command is not found.
 */
export function windowsSpawnPlan(command, args, env = process.env) {
  const resolved = resolveCommand(command, env);
  if (!resolved) throw new Error(`${command} was not found on PATH`);
  const ext = extname(resolved).toLowerCase();
  if (ext === '.exe' || ext === '.com') return { file: resolved, args: args.map(String), verbatim: false };
  if (ext !== '.cmd' && ext !== '.bat') throw new Error(`${resolved} is not a program Windows can start`);
  // npm, npx and other shims installed by package managers pass their arguments on to another command line.
  const twice =
    /node_modules[\\/]\.bin[\\/]|[\\/]npm[\\/]|[\\/]nodejs[\\/]/i.test(resolved) ||
    /^(npx|npm|pnpm|yarn|uvx)$/i.test(command);
  // The program's path is escaped, not quoted, so cmd.exe still finds it when it has spaces.
  const line = [resolved.replace(CMD_META, '^$1'), ...args.map(a => escapeForCmd(a, twice))].join(' ');
  return { file: env.ComSpec || env.COMSPEC || 'cmd.exe', args: ['/d', '/s', '/c', `"${line}"`], verbatim: true };
}
