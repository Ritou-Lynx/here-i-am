import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdirSync, readFileSync, rmSync, writeFileSync, existsSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import test from 'node:test';
import {runBridge, loadBridgeConfig} from './lang_koma_bridge.mjs';
import {createLangTools, openLangStore} from '../i_remote_mcp/lang_tools.mjs';

const NOW = Date.parse('2026-12-25T10:00:00+08:00');
const REPO = 'synthetic-user/koma-sync-test';

function fixture(t, {privateRepo = true, withToken = true} = {}) {
  const base = join(tmpdir(), 'lang-bridge-test-' + randomUUID());
  const langDir = join(base, 'lang'), stateDir = join(base, 'state');
  mkdirSync(langDir, {recursive: true}); mkdirSync(stateDir, {recursive: true});
  const tokenFile = join(base, 'token.txt'), configFile = join(base, 'bridge.json');
  if (withToken) writeFileSync(tokenFile, 'ghp_synthetic_token\n');
  writeFileSync(configFile, JSON.stringify({format: 'lang-koma-bridge-v1', lang_dir: langDir, repo: REPO, token_file: tokenFile}));
  writeFileSync(join(stateDir, 'lang.json'), JSON.stringify({format: 'lang-v1', lang_dir: langDir}));
  t.after(() => rmSync(base, {recursive: true, force: true, maxRetries: 5, retryDelay: 100}));
  return {base, langDir, stateDir, configFile};
}

// In-memory GitHub Contents API double.
function fakeGithub({privateRepo = true, files = new Map()} = {}) {
  const calls = [];
  const json = (status, body) => ({ok: status >= 200 && status < 300, status, json: async () => body});
  const fetchImpl = async (url, options = {}) => {
    const method = options.method ?? 'GET';
    const path = new URL(url).pathname;
    calls.push({method, path});
    if (path === '/repos/' + REPO) return json(200, {private: privateRepo});
    const dirPrefix = '/repos/' + REPO + '/contents/devices';
    if (path === dirPrefix && method === 'GET') {
      return json(200, [...files.entries()].map(([name, value]) => ({name, size: Buffer.from(value.content, 'base64').length})));
    }
    if (path.startsWith(dirPrefix + '/')) {
      const name = decodeURIComponent(path.slice(dirPrefix.length + 1));
      if (method === 'GET') return files.has(name) ? json(200, {content: files.get(name).content, sha: files.get(name).sha}) : json(404, {});
      if (method === 'PUT') {
        const body = JSON.parse(options.body);
        files.set(name, {content: body.content, sha: 'sha-' + randomUUID().slice(0, 8)});
        return json(200, {content: {sha: files.get(name).sha}});
      }
    }
    return json(404, {});
  };
  return {fetchImpl, files, calls};
}
const b64 = value => Buffer.from(JSON.stringify(value), 'utf8').toString('base64');
const komaBookmark = (surface, meaning, updated) => ({key: 'en:' + surface, language: 'en', surface, reading: '', meaning,
  cue_text: '', context_surface: '', usage_note: '', created_at: updated, updated_at: updated,
  srs_reps: 2, srs_interval_days: 4, srs_ease: 2.5, next_review_at: '2026-12-28T00:00:00+00:00', last_reviewed_at: updated});

test('bridge round trip: imports Koma snapshots, pushes chat entries, second run is a no-op push', async t => {
  const {langDir, stateDir, configFile} = fixture(t);
  const domain = createLangTools({stateDir, now: () => NOW});
  await domain.handlers.lang_log({action: 'add', term: 'serendipity', meaning: '意外之喜'});
  const remote = {schema: 1, device_id: 'koma-aabbccdd', device_name: 'Koma · 游戏本', generated_at: '2026-12-24T00:00:00+00:00',
    bookmarks: [komaBookmark('take care of', '照顾', '2026-12-20T00:00:00+00:00')],
    bookmark_tombstones: {}, knowledge_notes: [{note_id: 'ffff00001111', language: 'en', title: 'present perfect',
      summary: 'have/has + 过去分词', examples: [], updated_at: '2026-12-21T00:00:00+00:00'}],
    knowledge_note_tombstones: {}, grammar_progress: []};
  const gh = fakeGithub({files: new Map([['koma-aabbccdd.json', {content: b64(remote), sha: 'sha-remote'}]])});
  const first = await runBridge({configFile, fetchImpl: gh.fetchImpl, now: () => NOW});
  assert.equal(first.ok, true); assert.equal(first.snapshots, 1); assert.equal(first.imported, 2); assert.equal(first.pushed, true);
  const ledger = openLangStore(langDir).load();
  assert.ok(ledger.entries.find(entry => entry.key === 'en:take care of'));
  assert.ok(ledger.entries.find(entry => entry.key === 'en:present perfect'));
  const ownName = first.device_id + '.json';
  assert.ok(gh.files.has(ownName));
  const own = JSON.parse(Buffer.from(gh.files.get(ownName).content, 'base64').toString('utf8'));
  assert.equal(own.schema, 1);
  assert.deepEqual(own.bookmarks.map(item => item.key), ['en:serendipity']);
  assert.deepEqual(own.knowledge_notes, []);
  // Local inspection copies exist.
  assert.ok(existsSync(join(langDir, 'koma', 'remote', 'koma-aabbccdd.json')));
  assert.ok(existsSync(join(langDir, 'koma', 'own.json')));
  // Second run: nothing changed -> no push.
  const second = await runBridge({configFile, fetchImpl: gh.fetchImpl, now: () => NOW + 60000});
  assert.equal(second.pushed, false); assert.equal(second.imported, 0);
  assert.equal(gh.calls.filter(call => call.method === 'PUT').length, 1);
  // A new chat word changes the fingerprint -> push again.
  await domain.handlers.lang_log({action: 'add', term: 'meticulous', meaning: '一丝不苟的'});
  const third = await runBridge({configFile, fetchImpl: gh.fetchImpl, now: () => NOW + 120000});
  assert.equal(third.pushed, true);
  const own2 = JSON.parse(Buffer.from(gh.files.get(ownName).content, 'base64').toString('utf8'));
  assert.deepEqual(own2.bookmarks.map(item => item.key), ['en:meticulous', 'en:serendipity']);
});

