import assert from 'node:assert/strict';
import {randomUUID, createHash} from 'node:crypto';
import {mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {after, before, test} from 'node:test';
import {buildChatgptCandidate, REPO_ROOT} from './chatgpt_candidate.mjs';
import {KOMA_SYNC_TOOLS, createKomaSyncTools} from './koma_sync_tools.mjs';
import {createLangTools, openLangStore, langMergeKomaSnapshot, langBuildKomaSnapshot, langSnapshotFingerprint} from './lang_tools.mjs';
import * as mainServer from './server.mjs';
import * as mainOauth from './oauth.mjs';
import {createFakeReadModel, PASSPHRASE, PUBLIC_URL, pkcePair, registerClient, submitPassphrase, authorizeParams, postToken, initSession, mcpPost} from './fixtures.mjs';
import {listenForFetch} from './fetch_test_listener.mjs';

const root = join(REPO_ROOT, 'build', 'koma-sync-test-' + randomUUID());
const NOW = Date.parse('2026-12-25T10:00:00+08:00');
let built, candidate, candidateOauth;
before(async () => {
  mkdirSync(root, {recursive: true});
  built = buildChatgptCandidate({outputDirectory: join('build', 'koma-sync-test-' + randomUUID())});
  const load = name => import(pathToFileURL(join(built.root, 'i_remote_mcp', name + '.mjs')));
  [candidate, candidateOauth] = await Promise.all([load('server'), load('oauth')]);
});
after(() => { rmSync(root, {recursive: true, force: true, maxRetries: 5, retryDelay: 100}); if (built) rmSync(built.outputRoot, {recursive: true, force: true, maxRetries: 5, retryDelay: 100}); });

function fixture(t, {withConfig = true} = {}) {
  const base = join(root, randomUUID()), langDir = join(base, 'lang'), stateDir = join(base, 'state');
  mkdirSync(langDir, {recursive: true}); mkdirSync(stateDir, {recursive: true});
  if (withConfig) writeFileSync(join(stateDir, 'lang.json'), JSON.stringify({format: 'lang-v1', lang_dir: langDir}));
  t.after(() => rmSync(base, {recursive: true, force: true, maxRetries: 5, retryDelay: 100}));
  return {base, langDir, stateDir};
}
const snapshot = (deviceId, overrides = {}) => ({schema: 1, device_id: deviceId, device_name: 'Koma · 测试', generated_at: '2026-12-25T02:00:00+00:00',
  bookmarks: [{key: 'en:take care of', language: 'en', surface: 'take care of', reading: '', meaning: '照顾', cue_text: 'I took care of it.',
    context_surface: '', usage_note: '', created_at: '2026-12-20T00:00:00+00:00', updated_at: '2026-12-20T00:00:00+00:00',
    srs_reps: 2, srs_interval_days: 4, srs_ease: 2.5, next_review_at: '2026-12-28T00:00:00+00:00', last_reviewed_at: '2026-12-20T00:00:00+00:00'}],
  bookmark_tombstones: {}, knowledge_notes: [], knowledge_note_tombstones: {}, grammar_progress: [], ...overrides});
const shaOf = text => createHash('sha256').update(text, 'utf8').digest('hex');

const callbacks = {koma: 'http://127.0.0.1:47861/koma/sync/callback', claude_web: 'https://claude.ai/api/mcp/auth_callback'};
async function start(t, {server, oauth, stateDir, frontend}) {
  oauth.setPassphrase(stateDir, PASSPHRASE);
  const app = server.createApp({stateDir, publicUrl: PUBLIC_URL, getReadModel: async () => createFakeReadModel(), now: () => NOW, chatgptEnabled: true, geminiEnabled: true, antigravityEnabled: true, sesameEnabled: true});
  await listenForFetch(app.server);
  t.after(() => new Promise(resolve => app.server.close(resolve)));
  const base = 'http://127.0.0.1:' + app.server.address().port, redirectUri = callbacks[frontend];
  const registered = await registerClient(base, [redirectUri]); assert.equal(registered.status, 201);
  const {verifier, challenge} = pkcePair();
  const auth = await submitPassphrase(base, {...Object.fromEntries(authorizeParams({clientId: registered.body.client_id, challenge})), redirect_uri: redirectUri, scope: 'i.read i.write'});
  assert.equal(auth.status, 302);
  const token = await postToken(base, {grant_type: 'authorization_code', code: new URL(auth.headers.get('location')).searchParams.get('code'), client_id: registered.body.client_id, redirect_uri: redirectUri, code_verifier: verifier, resource: PUBLIC_URL + '/mcp'});
  assert.equal(token.status, 200);
  const {sessionId} = await initSession(base, token.body.access_token);
  let id = 2;
  const rpc = async (method, params) => { const r = await mcpPost(base, token.body.access_token, {jsonrpc: '2.0', id: id++, method, params}, {sessionId}); assert.equal(r.status, 200); return r.body; };
  return {rpc, call: async (name, args) => (await rpc('tools/call', {name, arguments: args})).result};
}
const names = KOMA_SYNC_TOOLS.map(tool => tool.name);

test('K1 candidate inlines koma_sync_tools.mjs verbatim; node-only imports', () => {
  const server = readFileSync(join(built.root, 'i_remote_mcp', 'server.mjs'), 'utf8').replaceAll('\r\n', '\n');
  const source = readFileSync(new URL('./koma_sync_tools.mjs', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
  assert.equal(server.split(source).length, 2, 'koma_sync_tools.mjs must appear exactly once, byte for byte');
  const imports = [...source.matchAll(/(?:from\s*|import\s*\()(['"])([^'"]+)\1/g)].map(match => match[2]);
  assert.deepEqual(imports, ['node:fs', 'node:path', 'node:crypto']);
});

test('K1 store: status/list/read/write, sha concurrency, validation, inline merge callback', async t => {
  const {langDir} = fixture(t);
  const merged = [];
  const domain = createKomaSyncTools({langDir, now: () => NOW, onSnapshot: snap => merged.push(snap)});
  assert.deepEqual(await domain.handlers.koma_sync_status({}), {private: true, default_branch: 'main', full_name: 'here-i-am/koma-sync', login: 'here-i-am-mcp', permissions: {push: true}});
  assert.deepEqual((await domain.handlers.koma_sync_list({path: 'devices'})).entries, []);
  const snap = snapshot('koma-aabbccdd');
  const text = JSON.stringify(snap);
  const written = await domain.handlers.koma_sync_write({name: 'koma-aabbccdd.json', content: text});
  assert.equal(written.sha, shaOf(text)); assert.equal(written.merged, true);
  assert.equal(merged.length, 1); assert.equal(merged[0].device_id, 'koma-aabbccdd');
  const read = await domain.handlers.koma_sync_read({name: 'koma-aabbccdd.json'});
  assert.equal(read.content, text); assert.equal(read.sha, shaOf(text));
  assert.deepEqual((await domain.handlers.koma_sync_list({})).entries.map(e => e.name), ['koma-aabbccdd.json']);
  // sha concurrency
  await assert.rejects(domain.handlers.koma_sync_write({name: 'koma-aabbccdd.json', content: text, sha: 'wrong'}), /koma_sync_conflict/);
  const ok = await domain.handlers.koma_sync_write({name: 'koma-aabbccdd.json', content: text, sha: shaOf(text)});
  assert.equal(ok.sha, shaOf(text));
  // validation
  await assert.rejects(domain.handlers.koma_sync_read({name: 'koma-ffff0000.json'}), /koma_sync_not_found/); // missing file
  await assert.rejects(domain.handlers.koma_sync_write({name: '../evil.json', content: text}), /invalid_koma_sync_name/);
  await assert.rejects(domain.handlers.koma_sync_write({name: 'koma-aabbccdd.json', content: '{bad'}), /invalid_koma_sync_content/);
  await assert.rejects(domain.handlers.koma_sync_write({name: 'koma-aabbccdd.json', content: JSON.stringify({schema: 2, device_id: 'x'})}), /invalid_koma_sync_snapshot/);
  await assert.rejects(domain.handlers.koma_sync_write({name: 'koma-aabbccdd.json', content: 'x'.repeat(1_000_001)}), /koma_sync_too_large/);
  await assert.rejects(domain.handlers.koma_sync_list({path: 'other'}), /invalid_koma_sync_path/);
  assert.throws(() => domain.forFrontend('claude_web'), /koma_sync_frontend_forbidden/);
  assert.deepEqual(domain.forFrontend('koma').tools.map(tool => tool.name), names);
});

test('K1 inline merge: a Koma device write lands in the lang ledger', async t => {
  const {langDir} = fixture(t);
  const domain = createKomaSyncTools({langDir, now: () => NOW, onSnapshot: snap => {
    const store = openLangStore(langDir); const doc = store.load(); const before = JSON.stringify(doc);
    langMergeKomaSnapshot(doc, snap);
    if (JSON.stringify(doc) !== before) store.save(doc);
  }});
  await domain.handlers.koma_sync_write({name: 'koma-aabbccdd.json', content: JSON.stringify(snapshot('koma-aabbccdd'))});
  const ledger = openLangStore(langDir).load();
  const entry = ledger.entries.find(e => e.key === 'en:take care of');
  assert.ok(entry); assert.equal(entry.source, 'koma'); assert.equal(entry.meaning, '照顾');
});

for (const [label, pick] of [['candidate', () => ({server: candidate, oauth: candidateOauth})], ['mainline', () => ({server: mainServer, oauth: mainOauth})]]) {
  test(`K1 ${label}: koma frontend pairs and syncs; write merges into lang ledger; other frontends excluded`, {timeout: 60000}, async t => {
    const {langDir, stateDir} = fixture(t);
    const app = await start(t, {...pick(), stateDir, frontend: 'koma'});
    const listed = (await app.rpc('tools/list')).result.tools;
    assert.deepEqual(listed.map(tool => tool.name).sort(), [...names].sort());
    const status = await app.call('koma_sync_status', {});
    assert.equal(status.structuredContent.private, true);
    const snap = snapshot('koma-aabbccdd');
    const text = JSON.stringify(snap);
    const written = await app.call('koma_sync_write', {name: 'koma-aabbccdd.json', content: text});
    assert.equal(written.isError, false); assert.equal(written.structuredContent.sha, shaOf(text));
    const read = await app.call('koma_sync_read', {name: 'koma-aabbccdd.json'});
    assert.equal(read.structuredContent.content, text);
    // inline merge reached the lang ledger on disk
    const ledger = openLangStore(langDir).load();
    assert.ok(ledger.entries.find(e => e.key === 'en:take care of'));
    // conflict surfaces as a tool error
    const conflict = await app.call('koma_sync_write', {name: 'koma-aabbccdd.json', content: text, sha: 'wrong'});
    assert.equal(conflict.isError, true); assert.equal(conflict.structuredContent.error.code, 'koma_sync_conflict');
    // claude frontend does not get koma tools
    const claude = await start(t, {...pick(), stateDir, frontend: 'claude_web'});
    assert.equal((await claude.rpc('tools/list')).result.tools.some(tool => names.includes(tool.name)), false);
  });

  test(`K1 ${label}: without lang.json the koma frontend has no sync tools`, {timeout: 30000}, async t => {
    const {stateDir} = fixture(t, {withConfig: false});
    const app = await start(t, {...pick(), stateDir, frontend: 'koma'});
    assert.equal((await app.rpc('tools/list')).result.tools.length, 0);
  });
}

test('K1 inline publish: chat-origin lang_log writes hub device snapshot, dedups, tombstones on void', async t => {
  const {langDir, stateDir} = fixture(t);
  const komaSync = createKomaSyncTools({
    langDir, now: () => NOW,
    openStore: openLangStore, buildSnapshot: langBuildKomaSnapshot, snapshotFingerprint: langSnapshotFingerprint,
    onSnapshot: snap => { const store = openLangStore(langDir); const doc = store.load(), before = JSON.stringify(doc); langMergeKomaSnapshot(doc, snap); if (JSON.stringify(doc) !== before) store.save(doc); },
  });
  const langTools = createLangTools({stateDir, now: () => NOW, onChange: () => komaSync.publishLangSnapshot()});
  const devicesDir = join(langDir, 'koma', 'devices');
  const deviceFiles = () => readdirSync(devicesDir).filter(n => /^koma-mcp-[0-9a-f]{8}\.json$/.test(n));
  await langTools.handlers.lang_log({action: 'add', term: 'dumpster', language: 'en', meaning: '垃圾箱'});
  assert.equal(deviceFiles().length, 1);
  const file = join(devicesDir, deviceFiles()[0]);
  let snap = JSON.parse(readFileSync(file, 'utf8'));
  assert.ok(snap.bookmarks.some(b => b.surface === 'dumpster' && b.meaning === '垃圾箱'));
  const firstBytes = readFileSync(file, 'utf8');
  const again = komaSync.publishLangSnapshot();
  assert.equal(again.pushed, false);
  assert.equal(readFileSync(file, 'utf8'), firstBytes);
  await langTools.handlers.lang_log({action: 'void', term: 'dumpster', language: 'en'});
  snap = JSON.parse(readFileSync(file, 'utf8'));
  assert.ok(!snap.bookmarks.some(b => b.surface === 'dumpster'));
  assert.ok(Object.keys(snap.bookmark_tombstones).some(k => k.includes('dumpster')));
});
