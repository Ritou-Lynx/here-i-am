// K1 Koma sync hub. Self-contained (node: imports only) so the legacy candidate can inline this file verbatim.
// Emulates the GitHub Contents "devices/*.json" store that Koma's GitHubSyncService talks to, but hosted on the
// always-on i MCP. Koma's McpSyncClient implements the same 6-method transport interface against these tools,
// so Koma's sync loop / merge / fingerprint / device identity are reused unchanged.
// On every device snapshot write, onSnapshot(snap) is invoked so the server can inline-merge into the lang ledger
// (real-time language-library integration, no scheduled bridge task needed in MCP mode).
import * as komaFs from 'node:fs';
import * as komaPath from 'node:path';
import * as komaCrypto from 'node:crypto';

export class KomaSyncInputError extends Error {}
const komaFail = code => { throw new KomaSyncInputError(code); };
const komaObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const KOMA_MAX_BYTES = 1_000_000; // same cap as the GitHub Contents path
const KOMA_NAME_RE = /^koma-(?:mcp-)?[0-9a-f]{8,12}\.json$/;
const komaReadOnly = {readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false};
const komaWrite = {readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false};

export const KOMA_SYNC_TOOLS = Object.freeze([
  {name: 'koma_sync_status', requiredScope: 'i.read',
    description: 'Koma 同步中枢握手：返回虚拟私有仓库信息（private/default_branch/login/permissions.push），供 Koma 测试连接。',
    inputSchema: {type: 'object', properties: {}, additionalProperties: false}, annotations: komaReadOnly},
  {name: 'koma_sync_list', requiredScope: 'i.read',
    description: '列出 devices 目录下的设备快照文件。path 只支持 “devices”。',
    inputSchema: {type: 'object', properties: {path: {type: 'string'}, ref: {type: 'string'}}, additionalProperties: false}, annotations: komaReadOnly},
  {name: 'koma_sync_read', requiredScope: 'i.read',
    description: '读取一个设备快照原文与 sha（内容哈希，用于乐观并发）。name 形如 koma-xxxxxxxxxx.json。',
    inputSchema: {type: 'object', properties: {name: {type: 'string'}, ref: {type: 'string'}}, required: ['name'], additionalProperties: false}, annotations: komaReadOnly},
  {name: 'koma_sync_write', requiredScope: 'i.write',
    description: '写入本设备快照（schema 1，≤1MB）。sha 为上次读到的内容哈希；不匹配回 koma_sync_conflict。写入即内联合并进语言库。',
    inputSchema: {type: 'object', properties: {name: {type: 'string'}, content: {type: 'string'}, sha: {type: ['string', 'null']}, message: {type: 'string'}, ref: {type: 'string'}},
      required: ['name', 'content'], additionalProperties: false}, annotations: komaWrite},
]);
export const KOMA_SYNC_TOOL_NAMES = Object.freeze(KOMA_SYNC_TOOLS.map(tool => tool.name));

const komaSha = text => komaCrypto.createHash('sha256').update(text, 'utf8').digest('hex');
function komaSameRoot(a, b) { return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b; }
function komaRoot(root) {
  let stat;
  try { stat = komaFs.lstatSync(root); } catch { komaFail('koma_sync_dir_unavailable'); }
  if (stat.isSymbolicLink() || !stat.isDirectory()) komaFail('koma_sync_path_forbidden');
  let real;
  try { real = komaFs.realpathSync.native(root); } catch { komaFail('koma_sync_dir_unavailable'); }
  if (!komaSameRoot(real, root)) komaFail('koma_sync_path_forbidden');
  return real;
}
const komaName = value => {
  if (typeof value !== 'string' || !KOMA_NAME_RE.test(value)) komaFail('invalid_koma_sync_name');
  return value;
};