test('bridge imports remote tombstones and re-exports them; never resurrects voided entries', async t => {
  const {langDir, stateDir, configFile} = fixture(t);
  const domain = createLangTools({stateDir, now: () => NOW});
  await domain.handlers.lang_log({action: 'add', term: 'serendipity', meaning: '意外之喜'});
  const gh = fakeGithub();
  await runBridge({configFile, fetchImpl: gh.fetchImpl, now: () => NOW});
  const ownName = [...gh.files.keys()][0];
  const remote = {schema: 1, device_id: 'koma-aabbccdd', bookmarks: [],
    bookmark_tombstones: {'en:serendipity': '2026-12-26T00:00:00+00:00'}, knowledge_notes: [], knowledge_note_tombstones: {}, grammar_progress: []};
  gh.files.set('koma-aabbccdd.json', {content: b64(remote), sha: 'sha-remote'});
  const second = await runBridge({configFile, fetchImpl: gh.fetchImpl, now: () => NOW + 60000});
  assert.equal(second.pushed, true);
  const ledger = openLangStore(langDir).load();
  assert.equal(ledger.entries.find(entry => entry.key === 'en:serendipity').deleted_at, '2026-12-26T00:00:00+00:00');
  const own = JSON.parse(Buffer.from(gh.files.get(ownName).content, 'base64').toString('utf8'));
  assert.equal(own.bookmarks.length, 0);
  assert.equal(own.bookmark_tombstones['en:serendipity'], '2026-12-26T00:00:00+00:00');
});

test('bridge fails closed: public repo, missing token, invalid config', async t => {
  const pub = fixture(t, {privateRepo: false});
  const gh = fakeGithub({privateRepo: false});
  await assert.rejects(runBridge({configFile: pub.configFile, fetchImpl: gh.fetchImpl}), /bridge_repo_must_be_private/);
  const noToken = fixture(t, {withToken: false});
  await assert.rejects(runBridge({configFile: noToken.configFile, fetchImpl: gh.fetchImpl}), /bridge_token_missing/);
  const bad = fixture(t);
  writeFileSync(bad.configFile, JSON.stringify({format: 'lang-koma-bridge-v2', lang_dir: bad.langDir, repo: REPO, token_file: join(bad.base, 'token.txt')}));
  assert.throws(() => loadBridgeConfig(bad.configFile), /bridge_config_invalid/);
  writeFileSync(bad.configFile, JSON.stringify({format: 'lang-koma-bridge-v1', lang_dir: bad.langDir, repo: 'not-a-repo', token_file: join(bad.base, 'token.txt')}));
  assert.throws(() => loadBridgeConfig(bad.configFile), /bridge_config_invalid/);
});

test('bridge dry-run imports and writes local copies but never pushes', async t => {
  const {langDir, stateDir, configFile} = fixture(t);
  const domain = createLangTools({stateDir, now: () => NOW});
  await domain.handlers.lang_log({action: 'add', term: 'serendipity', meaning: '意外之喜'});
  const remote = {schema: 1, device_id: 'koma-aabbccdd', bookmarks: [komaBookmark('take care of', '照顾', '2026-12-20T00:00:00+00:00')],
    bookmark_tombstones: {}, knowledge_notes: [], knowledge_note_tombstones: {}, grammar_progress: []};
  const gh = fakeGithub({files: new Map([['koma-aabbccdd.json', {content: b64(remote), sha: 'sha-remote'}]])});
  const result = await runBridge({configFile, fetchImpl: gh.fetchImpl, now: () => NOW, dryRun: true});
  assert.equal(result.dry_run, true); assert.equal(result.pushed, false); assert.equal(result.imported, 1);
  assert.equal(gh.calls.some(call => call.method === 'PUT'), false);
  assert.ok(existsSync(join(langDir, 'koma', 'own.json')));
  assert.ok(openLangStore(langDir).load().entries.find(entry => entry.key === 'en:take care of'));
});