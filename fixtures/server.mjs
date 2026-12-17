// Fixture server for the browser control layer. node:http only.
//
// It listens on every loopback address, so the same pages answer on three sites:
//   http://localhost:8787   the main site
//   http://127.0.0.1:8787   a second site: frames from it are cross-site, and it plays the denied site
//   http://[::1]:8787       a third site, for frames nested two deep across sites
//
// Endpoints
//   GET  /<file>                  static pages from fixtures/pages
//   GET  /redirect?to=<url>       302 to <url>; every hop is counted
//   POST /submit                  accepts a form post and records its body
//   GET  /api/slow?ms=<n>         answers after n ms (max 30 s)
//   GET  /__requests              request counters per host, method and path, and recorded posts
//   POST /__reset                 clears the counters
//   GET  /__autorun/job           the next queued autorun job, once (204 when none)
//   POST /__autorun/progress      one check report from an autorun build
//   POST /__autorun/report        the final reports of an autorun build
//   POST /__llm/v1/chat/completions  a fake OpenAI-compatible model: streams the next scripted reply, or echoes
//   GET  /__llm/v1/models         lists the fake model, and one whose entry states its facts
//                                 (refused with a 401, as a wrong key is, for the key `wrong-key`)
//   POST /__llm/v1/audio/transcriptions  a fake OpenAI voice model: answers a fixed sentence for any WAV recording
//   GET  /__llm/transcriptions    what the fake voice model received (model, language, file type, size), newest last
//   POST /__llm/script            replaces the queue of scripted replies ({ replies: [...], rejectReasoning? }); with
//                                 rejectReasoning, a request that carries reasoning_effort is refused with a 400 that
//                                 names the field and takes no reply; with maxTokens, a request whose max_tokens is
//                                 above it is refused with a 400 that names max_tokens and takes no reply; with
//                                 contextLimit, a request whose messages, tools and max_tokens come to more tokens
//                                 (characters / 4) is refused as vLLM does, stating the limit. A reply's
//                                 reasoningTokens go in its usage
//   GET  /__llm/requests          the requests the fake model received (newest last)
//   POST /__llm/reset             clears the queue and the recorded requests
//   GET  /download?name=<file>    a small text file sent as an attachment (GET or POST), for the download report
//   GET  /__llm/api/ps            Ollama's list of loaded models: the fake model with a 12,288-token context
//   POST /__posthog/i/v0/e/       a fake PostHog capture endpoint for analytics: records each event; answers 503 while
//                                 failures are queued
//   GET  /__posthog/events        the events it received, oldest first
//   POST /__posthog/reset         clears them; { fail: n } makes the next n events fail
//   /__oauth/..., /__mcp/oauth-<v>  an OAuth 2.1 server in front of a legacy and a modern MCP server (see handleOAuth)
//   POST /__search/search         a fake web search provider: Exa (with x-api-key) or Perplexity (with a bearer key)
//   POST /__search/v1beta/search  the same, as Parallel; results are fixture pages; the key `bad-key` gets a 401
//   GET  /__search/requests       the searches it received (provider, query, whether a key came), oldest first
//   POST /__search/reset          clears them
//   GET  /__live/keys             provider keys from this process's environment, only when NB_LIVE=1 (for the
//                                 live provider check; keys are never written to a file)
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';
import { EventEmitter } from 'node:events';
import { createHash, randomBytes } from 'node:crypto';

export const PORT = Number(process.env.FIXTURE_PORT ?? 8787);
const PAGES = resolve(import.meta.dirname, 'pages');

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

/** Counters keyed by "host method path". Internal /__ endpoints are not counted. */
const counters = new Map();
const posts = [];
const autorunJobs = [];
/** The fake model: replies to give, in order, and the requests it received. */
const llm = { replies: [], requests: [], transcriptions: [], rejectReasoning: false, maxTokens: 0, contextLimit: 0 };
/** The fake PostHog: the events it received, and how many more to refuse. */
const posthog = { events: [], fail: 0 };
export const autorunEvents = new EventEmitter();

export function queueAutorunJob(job) {
  autorunJobs.push(job);
}

function count(req, path) {
  const key = `${req.headers.host} ${req.method} ${path}`;
  counters.set(key, (counters.get(key) ?? 0) + 1);
}

