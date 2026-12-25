// Privacy boundary for operational diagnostics: never pass request/response objects to a sink.
import { appendFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { frontendForRedirectUri } from './oauth.mjs';

const PATHS = new Set(['/mcp', '/authorize', '/token', '/register',
  '/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp',
  '/.well-known/oauth-authorization-server']);
const METHODS = new Set(['GET', 'POST', 'DELETE', 'HEAD', 'OPTIONS', 'PUT', 'PATCH']);
const RPC_METHODS = new Set(['initialize', 'ping', 'tools/list', 'tools/call', 'notifications/initialized']);
const TOOL_NAMES = new Set(['i_context', 'i_recall', 'i_chat_turn', 'i_remember']);
const RPC_CODES = new Set([-32700, -32600, -32601, -32602, -32603, -32001]);
const CALLBACKS = ['https://claude.ai/api/mcp/auth_callback', 'https://claude.com/api/mcp/auth_callback'];

// Unrecognized callbacks expose only protocol/host/port and redacted path shapes, never raw URLs.
export function callbackClass(value) {
  if (value === undefined || value === null || value === '') return 'absent';
  const frontend = frontendForRedirectUri(value);
  if (frontend === 'claude_web') return 'claude';
  if (frontend === 'chatgpt_web') return 'chatgpt';
  if (frontend === 'gemini_web') return 'gemini_pattern';
  if (frontend === 'antigravity') return 'antigravity';
  if (frontend === 'sesame') return 'sesame';
  if (frontend === 'here_i_am_app') return 'here_i_am_app';
  if (frontend === 'koma') return 'koma';
  try {
    const url = new URL(value);
    if (['oauth-redirect.googleusercontent.com', 'oauth-redirect-sandbox.googleusercontent.com'].includes(url.hostname)) return 'google_relay_other';
  } catch { /* untrusted input */ }
  return 'other';
}

export function callbackShape(value) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hostname.length > 253) return null;
    const segments = url.pathname.split('/').slice(1);
    if (segments.length > 20) return null;
    const path = '/' + segments.map(segment => !segment || /^[a-z][a-z_-]{0,31}$/.test(segment)
      ? segment : `{${segment.length}}`).join('/');
    const query = url.search ? '?{q}' : '';
    const fragment = url.hash ? '#{f}' : '';
    return `${url.protocol}//${url.hostname}${url.port ? `:${url.port}` : ''}${path}${query}${fragment}`;
  } catch { return null; }
}