export function createKomaSyncTools({langDir, now = () => Date.now(), mapError = error => error, onSnapshot = () => {}}) {
  if (typeof langDir !== 'string' || !komaPath.isAbsolute(langDir)) throw new Error('invalid_koma_sync_configuration');
  komaRoot(langDir);
  const devicesDir = komaPath.join(langDir, 'koma', 'devices');
  function ensureDir() {
    komaRoot(langDir);
    komaFs.mkdirSync(devicesDir, {recursive: true});
    komaRoot(devicesDir);
  }
  const fileOf = name => komaPath.join(devicesDir, komaName(name));
  function readFile(name) {
    ensureDir();
    const file = fileOf(name);
    let stat;
    try { stat = komaFs.lstatSync(file); } catch (error) { if (error.code === 'ENOENT') return null; komaFail('koma_sync_dir_unavailable'); }
    if (stat.isSymbolicLink() || !stat.isFile()) komaFail('koma_sync_path_forbidden');
    if (stat.size > KOMA_MAX_BYTES) komaFail('koma_sync_too_large');
    const text = komaFs.readFileSync(file, 'utf8');
    return {text, sha: komaSha(text)};
  }

  function status() {
    return {private: true, default_branch: 'main', full_name: 'here-i-am/koma-sync', login: 'here-i-am-mcp', permissions: {push: true}};
  }
  function list(args = {}) {
    if (!komaObject(args) || Object.keys(args).some(key => !['path', 'ref'].includes(key))) komaFail('invalid_request');
    if (args.path !== undefined && args.path !== 'devices') komaFail('invalid_koma_sync_path');
    ensureDir();
    const entries = komaFs.readdirSync(devicesDir)
      .filter(name => KOMA_NAME_RE.test(name))
      .map(name => { const stat = komaFs.lstatSync(komaPath.join(devicesDir, name)); return {type: 'file', name, size: stat.size}; })
      .sort((a, b) => a.name.localeCompare(b.name));
    return {path: 'devices', ref: 'main', entries};
  }
  function read(args = {}) {
    if (!komaObject(args) || Object.keys(args).some(key => !['name', 'ref'].includes(key))) komaFail('invalid_request');
    const got = readFile(args.name);
    if (!got) komaFail('koma_sync_not_found');
    return {name: komaName(args.name), content: got.text, sha: got.sha};
  }
  function write(args = {}) {
    if (!komaObject(args) || Object.keys(args).some(key => !['name', 'content', 'sha', 'message', 'ref'].includes(key))) komaFail('invalid_request');
    const name = komaName(args.name);
    if (typeof args.content !== 'string') komaFail('invalid_koma_sync_content');
    const bytes = Buffer.byteLength(args.content, 'utf8');
    if (bytes > KOMA_MAX_BYTES) komaFail('koma_sync_too_large');
    let snap;
    try { snap = JSON.parse(args.content); } catch { komaFail('invalid_koma_sync_content'); }
    if (!komaObject(snap) || snap.schema !== 1 || typeof snap.device_id !== 'string' || !snap.device_id) komaFail('invalid_koma_sync_snapshot');
    if (args.sha !== undefined && args.sha !== null && typeof args.sha !== 'string') komaFail('invalid_koma_sync_sha');
    ensureDir();
    const current = readFile(name);
    if (args.sha && (!current || current.sha !== args.sha)) komaFail('koma_sync_conflict');
    const file = fileOf(name), sha = komaSha(args.content);
    const tmp = file + '.' + komaCrypto.randomBytes(4).toString('hex') + '.tmp';
    try {
      komaFs.writeFileSync(tmp, args.content, {mode: 0o600, flag: 'wx'});
      komaFs.renameSync(tmp, file);
    } catch { try { komaFs.rmSync(tmp, {force: true}); } catch {} komaFail('koma_sync_write_failed'); }
    try { onSnapshot(snap); } catch { /* lang merge is best-effort; the device snapshot is already durable */ }
    return {name, sha, bytes, merged: true};
  }

  const wrap = fn => async input => { try { return fn(input); } catch (error) { throw mapError(error); } };
  const handlers = {koma_sync_status: wrap(status), koma_sync_list: wrap(list), koma_sync_read: wrap(read), koma_sync_write: wrap(write)};
  const tools = KOMA_SYNC_TOOLS.map(tool => ({...tool}));
  function forFrontend(frontend) {
    if (frontend !== 'koma') komaFail('koma_sync_frontend_forbidden');
    return {tools: KOMA_SYNC_TOOLS.map(tool => ({...tool})), handlers};
  }
  function attach(frontendHandlers, frontendTools, {frontend} = {}) {
    const scoped = frontend ? forFrontend(frontend) : {tools, handlers};
    Object.assign(frontendHandlers, scoped.handlers);
    frontendTools.push(...scoped.tools);
  }
  return {tools, handlers, forFrontend, attach, devicesDir};
}