function readBody(req) {
  return new Promise((resolveBody, reject) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => resolveBody(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function send(res, status, body, headers = {}) {
  const payload = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body, null, 2);
  res.writeHead(status, {
    'content-type': typeof body === 'object' && !Buffer.isBuffer(body) ? TYPES['.json'] : TYPES['.html'],
    'cache-control': 'no-store',
    'access-control-allow-origin': '*',
    ...headers,
  });
  res.end(payload);
}

async function serveStatic(res, path) {
  const relative = normalize(decodeURIComponent(path)).replace(/^([/\\])+/, '');
  let file = join(PAGES, relative || 'index.html');
  if (!file.startsWith(PAGES)) return send(res, 403, 'forbidden');
  try {
    if ((await stat(file)).isDirectory()) file = join(file, 'index.html');
    const body = await readFile(file);
    send(res, 200, body, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
  } catch {
    send(res, 404, `<h1>Not found</h1><p>${path}</p>`);
  }
}

async function handle(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const path = url.pathname;

  if (req.method === 'OPTIONS') return send(res, 204, '');

  // RFC 8414 and RFC 9728 put `/.well-known/...` in front of the issuer's or resource's path, so the metadata of the
  // OAuth fixtures (whose paths start with /__) is answered in this block too.
  if (path.startsWith('/__') || OAUTH_WELL_KNOWN.test(path)) {
    if (path === '/__requests') {
      const requests = [...counters].map(([key, n]) => {
        const [host, method, p] = key.split(' ');
        return { host, method, path: p, count: n };
      });
      return send(res, 200, { requests, posts });
    }
    if (path === '/__reset' && req.method === 'POST') {
      counters.clear();
      posts.length = 0;
      return send(res, 200, { ok: true });
    }
    if (path === '/__autorun/job') {
      const job = autorunJobs.shift();
      return job ? send(res, 200, job) : send(res, 204, '');
    }
    if (path.startsWith('/__autorun/') && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)) || '{}');
      autorunEvents.emit(path.slice('/__autorun/'.length), body);
      return send(res, 200, { ok: true });
    }
    if (path.startsWith('/__llm/')) return handleLlm(req, res, path);
    if (path === '/__posthog/i/v0/e/' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)) || '{}');
      if (posthog.fail > 0) {
        posthog.fail--;
        return send(res, 503, { error: 'failing on purpose' });
      }
      posthog.events.push(body);
      return send(res, 200, { status: 1 });
    }
    if (path === '/__posthog/events') return send(res, 200, posthog.events);
    if (path === '/__posthog/reset' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)) || '{}');
      posthog.events.length = 0;
      posthog.fail = Number(body.fail ?? 0);
      return send(res, 200, { ok: true });
    }
    if (path === '/__live/keys') {
      if (process.env.NB_LIVE !== '1') return send(res, 403, { error: 'set NB_LIVE=1' });
      const env = process.env;
      return send(res, 200, {
        anthropic: env.ANTHROPIC_API_KEY,
        openai: env.OPENAI_API_KEY,
        gemini: env.GEMINI_API_KEY ?? env.GOOGLE_GENERATIVE_AI_API_KEY,
        openrouter: env.OPENROUTER_API_KEY,
      });
    }
    // A Model Context Protocol server of revision 2026-07-28 (no sign-in), for the connector check. It answers initialize
    // with that revision, as the server in the report does, which the SDK in use refuses: Wren talks to it directly.
    if (path === '/__mcp/modern') {
      if (req.method !== 'POST') return send(res, 405, 'POST only');
      const message = JSON.parse((await readBody(req)) || '{}');
      const meta = message.params?._meta ?? {};
      const rpc = (body, status = 200) => send(res, status, body, { 'content-type': 'application/json' });
      if (message.method === 'initialize') {
        return rpc({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: '2026-07-28', capabilities: {} } });
      }
      if (
        req.headers['mcp-protocol-version'] !== '2026-07-28' ||
        meta['io.modelcontextprotocol/protocolVersion'] !== '2026-07-28'
      ) {
        return rpc(
          {
            jsonrpc: '2.0',
            id: message.id,
            error: { code: -32022, message: 'Unsupported protocol version', data: { supported: ['2026-07-28'] } },
          },
          400,
        );
      }
      if (req.headers['mcp-method'] !== message.method)
        return rpc({ jsonrpc: '2.0', id: message.id, error: { code: -32001, message: 'HeaderMismatch' } }, 400);
      if (message.method === 'server/discover') {
        return rpc({
          jsonrpc: '2.0',
          id: message.id,
          result: {
            resultType: 'complete',
            supportedVersions: ['2026-07-28'],
            capabilities: { tools: {} },
            _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'fixture-modern', version: '1.0.0' } },
            ttlMs: 3600000,
            cacheScope: 'public',
          },
        });
      }
      if (message.method === 'tools/list') {
        return rpc({
          jsonrpc: '2.0',
          id: message.id,
          result: {
            resultType: 'complete',
            tools: [
              {
                name: 'echo',
                description: 'Echo a word back',
                inputSchema: { type: 'object', properties: { word: { type: 'string' } }, required: ['word'] },
                annotations: { readOnlyHint: true },
              },
            ],
            ttlMs: 300000,
            cacheScope: 'public',
          },
        });
      }
      if (message.method === 'tools/call') {
        if (req.headers['mcp-name'] !== message.params.name)
          return rpc({ jsonrpc: '2.0', id: message.id, error: { code: -32001, message: 'HeaderMismatch' } }, 400);
        return rpc({
          jsonrpc: '2.0',
          id: message.id,
          result: {
            resultType: 'complete',
            content: [{ type: 'text', text: `echo: ${message.params.arguments?.word ?? ''}` }],
            isError: false,
          },
        });
      }
      return rpc({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Method not found' } }, 404);
    }

    // What Origin header a request arrived with, for the origin-rule check.
    if (path === '/__origin') return send(res, 200, { origin: req.headers.origin ?? null });
    // OAuth 2.1 sign-in in front of two MCP servers, legacy and modern, for the connector sign-in checks.
    if (path.startsWith('/__oauth/') || OAUTH_WELL_KNOWN.test(path) || /^\/__mcp\/oauth-/.test(path))
      return handleOAuth(req, res, url);
    if (path.startsWith('/__search/')) return handleSearch(req, res, path);
    return send(res, 404, { error: 'unknown endpoint' });
  }

  count(req, path);

  if (path === '/redirect') {
    const to = url.searchParams.get('to');
    if (!to) return send(res, 400, 'missing ?to=');
    return send(res, 302, '', { location: to });
  }
  if (path === '/submit') {
    if (req.method !== 'POST') return send(res, 405, 'POST only');
    const body = await readBody(req);
    posts.push({ host: req.headers.host, body, at: new Date().toISOString() });
    return send(res, 200, `<!doctype html><title>Submitted</title><h1>Submitted</h1><pre>${escapeHtml(body)}</pre>`);
  }
  // A file the page downloads: sent as an attachment, by GET or by a form's POST.
  if (path === '/download') {
    const name = (url.searchParams.get('name') ?? 'nb-dl-report.txt').replace(/[^\w.-]/g, '_');
    if (req.method === 'POST') await readBody(req);
    res.writeHead(200, {
      'content-type': 'text/plain; charset=utf-8',
      'content-disposition': `attachment; filename="${name}"`,
      'cache-control': 'no-store',
    });
    return res.end(`A file the fixture server sent: ${name}\n`);
  }
  if (path === '/api/slow') {
    const ms = Math.min(Number(url.searchParams.get('ms') ?? 1000), 30_000);
    await new Promise(r => setTimeout(r, ms));
    return send(res, 200, { ok: true, ms });
  }
  return serveStatic(res, path);
}