// User agents are self-reported and are not evidence of client identity.
export function userAgentFamily(value) {
  if (typeof value !== 'string' || !value) return 'absent';
  if (/claude|anthropic/i.test(value)) return 'claude';
  if (/Edg\//i.test(value)) return 'edge';
  if (/Firefox\//i.test(value)) return 'firefox';
  if (/Chrome\/|Chromium\//i.test(value)) return 'chromium';
  if (/Safari\//i.test(value)) return 'safari';
  if (/^curl\//i.test(value)) return 'curl';
  if (/^python-httpx\//i.test(value)) return 'python-httpx';
  if (/^python-requests\//i.test(value)) return 'python-requests';
  if (/node|undici/i.test(value)) return 'node';
  return 'other';
}

// Only known endpoints survive. Even an otherwise valid URL may contain secrets
// in its hostname or path; removing query strings alone is not sufficient.
function endpoint(value, known) {
  if (value === null || value === undefined || value === '') return null;
  try {
    const url = new URL(value);
    const clean = `${url.origin}${url.pathname}`;
    return known.includes(clean) ? clean : '[redacted]';
  } catch { return '[redacted]'; }
}

// Date-shaped MCP-Protocol-Version values only; anything else collapses to a fixed label.
export function protocolVersionLabel(value) {
  if (value === undefined || value === null || value === '') return 'absent';
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : 'other';
}

export function createRequestDiagnostics(req, { issuer, resource, diagnostic = () => {}, now = Date.now }) {
  let url;
  try { url = new URL(req.url, issuer); } catch { /* Only fixed labels below. */ }
  const base = {
    method: METHODS.has(req.method) ? req.method : 'OTHER',
    path: PATHS.has(url?.pathname) ? url.pathname : '[redacted]',
    ua_family: userAgentFamily(req.headers['user-agent']),
    origin: endpoint(req.headers.origin, ['https://claude.ai/', 'https://claude.com/', `${issuer}/`]),
  };
  if (req.headers['mcp-protocol-version'] !== undefined) base.protocol_version = protocolVersionLabel(req.headers['mcp-protocol-version']);
  if (base.method === 'GET' && base.path === '/authorize') {
    const query = Object.fromEntries(url.searchParams);
    base.callback = endpoint(query.redirect_uri, CALLBACKS);
    base.resource = endpoint(query.resource, [resource, `${resource}/`]);
  }
  const rpc = [];
  function emit(event, status, fields = {}) {
    try {
      const record = Object.freeze({ timestamp: new Date(now()).toISOString(), event, ...base, status, ...fields });
      // Optional sinks must not affect protocol responses, including rejected promises.
      Promise.resolve(diagnostic(record)).catch(() => {});
    } catch { /* Logging failures cannot change protocol behavior. */ }
  }
  return {
    callbacks(value) { base.callback_class = callbackClass(value); },
    registration(values, kept) {
      const callbacks = Array.isArray(values) ? values : [];
      const classes = callbacks.map(callbackClass);
      base.callback_class = ['gemini_pattern', 'claude', 'chatgpt', 'antigravity', 'sesame', 'here_i_am_app', 'koma', 'google_relay_other', 'other', 'absent']
        .find(value => classes.includes(value)) ?? 'absent';
      if (base.callback_class === 'other') {
        base.callback_shapes = [...new Set(callbacks.filter(value => callbackClass(value) === 'other')
          .map(callbackShape).filter(value => value !== null))].slice(0, 8);
      }
      base.callback_count = callbacks.length;
      base.gemini_kept_count = kept.filter(value => frontendForRedirectUri(value) === 'gemini_web').length;
    },
    rpc(message, response, { dataSourceFailed = false } = {}) {
      const method = RPC_METHODS.has(message?.method) ? message.method : 'other';
      const fields = { rpc_method: method };
      if (method === 'tools/call') fields.tool = TOOL_NAMES.has(message?.params?.name) ? message.params.name : 'other';
      fields.outcome = response?.error || response?.result?.isError ? 'error' : response ? 'success' : 'no_response';
      if (response?.error) fields.error_code = RPC_CODES.has(response.error.code) ? response.error.code : 'rpc_error';
      else if (response?.result?.isError) fields.error_code = dataSourceFailed ? 'data_source_unavailable' : 'tool_error';
      rpc.push(fields);
    },
    finish(status, { internalError = false } = {}) {
      emit('http_request', status, internalError ? { error_code: 'internal_error' } : {});
      for (const fields of rpc) emit('mcp_rpc', status, fields);
    },
  };
}

// Receives only the projected records supplied by createApp({ diagnostic }).
// Append is synchronous so shutdown does not discard a pending in-memory buffer.
export function createJsonlDiagnosticWriter({ logDir, onWriteError = () => {} }) {
  const directory = resolve(logDir);
  mkdirSync(directory, { recursive: true });
  return (record) => {
    try {
      if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(record?.timestamp)) throw new Error();
      appendFileSync(join(directory, `${record.timestamp.slice(0, 10)}.jsonl`), `${JSON.stringify(record)}\n`, { encoding: 'utf8', mode: 0o600 });
    } catch {
      // No OS error text or filesystem path can escape through diagnostics.
      try { Promise.resolve(onWriteError('diagnostic_write_failed')).catch(() => {}); } catch { /* best effort */ }
    }
  };
}
