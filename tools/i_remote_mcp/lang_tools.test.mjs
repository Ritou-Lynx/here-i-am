import assert from 'node:assert/strict';
import {randomUUID, createHash} from 'node:crypto';
import {mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {after, before, test} from 'node:test';
import {buildChatgptCandidate, REPO_ROOT} from './chatgpt_candidate.mjs';
import {LANG_TOOLS, LANG_INTERVALS, createLangTools, loadLangConfig, openLangStore,
  langMergeKomaSnapshot, langBuildKomaSnapshot, langSnapshotFingerprint, langDayOf, langAddDays, langKeyOf} from './lang_tools.mjs';
import {createLangDomainTools, DomainToolInputError} from './domain_tools.mjs';
import * as mainServer from './server.mjs';
import * as mainOauth from './oauth.mjs';
import {createFakeReadModel, PASSPHRASE, PUBLIC_URL, pkcePair, registerClient, submitPassphrase, authorizeParams, postToken, initSession, mcpPost} from './fixtures.mjs';
import {listenForFetch} from './fetch_test_listener.mjs';

const root = join(REPO_ROOT, 'build', 'lang-tools-test-' + randomUUID());
const NOW = Date.parse('2026-12-25T10:00:00+08:00');
let built, candidate, candidateOauth;
before(async () => {
  mkdirSync(root, {recursive: true});
  built = buildChatgptCandidate({outputDirectory: join('build', 'lang-tools-test-' + randomUUID())});
  const load = name => import(pathToFileURL(join(built.root, 'i_remote_mcp', name + '.mjs')));
  [candidate, candidateOauth] = await Promise.all([load('server'), load('oauth')]);
});
after(() => { rmSync(root, {recursive: true, force: true, maxRetries: 5, retryDelay: 100}); if (built) rmSync(built.outputRoot, {recursive: true, force: true, maxRetries: 5, retryDelay: 100}); });

function langFixture(t, {withConfig = true} = {}) {
  const base = join(root, randomUUID()), langDir = join(base, 'lang'), stateDir = join(base, 'state');
  for (const dir of [langDir, stateDir]) mkdirSync(dir, {recursive: true});
  if (withConfig) writeFileSync(join(stateDir, 'lang.json'), JSON.stringify({format: 'lang-v1', lang_dir: langDir}));
  t.after(() => rmSync(base, {recursive: true, force: true, maxRetries: 5, retryDelay: 100}));
  return {base, langDir, stateDir};
}

const callbacks = {claude_web: 'https://claude.ai/api/mcp/auth_callback', chatgpt_web: 'https://chatgpt.com/connector_platform_oauth_redirect',
  here_i_am_app: 'http://127.0.0.1:47859/hereiam/i-mcp/callback',
  antigravity: 'http://127.0.0.1:32014/oauth/callback', gemini_web: 'https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-synthetic-lang',
  sesame: 'https://sesameai.app/api/oauth/external-mcp/callback'};
async function start(t, {server, oauth, stateDir, frontend}) {
  oauth.setPassphrase(stateDir, PASSPHRASE);
  const app = server.createApp({stateDir, publicUrl: PUBLIC_URL, getReadModel: async () => createFakeReadModel(), now: () => NOW,
    chatgptEnabled: true, geminiEnabled: true, antigravityEnabled: true, sesameEnabled: true});
  await listenForFetch(app.server);
  t.after(() => new Promise(resolve => app.server.close(resolve)));
  const base = 'http://127.0.0.1:' + app.server.address().port, redirectUri = callbacks[frontend];
  const registered = await registerClient(base, [redirectUri]); assert.equal(registered.status, 201);
  const {verifier, challenge} = pkcePair();
  const auth = await submitPassphrase(base, {...Object.fromEntries(authorizeParams({clientId: registered.body.client_id, challenge})), redirect_uri: redirectUri, scope: 'i.read i.write'});
  assert.equal(auth.status, 302);
  const token = await postToken(base, {grant_type: 'authorization_code', code: new URL(auth.headers.get('location')).searchParams.get('code'),
    client_id: registered.body.client_id, redirect_uri: redirectUri, code_verifier: verifier, resource: PUBLIC_URL + '/mcp'});
  assert.equal(token.status, 200);
  const {init, sessionId} = await initSession(base, token.body.access_token); assert.equal(init.status, 200);
  let id = 2;
  const rpc = async (method, params) => {
    const response = await mcpPost(base, token.body.access_token, {jsonrpc: '2.0', id: id++, method, params}, {sessionId});
    assert.equal(response.status, 200); return response.body;
  };
  return {rpc, call: async (name, args) => (await rpc('tools/call', {name, arguments: args})).result};
}
const names = LANG_TOOLS.map(tool => tool.name);

test('L1 candidate inlines lang_tools.mjs verbatim and keeps the frozen dependency closure', () => {
  const server = readFileSync(join(built.root, 'i_remote_mcp', 'server.mjs'), 'utf8').replaceAll('\r\n', '\n');
  const source = readFileSync(new URL('./lang_tools.mjs', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
  assert.equal(server.split(source).length, 2, 'lang_tools.mjs must appear exactly once, byte for byte');
  assert.deepEqual(candidate.LANG_TOOLS ?? LANG_TOOLS, LANG_TOOLS);
  assert.doesNotMatch(source, /domain_tools|personal_data_domains|coreRemember|domain-config/);
  const imports = [...source.matchAll(/(?:from\s*|import\s*\()(['"])([^'"]+)\1/g)].map(match => match[2]);
  assert.deepEqual(imports, ['node:fs', 'node:path', 'node:crypto']);
});

test('L1 lang.json is exact, absolute and canonical; invalid config fails closed', async t => {
  const {langDir, stateDir} = langFixture(t), file = join(stateDir, 'lang.json');
  assert.deepEqual(loadLangConfig(stateDir), {format: 'lang-v1', lang_dir: langDir});
  writeFileSync(file, '\uFEFF' + JSON.stringify({format: 'lang-v1', lang_dir: langDir}));
  assert.equal(loadLangConfig(stateDir).lang_dir, langDir);
  for (const value of [{format: 'lang-v1', lang_dir: langDir, extra: 1}, {format: 'lang-v2', lang_dir: langDir}, {format: 'lang-v1', lang_dir: 'relative/lang'},
    {format: 'lang-v1', lang_dir: langDir + '/../lang'}, {format: 'lang-v1'}, null, [], 'x']) {
    writeFileSync(file, JSON.stringify(value));
    assert.throws(() => loadLangConfig(stateDir), /^Error: lang_config_invalid$/);
    assert.throws(() => candidate.createApp({stateDir, publicUrl: PUBLIC_URL, getReadModel: async () => ({})}), /lang_config_invalid/);
    assert.throws(() => mainServer.createApp({stateDir, publicUrl: PUBLIC_URL, getReadModel: async () => ({})}), /lang_config_invalid/);
  }
});

test('L1 lang_log add/re-encounter/update/void/revive/list with validation', async t => {
  const {stateDir} = langFixture(t);
  const domain = createLangDomainTools({stateDir, now: () => NOW});
  const added = await domain.handlers.lang_log({action: 'add', term: 'serendipity', meaning: '意外发现美好事物的运气', context: 'It was pure serendipity.', note: '名词，不可数'});
  assert.equal(added.added, true);
  assert.deepEqual(added.entry, {term: 'serendipity', language: 'en', kind: 'word', meaning: '意外发现美好事物的运气',
    context: 'It was pure serendipity.', note: '名词，不可数', source: 'chat', stage: 0, due: '2026-12-25', reviews: 0,
    encounters: 1, created_at: '2026-12-25T02:00:00.000+00:00', updated_at: '2026-12-25T02:00:00.000+00:00'});
  const again = await domain.handlers.lang_log({action: 'add', term: 'serendipity'});
  assert.equal(again.added, false); assert.equal(again.reencounter, true); assert.equal(again.entry.encounters, 2);
  assert.equal(again.entry.meaning, '意外发现美好事物的运气', 're-add without fields keeps content');
  const phrase = await domain.handlers.lang_log({action: 'add', term: 'take care of', meaning: '照顾；处理'});
  assert.equal(phrase.entry.kind, 'phrase', 'multi-word term defaults to phrase');
  const ja = await domain.handlers.lang_log({action: 'add', term: '申し分ない', language: 'ja', kind: 'word', meaning: '无可挑剔'});
  assert.equal(ja.entry.language, 'ja');
  const updated = await domain.handlers.lang_log({action: 'update', term: 'serendipity', note: '常用于 pure/sheer serendipity'});
  assert.equal(updated.updated, true); assert.equal(updated.entry.note, '常用于 pure/sheer serendipity');
  const listed = await domain.handlers.lang_log({action: 'list', language: 'en'});
  assert.equal(listed.total, 3); assert.deepEqual(listed.items.map(item => item.term).sort(), ['serendipity', 'take care of']);
  const grammar = await domain.handlers.lang_log({action: 'list', kind: 'grammar'});
  assert.equal(grammar.items.length, 0);
  assert.equal((await domain.handlers.lang_log({action: 'void', term: 'take care of'})).voided, true);
  assert.equal((await domain.handlers.lang_log({action: 'list'})).total, 2);
  const revived = await domain.handlers.lang_log({action: 'add', term: 'take care of', meaning: '照顾；处理'});
  assert.equal(revived.added, true); assert.equal(revived.revived, true); assert.equal(revived.entry.encounters, 2);
  for (const [args, code] of [
    [{action: 'add'}, 'invalid_lang_term'], [{action: 'add', term: 'x'.repeat(121)}, 'invalid_lang_term'],
    [{action: 'add', term: 'ok', language: 'fr'}, 'invalid_lang_language'], [{action: 'add', term: 'ok', kind: 'idiom'}, 'invalid_lang_kind'],
    [{action: 'add', term: 'ok', meaning: '字'.repeat(2001)}, 'invalid_lang_meaning'],
    [{action: 'update', term: 'missing'}, 'lang_entry_not_found'], [{action: 'void', term: 'missing'}, 'lang_entry_not_found'],
    [{action: 'list', term: 'x'}, 'invalid_request'], [{action: 'add', term: 'ok', path: '../ledger.json'}, 'invalid_request'],
    [{action: 'drop'}, 'invalid_lang_action'],
  ]) {
    await assert.rejects(domain.handlers.lang_log(args), error => error instanceof DomainToolInputError && error.message === code);
  }
  await assert.rejects(domain.handlers.lang_log({action: 'update', term: 'serendipity'}), /invalid_lang_update/);
  await assert.rejects(domain.handlers.lang_log({action: 'add', term: 'bad\u0000term'}), /invalid_lang_term/);
});

test('L1 review ladder: used +2, recognized +1, forgot resets; review never bumps updated_at', async t => {
  const {stateDir, langDir} = langFixture(t);
  let clock = NOW;
  const domain = createLangTools({stateDir, now: () => clock});
  await domain.handlers.lang_log({action: 'add', term: 'serendipity', meaning: '意外之喜'});
  await domain.handlers.lang_log({action: 'add', term: 'meticulous', meaning: '一丝不苟的'});
  await domain.handlers.lang_log({action: 'add', term: 'take care of', meaning: '照顾'});
  const fresh = await domain.handlers.lang_review({});
  assert.equal(fresh.today, '2026-12-25');
  assert.equal(fresh.due.length, 0); assert.equal(fresh.new.length, 3); assert.equal(fresh.counts.new_total, 3);
  assert.match(fresh.coaching, /自然地用到/);
  const before = JSON.parse(readFileSync(join(langDir, 'ledger.json'), 'utf8')).entries.find(entry => entry.term === 'serendipity').updated_at;
  const logged = await domain.handlers.lang_review_log({results: [
    {term: 'serendipity', result: 'used'}, {term: 'meticulous', result: 'recognized'}, {term: 'take care of', result: 'forgot'},
  ]});
  assert.deepEqual(logged.updated, [
    {term: 'serendipity', language: 'en', result: 'used', stage: 2, due: langAddDays('2026-12-25', LANG_INTERVALS[2])},
    {term: 'meticulous', language: 'en', result: 'recognized', stage: 1, due: langAddDays('2026-12-25', LANG_INTERVALS[1])},
    {term: 'take care of', language: 'en', result: 'forgot', stage: 0, due: langAddDays('2026-12-25', LANG_INTERVALS[0])},
  ]);
  const after = JSON.parse(readFileSync(join(langDir, 'ledger.json'), 'utf8')).entries.find(entry => entry.term === 'serendipity').updated_at;
  assert.equal(after, before, 'review touches must not change updated_at (Koma LWW safety)');
  clock = Date.parse('2026-12-26T09:00:00+08:00');
  const day2 = await domain.handlers.lang_review({});
  assert.deepEqual(day2.due.map(item => item.term), ['take care of']);
  clock = Date.parse('2026-12-29T09:00:00+08:00');
  const day5 = await domain.handlers.lang_review({limit: 2});
  assert.deepEqual(day5.due.map(item => item.term), ['take care of', 'meticulous']);
  assert.equal(day5.counts.due_total, 3);
  const noNew = await domain.handlers.lang_review({include_new: false, limit: 20});
  assert.equal(noNew.new.length, 0);
  await assert.rejects(domain.handlers.lang_review_log({results: []}), /invalid_lang_results/);
  await assert.rejects(domain.handlers.lang_review_log({results: [{term: 'serendipity', result: 'perfect'}]}), /invalid_lang_results/);
  await assert.rejects(domain.handlers.lang_review_log({results: [{term: 'ghost', result: 'used'}]}), /lang_entry_not_found/);
  // 04:00 day boundary: 01:00 on the 26th still belongs to the 25th.
  assert.equal(langDayOf(Date.parse('2026-12-26T01:00:00+08:00')), '2026-12-25');
});

test('L1 contextBlock and i_context hot-injection; unsupported frontends rejected', async t => {
  const {stateDir} = langFixture(t);
  const domain = createLangTools({stateDir, now: () => NOW});
  assert.equal(domain.contextBlock(), null);
  const handlers = {i_context: async () => ({identity: {name: '林埃'}})};
  const tools = [];
  domain.attach(handlers, tools, {frontend: 'claude_web'});
  assert.deepEqual(tools.map(tool => tool.name), names);
  assert.deepEqual(await handlers.i_context({}), {identity: {name: '林埃'}}, 'no due items means no lang_review field');
  await domain.handlers.lang_log({action: 'add', term: 'serendipity', meaning: '意外之喜'});
  const injected = await handlers.i_context({});
  assert.equal(injected.lang_review.count, 1);
  assert.deepEqual(injected.lang_review.items, [{term: 'serendipity', language: 'en', kind: 'word', meaning: '意外之喜'}]);
  assert.match(injected.lang_review.hint, /serendipity/);
  for (const frontend of ['gemini_web', 'antigravity', 'sesame', 'here_i_am_app']) {
    assert.deepEqual(domain.forFrontend(frontend).tools.map(tool => tool.name), names);
  }
  assert.throws(() => domain.forFrontend('unknown_frontend'), /lang_frontend_forbidden/);
});

test('L1 Koma snapshot merge: insert, last-write-wins, tombstones; grammar notes keep note_id', async t => {
  const {langDir} = langFixture(t);
  const store = openLangStore(langDir);
  let doc = store.load();
  const bookmark = {key: 'en:take care of', language: 'en', surface: 'take care of', reading: '', meaning: '照顾',
    cue_text: 'I took care of it.', context_surface: '', usage_note: '过去式 took care of',
    created_at: '2026-12-20T00:00:00+00:00', updated_at: '2026-12-20T00:00:00+00:00',
    srs_reps: 3, srs_interval_days: 7, srs_ease: 2.5, next_review_at: '2026-12-27T00:00:00+00:00', last_reviewed_at: '2026-12-20T00:00:00+00:00'};
  const note = {note_id: 'abc123abc123', language: 'en', title: 'present perfect', summary: 'have/has + 过去分词',
    examples: [{text: 'I have finished.', translation: '我完成了。', source_title: ''}], updated_at: '2026-12-21T00:00:00+00:00'};
  const stats = langMergeKomaSnapshot(doc, {schema: 1, device_id: 'koma-test', bookmarks: [bookmark], knowledge_notes: [note],
    bookmark_tombstones: {}, knowledge_note_tombstones: {}, grammar_progress: []});
  assert.deepEqual(stats, {bookmarks: 1, notes: 1, deleted: 0});
  doc = store.save(doc);
  const entry = doc.entries.find(item => item.key === 'en:take care of');
  assert.equal(entry.kind, 'phrase'); assert.equal(entry.source, 'koma');
  assert.equal(entry.srs.stage, 3); assert.equal(entry.srs.due, '2026-12-27'); assert.equal(entry.srs.reviews, 3);
  assert.equal(entry.koma.srs_reps, 3);
  const grammar = doc.entries.find(item => item.key === 'en:present perfect');
  assert.equal(grammar.kind, 'grammar'); assert.equal(grammar.koma.note_id, 'abc123abc123'); assert.equal(grammar.context, 'I have finished.');
  // Older snapshot must not overwrite; newer one wins.
  langMergeKomaSnapshot(doc, {bookmarks: [{...bookmark, meaning: '旧释义', updated_at: '2026-12-19T00:00:00+00:00'}]});
  assert.equal(doc.entries.find(item => item.key === 'en:take care of').meaning, '照顾');
  langMergeKomaSnapshot(doc, {bookmarks: [{...bookmark, meaning: '照顾；搞定', updated_at: '2026-12-22T00:00:00+00:00'}]});
  assert.equal(doc.entries.find(item => item.key === 'en:take care of').meaning, '照顾；搞定');
  // Tombstone newer than the record deletes it; older tombstone is ignored.
  langMergeKomaSnapshot(doc, {bookmark_tombstones: {'en:take care of': '2026-12-21T00:00:00+00:00'}});
  assert.equal(doc.entries.find(item => item.key === 'en:take care of').deleted_at, null);
  langMergeKomaSnapshot(doc, {bookmark_tombstones: {'en:take care of': '2026-12-23T00:00:00+00:00'}});
  assert.equal(doc.entries.find(item => item.key === 'en:take care of').deleted_at, '2026-12-23T00:00:00+00:00');
  langMergeKomaSnapshot(doc, {knowledge_note_tombstones: {abc123abc123: '2026-12-24T00:00:00+00:00'}});
  assert.equal(doc.entries.find(item => item.key === 'en:present perfect').deleted_at, '2026-12-24T00:00:00+00:00');
  // A record older than a known tombstone is not resurrected.
  langMergeKomaSnapshot(doc, {bookmarks: [bookmark]});
  assert.equal(doc.entries.find(item => item.key === 'en:take care of').deleted_at, '2026-12-23T00:00:00+00:00');
});

test('L1 Koma snapshot build: chat entries export, untouched Koma entries never echo, SRS passes through on edits', async t => {
  const {langDir, stateDir} = langFixture(t);
  const store = openLangStore(langDir);
  const domain = createLangTools({stateDir, now: () => NOW});
  await domain.handlers.lang_log({action: 'add', term: 'serendipity', meaning: '意外之喜', context: 'Pure serendipity.'});
  await domain.handlers.lang_log({action: 'add', term: 'subjunctive mood', kind: 'grammar', meaning: '虚拟语气', context: 'If I were you.'});
  let doc = store.load();
  langMergeKomaSnapshot(doc, {bookmarks: [{key: 'en:take care of', language: 'en', surface: 'take care of', meaning: '照顾',
    cue_text: 'I took care of it.', usage_note: '', created_at: '2026-12-20T00:00:00+00:00', updated_at: '2026-12-20T00:00:00+00:00',
    srs_reps: 3, srs_interval_days: 7, srs_ease: 2.3, next_review_at: '2026-12-27T00:00:00+00:00', last_reviewed_at: '2026-12-20T00:00:00+00:00'}]});
  doc = store.save(doc);
  const snap = langBuildKomaSnapshot(doc, {deviceId: 'koma-mcp-test', deviceName: '林埃语言库', nowMs: NOW});
  assert.equal(snap.schema, 1);
  assert.deepEqual(snap.bookmarks.map(item => item.key), ['en:serendipity']);
  const word = snap.bookmarks[0];
  assert.equal(word.srs_reps, 0); assert.equal(word.srs_interval_days, LANG_INTERVALS[0]); assert.equal(word.srs_ease, 2.5);
  assert.equal(word.cue_text, 'Pure serendipity.'); assert.equal(word.updated_at, '2026-12-25T02:00:00.000+00:00');
  assert.deepEqual(snap.knowledge_notes.map(item => item.title), ['subjunctive mood']);
  assert.equal(snap.knowledge_notes[0].note_id, createHash('sha1').update('en:subjunctive mood').digest('hex').slice(0, 12));
  assert.deepEqual(snap.knowledge_notes[0].examples, [{text: 'If I were you.', translation: '', source_title: ''}]);
  assert.deepEqual(snap.grammar_progress, []);
  // Editing a Koma-born entry exports it with Koma SRS fields untouched.
  await domain.handlers.lang_log({action: 'update', term: 'take care of', meaning: '照顾；搞定'});
  doc = store.load();
  const edited = langBuildKomaSnapshot(doc, {deviceId: 'koma-mcp-test', deviceName: '林埃语言库', nowMs: NOW});
  const komaWord = edited.bookmarks.find(item => item.key === 'en:take care of');
  assert.ok(komaWord, 'chat-edited Koma entry is exported');
  assert.equal(komaWord.srs_reps, 3); assert.equal(komaWord.srs_interval_days, 7); assert.equal(komaWord.srs_ease, 2.3);
  assert.equal(komaWord.meaning, '照顾；搞定');
  // Voided chat entry becomes a tombstone; fingerprint ignores generated_at/device_name.
  await domain.handlers.lang_log({action: 'void', term: 'serendipity'});
  doc = store.load();
  const voided = langBuildKomaSnapshot(doc, {deviceId: 'koma-mcp-test', deviceName: '林埃语言库', nowMs: NOW});
  assert.equal(voided.bookmarks.some(item => item.key === 'en:serendipity'), false);
  assert.equal(voided.bookmark_tombstones['en:serendipity'], '2026-12-25T02:00:00.000+00:00');
  const a = langBuildKomaSnapshot(doc, {deviceId: 'koma-mcp-test', deviceName: '甲', nowMs: NOW});
  const b = langBuildKomaSnapshot(doc, {deviceId: 'koma-mcp-test', deviceName: '乙', nowMs: NOW + 60000});
  assert.equal(langSnapshotFingerprint(a), langSnapshotFingerprint(b));
  // Round trip: our own snapshot merges back without duplicating entries.
  const count = doc.entries.length;
  langMergeKomaSnapshot(doc, voided);
  assert.equal(doc.entries.length, count);
});

test('L1 ledger path safety: symlinked lang dir or ledger file is forbidden', async t => {
  const {base, langDir, stateDir} = langFixture(t);
  const realDir = join(base, 'real'); mkdirSync(realDir);
  const linkDir = join(base, 'link');
  let junction = false, fileLink = false;
  try {
    try { symlinkSync(realDir, linkDir, process.platform === 'win32' ? 'junction' : 'dir'); junction = true; } catch {}
    if (junction) {
      writeFileSync(join(stateDir, 'lang.json'), JSON.stringify({format: 'lang-v1', lang_dir: linkDir}));
      assert.throws(() => createLangTools({stateDir, now: () => NOW}), /lang_path_forbidden/);
      writeFileSync(join(stateDir, 'lang.json'), JSON.stringify({format: 'lang-v1', lang_dir: langDir}));
    }
    // A symlinked ledger inside a real dir must also be rejected.
    writeFileSync(join(realDir, 'target.json'), JSON.stringify({format: 'lang-ledger-v1', revision: 0, entries: []}));
    try { symlinkSync(join(realDir, 'target.json'), join(langDir, 'ledger.json'), 'file'); fileLink = true; } catch {}
    if (fileLink) {
      const store = openLangStore(langDir);
      assert.throws(() => store.load(), /lang_path_forbidden/);
    }
  } finally {
    if (fileLink) rmSync(join(langDir, 'ledger.json'), {force: true});
    if (junction) rmSync(linkDir, {force: true, recursive: true});
  }
});

for (const [label, pick] of [['candidate', () => ({server: candidate, oauth: candidateOauth})], ['mainline', () => ({server: mainServer, oauth: mainOauth})]]) {
  test(`L1 ${label}: every connected frontend gets lang tools with i_context injection`, {timeout: 120000}, async t => {
    for (const frontend of ['claude_web', 'chatgpt_web', 'here_i_am_app', 'gemini_web', 'antigravity', 'sesame']) {
      const {stateDir} = langFixture(t);
      const app = await start(t, {...pick(), stateDir, frontend});
      const listed = (await app.rpc('tools/list')).result.tools;
      assert.deepEqual(listed.filter(tool => names.includes(tool.name)).map(tool => tool.name).sort(), [...names].sort());
      if (frontend === 'here_i_am_app') {
        assert.equal(listed.some(tool => tool.name === 'i_chat_turn' || tool.name === 'i_remember'), false);
      }
      const added = await app.call('lang_log', {action: 'add', term: 'serendipity', meaning: '意外之喜', context: 'Pure serendipity.'});
      assert.equal(added.isError, false); assert.equal(added.structuredContent.added, true);
      const review = await app.call('lang_review', {});
      assert.equal(review.isError, false); assert.equal(review.structuredContent.new.length, 1);
      if (frontend !== 'here_i_am_app') {
        const context = await app.call('i_context', {});
        assert.equal(context.structuredContent.lang_review.count, 1);
        assert.match(context.structuredContent.lang_review.hint, /serendipity/);
      }
      const logged = await app.call('lang_review_log', {results: [{term: 'serendipity', result: 'recognized'}]});
      assert.equal(logged.isError, false); assert.equal(logged.structuredContent.updated[0].stage, 1);
      const bad = await app.call('lang_log', {action: 'add', term: 'x', language: 'fr'});
      assert.equal(bad.isError, true); assert.equal(bad.structuredContent.error.code, 'invalid_lang_language');
    }
  });

  test(`L1 ${label}: without lang.json no lang tool is listed`, {timeout: 30000}, async t => {
    const {stateDir} = langFixture(t, {withConfig: false});
    const app = await start(t, {...pick(), stateDir, frontend: 'claude_web'});
    assert.equal((await app.rpc('tools/list')).result.tools.some(tool => names.includes(tool.name)), false);
    assert.equal((await app.rpc('tools/call', {name: 'lang_review', arguments: {}})).error.code, -32602);
  });
}

test('L1 domain wrapper maps LangInputError to DomainToolInputError', async t => {
  const {stateDir} = langFixture(t);
  const domain = createLangDomainTools({stateDir, now: () => NOW});
  await assert.rejects(domain.handlers.lang_log({action: 'add', term: 'x', language: 'fr'}),
    error => error instanceof DomainToolInputError && error.message === 'invalid_lang_language');
  assert.equal(createLangDomainTools({stateDir: join(root, randomUUID())}), null);
});