// A fake OpenAI-compatible model, so the extension's provider path can be checked with no network and no key.
// A fake web search provider: Exa's, Parallel's and Perplexity's search requests, each answered in that provider's
// shape with fixture pages as results. The key `bad-key` is refused with a 401. Requests are recorded without the key:
// only whether one came, and in which header.
const searches = [];
const SEARCH_PAGES = [
  { title: 'Field guide: the wren', path: '/r-article.html', text: 'Wrens are small, busy songbirds. WREN-4417.' },
  { title: 'Field guide: the robin', path: '/r-robin.html', text: 'Robins sing at dawn. ROBIN-2290.' },
];

async function handleSearch(req, res, path) {
  if (path === '/__search/requests') return send(res, 200, searches);
  if (path === '/__search/reset' && req.method === 'POST') {
    searches.length = 0;
    return send(res, 200, { ok: true });
  }
  const provider =
    path === '/__search/search' && req.headers['x-api-key'] !== undefined
      ? 'exa'
      : path === '/__search/v1beta/search'
        ? 'parallel'
        : path === '/__search/search'
          ? 'perplexity'
          : null;
  if (!provider || req.method !== 'POST') return send(res, 404, { error: 'unknown endpoint' });
  const body = JSON.parse((await readBody(req)) || '{}');
  const key = req.headers['x-api-key'] ?? String(req.headers.authorization ?? '').replace(/^Bearer /, '');
  const query = body.query ?? body.objective ?? '';
  searches.push({ provider, query, keyed: !!key, credentials: req.headers.cookie ? 'cookie' : 'none' });
  if (key === 'bad-key') return send(res, 401, { error: 'invalid api key' });
  const origin = `http://${req.headers.host}`;
  const limit = Number(body.numResults ?? body.max_results ?? 5);
  const results = SEARCH_PAGES.slice(0, limit).map(page => {
    const url = `${origin}${page.path}`;
    if (provider === 'exa') return { title: page.title, url, publishedDate: '2026-11-02T00:00:00Z', text: page.text };
    if (provider === 'parallel') return { title: page.title, url, publish_date: '2026-11-02', excerpts: [page.text] };
    return { title: page.title, url, date: '2026-11-02', snippet: `${page.text} (${query})` };
  });
  return send(res, 200, { results });
}

