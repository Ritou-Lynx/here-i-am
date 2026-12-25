// L1 Koma bridge: acts as a virtual Koma sync device against the user's PRIVATE GitHub sync repo.
// Koma (backend/app/study/github_sync.py) merges every devices/*.json snapshot whose device_id differs
// from its own, so this bridge needs zero Koma code changes:
//   import: remote device snapshots -> lang ledger (last-write-wins + tombstones, same semantics as Koma)
//   export: chat-born / chat-edited ledger entries -> devices/<our-device>.json (Koma merges into its collection)
// Review-only touches never bump updated_at, so Koma's own flashcard SRS is never clobbered.
// Run once per invocation (scheduled task). Config is a private JSON file passed as argv[2]; token lives in token_file.
import {readFileSync, mkdirSync, writeFileSync, renameSync, existsSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {randomBytes, createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {openLangStore, langMergeKomaSnapshot, langBuildKomaSnapshot, langSnapshotFingerprint} from '../i_remote_mcp/lang_tools.mjs';

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = code => { throw new Error(code); };
const MAX_FILE_BYTES = 1_000_000; // GitHub Contents API limit, same as Koma.

export function loadBridgeConfig(file) {
  let value;
  try { value = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch { fail('bridge_config_invalid'); }
  if (!object(value) || value.format !== 'lang-koma-bridge-v1'
    || typeof value.lang_dir !== 'string' || !value.lang_dir
    || typeof value.repo !== 'string' || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(value.repo)
    || typeof value.token_file !== 'string' || !value.token_file) fail('bridge_config_invalid');
  return {lang_dir: resolve(value.lang_dir), repo: value.repo, token_file: resolve(value.token_file),
    device_name: typeof value.device_name === 'string' && value.device_name ? value.device_name.slice(0, 80) : '林埃语言库',
    api_base: typeof value.api_base === 'string' && value.api_base ? value.api_base.replace(/\/+$/, '') : 'https://api.github.com'};
}

function loadDevice(komaDir, deviceName) {
  const file = join(komaDir, 'device.json');
  if (existsSync(file)) {
    try {
      const value = JSON.parse(readFileSync(file, 'utf8'));
      if (object(value) && typeof value.device_id === 'string' && /^koma-mcp-[0-9a-f]{8}$/.test(value.device_id)) {
        return {device_id: value.device_id, device_name: value.device_name ?? deviceName};
      }
    } catch {}
    fail('bridge_device_invalid');
  }
  const device = {device_id: 'koma-mcp-' + randomBytes(4).toString('hex'), device_name: deviceName};
  const tmp = file + '.tmp';
  writeFileSync(tmp, JSON.stringify(device, null, 2) + '\n', {mode: 0o600});
  renameSync(tmp, file);
  return device;
}

async function github(fetchImpl, apiBase, token, method, path, body) {
  const response = await fetchImpl(apiBase + path, {
    method,
    headers: {Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json',
      'User-Agent': 'here-i-am-lang-bridge', 'X-GitHub-Api-Version': '2022-11-28',
      ...(body ? {'Content-Type': 'application/json'} : {})},
    ...(body ? {body: JSON.stringify(body)} : {}),
  });
  if (response.status === 404) return null;
  if (!response.ok) fail('github_api_' + response.status);
  return response.status === 204 ? {} : await response.json();
}

export async function runBridge({configFile, fetchImpl = fetch, now = () => Date.now(), dryRun = false, log = () => {}}) {
  const config = loadBridgeConfig(configFile);
  let token;
  try { token = readFileSync(config.token_file, 'utf8').trim(); } catch { fail('bridge_token_missing'); }
  if (!token) fail('bridge_token_missing');

  const repoInfo = await github(fetchImpl, config.api_base, token, 'GET', '/repos/' + config.repo);
  if (!repoInfo) fail('bridge_repo_not_found');
  if (repoInfo.private !== true) fail('bridge_repo_must_be_private');

  const store = openLangStore(config.lang_dir);
  const komaDir = join(config.lang_dir, 'koma');
  mkdirSync(komaDir, {recursive: true});
  mkdirSync(join(komaDir, 'remote'), {recursive: true});
  const device = loadDevice(komaDir, config.device_name);

  // Import: every other device's snapshot, newest wins inside the merge.
  const listing = await github(fetchImpl, config.api_base, token, 'GET', '/repos/' + config.repo + '/contents/devices');
  const before = store.load();
  const beforeJson = JSON.stringify(before);
  let doc = before, imported = 0, snapshots = 0;
  for (const item of Array.isArray(listing) ? listing : []) {
    if (!object(item) || typeof item.name !== 'string' || !item.name.endsWith('.json') || item.name === device.device_id + '.json') continue;
    if (Number(item.size) > MAX_FILE_BYTES) continue;
    const file = await github(fetchImpl, config.api_base, token, 'GET', '/repos/' + config.repo + '/contents/devices/' + encodeURIComponent(item.name));
    if (!file || typeof file.content !== 'string') continue;
    let snap;
    try { snap = JSON.parse(Buffer.from(file.content, 'base64').toString('utf8')); } catch { continue; }
    if (!object(snap) || snap.schema !== 1 || typeof snap.device_id !== 'string' || !snap.device_id || snap.device_id === device.device_id) continue;
    const stats = langMergeKomaSnapshot(doc, snap);
    imported += stats.bookmarks + stats.notes; snapshots++;
    writeFileSync(join(komaDir, 'remote', item.name), JSON.stringify(snap, null, 1) + '\n');
  }
  if (JSON.stringify(doc) !== beforeJson) doc = store.save(doc);

  // Export: our own device snapshot; push only when the merged payload fingerprint changed.
  const snap = langBuildKomaSnapshot(doc, {deviceId: device.device_id, deviceName: device.device_name, nowMs: now()});
  const fingerprint = createHash('sha256').update(langSnapshotFingerprint(snap)).digest('hex');
  const stateFile = join(komaDir, 'last_push.json');
  let last = null;
  try { last = JSON.parse(readFileSync(stateFile, 'utf8')); } catch {}
  const remoteOwn = await github(fetchImpl, config.api_base, token, 'GET', '/repos/' + config.repo + '/contents/devices/' + device.device_id + '.json');
  let pushed = false;
  if (last?.fingerprint !== fingerprint || !remoteOwn) {
    if (!dryRun) {
      const body = {message: 'sync: ' + device.device_name + ' (MCP lang bridge)',
        content: Buffer.from(JSON.stringify(snap, null, 2) + '\n', 'utf8').toString('base64'),
        ...(remoteOwn?.sha ? {sha: remoteOwn.sha} : {})};
      await github(fetchImpl, config.api_base, token, 'PUT', '/repos/' + config.repo + '/contents/devices/' + device.device_id + '.json', body);
      const tmp = stateFile + '.tmp';
      writeFileSync(tmp, JSON.stringify({fingerprint, pushed_at: new Date(now()).toISOString()}, null, 2) + '\n', {mode: 0o600});
      renameSync(tmp, stateFile);
      pushed = true;
    }
  }
  writeFileSync(join(komaDir, 'own.json'), JSON.stringify(snap, null, 2) + '\n');
  const summary = {ok: true, device_id: device.device_id, snapshots, imported, pushed, dry_run: dryRun,
    bookmarks: snap.bookmarks.length, notes: snap.knowledge_notes.length,
    tombstones: Object.keys(snap.bookmark_tombstones).length + Object.keys(snap.knowledge_note_tombstones).length};
  log(JSON.stringify(summary));
  return summary;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const configFile = process.argv[2];
  if (!configFile) { console.error('usage: node lang_koma_bridge.mjs <config.json> [--dry-run]'); process.exit(2); }
  runBridge({configFile, dryRun: process.argv.includes('--dry-run'), log: line => console.log(line)})
    .catch(error => { console.error(JSON.stringify({ok: false, error: error.message})); process.exit(1); });
}