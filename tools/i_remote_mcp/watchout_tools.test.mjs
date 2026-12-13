import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {
  WATCHOUT_COACH_GUIDE,
  WATCHOUT_TOOLS,
  WatchoutInputError,
  createWatchoutTools,
  loadWatchoutConfig,
  watchoutDayOf,
  watchoutValidDate,
} from './watchout_tools.mjs';

// All test content below is 100% synthetic generic routine data (no private medical/address text).
const SYNTHETIC_OUTLINE = {
  format: 'watchout-outline-v1',
  updated_at: '2026-12-12T08:00:00+08:00',
  items: [
    {id: 'morning_stretch', title: '晨间拉伸十分钟', tier: 'B', time: '08:30', window_end: '09:30', category: 'routine', absence_check: null, notes: '起床后活动肩颈'},
    {id: 'lunch_check', title: '按时吃午饭并记一笔', tier: 'B', time: '12:00', window_end: '13:30', category: 'meal', absence_check: 'food_lunch'},
    {id: 'afternoon_water', title: '下午补水休息', tier: 'C', time: '15:00', window_end: null, category: 'routine'},
    {id: 'night_winddown', title: '睡前放下手机准备休息', tier: 'A', time: '23:30', window_end: null, category: 'sleep'},
    {id: 'late_lights_out', title: '熬夜红线立刻关灯睡觉', tier: 'A', time: '01:00', window_end: null, category: 'sleep'},
    {id: 'disabled_item', title: '已停用的旧提醒', tier: 'B', time: '10:00', window_end: null, category: 'other', enabled: false},
  ],
};

function fixture(t, {withConfig = true, withOutline = true, clockMs = Date.parse('2026-12-12T12:15:00+08:00')} = {}) {
  const base = mkdtempSync(join(tmpdir(), 'watchout-tools-'));
  t.after(() => rmSync(base, {recursive: true, force: true}));
  const stateDir = join(base, 'state');
  const watchoutDir = join(base, 'watchout');
  mkdirSync(stateDir, {recursive: true});
  mkdirSync(watchoutDir, {recursive: true});
  if (withConfig) {
    writeFileSync(join(stateDir, 'watchout.json'), JSON.stringify({format: 'watchout-v1', watchout_dir: watchoutDir}));
  }
  if (withOutline) {
    writeFileSync(join(watchoutDir, 'outline.json'), JSON.stringify(SYNTHETIC_OUTLINE, null, 2));
  }
  let clock = clockMs;
  const wt = createWatchoutTools({stateDir, now: () => clock});
  return {
    base,
    stateDir,
    watchoutDir,
    wt,
    getClock: () => clock,
    setClock: value => { clock = typeof value === 'string' ? Date.parse(value) : value; },
    advanceMinutes: mins => { clock += mins * 60000; },
  };
}

async function expectCode(promise, code) {
  await assert.rejects(promise, error => error instanceof WatchoutInputError && error.message === code);
}