// A scripted reply is { text?, toolCalls?: [{ name, input }], finish?, status?, error?, delayMs?, tailMs? }. tailMs
// holds the reply open after its tool calls, as a model still writing would, before it finishes.
async function handleLlm(req, res, path) {
  if (path === '/__llm/script' && req.method === 'POST') {
    const script = JSON.parse((await readBody(req)) || '{}');
    llm.replies = script.replies ?? [];
    llm.rejectReasoning = !!script.rejectReasoning;
    llm.maxTokens = Number(script.maxTokens) || 0;
    llm.contextLimit = Number(script.contextLimit) || 0;
    return send(res, 200, { ok: true, queued: llm.replies.length });
  }
  if (path === '/__llm/reset' && req.method === 'POST') {
    llm.replies = [];
    llm.requests = [];
    llm.transcriptions = [];
    llm.rejectReasoning = false;
    llm.maxTokens = 0;
    llm.contextLimit = 0;
    return send(res, 200, { ok: true });
  }
  if (path === '/__llm/transcriptions') return send(res, 200, llm.transcriptions);
  if (path === '/__llm/v1/audio/transcriptions' && req.method === 'POST') {
    // Multipart form data, read as bytes and split at its boundary; the file must be 16 kHz mono 16-bit PCM WAV.
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const boundary = /boundary=(?:"([^"]+)"|([^;]+))/.exec(req.headers['content-type'] ?? '');
    const parts = boundary
      ? body
          .toString('latin1')
          .split(`--${boundary[1] ?? boundary[2]}`)
          .slice(1, -1)
          .map(part => {
            const end = part.indexOf('\r\n\r\n');
            return { headers: part.slice(2, end), value: part.slice(end + 4, -2) };
          })
      : [];
    const part = name => parts.find(p => new RegExp(`name="${name}"`).test(p.headers));
    const file = part('file');
    const wav = Buffer.from(file?.value ?? '', 'latin1');
    const header =
      wav.length >= 44
        ? {
            riff: wav.toString('ascii', 0, 4) === 'RIFF' && wav.readUInt32LE(4) === wav.length - 8,
            wave: wav.toString('ascii', 8, 16) === 'WAVEfmt ' && wav.readUInt32LE(16) === 16,
            pcm: wav.readUInt16LE(20) === 1 && wav.readUInt32LE(28) === 32000 && wav.readUInt16LE(32) === 2,
            channels: wav.readUInt16LE(22),
            sampleRate: wav.readUInt32LE(24),
            bits: wav.readUInt16LE(34),
            data: wav.toString('ascii', 36, 40) === 'data' && wav.readUInt32LE(40) === wav.length - 44,
          }
        : null;
    const valid =
      !!header &&
      header.riff &&
      header.wave &&
      header.pcm &&
      header.data &&
      (wav.length - 44) % 2 === 0 &&
      /audio\/wav/.test(file?.headers ?? '') &&
      header.channels === 1 &&
      header.sampleRate === 16000 &&
      header.bits === 16;
    llm.transcriptions.push({
      model: part('model')?.value ?? null,
      language: part('language')?.value ?? null,
      responseFormat: part('response_format')?.value ?? null,
      timestamps: parts.some(p => /name="timestamp_granularities/.test(p.headers)),
      fileType: /Content-Type: ([^\r]+)/i.exec(file?.headers ?? '')?.[1] ?? null,
      wav: valid,
      seconds: valid ? (wav.length - 44) / 32000 : 0,
    });
    if (!valid) return send(res, 400, { error: { message: 'not a 16 kHz mono 16-bit WAV recording' } });
    return send(res, 200, { text: 'Book a table for two at seven.' });
  }
  if (path === '/__llm/requests') return send(res, 200, llm.requests);
  if (path === '/__llm/api/ps') return send(res, 200, { models: [{ name: 'fixture-model', context_length: 12288 }] });
  if (path === '/__llm/v1/models' && req.headers.authorization === 'Bearer wrong-key')
    return send(res, 401, { error: { message: 'Incorrect API key provided' } });
  if (path === '/__llm/v1/models')
    return send(res, 200, {
      object: 'list',
      data: [
        { id: 'fixture-model', object: 'model' },
        // A model whose entry states facts, as Kimi's list does.
        {
          id: 'fixture-model-info',
          object: 'model',
          context_length: 65536,
          supports_image_in: true,
          supports_reasoning: true,
        },
      ],
    });
  if (path !== '/__llm/v1/chat/completions' || req.method !== 'POST')
    return send(res, 404, { error: 'unknown endpoint' });
  const body = JSON.parse((await readBody(req)) || '{}');
  llm.requests.push(body);
  const lastUser = [...(body.messages ?? [])].reverse().find(m => m.role === 'user');
  const userText = Array.isArray(lastUser?.content)
    ? lastUser.content.map(p => p.text ?? '').join(' ')
    : String(lastUser?.content ?? '');
  if (llm.rejectReasoning && body.reasoning_effort !== undefined) {
    return send(res, 400, {
      error: { message: 'Unrecognized request argument supplied: reasoning_effort', type: 'invalid_request_error' },
    });
  }
  const asked = body.max_tokens ?? body.max_completion_tokens;
  if (llm.maxTokens && asked > llm.maxTokens) {
    return send(res, 400, {
      error: {
        message: `max_tokens is too large: ${asked}. This model supports at most ${llm.maxTokens} completion tokens, whereas you provided ${asked}.`,
        type: 'invalid_request_error',
      },
    });
  }
  if (llm.contextLimit) {
    const input = Math.ceil((JSON.stringify(body.messages ?? []).length + JSON.stringify(body.tools ?? []).length) / 4);
    if (input + (asked ?? 0) > llm.contextLimit) {
      return send(res, 400, {
        error: {
          message: `This model's maximum context length is ${llm.contextLimit} tokens. However, you requested ${input + (asked ?? 0)} tokens (${input} in the messages, ${asked ?? 0} in the completion). Please reduce the length of the messages or completion.`,
          type: 'invalid_request_error',
        },
      });
    }
  }
  const reply = llm.replies.shift() ?? { text: `You said: ${userText}` };
  if (reply.delayMs) await new Promise(r => setTimeout(r, reply.delayMs));
  if (reply.status) return send(res, reply.status, { error: { message: reply.error ?? `HTTP ${reply.status}` } });
  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-store',
    'access-control-allow-origin': '*',
  });
  const chunk = (delta, finish = null, usage) =>
    `data: ${JSON.stringify({
      id: 'fx',
      object: 'chat.completion.chunk',
      created: 0,
      model: body.model,
      choices: [{ index: 0, delta, finish_reason: finish }],
      ...(usage ? { usage } : {}),
    })}\n\n`;
  res.write(chunk({ role: 'assistant' }));
  const text = reply.text ?? '';
  // A few deltas, so streaming is exercised.
  for (const piece of text.match(/[\s\S]{1,12}/g) ?? []) {
    res.write(chunk({ content: piece }));
    await new Promise(r => setTimeout(r, 15));
  }
  (reply.toolCalls ?? []).forEach((call, index) =>
    res.write(
      chunk({
        tool_calls: [
          {
            index,
            id: call.id ?? `call_${index + 1}`,
            type: 'function',
            function: { name: call.name, arguments: JSON.stringify(call.input ?? {}) },
          },
        ],
      }),
    ),
  );
  if (reply.tailMs) await new Promise(r => setTimeout(r, reply.tailMs));
  const finish = reply.finish ?? (reply.toolCalls?.length ? 'tool_calls' : 'stop');
  const promptChars = JSON.stringify(body.messages ?? []).length;
  res.write(
    chunk({}, finish, {
      prompt_tokens: Math.ceil(promptChars / 4),
      completion_tokens: Math.ceil(text.length / 4) + 1 + (reply.reasoningTokens ?? 0),
      ...(reply.reasoningTokens ? { completion_tokens_details: { reasoning_tokens: reply.reasoningTokens } } : {}),
    }),
  );
  res.write('data: [DONE]\n\n');
  res.end();
}

