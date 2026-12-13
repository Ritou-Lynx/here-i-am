import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, before, test } from 'node:test';
import { buildChatgptCandidate, REPO_ROOT } from './chatgpt_candidate.mjs';
import { NOTES_DIARY_TOOLS } from './notes_diary_tools.mjs';
import { WATCHOUT_TOOLS } from './watchout_tools.mjs';
import * as mainServer from './server.mjs';
import * as mainOauth from './oauth.mjs';
import * as mainWriteback from './writeback.mjs';
import {
  PASSPHRASE,
  PUBLIC_URL,
  authorizeParams,
  createFakeReadModel,
  initSession,
  mcpPost,
  pkcePair,
  postToken,
  registerClient,
  submitPassphrase,
} from './fixtures.mjs';
import { listenForFetch } from './fetch_test_listener.mjs';

const root = join(REPO_ROOT, 'build', 'watchout-m1-test-' + randomUUID());
const AFTERNOON = Date.parse('2026-12-12T15:10:00+08:00');
const CALLBACKS = {
  claude_web: 'https://claude.ai/api/mcp/auth_callback',
  chatgpt_web: 'https://chatgpt.com/connector_platform_oauth_redirect',
  antigravity: 'http://127.0.0.1:32014/oauth/callback',
  sesame: 'https://sesameai.app/api/oauth/external-mcp/callback',
  here_i_am_app: 'http://127.0.0.1:47859/hereiam/i-mcp/callback',
};

let built, candidate, candidateOauth, candidateWriteback;
before(async () => {
  mkdirSync(root, { recursive: true });
  built = buildChatgptCandidate({ outputDirectory: join('build', 'watchout-m1-cand-' + randomUUID()) });
  const load = name => import(pathToFileURL(join(built.root, 'i_remote_mcp', name + '.mjs')));
  [candidate, candidateOauth, candidateWriteback] = await Promise.all([load('server'), load('oauth'), load('writeback')]);
});
after(() => {
  rmSync(root, { recursive: true, force: true });
  if (built) rmSync(built.outputRoot, { recursive: true, force: true });
});

test('W1 candidate inlines notes_diary_tools.mjs and watchout_tools.mjs verbatim', () => {
  const server = readFileSync(join(built.root, 'i_remote_mcp', 'server.mjs'), 'utf8').replaceAll('\r\n', '\n');
  for (const file of ['./notes_diary_tools.mjs', './watchout_tools.mjs']) {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
    assert.equal(server.split(source.trimEnd()).length, 2, `${file} must appear exactly once`);
  }
  assert.deepEqual(candidate.NOTES_DIARY_TOOLS, NOTES_DIARY_TOOLS);
  assert.deepEqual(candidate.WATCHOUT_TOOLS, WATCHOUT_TOOLS);
});