test('candidate inline contract: node-only imports, no String.replace tokens, no forbidden W3 symbols, wo/WATCHOUT_ prefixes', () => {
  const source = readFileSync(new URL('./watchout_tools.mjs', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
  assert.doesNotMatch(source, /\$[$&`'<0-9]/, 'watchout_tools.mjs must not contain String.replace replacement patterns');
  assert.doesNotMatch(source, /domain_tools|personal_data_domains|coreRemember|domain-config/);
  const imports = [...source.matchAll(/(?:from\s*|import\s*\()(['"])([^'"]+)\1/g)].map(match => match[2]);
  assert.deepEqual(imports, ['node:fs', 'node:path', 'node:crypto']);

  // Every top-level non-exported declaration uses wo* or WATCHOUT_* to prevent server.mjs inline collisions.
  for (const line of source.split('\n')) {
    const m = line.match(/^(?:const|let|var|function|class)\s+([A-Za-z0-9_$]+)/);
    if (m) {
      assert.match(m[1], /^(?:wo[A-Z]|WATCHOUT_)/, `unprefixed top-level identifier: ${m[1]}`);
    }
  }
  assert.deepEqual(WATCHOUT_TOOLS.map(t => [t.name, t.requiredScope]), [
    ['watchout_today', 'i.read'],
    ['watchout_item', 'i.write'],
    ['watchout_lesson', 'i.write'],
  ]);
});

test('config loading and missing outline.json graceful degradation', async t => {
  const noCfg = fixture(t, {withConfig: false});
  assert.equal(loadWatchoutConfig(noCfg.stateDir), null);
  assert.equal(noCfg.wt, null);

  const {stateDir, watchoutDir} = fixture(t, {withOutline: false});
  // BOM is accepted
  writeFileSync(join(stateDir, 'watchout.json'), '\uFEFF' + JSON.stringify({format: 'watchout-v1', watchout_dir: watchoutDir}));
  assert.deepEqual(loadWatchoutConfig(stateDir), {format: 'watchout-v1', watchout_dir: watchoutDir});

  // Missing outline.json degrades gracefully to outline_loaded: false, outline_items: []
  const wt = createWatchoutTools({stateDir, now: () => Date.parse('2026-12-12T10:00:00+08:00')});
  const today = await wt.handlers.watchout_today({});
  assert.equal(today.outline_loaded, false);
  assert.deepEqual(today.outline_items, []);

  // Invalid config variations fail closed
  for (const bad of [
    {format: 'other', watchout_dir: watchoutDir},
    {format: 'watchout-v1', watchout_dir: 'relative/path'},
    {format: 'watchout-v1', watchout_dir: watchoutDir, extra: true},
    {format: 'watchout-v1', watchout_dir: watchoutDir + '\0bad'},
  ]) {
    writeFileSync(join(stateDir, 'watchout.json'), JSON.stringify(bad));
    assert.throws(() => loadWatchoutConfig(stateDir), /watchout_config_invalid/);
  }

  // Invalid outline.json fails closed
  writeFileSync(join(stateDir, 'watchout.json'), JSON.stringify({format: 'watchout-v1', watchout_dir: watchoutDir}));
  writeFileSync(join(watchoutDir, 'outline.json'), JSON.stringify({
    format: 'watchout-outline-v1',
    items: [{id: 'bad_window', title: '窗口倒置', time: '14:00', window_end: '13:00', category: 'other'}],
  }));
  const wtBadOutline = createWatchoutTools({stateDir});
  await expectCode(wtBadOutline.handlers.watchout_today({}), 'watchout_outline_invalid');
});

test('04:00 Beijing day boundary and cross-midnight due_state calculation (00:00-03:59 as 24:00-27:59)', async t => {
  assert.equal(watchoutDayOf(Date.parse('2026-12-13T03:59:59+08:00')), '2026-12-12');
  assert.equal(watchoutDayOf(Date.parse('2026-12-13T04:00:00+08:00')), '2026-12-13');
  assert.equal(watchoutValidDate('2026-12-12'), true);
  assert.equal(watchoutValidDate('2026-02-30'), false);

  const env = fixture(t, {clockMs: Date.parse('2026-12-12T23:45:00+08:00')});
  // At 23:45: 08:30, 12:00, 15:00 are overdue; 23:30 is due (within 30m); 01:00 is upcoming!
  let res = await env.wt.handlers.watchout_today({});
  assert.equal(res.date, '2026-12-12');
  assert.equal(res.outline_loaded, true);
  const byId = list => Object.fromEntries(list.map(i => [i.id, i.due_state]));
  assert.deepEqual(byId(res.outline_items), {
    morning_stretch: 'overdue',
    lunch_check: 'overdue',
    afternoon_water: 'overdue',
    night_winddown: 'due',
    late_lights_out: 'upcoming',
  });

  // At 00:15 next calendar day (still diary day 2026-12-12!): 23:30 is now overdue, 01:00 is STILL upcoming!
  env.setClock('2026-12-13T00:15:00+08:00');
  res = await env.wt.handlers.watchout_today({});
  assert.equal(res.date, '2026-12-12');
  assert.equal(byId(res.outline_items).night_winddown, 'overdue');
  assert.equal(byId(res.outline_items).late_lights_out, 'upcoming');

  // At 01:15 (still diary day 2026-12-12): 01:00 item enters due window
  env.setClock('2026-12-13T01:15:00+08:00');
  res = await env.wt.handlers.watchout_today({});
  assert.equal(byId(res.outline_items).late_lights_out, 'due');

  // At 01:35 (still diary day 2026-12-12): 01:00 item becomes overdue
  env.setClock('2026-12-13T01:35:00+08:00');
  res = await env.wt.handlers.watchout_today({});
  assert.equal(byId(res.outline_items).late_lights_out, 'overdue');
});

test('watchout_item: id & query resolution, snooze auto-wakeup, temp items CRUD, mode expiry, and undo_last stack', async t => {
  const env = fixture(t, {clockMs: Date.parse('2026-12-12T12:10:00+08:00')});
  const {handlers} = env.wt;

  // Done by voice-friendly query substring
  const doneStretch = await handlers.watchout_item({action: 'done', query: '晨间拉伸', note: '已做完'});
  assert.equal(doneStretch.item.id, 'morning_stretch');
  assert.equal(doneStretch.item.due_state, 'done');
  assert.equal(doneStretch.item.note, '已做完');

  // Ambiguous query fails closed with watchout_item_ambiguous ('睡' matches night_winddown and late_lights_out)
  await expectCode(handlers.watchout_item({action: 'done', query: '睡'}), 'watchout_item_ambiguous');
  await expectCode(handlers.watchout_item({action: 'done', query: '完全不存在的事项'}), 'watchout_item_not_found');

  // Snooze lunch_check for 20 minutes -> snoozed before expiry, automatically returns to 'due' once expired!
  const snoozed = await handlers.watchout_item({action: 'snooze', query: '吃午饭', minutes: 20});
  assert.equal(snoozed.item.id, 'lunch_check');
  assert.equal(snoozed.item.due_state, 'snoozed');

  env.advanceMinutes(15); // 12:25 -> still snoozed
  let today = await handlers.watchout_today({});
  assert.equal(today.outline_items.find(i => i.id === 'lunch_check').due_state, 'snoozed');

  env.advanceMinutes(5); // 12:30 -> snooze_until <= now, automatically wakes back to 'due'!
  today = await handlers.watchout_today({});
  const woken = today.outline_items.find(i => i.id === 'lunch_check');
  assert.equal(woken.due_state, 'due');
  assert.equal(woken.status, 'pending');

  // Skip afternoon_water and verify include_completed: false filters out done & skipped
  await handlers.watchout_item({action: 'skip', id: 'afternoon_water'});
  const activeOnly = await handlers.watchout_today({include_completed: false});
  assert.ok(!activeOnly.outline_items.some(i => i.id === 'morning_stretch' || i.id === 'afternoon_water'));

  // Add temporary followup item ("扫车出门 -> 锁车还车")
  const added = await handlers.watchout_item({
    action: 'add',
    title: '锁车还车',
    kind: 'followup',
    tier: 'B',
    due_in_minutes: 30,
    trigger_event: '到公司',
    note: '早上扫了共享单车',
  });
  assert.match(added.item.id, /^wo_[0-9a-f]{12}$/);
  assert.equal(added.item.due_state, 'upcoming');
  assert.equal(added.item.trigger_event, '到公司');

  // Update temporary item
  const updated = await handlers.watchout_item({
    action: 'update',
    id: added.item.id,
    title: '确认锁好共享单车',
    tier: 'A',
  });
  assert.equal(updated.item.title, '确认锁好共享单车');
  assert.equal(updated.item.tier, 'A');

  // Outline items cannot be mutated via update or delete
  await expectCode(handlers.watchout_item({action: 'update', id: 'lunch_check', title: '改大纲'}), 'watchout_outline_readonly');
  await expectCode(handlers.watchout_item({action: 'delete', id: 'lunch_check'}), 'watchout_outline_readonly');

  // Set quiet mode for 30 minutes -> active before expiry, auto-restores to 'normal' after expiry!
  const quietRes = await handlers.watchout_item({action: 'set_mode', mode: 'quiet', minutes: 30, note: '开周会'});
  assert.equal(quietRes.mode.current, 'quiet');
  assert.equal(env.wt.dueNudge(), null); // Suppressed during quiet mode!

  env.advanceMinutes(31); // Quiet mode expired + temporary item due_at also reached!
  today = await handlers.watchout_today({});
  assert.equal(today.mode.current, 'normal');
  assert.equal(today.items.find(i => i.id === added.item.id).due_state, 'due');
  const nudge = env.wt.dueNudge();
  assert.ok(typeof nudge === 'string' && [...nudge].length <= 140);
  assert.match(nudge, /确认锁好共享单车/);

  // Delete temporary item, then undo_last restores it!
  await handlers.watchout_item({action: 'delete', id: added.item.id});
  assert.equal((await handlers.watchout_today({})).items.length, 0);

  const undoDel = await handlers.watchout_item({action: 'undo_last'});
  assert.match(undoDel.undone, /^delete:/);
  assert.equal((await handlers.watchout_today({})).items.length, 1);

  // Undo set_mode, update, add, skip, snooze, done all the way back to clean state
  for (let i = 0; i < 6; i++) await handlers.watchout_item({action: 'undo_last'});
  today = await handlers.watchout_today({});
  assert.equal(today.items.length, 0);
  assert.equal(today.outline_items.find(i => i.id === 'morning_stretch').due_state, 'overdue');
  await expectCode(handlers.watchout_item({action: 'undo_last'}), 'watchout_nothing_to_undo');
});

test('watchout_lesson CRUD, package whitelist validation, undo_last, and frontend-scoped one-time call_brief', async t => {
  const env = fixture(t, {clockMs: Date.parse('2026-12-12T12:15:00+08:00')});
  const {handlers} = env.wt;

  // Package validation
  await expectCode(handlers.watchout_lesson({
    action: 'add',
    trigger: '逛商城下单',
    advice: '核对收货城市',
    app_packages: ['not_a_package'],
  }), 'invalid_watchout_app_package');

  const added = await handlers.watchout_lesson({
    action: 'add',
    trigger: '逛商城/下单/买东西',
    advice: '核对默认收货城市是不是现住处',
    app_packages: ['com.taobao.taobao', 'com.jingdong.app.mall', 'com.taobao.taobao'],
    cooldown_minutes: 720,
  });
  assert.match(added.lesson.id, /^ls_[0-9a-f]{12}$/);
  assert.deepEqual(added.lesson.app_packages, ['com.taobao.taobao', 'com.jingdong.app.mall']);

  const second = await handlers.watchout_lesson({
    action: 'add',
    trigger: '点外卖',
    advice: '备注不要香菜',
    enabled: false,
  });
  assert.equal((await handlers.watchout_lesson({action: 'list'})).total, 2);
  assert.equal((await handlers.watchout_lesson({action: 'list', include_disabled: false})).total, 1);

  await handlers.watchout_lesson({action: 'update', id: added.lesson.id, cooldown_minutes: 360});
  assert.equal((await handlers.watchout_lesson({})).lessons[0].cooldown_minutes, 360);

  // Delete and undo_last restores deleted lesson
  await handlers.watchout_lesson({action: 'delete', id: added.lesson.id});
  assert.equal((await handlers.watchout_lesson({})).total, 1);
  await handlers.watchout_lesson({action: 'undo_last'});
  assert.equal((await handlers.watchout_lesson({})).total, 2);
  assert.equal(second.lesson.enabled, false);

  // Set a one-time call_brief targeted exclusively at 'sesame' with 5-minute TTL
  const briefRes = await handlers.watchout_lesson({
    action: 'set_call_brief',
    target_frontend: 'sesame',
    purpose: '午休时间到了，温柔问一下有没有吃午饭并顺手记一笔饮食',
    checklist_ids: ['lunch_check'],
    opening_hint: '先问忙完上午的事没有',
    ttl_minutes: 5,
  });
  assert.match(briefRes.call_brief.id, /^cb_[0-9a-f]{12}$/);

  // Non-target frontend ('claude_web') NEVER sees or consumes sesame's call_brief!
  const claudeSurface = env.wt.forFrontend('claude_web');
  const claudeToday = await claudeSurface.handlers.watchout_today({});
  assert.equal(claudeToday.call_brief, null);
  const claudeCtx = env.wt.contextBlock({frontend: 'claude_web'});
  assert.equal(claudeCtx.call_purpose, null);

  // Target frontend ('sesame') consumes it via contextBlock (or watchout_today) exactly once!
  const sesameCtx = env.wt.contextBlock({frontend: 'sesame'});
  assert.equal(sesameCtx.call_purpose.id, briefRes.call_brief.id);
  assert.match(sesameCtx.summary, /本次通话目的：午休时间到了/);
  assert.match(sesameCtx.summary, /情境教训：逛商城\/下单\/买东西→核对默认收货城市/);
  assert.ok([...sesameCtx.summary].length <= 360);

  // Second call from sesame gets null because it was already consumed
  const sesameSurface = env.wt.forFrontend('sesame');
  assert.equal((await sesameSurface.handlers.watchout_today({})).call_brief, null);

  // Expired brief is never returned
  await handlers.watchout_lesson({
    action: 'set_call_brief',
    target_frontend: 'any',
    purpose: '过期测试简报',
    ttl_minutes: 2,
  });
  env.advanceMinutes(3);
  assert.equal((await sesameSurface.handlers.watchout_today({})).call_brief, null);

  // clear_call_brief removes call_brief.json cleanly
  const cleared = await handlers.watchout_lesson({action: 'clear_call_brief'});
  assert.equal(cleared.cleared, true);
  assert.equal((await handlers.watchout_lesson({action: 'clear_call_brief'})).cleared, false);
});

test('contextBlock <= 360 chars and dueNudge <= 140 chars caps hold under heavy data and tier filtering', async t => {
  const env = fixture(t, {clockMs: Date.parse('2026-12-12T15:10:00+08:00')});
  const {handlers} = env.wt;

  // Mark morning_stretch & lunch_check done so ONLY C-tier afternoon_water (15:00) is 'due'
  await handlers.watchout_item({action: 'done', id: 'morning_stretch'});
  await handlers.watchout_item({action: 'done', id: 'lunch_check'});
  // C-tier outline item alone must NOT trigger dueNudge()!
  assert.equal(env.wt.dueNudge(), null);

  // Flood with many long items and lessons to verify strict 360 / 140 character caps
  const longTitle = '需要跟进的很长事项标题描述'.repeat(8);
  for (let i = 0; i < 8; i++) {
    await handlers.watchout_item({
      action: 'add',
      title: `${i}_${longTitle}`,
      tier: i % 2 === 0 ? 'A' : 'B',
      due_in_minutes: 1,
      trigger_event: '到达目的地之后确认',
    });
    await handlers.watchout_lesson({
      action: 'add',
      trigger: `高频触发情境编号${i}_` + '情境'.repeat(20),
      advice: `对应的提醒建议编号${i}_` + '建议'.repeat(30),
    });
  }
  await handlers.watchout_lesson({
    action: 'set_call_brief',
    target_frontend: 'any',
    purpose: '非常详细的通话目的说明'.repeat(20),
    opening_hint: '开场轻声打招呼'.repeat(10),
    ttl_minutes: 10,
  });
  env.advanceMinutes(2);

  const block = env.wt.contextBlock({frontend: 'chatgpt_web'});
  assert.ok([...block.summary].length <= 360, `summary length ${[...block.summary].length} exceeded 360`);
  const nudge = env.wt.dueNudge();
  assert.ok(typeof nudge === 'string' && [...nudge].length <= 140, `nudge length ${[...(nudge ?? '')].length} exceeded 140`);
});

test('symlinked files in watchout_dir are refused on read and atomic write', async t => {
  const env = fixture(t);
  const outside = mkdtempSync(join(tmpdir(), 'watchout-outside-'));
  t.after(() => rmSync(outside, {recursive: true, force: true}));
  const secretFile = join(outside, 'secret.json');
  writeFileSync(secretFile, JSON.stringify({format: 'watchout-lessons-v1', items: []}));
  try {
    symlinkSync(secretFile, join(env.watchoutDir, 'lessons.json'));
  } catch (error) {
    if (error.code === 'EPERM') {
      t.skip('Windows symlink privilege not enabled in this environment');
      return;
    }
    throw error;
  }
  await expectCode(env.wt.handlers.watchout_lesson({action: 'list'}), 'watchout_path_forbidden');
  await expectCode(env.wt.handlers.watchout_lesson({action: 'add', trigger: '测试', advice: '拦截符号链接写入'}), 'watchout_path_forbidden');
});

const SYNTHETIC_DAILY_OUTLINE_V1 = {
  schema: 'watchout.daily_outline.v1',
  updated_at: '2026-12-12T08:00:00+08:00',
  main_line: '每日活力热身与周期运动训练计划（通用合成测试数据）',
  caps: {daily_calls: 2},
  anchors: {
    W: {fallback: {weekday: '08:00', weekend: '09:30'}},
    N: {weekday: '12:00', weekend: 'W+4h'},
    B: {fixed: '23:30'},
  },
  progressions: {
    core: {
      title: '核心稳定训练进阶',
      stages: [
        {name: '第一档：基础激活', detail: '平板支撑 3x20 秒 + 臀桥 3x10'},
        {name: '第二档：耐力进阶', detail: '平板支撑 3x40 秒 + 单腿臀桥 3x10'},
        {name: '第三档：动态控制', detail: '死虫式 3x12 + 侧桥 3x30 秒'},
      ],
      advance_when: '连续两周轻松达标且次日无明显疲劳',
      regress_when: '训练后 24 小时酸胀明显加重则退回上一档',
    },
  },
  quad_progression: {
    title: '下肢力量进阶',
    stages: ['入门静蹲 3x20 秒', '标准静蹲 3x40 秒'],
    advance_when: '动作平稳无晃动',
    regress_when: '24 小时恢复不佳则退回上一档',
  },
  red_flags_escalate_to_call: [
    '运动中突发剧烈刺痛立刻停止训练',
    '出现异常头晕或胸闷立即休息',
  ],
  nodes: [
    {
      id: 'morning_warmup',
      kind: 'routine',
      title: '晨间关节热身激活',
      at: 'W+15m',
      max_level: 'voice',
      category: 'routine',
      sub_items: ['肩绕环 10 次', '猫牛式伸展 8 次'],
    },
    {
      id: 'midday_walk',
      kind: 'timed',
      title: '午间散步与放松拉伸',
      at: 'N+20m',
      max_level: 'text',
      category: 'routine',
    },
    {
      id: 'core_strength',
      kind: 'checklist',
      title: '核心与下肢力量菜单',
      days: ['Mon', 'THU'],
      window: ['18:30', '21:00'],
      max_level: 'voice',
      category: 'training',
      progression_key: 'core',
      items: ['热身慢跑 5 分钟', '按当前核心档位完成主训', '训练后泡沫轴放松'],
    },
    {
      id: 'swim_session',
      kind: 'checklist',
      title: '泳池有氧游泳训练',
      days: ['tue', 'sat'],
      window: ['19:00', '20:30'],
      max_level: 'voice',
      category: 'exercise',
      progression_key: 'quad',
    },
    {
      id: 'weekly_review',
      kind: 'checklist',
      title: '周日运动指标复盘',
      at: 'sun 21:00',
      max_level: 'call',
      category: 'review',
    },
    {
      id: 'bedtime_stretch',
      kind: 'routine',
      title: '睡前呼吸放松',
      at: 'B+0',
      max_level: 'call',
      category: 'sleep',
    },
    {
      id: 'desk_timer',
      kind: 'timer',
      title: '久坐起身活动计时器',
      interval_minutes: 45,
      max_level: 'text',
    },
    {
      id: 'gear_lesson',
      kind: 'context_lesson',
      trigger: '出门去泳池前',
      advice: '检查泳镜毛巾和水壶是否装包',
      max_level: 'text',
    },
  ],
};

test('watchout.daily_outline dynamic anchors: weekday vs weekend defaults, wake shift on W+15m and weekend W+4h, and undo_last', async t => {
  // 2026-12-14 is Monday (weekday); 2026-12-12 is Saturday (weekend).
  const env = fixture(t, {withOutline: false, clockMs: Date.parse('2026-12-14T08:30:00+08:00')});
  writeFileSync(join(env.watchoutDir, 'outline.json'), JSON.stringify(SYNTHETIC_DAILY_OUTLINE_V1, null, 2));
  const {handlers} = env.wt;

  // 1. Weekday fallback before wake: W=08:00, N=12:00, B=23:30 -> morning_warmup=08:15, midday_walk=12:20
  let mon = await handlers.watchout_today({});
  assert.equal(mon.date, '2026-12-14');
  assert.equal(mon.weekday, 'mon');
  assert.equal(mon.outline_schema, 'watchout.daily_outline.v1');
  assert.deepEqual(mon.anchors, {
    W: {time: '08:00', source: 'fallback'},
    N: {time: '12:00', source: 'schedule'},
    B: {time: '23:30', source: 'fixed'},
  });
  assert.equal(mon.outline_items.find(i => i.id === 'morning_warmup').time, '08:15');
  assert.equal(mon.outline_items.find(i => i.id === 'morning_warmup').due_state, 'due');
  assert.equal(mon.outline_items.find(i => i.id === 'midday_walk').time, '12:20');
  assert.equal(mon.outline_items.find(i => i.id === 'bedtime_stretch').time, '23:30');
  assert.equal(mon.outline_items.find(i => i.id === 'bedtime_stretch').tier, 'A');
  assert.equal(mon.outline_items.find(i => i.id === 'midday_walk').tier, 'C');
  assert.equal(mon.red_flags.length, 2);
  // Non-timed timer / context_lesson stay in rules, not in outline_items
  assert.equal(mon.rules.length, 2);
  assert.ok(!mon.outline_items.some(i => i.id === 'desk_timer' || i.id === 'gear_lesson'));

  // Trigger wake at 08:40 on Monday -> W shifts to 08:40, morning_warmup shifts to 08:55 (now upcoming at 08:30!), weekday N stays 12:00
  const monWake = await handlers.watchout_item({action: 'wake', time: '08:40'});
  assert.equal(monWake.wake_at, '08:40');
  assert.equal(monWake.anchors.W.time, '08:40');
  assert.equal(monWake.anchors.W.source, 'wake');
  assert.equal(monWake.anchors.N.time, '12:00');
  assert.equal(monWake.outline_items.find(i => i.id === 'morning_warmup').time, '08:55');
  assert.equal(monWake.outline_items.find(i => i.id === 'morning_warmup').due_state, 'upcoming');

  // 2. Weekend fallback before wake (Saturday 2026-12-12): W=09:30, N=W+4h=13:30 -> morning_warmup=09:45, midday_walk=13:50
  env.setClock('2026-12-12T10:20:00+08:00');
  let sat = await handlers.watchout_today({});
  assert.equal(sat.date, '2026-12-12');
  assert.equal(sat.weekday, 'sat');
  assert.deepEqual(sat.anchors, {
    W: {time: '09:30', source: 'fallback'},
    N: {time: '13:30', source: 'schedule'},
    B: {time: '23:30', source: 'fixed'},
  });
  assert.equal(sat.outline_items.find(i => i.id === 'morning_warmup').time, '09:45');
  assert.equal(sat.outline_items.find(i => i.id === 'midday_walk').time, '13:50');

  // Trigger wake on Saturday without explicit time (defaults to current local time 10:20) -> W=10:20, W+15m=10:35, N=W+4h=14:20, N+20m=14:40
  const satWake = await handlers.watchout_item({action: 'wake', note: '周末自然醒'});
  assert.equal(satWake.wake_at, '10:20');
  assert.equal(satWake.anchors.W.time, '10:20');
  assert.equal(satWake.anchors.N.time, '14:20');
  assert.equal(satWake.outline_items.find(i => i.id === 'morning_warmup').time, '10:35');
  assert.equal(satWake.outline_items.find(i => i.id === 'midday_walk').time, '14:40');

  // undo_last reverts wake back to weekend fallback
  await handlers.watchout_item({action: 'undo_last'});
  sat = await handlers.watchout_today({});
  assert.equal(sat.wake_at, null);
  assert.equal(sat.anchors.W.time, '09:30');
  assert.equal(sat.anchors.N.time, '13:30');
});

test('days weekday schedule filtering, sub_items normalization, and "sun 21:00" inline day parsing (v0 schema compat)', async t => {
  const env = fixture(t, {withOutline: false, clockMs: Date.parse('2026-12-14T19:00:00+08:00')});
  writeFileSync(join(env.watchoutDir, 'outline.json'), JSON.stringify({
    ...SYNTHETIC_DAILY_OUTLINE_V1,
    schema: 'watchout.daily_outline.v0',
  }, null, 2));
  const {handlers} = env.wt;

  // Monday 2026-12-14: sees core_strength, does NOT see swim_session or weekly_review
  const mon = await handlers.watchout_today({date: '2026-12-14'});
  assert.equal(mon.weekday, 'mon');
  assert.deepEqual(mon.outline_items.map(i => i.id), [
    'morning_warmup',
    'midday_walk',
    'core_strength',
    'bedtime_stretch',
  ]);
  const coreItem = mon.outline_items.find(i => i.id === 'core_strength');
  assert.equal(coreItem.time, '18:30');
  assert.equal(coreItem.window_end, '21:00');
  assert.equal(coreItem.due_state, 'due');
  assert.equal(coreItem.sub_items.length, 3);

  // Tuesday 2026-12-15: sees swim_session, does NOT see core_strength or weekly_review
  const tue = await handlers.watchout_today({date: '2026-12-15'});
  assert.equal(tue.weekday, 'tue');
  assert.deepEqual(tue.outline_items.map(i => i.id), [
    'morning_warmup',
    'midday_walk',
    'swim_session',
    'bedtime_stretch',
  ]);

  // Wednesday 2026-12-16: only daily routines
  const wed = await handlers.watchout_today({date: '2026-12-16'});
  assert.equal(wed.weekday, 'wed');
  assert.deepEqual(wed.outline_items.map(i => i.id), [
    'morning_warmup',
    'midday_walk',
    'bedtime_stretch',
  ]);

  // Sunday 2026-12-13: "sun 21:00" weekly_review appears ONLY on Sunday with time 21:00 and tier A (from max_level: call)
  const sun = await handlers.watchout_today({date: '2026-12-13'});
  assert.equal(sun.weekday, 'sun');
  assert.deepEqual(sun.outline_items.map(i => i.id), [
    'morning_warmup',
    'midday_walk',
    'weekly_review',
    'bedtime_stretch',
  ]);
  const reviewItem = sun.outline_items.find(i => i.id === 'weekly_review');
  assert.equal(reviewItem.time, '21:00');
  assert.deepEqual(reviewItem.days, ['sun']);
  assert.equal(reviewItem.tier, 'A');
});

test('log_metric: direct value, delta accumulation, 3-day consecutive threshold metric_alerts, and Sunday 7-day weekly_metrics', async t => {
  const env = fixture(t, {withOutline: false, clockMs: Date.parse('2026-12-09T20:00:00+08:00')});
  writeFileSync(join(env.watchoutDir, 'outline.json'), JSON.stringify(SYNTHETIC_DAILY_OUTLINE_V1, null, 2));
  const {handlers} = env.wt;

  // Baseline day (Wednesday 2026-12-09): normal warmup_minutes = 18 (<= 30) and delta accumulation on stretch_count
  await handlers.watchout_item({action: 'log_metric', date: '2026-12-09', metric: 'warmup_minutes', value: 18, note: '热身顺畅'});
  await handlers.watchout_item({action: 'log_metric', date: '2026-12-09', metric: 'stretch_count', delta: 1});
  await handlers.watchout_item({action: 'log_metric', date: '2026-12-09', metric: 'stretch_count', delta: 1});
  const thirdStretch = await handlers.watchout_item({action: 'log_metric', date: '2026-12-09', metric: 'stretch_count', delta: 2});
  assert.equal(thirdStretch.entry.value, 4);

  // Undo last delta restores stretch_count from 4 back to 2
  await handlers.watchout_item({action: 'undo_last', date: '2026-12-09'});
  let wedToday = await handlers.watchout_today({date: '2026-12-09'});
  assert.equal(wedToday.metrics_today.stretch_count.value, 2);
  assert.equal(wedToday.metrics_today.warmup_minutes.value, 18);
  assert.equal(wedToday.weekly_metrics, undefined); // Not Sunday and include_weekly not passed
  assert.deepEqual(wedToday.metric_alerts, []);

  // Log 3 consecutive rising days > 30 across Fri (12-11), Sat (12-12), Sun (12-13)
  await handlers.watchout_item({action: 'log_metric', date: '2026-12-11', metric: 'warmup_minutes', value: 32});
  await handlers.watchout_item({action: 'log_metric', date: '2026-12-11', metric: 'stretch_count', delta: 3});
  await handlers.watchout_item({action: 'log_metric', date: '2026-12-12', metric: 'warmup_minutes', value: 38});
  assert.deepEqual((await handlers.watchout_today({date: '2026-12-12'})).metric_alerts, []); // Only 2 consecutive days so far

  env.setClock('2026-12-13T20:30:00+08:00'); // Sunday 2026-12-13
  await handlers.watchout_item({action: 'log_metric', metric: 'warmup_minutes', value: 44});
  await handlers.watchout_item({action: 'log_metric', metric: 'stretch_count', delta: 4});

  // On Sunday, weekly_metrics is attached automatically, and 3-day > 30 rising streak triggers metric_alerts!
  const sunToday = await handlers.watchout_today({});
  assert.equal(sunToday.weekday, 'sun');
  assert.equal(sunToday.metric_alerts.length, 1);
  assert.equal(sunToday.metric_alerts[0].metric, 'warmup_minutes');
  assert.equal(sunToday.metric_alerts[0].consecutive_days, 3);
  assert.equal(sunToday.metric_alerts[0].rising, true);
  assert.deepEqual(sunToday.metric_alerts[0].values, [32, 38, 44]);

  assert.ok(sunToday.weekly_metrics);
  assert.equal(sunToday.weekly_metrics.window_start, '2026-12-07');
  assert.equal(sunToday.weekly_metrics.window_end, '2026-12-13');
  // warmup_minutes recorded on 4 days: 18 + 32 + 38 + 44 = 132, average = 33
  assert.deepEqual(sunToday.weekly_metrics.metrics.warmup_minutes.recorded_days, 4);
  assert.deepEqual(sunToday.weekly_metrics.metrics.warmup_minutes.sum, 132);
  assert.deepEqual(sunToday.weekly_metrics.metrics.warmup_minutes.average, 33);
  // stretch_count recorded on 3 days: 2 + 3 + 4 = 9, average = 3
  assert.deepEqual(sunToday.weekly_metrics.metrics.stretch_count.recorded_days, 3);
  assert.deepEqual(sunToday.weekly_metrics.metrics.stretch_count.sum, 9);
  assert.deepEqual(sunToday.weekly_metrics.metrics.stretch_count.average, 3);

  // Non-Sunday can also request weekly_metrics explicitly with include_weekly: true
  const satWeekly = await handlers.watchout_today({date: '2026-12-12', include_weekly: true});
  assert.ok(satWeekly.weekly_metrics);
  assert.equal(satWeekly.weekly_metrics.metrics.warmup_minutes.recorded_days, 3);

  // contextBlock includes metric_alerts in summary while staying strictly <= 360 chars
  const ctx = env.wt.contextBlock({frontend: 'sesame'});
  assert.equal(ctx.metric_alerts.length, 1);
  assert.match(ctx.summary, /指标预警：.*warmup_minutes/);
  assert.ok([...ctx.summary].length <= 360);
});

test('set_stage: manual advance & regress, cross-day persistence in state.json, quad_progression compat, and undo_last', async t => {
  const env = fixture(t, {withOutline: false, clockMs: Date.parse('2026-12-14T19:00:00+08:00')});
  writeFileSync(join(env.watchoutDir, 'outline.json'), JSON.stringify(SYNTHETIC_DAILY_OUTLINE_V1, null, 2));
  const {handlers} = env.wt;

  // Initial state on Monday 2026-12-14: both core and legacy quad_progression start at stage 0
  let mon = await handlers.watchout_today({});
  assert.equal(mon.progressions.core.stage_index, 0);
  assert.equal(mon.progressions.core.stage_name, '第一档：基础激活');
  assert.equal(mon.progressions.quad.stage_index, 0);
  assert.equal(mon.progressions.quad.stage_name, '入门静蹲 3x20 秒');
  assert.equal(mon.outline_items.find(i => i.id === 'core_strength').progression.stage_index, 0);

  // Advance core stage 0 -> 1
  const adv1 = await handlers.watchout_item({
    action: 'set_stage',
    stage_key: 'core',
    direction: 'advance',
    note: '连续两周轻松完成第一档',
  });
  assert.equal(adv1.previous_index, 0);
  assert.equal(adv1.stage_index, 1);
  assert.equal(adv1.progression.stage_name, '第二档：耐力进阶');

  // Advance core stage 1 -> 2, and advance quad stage 0 -> 1 via explicit stage_index
  await handlers.watchout_item({action: 'set_stage', stage_key: 'core', direction: 'advance'});
  await handlers.watchout_item({action: 'set_stage', stage_key: 'quad', stage_index: 1});
  await expectCode(handlers.watchout_item({action: 'set_stage', stage_key: 'core', stage_index: 9}), 'invalid_watchout_stage_index');
  await expectCode(handlers.watchout_item({action: 'set_stage', stage_key: 'unknown_prog', direction: 'advance'}), 'watchout_stage_not_found');

  // Verify persistence in state.json across days: jump to Thursday 2026-12-17
  env.setClock('2026-12-17T19:00:00+08:00');
  let thu = await handlers.watchout_today({});
  assert.equal(thu.weekday, 'thu');
  assert.equal(thu.progressions.core.stage_index, 2);
  assert.equal(thu.progressions.quad.stage_index, 1);
  const thuCoreItem = thu.outline_items.find(i => i.id === 'core_strength');
  assert.equal(thuCoreItem.progression.stage_index, 2);
  assert.equal(thuCoreItem.progression.stage_name, '第三档：动态控制');

  // Regress core stage 2 -> 1 due to 24h post-training fatigue rule
  const reg = await handlers.watchout_item({
    action: 'set_stage',
    stage_key: 'core',
    direction: 'regress',
    note: '训练后 24 小时酸胀明显，按规则退回上一档',
  });
  assert.equal(reg.previous_index, 2);
  assert.equal(reg.stage_index, 1);
  assert.equal(reg.progression.stage_name, '第二档：耐力进阶');

  // Verify state.json format & history on disk, and undo_last restores stage 1 -> 2
  const stateOnDisk = JSON.parse(readFileSync(join(env.watchoutDir, 'state.json'), 'utf8'));
  assert.equal(stateOnDisk.format, 'watchout-state-v1');
  assert.equal(stateOnDisk.stages.core.index, 1);
  assert.equal(stateOnDisk.history.length, 4);

  await handlers.watchout_item({action: 'undo_last'});
  thu = await handlers.watchout_today({});
  assert.equal(thu.progressions.core.stage_index, 2);
});

test('WATCHOUT_TOOLS schemas use single-string JSON Schema types and handlers tolerate Sesame empty optional arguments', async t => {
  for (const tool of WATCHOUT_TOOLS) {
    for (const [propName, propSchema] of Object.entries(tool.inputSchema.properties)) {
      assert.equal(
        Array.isArray(propSchema.type),
        false,
        `${tool.name}.${propName} must not use union array type in inputSchema`,
      );
    }
  }

  const env = fixture(t, {clockMs: Date.parse('2026-12-14T10:00:00+08:00')});
  const {handlers} = createWatchoutTools({stateDir: env.stateDir, now: () => Date.parse('2026-12-14T10:00:00+08:00')});

  const todayView = await handlers.watchout_today({date: '', include_completed: null, include_weekly: null});
  assert.equal(todayView.date, '2026-12-14');

  const added = await handlers.watchout_item({
    action: 'add',
    id: '',
    query: '',
    title: '买护手霜放工位',
    due_at: '',
    trigger_event: '',
    note: '',
    minutes: null,
    due_in_minutes: null,
    mode: '',
    time: '',
  });
  assert.equal(added.action, 'add');
  assert.match(added.item.id, /^wo_/);

  const undone = await handlers.watchout_item({
    action: 'undo_last',
    id: '',
    title: '',
    note: '',
  });
  assert.equal(undone.action, 'undo_last');

  const lesson = await handlers.watchout_lesson({
    action: 'add',
    id: '',
    trigger: '淘宝下单前',
    advice: '核对收货地址是不是家里还是公司',
    app_packages: [],
    time: '',
    days: [],
    opening_hint: '',
    purpose: '',
  });
  assert.equal(lesson.action, 'add');
  assert.equal(lesson.lesson.time, null);
  assert.equal(lesson.lesson.days, null);
  const sesameEmptyScheduled = await handlers.watchout_lesson({
    action: 'add',
    trigger: '测试',
    advice: '建议',
    time: '',
    days: [],
  });
  assert.equal(sesameEmptyScheduled.lesson.time, null);
  assert.equal(sesameEmptyScheduled.lesson.days, null);
  await handlers.watchout_lesson({action: 'delete', id: sesameEmptyScheduled.lesson.id});
  const lessons = await handlers.watchout_lesson({
    action: 'list',
    id: '',
    trigger: '',
    advice: '',
    opening_hint: '',
    purpose: '',
  });
  assert.equal(lessons.lessons.length, 1);

  // Verify include_plan: graceful null when plan.md absent, full markdown + coach_guide when plan.md present, symlink refused
  const withoutPlan = await handlers.watchout_today({include_plan: true});
  assert.equal(withoutPlan.plan_available, false);
  assert.equal(withoutPlan.plan_markdown, null);
  assert.deepEqual(withoutPlan.coach_guide, WATCHOUT_COACH_GUIDE);

  const syntheticPlan = '# 每日基础活动度与核心训练计划\n\n## 早间热身\n1. 肩颈轻柔环绕 x8（慢速不耸肩）\n2. 侧平板支撑 20 秒/侧\n';
  writeFileSync(join(env.watchoutDir, 'plan.md'), '\uFEFF' + syntheticPlan, 'utf8');

  const summaryOnly = await handlers.watchout_today({include_plan: null});
  assert.equal(summaryOnly.plan_available, true);
  assert.equal(summaryOnly.plan_markdown, undefined);
  assert.match(summaryOnly.coach_hint, /include_plan=true/);

  const withPlan = await handlers.watchout_today({include_plan: true});
  assert.equal(withPlan.plan_available, true);
  assert.equal(withPlan.plan_markdown, syntheticPlan.trim());
  assert.equal(withPlan.coach_guide.mode, 'full_duplex_voice_coach');
  assert.equal(withPlan.coach_guide.rules.length, 4);
});

test('watchout_lesson lightweight periodic time/days, active_lessons projection in watchout_today, clear & undo_last', async t => {
  // 2026-12-14 is Monday (weekday); 2026-12-12 is Saturday (weekend).
  const env = fixture(t, {withOutline: false, clockMs: Date.parse('2026-12-14T08:10:00+08:00')});
  writeFileSync(join(env.watchoutDir, 'outline.json'), JSON.stringify(SYNTHETIC_DAILY_OUTLINE_V1, null, 2));
  // Legacy lessons.json entry without time/days fields remains compatible (defaults to null)
  writeFileSync(join(env.watchoutDir, 'lessons.json'), JSON.stringify({
    format: 'watchout-lessons-v1',
    updated_at: '2026-12-12T08:00:00+08:00',
    items: [
      {
        id: 'ls_legacy01',
        trigger: '打开购物软件',
        advice: '先看清单再下单',
        app_packages: ['com.taobao.taobao'],
        cooldown_minutes: 720,
        enabled: true,
      },
    ],
    history: [],
  }, null, 2));
  const {handlers} = env.wt;

  // Input validation for invalid time & days
  await expectCode(handlers.watchout_lesson({
    action: 'add',
    trigger: '打卡',
    advice: '领积分',
    time: '25:00',
  }), 'invalid_watchout_lesson_time');
  await expectCode(handlers.watchout_lesson({
    action: 'add',
    trigger: '打卡',
    advice: '领积分',
    time: 'bad+10m',
  }), 'invalid_watchout_lesson_time');
  await expectCode(handlers.watchout_lesson({
    action: 'add',
    trigger: '打卡',
    advice: '领积分',
    time: '09:20',
    days: ['funday'],
  }), 'invalid_watchout_lesson_days');

  // Add fixed-time weekday lesson & relative-anchor daily lesson & disabled lesson
  const checkin = await handlers.watchout_lesson({
    action: 'add',
    trigger: '每日早间打卡领积分',
    advice: '顺手点一下签到领积分',
    time: '09:20',
    days: ['Weekday'],
  });
  assert.equal(checkin.lesson.time, '09:20');
  assert.deepEqual(checkin.lesson.days, ['weekday']);

  const wakeLesson = await handlers.watchout_lesson({
    action: 'add',
    trigger: '起床后三十分钟喝温水',
    advice: '倒一杯温水慢慢喝',
    time: 'W+30m',
  });
  assert.equal(wakeLesson.lesson.time, 'W+30m');
  assert.equal(wakeLesson.lesson.days, null);

  await handlers.watchout_lesson({
    action: 'add',
    trigger: '已禁用提醒',
    advice: '不应出现在 active_lessons',
    time: '11:00',
    enabled: false,
  });

  // Weekday (Monday 2026-12-14) before wake: W=08:00 -> W+30m=08:30, weekday lesson applies_today=true
  let mon = await handlers.watchout_today({});
  assert.equal(mon.weekday, 'mon');
  assert.equal(mon.active_lessons.length, 3);
  const monLegacy = mon.active_lessons.find(l => l.id === 'ls_legacy01');
  assert.deepEqual(monLegacy, {
    id: 'ls_legacy01',
    trigger: '打开购物软件',
    advice: '先看清单再下单',
    app_packages: ['com.taobao.taobao'],
    cooldown_minutes: 720,
    time: null,
    resolved_time: null,
    days: null,
    applies_today: true,
  });
  const monCheckin = mon.active_lessons.find(l => l.id === checkin.lesson.id);
  assert.equal(monCheckin.time, '09:20');
  assert.equal(monCheckin.resolved_time, '09:20');
  assert.deepEqual(monCheckin.days, ['weekday']);
  assert.equal(monCheckin.applies_today, true);
  const monWake = mon.active_lessons.find(l => l.id === wakeLesson.lesson.id);
  assert.equal(monWake.time, 'W+30m');
  assert.equal(monWake.resolved_time, '08:30');
  assert.equal(monWake.days, null);
  assert.equal(monWake.applies_today, true);

  // Trigger wake at 08:40 on Monday -> W+30m shifts in sync to 09:10!
  await handlers.watchout_item({action: 'wake', time: '08:40'});
  mon = await handlers.watchout_today({});
  assert.equal(mon.active_lessons.find(l => l.id === wakeLesson.lesson.id).resolved_time, '09:10');

  // Weekend (Saturday 2026-12-12): W fallback is 09:30 -> W+30m=10:00, weekday lesson applies_today=false
  const sat = await handlers.watchout_today({date: '2026-12-12'});
  assert.equal(sat.weekday, 'sat');
  const satCheckin = sat.active_lessons.find(l => l.id === checkin.lesson.id);
  assert.equal(satCheckin.resolved_time, '09:20');
  assert.equal(satCheckin.applies_today, false);
  const satWake = sat.active_lessons.find(l => l.id === wakeLesson.lesson.id);
  assert.equal(satWake.resolved_time, '10:00');
  assert.equal(satWake.applies_today, true);

  // Update with time: '' and days: [] clears schedule fields, and undo_last restores them cleanly
  const cleared = await handlers.watchout_lesson({
    action: 'update',
    id: checkin.lesson.id,
    time: '',
    days: [],
  });
  assert.equal(cleared.lesson.time, null);
  assert.equal(cleared.lesson.days, null);
  let afterClear = await handlers.watchout_today({});
  assert.equal(afterClear.active_lessons.find(l => l.id === checkin.lesson.id).time, null);
  assert.equal(afterClear.active_lessons.find(l => l.id === checkin.lesson.id).resolved_time, null);
  assert.equal(afterClear.active_lessons.find(l => l.id === checkin.lesson.id).days, null);

  await handlers.watchout_lesson({action: 'undo_last'});
  const afterUndo = await handlers.watchout_today({});
  const restored = afterUndo.active_lessons.find(l => l.id === checkin.lesson.id);
  assert.equal(restored.time, '09:20');
  assert.equal(restored.resolved_time, '09:20');
  assert.deepEqual(restored.days, ['weekday']);
  assert.equal(restored.applies_today, true);

  // Update with time: null / days: null also clears cleanly, and unknown anchor resolves to null gracefully
  const nullCleared = await handlers.watchout_lesson({
    action: 'update',
    id: checkin.lesson.id,
    time: null,
    days: null,
  });
  assert.equal(nullCleared.lesson.time, null);
  assert.equal(nullCleared.lesson.days, null);
  const customAnchor = await handlers.watchout_lesson({
    action: 'add',
    trigger: '未知锚点测试',
    advice: '降级返回 null 不报错',
    time: 'X+10m',
    days: ['mon', 'wed', 'fri'],
  });
  const finalMon = await handlers.watchout_today({});
  const monCustom = finalMon.active_lessons.find(l => l.id === customAnchor.lesson.id);
  assert.equal(monCustom.time, 'X+10m');
  assert.equal(monCustom.resolved_time, null);
  assert.deepEqual(monCustom.days, ['mon', 'wed', 'fri']);
  assert.equal(monCustom.applies_today, true);
});