// OAuth 2.1 sign-in for remote connectors, modelled on what Notion's and Linear's MCP servers do: an MCP server that
// answers 401 with `WWW-Authenticate: Bearer resource_metadata="..."`, its protected-resource metadata (RFC 9728), an
// authorization server with RFC 8414 metadata offering S256, dynamic client registration (RFC 7591), /authorize that
// redirects back with code, state and iss (RFC 9207), /token with PKCE checks and refresh-token rotation (a spent
// refresh token used again revokes the whole sign-in, as OAuth 2.1 advises), and revocation (RFC 7009).
//
// Two variants:
//   legacy  MCP 2025-11-25 over Streamable HTTP (initialize, sessions, SSE answers); metadata at the path-aware
//           well-known URLs, as Notion's; a confidential client (the registration returns a secret), as Linear's
//   modern  MCP 2026-07-28 (server/discover, no handshake); its resource metadata only at the URL the 401 names; a
//           public client (no secret)
//
//   GET  /.well-known/oauth-authorization-server/__oauth/<v>   authorization server metadata
//   GET  /.well-known/oauth-protected-resource/__mcp/oauth-legacy  the legacy server's resource metadata
//   GET  /__oauth/modern/resource-metadata                     the modern server's resource metadata
//   POST /__oauth/<v>/register | GET /__oauth/<v>/authorize | POST /__oauth/<v>/token | POST /__oauth/<v>/revoke
//   ANY  /__mcp/oauth-<v>                                      the protected MCP server
//   GET  /__oauth/callback                                     where the checks' stand-in sign-in window lands
//   POST /__oauth/<v>/expire                                   expires every access token (the next request gets 401)
//   GET  /__oauth/<v>/state                                    counters and the last authorize request, for checks
//   POST /__oauth/<v>/reset                                    forgets clients, codes, tokens and counters
export const OAUTH_WELL_KNOWN = /^\/\.well-known\/oauth-(authorization-server|protected-resource)\/__/;

const OAUTH_VARIANTS = {
  legacy: { protocol: '2025-11-25', confidential: true, wellKnownResource: true },
  modern: { protocol: '2026-07-28', confidential: false, wellKnownResource: false },
};
const oauthStates = { legacy: freshOAuthState(), modern: freshOAuthState() };

function freshOAuthState() {
  return {
    clients: new Map(),
    codes: new Map(),
    access: new Map(),
    refresh: new Map(),
    sessions: new Set(),
    lastAuthorize: null,
    log: {
      registrations: 0,
      authorizations: 0,
      codeGrants: 0,
      refreshes: 0,
      refreshReuse: 0,
      revocations: 0,
      unauthorized: 0,
      toolCalls: 0,
    },
  };
}

const randomId = (bytes = 24) => randomBytes(bytes).toString('base64url');
const s256 = verifier => createHash('sha256').update(verifier).digest('base64url');