for (const [label, pick] of [
  ['candidate', () => ({ server: candidate, oauth: candidateOauth, writeback: candidateWriteback })],
  ['mainline', () => ({ server: mainServer, oauth: mainOauth, writeback: mainWriteback })],
]) {
  test(`W1 ${label}: Watch-out outline/lessons/call_brief, i_context & i_chat_turn hot-injection, Sesame and App write access`, { timeout: 60000 }, async t => {
    const { server, oauth, writeback } = pick();
    const baseDir = join(root, label + '-' + randomUUID());
    const stateDir = join(baseDir, 'state');
    const watchoutDir = join(baseDir, 'watchout');
    const notesDir = join(baseDir, 'notes');
    const fakeCliPath = join(baseDir, 'fake-lark-cli.mjs');
    mkdirSync(stateDir, { recursive: true });
    mkdirSync(watchoutDir, { recursive: true });
    mkdirSync(join(notesDir, '日记-日报'), { recursive: true });

    // Synthetic v1 outline (non-private test data covering dynamic anchors, progressions, alert_rules, and timer every).
    writeFileSync(join(watchoutDir, 'outline.json'), JSON.stringify({
      schema: 'watchout.daily_outline.v1',
      updated: '2026-12-12',
      main_line: {
        title: '12 周日常运动与作息周期（合成测试数据）',
        daily_metrics: ['warmup_minutes', 'care_count'],
        alert_rules: [
          {
            metric: 'warmup_minutes',
            threshold: 30,
            consecutive_days: 3,
            rising: true,
            action: '连续三天超过阈值，建议调整负荷',
          },
        ],
      },
      anchors: {
        W: { trigger: 'wake', fallback: { weekday: '08:00', weekend: '09:30' } },
        N: { weekday: '12:00', weekend: 'W+4h' },
        B: { fixed: '23:30' },
      },
      progressions: {
        strength: {
          title: '力量阶梯（合成）',
          stages: ['第1档-基础控制', '第2档-耐力进阶'],
          advance_when: '连续达标',
          regress_when: '24小时恢复不佳则退回',
        },
      },
      nodes: [
        { id: 'morning_warmup', title: '晨起热身（合成）', at: 'W+15m', kind: 'checklist', tier: 'B', category: 'routine', items: ['热身第一步'] },
        { id: 'afternoon_check', title: '下午定时注意事项（合成）', window: ['15:00', '15:30'], kind: 'checklist', tier: 'A', category: 'health', progression_key: 'strength' },
        { id: 'night_stretch', title: '晚间拉伸（合成）', at: 'B+0', kind: 'checklist', tier: 'B', category: 'sleep' },
        { id: 'sedentary_rule', title: '久坐40分钟起身活动（合成）', kind: 'timer', every: '40m', tier: 'C' },
      ],
    }));
    writeFileSync(join(stateDir, 'watchout.json'), JSON.stringify({ format: 'watchout-v1', watchout_dir: watchoutDir }));

    // Synthetic Feishu mirror + fake Node CLI executable via FEISHU_TUTOR_CLI env.
    writeFileSync(join(notesDir, '日记-日报', 'docToday1.md'), [
      '---', 'title: "2026-12-12 日记"', 'folder: "日记/日报"', 'modified: 2026-12-12T09:00:00.000Z', 'token: docToday1', '---', '', '# 2026-12-12', '', '早起记录。', '',
    ].join('\n'));
    writeFileSync(join(notesDir, 'index.json'), JSON.stringify({
      format: 'notes-v1',
      folders: [{ name: '日记/日报', dir: '日记-日报' }],
      docs: {
        docToday1: { title: '2026-12-12 日记', folder: '日记/日报', top: '日记-日报', file: '日记-日报/docToday1.md', modified: '2026-12-12T09:00:00.000Z', chars: 18 },
      },
    }));
    writeFileSync(fakeCliPath, [
      "import { readFileSync } from 'node:fs';",
      "const args = process.argv.slice(2);",
      "if (args.includes('append')) {",
      "  process.stdout.write(JSON.stringify({ ok: true, identity: 'user', data: { result: 'success', updated_blocks_count: 2, document: { revision_id: 3, new_blocks: [{ block_id: 'blk_1' }, { block_id: 'blk_2' }] }, warnings: [] } }));",
      "} else if (args.includes('block_delete')) {",
      "  process.stdout.write(JSON.stringify({ ok: true, identity: 'user', data: { result: 'success', updated_blocks_count: 2, warnings: [] } }));",
      "} else if (args[0] === 'docs' && args[1] === '+fetch') {",
      "  process.stdout.write(JSON.stringify({ ok: true, identity: 'user', data: { document: { document_id: 'docToday1', content: '# 2026-12-12\\n\\n早起记录。\\n' } } }));",
      "}",
    ].join('\n'));
    const prevCliEnv = process.env.NOTES_DIARY_CLI;
    process.env.NOTES_DIARY_CLI = fakeCliPath;
    t.after(() => {
      if (prevCliEnv === undefined) delete process.env.NOTES_DIARY_CLI;
      else process.env.NOTES_DIARY_CLI = prevCliEnv;
    });
    writeFileSync(join(stateDir, 'notes_diary.json'), JSON.stringify({
      format: 'notes-diary-v1',
      notes_dir: notesDir,
      diary_folder: '日记/日报',
    }));

    oauth.setPassphrase(stateDir, PASSPHRASE);
    const ledger = writeback.openLedger(join(stateDir, 'wb.sqlite'));
    const makeWb = frontend => writeback.createWriteback({
      frontend,
      ledger,
      now: () => AFTERNOON,
      coreClient: { async submit(msgs) { return msgs.map((m, i) => ({ sync_id: m.sync_id, status: 'accepted', server_sequence: i + 1 })); } },
    });
    const claudeWb = makeWb('claude_web');
    const sesameWb = makeWb('sesame');

    const app = server.createApp({
      stateDir,
      publicUrl: PUBLIC_URL,
      getReadModel: async () => createFakeReadModel(),
      now: () => AFTERNOON,
      chatgptEnabled: true,
      geminiEnabled: true,
      antigravityEnabled: true,
      sesameEnabled: true,
      appEnabled: true,
      writeback: claudeWb,
      sesameWriteback: sesameWb,
    });
    await listenForFetch(app.server);
    t.after(async () => {
      app.server.closeAllConnections?.();
      await new Promise(resolve => app.server.close(resolve));
      claudeWb.close();
      rmSync(baseDir, { recursive: true, force: true });
    });
    const base = 'http://127.0.0.1:' + app.server.address().port;

    async function connect(frontend) {
      const redirectUri = CALLBACKS[frontend];
      const reg = await registerClient(base, [redirectUri]);
      assert.equal(reg.status, 201);
      const { verifier, challenge } = pkcePair();
      const auth = await submitPassphrase(base, {
        ...Object.fromEntries(authorizeParams({ clientId: reg.body.client_id, challenge })),
        redirect_uri: redirectUri,
        scope: 'i.read i.write',
      });
      assert.equal(auth.status, 302);
      const tok = await postToken(base, {
        grant_type: 'authorization_code',
        code: new URL(auth.headers.get('location')).searchParams.get('code'),
        client_id: reg.body.client_id,
        redirect_uri: redirectUri,
        code_verifier: verifier,
        resource: PUBLIC_URL + '/mcp',
      });
      assert.equal(tok.status, 200);
      assert.equal(tok.body.scope, 'i.read i.write');
      const { init, sessionId } = await initSession(base, tok.body.access_token);
      assert.equal(init.status, 200);
      let id = 2;
      const rpc = async (method, params) => {
        const res = await mcpPost(base, tok.body.access_token, { jsonrpc: '2.0', id: id++, method, params }, { sessionId });
        assert.equal(res.status, 200);
        return res.body;
      };
      return { rpc, call: async (name, args = {}) => (await rpc('tools/call', { name, arguments: args })).result };
    }

    const phone = await connect('here_i_am_app');
    const sesame = await connect('sesame');
    const claude = await connect('claude_web');

    // 1. Phone adds a contextual lesson, a bike-lock follow-up, and sets a Sesame-targeted call brief.
    const lessonRes = await phone.call('watchout_lesson', {
      action: 'add',
      trigger: '逛淘宝/网购下单',
      advice: '核对收货地址是否为当前住址',
      app_packages: ['com.taobao.taobao'],
    });
    assert.equal(lessonRes.isError, false);

    const followupRes = await phone.call('watchout_item', {
      action: 'add',
      title: '确认共享单车已锁车归还',
      kind: 'followup',
      tier: 'B',
      trigger_event: '到公司',
    });
    assert.equal(followupRes.isError, false);

    const briefRes = await phone.call('watchout_lesson', {
      action: 'set_call_brief',
      target_frontend: 'sesame',
      purpose: '提醒完成下午 15:00 注意事项',
      checklist_ids: ['afternoon_check'],
      ttl_minutes: 5,
    });
    assert.equal(briefRes.isError, false);

    // 2. Claude calling i_context must NOT see or consume Sesame's call_purpose, but DOES see today_watchout!
    const claudeCtx = (await claude.call('i_context', {})).structuredContent;
    assert.ok(claudeCtx.today_watchout);
    assert.equal(claudeCtx.today_watchout.call_purpose, null);
    assert.match(claudeCtx.today_watchout.summary, /下午定时注意事项/);
    assert.match(claudeCtx.today_watchout.summary, /核对收货地址/);

    // 3. Sesame calling i_context receives AND consumes its call_purpose once!
    const sesameCtx1 = (await sesame.call('i_context', {})).structuredContent;
    assert.equal(sesameCtx1.today_watchout.call_purpose.purpose, '提醒完成下午 15:00 注意事项');
    const sesameCtx2 = (await sesame.call('i_context', {})).structuredContent;
    assert.equal(sesameCtx2.today_watchout.call_purpose, null, 'call_brief consumed once');

    // 4. Mid-conversation i_chat_turn(phase=start) piggybacks due_watchout because 15:00 item is due at 15:10!
    const turnStart = (await sesame.call('i_chat_turn', {
      phase: 'start',
      turns: [{ role: 'user', content: '周末聊会儿天' }],
    })).structuredContent;
    assert.match(turnStart.due_watchout, /下午定时注意事项/);

    // 5. Sesame checks off the Tier A 15:00 item and overdue Tier B morning item; subsequent i_chat_turn no longer nudges!
    const checked = await sesame.call('watchout_item', { action: 'done', query: '下午定时' });
    assert.equal(checked.isError, false);
    const turnStillHasMorning = (await sesame.call('i_chat_turn', {
      thread_id: turnStart.thread_id,
      phase: 'start',
      turns: [{ role: 'user', content: '下午那件做完啦' }],
    })).structuredContent;
    assert.match(turnStillHasMorning.due_watchout, /晨起热身/);
    await sesame.call('watchout_item', { action: 'done', id: 'morning_warmup' });
    const turnAfterDone = (await sesame.call('i_chat_turn', {
      thread_id: turnStart.thread_id,
      phase: 'start',
      turns: [{ role: 'user', content: '早上的也补打卡啦' }],
    })).structuredContent;
    assert.equal(turnAfterDone.due_watchout, undefined);

    // 6. Dynamic wake anchor, progression stage advance, and daily metric delta + explicit alert_rules isolation!
    const woke = await phone.call('watchout_item', { action: 'wake', time: '09:45' });
    assert.equal(woke.isError, false);
    assert.equal(woke.structuredContent.anchors.W.time, '09:45');
    assert.equal(woke.structuredContent.anchors.N.time, '13:45');
    const staged = await sesame.call('watchout_item', { action: 'set_stage', stage_key: 'strength', direction: 'advance' });
    assert.equal(staged.isError, false);
    assert.equal(staged.structuredContent.progression.stage_index, 1);
    await phone.call('watchout_item', { action: 'log_metric', date: '2026-12-10', metric: 'care_count', value: 40 });
    await phone.call('watchout_item', { action: 'log_metric', date: '2026-12-11', metric: 'care_count', value: 45 });
    await phone.call('watchout_item', { action: 'log_metric', metric: 'care_count', value: 50 });
    await phone.call('watchout_item', { action: 'log_metric', metric: 'care_count', delta: 1 });
    const todayAfterMetrics = (await phone.call('watchout_today', { include_weekly: true })).structuredContent;
    assert.equal(todayAfterMetrics.metrics_today.care_count.value, 51);
    assert.equal(todayAfterMetrics.metric_alerts.length, 0, 'non-rule metric >30 must not trigger alert when explicit alert_rules exist');
    assert.equal(todayAfterMetrics.rules.find(r => r.id === 'sedentary_rule').interval_minutes, 40);

    // 7. Phone appends a next-morning retrospective Feishu diary entry (event_date = yesterday) on the go, then undoes it cleanly!
    const appended = await phone.call('notes_append', {
      text: '昨晚下班后散步二十分钟，今早补记。',
      heading: '晚间散步',
      event_date: '2026-12-11',
    });
    assert.equal(appended.isError, false);
    assert.equal(appended.structuredContent.undoable, true);
    assert.equal(appended.structuredContent.retrospective, true);
    assert.equal(appended.structuredContent.event_date, '2026-12-11');
    const mirroredText = readFileSync(join(notesDir, '日记-日报', 'docToday1.md'), 'utf8');
    assert.match(mirroredText, /\[补记 2026-12-11\] 晚间散步/);
    assert.match(mirroredText, /昨晚下班后散步二十分钟/);
    const undone = await phone.call('notes_append', { action: 'undo_last' });
    assert.equal(undone.isError, false);
    assert.equal(undone.structuredContent.undone, true);
    assert.doesNotMatch(readFileSync(join(notesDir, '日记-日报', 'docToday1.md'), 'utf8'), /昨晚下班后散步二十分钟/);
  });
}