async function handleOAuth(req, res, url) {
  const path = url.pathname;
  const origin = `http://${req.headers.host}`;
  if (path === '/__oauth/callback')
    return send(res, 200, '<!doctype html><title>Signed in</title><p>Signed in. You can close this window.</p>');
  const match =
    /^\/\.well-known\/oauth-authorization-server\/__oauth\/(legacy|modern)$/.exec(path) ??
    /^\/\.well-known\/oauth-protected-resource\/__mcp\/oauth-(legacy|modern)$/.exec(path) ??
    /^\/__oauth\/(legacy|modern)(?:\/|$)/.exec(path) ??
    /^\/__mcp\/oauth-(legacy|modern)$/.exec(path);
  if (!match) return send(res, 404, { error: 'unknown endpoint' });
  const v = match[1];
  const variant = OAUTH_VARIANTS[v];
  const state = oauthStates[v];
  const issuer = `${origin}/__oauth/${v}`;
  const resource = `${origin}/__mcp/oauth-${v}`;
  const resourceMetadataUrl = variant.wellKnownResource
    ? `${origin}/.well-known/oauth-protected-resource/__mcp/oauth-${v}`
    : `${issuer}/resource-metadata`;
  const oauthError = (status, error, description) =>
    send(res, status, { error, ...(description ? { error_description: description } : {}) });

  if (path === `/.well-known/oauth-authorization-server/__oauth/${v}`) {
    return send(res, 200, {
      issuer,
      authorization_endpoint: `${issuer}/authorize`,
      token_endpoint: `${issuer}/token`,
      registration_endpoint: `${issuer}/register`,
      revocation_endpoint: `${issuer}/revoke`,
      response_types_supported: ['code'],
      response_modes_supported: ['query'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: variant.confidential
        ? ['client_secret_basic', 'client_secret_post']
        : ['none'],
      revocation_endpoint_auth_methods_supported: variant.confidential
        ? ['client_secret_basic', 'client_secret_post']
        : ['none'],
      scopes_supported: ['read', 'write'],
      authorization_response_iss_parameter_supported: true,
    });
  }
  const prm = {
    resource,
    resource_name: `Fixture ${v} MCP`,
    authorization_servers: [issuer],
    scopes_supported: ['read', 'write'],
    bearer_methods_supported: ['header'],
  };
  if (path === `/.well-known/oauth-protected-resource/__mcp/oauth-${v}`)
    return variant.wellKnownResource ? send(res, 200, prm) : send(res, 404, { error: 'not here' });
  if (path === `${issuer.slice(origin.length)}/resource-metadata`) return send(res, 200, prm);

  const route = path.slice(`/__oauth/${v}`.length);
  if (route === '/state') {
    return send(res, 200, {
      ...state.log,
      clients: state.clients.size,
      liveAccessTokens: state.access.size,
      liveRefreshTokens: [...state.refresh.values()].filter(r => !r.used).length,
      lastAuthorize: state.lastAuthorize,
    });
  }
  if (route === '/reset' && req.method === 'POST') {
    oauthStates[v] = freshOAuthState();
    return send(res, 200, { ok: true });
  }
  if (route === '/expire' && req.method === 'POST') {
    for (const token of state.access.values()) token.expiresAt = 0;
    return send(res, 200, { ok: true, expired: state.access.size });
  }

  if (route === '/register' && req.method === 'POST') {
    let meta;
    try {
      meta = JSON.parse((await readBody(req)) || '{}');
    } catch {
      return oauthError(400, 'invalid_client_metadata', 'not JSON');
    }
    const uris = Array.isArray(meta.redirect_uris) ? meta.redirect_uris : [];
    if (!uris.length || uris.some(u => typeof u !== 'string' || !/^https?:\/\//.test(u)))
      return oauthError(400, 'invalid_redirect_uri', 'redirect_uris must be http(s) URLs');
    state.log.registrations++;
    const client = {
      client_id: randomId(12),
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_name: meta.client_name,
      redirect_uris: uris,
      grant_types: meta.grant_types ?? ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: variant.confidential ? 'client_secret_post' : 'none',
      ...(variant.confidential ? { client_secret: randomId(24), client_secret_expires_at: 0 } : {}),
    };
    state.clients.set(client.client_id, client);
    return send(res, 201, client);
  }

  if (route === '/authorize' && req.method === 'GET') {
    const q = url.searchParams;
    state.lastAuthorize = Object.fromEntries(q);
    const client = state.clients.get(q.get('client_id') ?? '');
    const redirectUri = q.get('redirect_uri') ?? '';
    // Errors before the redirect URI is trusted are shown on the page, never redirected.
    if (!client) return send(res, 400, '<h1>Unknown client</h1>');
    if (!client.redirect_uris.includes(redirectUri)) return send(res, 400, '<h1>redirect_uri is not registered</h1>');
    const back = new URL(redirectUri);
    const fail = (error, description) => {
      back.searchParams.set('error', error);
      back.searchParams.set('error_description', description);
      if (q.get('state')) back.searchParams.set('state', q.get('state'));
      back.searchParams.set('iss', issuer);
      return send(res, 302, '', { location: back.href });
    };
    if (q.get('response_type') !== 'code') return fail('unsupported_response_type', 'response_type must be code');
    if (q.get('code_challenge_method') !== 'S256' || !q.get('code_challenge'))
      return fail('invalid_request', 'PKCE with S256 is required');
    if (q.get('resource') !== resource) return fail('invalid_target', `resource must be ${resource}`);
    if (!q.get('state')) return fail('invalid_request', 'state is required');
    state.log.authorizations++;
    const code = randomId();
    state.codes.set(code, {
      clientId: client.client_id,
      redirectUri,
      challenge: q.get('code_challenge'),
      resource,
      scope: q.get('scope') ?? 'read',
      expiresAt: Date.now() + 60_000,
    });
    back.searchParams.set('code', code);
    back.searchParams.set('state', q.get('state'));
    back.searchParams.set('iss', issuer);
    return send(res, 302, '', { location: back.href });
  }

  if ((route === '/token' || route === '/revoke') && req.method === 'POST') {
    const body = new URLSearchParams(await readBody(req));
    // Client authentication: HTTP Basic or the body; a confidential client must send its secret.
    let clientId = body.get('client_id');
    let secret = body.get('client_secret');
    const basic = /^Basic (.+)$/i.exec(req.headers.authorization ?? '');
    if (basic) {
      const [id, pass] = Buffer.from(basic[1], 'base64').toString('utf8').split(':');
      clientId = decodeURIComponent(id);
      secret = decodeURIComponent(pass ?? '');
    }
    const client = state.clients.get(clientId ?? '');
    if (!client || (variant.confidential && secret !== client.client_secret))
      return oauthError(401, 'invalid_client', 'unknown client or wrong secret');

    if (route === '/revoke') {
      const token = body.get('token') ?? '';
      const refresh = state.refresh.get(token);
      const family = refresh?.family ?? state.access.get(token)?.family;
      if (family) revokeFamily(state, family);
      state.log.revocations++;
      return send(res, 200, {});
    }

    const issue = (family, scope) => {
      const access = randomId();
      const refresh = randomId();
      state.access.set(access, {
        clientId: client.client_id,
        resource,
        scope,
        family,
        expiresAt: Date.now() + 3_600_000,
      });
      state.refresh.set(refresh, { clientId: client.client_id, resource, scope, family, used: false });
      return send(res, 200, {
        access_token: access,
        token_type: 'Bearer',
        expires_in: 3600,
        refresh_token: refresh,
        scope,
      });
    };
    const grant = body.get('grant_type');
    if (grant === 'authorization_code') {
      const code = state.codes.get(body.get('code') ?? '');
      state.codes.delete(body.get('code') ?? '');
      if (!code || code.expiresAt < Date.now()) return oauthError(400, 'invalid_grant', 'unknown or expired code');
      if (code.clientId !== client.client_id) return oauthError(400, 'invalid_grant', 'code issued to another client');
      if (body.get('redirect_uri') !== code.redirectUri)
        return oauthError(400, 'invalid_grant', 'redirect_uri differs');
      if (s256(body.get('code_verifier') ?? '') !== code.challenge)
        return oauthError(400, 'invalid_grant', 'code_verifier does not match');
      if (body.has('resource') && body.get('resource') !== code.resource)
        return oauthError(400, 'invalid_target', 'resource differs');
      state.log.codeGrants++;
      return issue(randomId(8), code.scope);
    }
    if (grant === 'refresh_token') {
      const old = state.refresh.get(body.get('refresh_token') ?? '');
      if (!old || old.clientId !== client.client_id) return oauthError(400, 'invalid_grant', 'unknown refresh token');
      if (old.used) {
        // A rotated refresh token used again: someone holds a copy, so the whole sign-in is revoked.
        state.log.refreshReuse++;
        revokeFamily(state, old.family);
        return oauthError(400, 'invalid_grant', 'refresh token already used');
      }
      if (body.has('resource') && body.get('resource') !== old.resource)
        return oauthError(400, 'invalid_target', 'resource differs');
      old.used = true;
      state.log.refreshes++;
      return issue(old.family, old.scope);
    }
    return oauthError(400, 'unsupported_grant_type');
  }

  if (path === `/__mcp/oauth-${v}`)
    return handleProtectedMcp(req, res, { v, variant, state, resource, resourceMetadataUrl });
  return send(res, 404, { error: 'unknown endpoint' });
}

function revokeFamily(state, family) {
  for (const [k, t] of state.access) if (t.family === family) state.access.delete(k);
  for (const [k, t] of state.refresh) if (t.family === family) state.refresh.delete(k);
}

const OAUTH_TOOLS = [
  {
    name: 'whoami',
    description: 'Say who is signed in',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'echo',
    description: 'Echo a word back',
    inputSchema: { type: 'object', properties: { word: { type: 'string' } }, required: ['word'] },
    annotations: { readOnlyHint: true },
  },
];

async function handleProtectedMcp(req, res, { v, variant, state, resource, resourceMetadataUrl }) {
  const bearer = /^Bearer (.+)$/i.exec(req.headers.authorization ?? '')?.[1];
  const token = bearer ? state.access.get(bearer) : undefined;
  const valid = token && token.expiresAt > Date.now() && token.resource === resource;
  if (!valid) {
    state.log.unauthorized++;
    const challenge = [`Bearer realm="OAuth"`, `resource_metadata="${resourceMetadataUrl}"`];
    if (bearer) challenge.push('error="invalid_token"', 'error_description="The access token is invalid or expired"');
    return send(
      res,
      401,
      { error: bearer ? 'invalid_token' : 'unauthorized' },
      { 'www-authenticate': challenge.join(', ') },
    );
  }
  const accept = String(req.headers.accept ?? '');
  const answer = (message, headers = {}, status = 200) => {
    // The legacy server answers in an event stream when the client accepts one, as Linear's does.
    if (v === 'legacy' && accept.includes('text/event-stream') && status === 200)
      return send(res, 200, `event: message\ndata: ${JSON.stringify(message)}\n\n`, {
        'content-type': 'text/event-stream',
        ...headers,
      });
    return send(res, status, message, { 'content-type': 'application/json', ...headers });
  };
  const toolResult = (id, message) => {
    state.log.toolCalls++;
    const { name, arguments: args = {} } = message.params ?? {};
    if (name === 'whoami')
      return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: `signed in as fixture-user (${v})` }] } };
    if (name === 'echo')
      return {
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: `echo: ${args.word ?? ''}` }], isError: false },
      };
    return { jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown tool: ${name}` } };
  };

  if (v === 'legacy') {
    if (req.method === 'GET') return send(res, 405, 'no event stream here', { allow: 'POST, DELETE' });
    const sid = req.headers['mcp-session-id'];
    if (req.method === 'DELETE') {
      state.sessions.delete(sid);
      return send(res, 200, '');
    }
    if (req.method !== 'POST') return send(res, 405, 'POST only');
    const message = JSON.parse((await readBody(req)) || '{}');
    if (message.method === 'initialize') {
      const session = randomId(12);
      state.sessions.add(session);
      const asked = message.params?.protocolVersion;
      const version = ['2025-11-25', '2025-06-18', '2025-03-26'].includes(asked) ? asked : variant.protocol;
      return answer(
        {
          jsonrpc: '2.0',
          id: message.id,
          result: {
            protocolVersion: version,
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: 'fixture-oauth-legacy', version: '1.0.0' },
          },
        },
        { 'mcp-session-id': session },
      );
    }
    // As the SDK's servers do: no session is a 400, an unknown one a 404.
    if (!sid)
      return answer(
        { jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Bad Request: No valid session ID provided' } },
        {},
        400,
      );
    if (!state.sessions.has(sid))
      return answer({ jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Session not found' } }, {}, 404);
    if (message.id === undefined) return send(res, 202, '');
    if (message.method === 'tools/list')
      return answer({ jsonrpc: '2.0', id: message.id, result: { tools: OAUTH_TOOLS } });
    if (message.method === 'tools/call') return answer(toolResult(message.id, message));
    if (message.method === 'ping') return answer({ jsonrpc: '2.0', id: message.id, result: {} });
    return answer({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Method not found' } });
  }

  // modern: every request carries its version; there is no session.
  if (req.method !== 'POST') return send(res, 405, 'POST only');
  const message = JSON.parse((await readBody(req)) || '{}');
  const meta = message.params?._meta ?? {};
  if (
    req.headers['mcp-protocol-version'] !== variant.protocol ||
    meta['io.modelcontextprotocol/protocolVersion'] !== variant.protocol
  )
    return answer(
      {
        jsonrpc: '2.0',
        id: message.id,
        error: { code: -32022, message: 'Unsupported protocol version', data: { supported: [variant.protocol] } },
      },
      {},
      400,
    );
  if (req.headers['mcp-method'] !== message.method)
    return answer({ jsonrpc: '2.0', id: message.id, error: { code: -32001, message: 'HeaderMismatch' } }, {}, 400);
  if (message.method === 'server/discover')
    return answer({
      jsonrpc: '2.0',
      id: message.id,
      result: {
        resultType: 'complete',
        supportedVersions: [variant.protocol],
        capabilities: { tools: {} },
        _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'fixture-oauth-modern', version: '1.0.0' } },
      },
    });
  if (message.method === 'tools/list')
    return answer({
      jsonrpc: '2.0',
      id: message.id,
      result: { resultType: 'complete', tools: OAUTH_TOOLS, ttlMs: 300000 },
    });
  if (message.method === 'tools/call') {
    if (req.headers['mcp-name'] !== message.params?.name)
      return answer({ jsonrpc: '2.0', id: message.id, error: { code: -32001, message: 'HeaderMismatch' } }, {}, 400);
    const out = toolResult(message.id, message);
    if (out.result) out.result.resultType = 'complete';
    return answer(out);
  }
  return answer({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Method not found' } }, {}, 404);
}

function escapeHtml(s) {
  return s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
}

export function startServer(port = PORT) {
  const server = createServer((req, res) => {
    handle(req, res).catch(error => {
      console.error(error);
      if (!res.headersSent) send(res, 500, String(error));
    });
  });
  return new Promise((resolveServer, reject) => {
    server.once('error', reject);
    // '::' with dual-stack answers on localhost, 127.0.0.1 and [::1].
    server.listen({ port, host: '::', ipv6Only: false }, () => resolveServer(server));
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await startServer();
  console.log(`Fixture server on http://localhost:${PORT} (also http://127.0.0.1:${PORT} and http://[::1]:${PORT})`);
}
