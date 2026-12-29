import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {
  WATCHOUT_APP_PACKAGE_ALIASES,
  WATCHOUT_COACH_GUIDE,
  WATCHOUT_LESSON_CATEGORIES,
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
    ['watchout_plan', 'i.write'],
    ['weight_trend', 'i.read'],
    ['weight_log', 'i.write'],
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
  const checkSchemaTypes = (schema, pathLabel) => {
    if (!schema || typeof schema !== 'object') return;
    if (Object.hasOwn(schema, 'type')) {
      assert.equal(Array.isArray(schema.type), false, `${pathLabel} must not use union array type in inputSchema`);
    }
    if (schema.properties) {
      for (const [key, prop] of Object.entries(schema.properties)) {
        checkSchemaTypes(prop, `${pathLabel}.${key}`);
      }
    }
    if (schema.items) checkSchemaTypes(schema.items, `${pathLabel}[]`);
  };
  for (const tool of WATCHOUT_TOOLS) {
    checkSchemaTypes(tool.inputSchema, tool.name);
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
  assert.equal(withPlan.coach_guide.rules.length, 5);
  assert.match(withPlan.coach_guide.rules.join('\n'), /workout_start/);
  assert.match(withPlan.coach_guide.rules.join('\n'), /workout_advance/);
  assert.match(withPlan.coach_guide.rules.join('\n'), /workout_adjust/);
  assert.match(withPlan.coach_guide.rules.join('\n'), /call_timer/);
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
    category: 'reminder',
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

test('watchout_lesson categories, Chinese app_names aliases, trigger auto-mapping, and update semantics', async t => {
  assert.deepEqual(WATCHOUT_LESSON_CATEGORIES, ['reminder', 'food_blacklist', 'food_whitelist', 'experience']);
  assert.deepEqual(WATCHOUT_APP_PACKAGE_ALIASES['淘宝'], ['com.taobao.taobao', 'com.tmall.wireless']);
  assert.deepEqual(WATCHOUT_APP_PACKAGE_ALIASES['12306'], ['com.MobileTicket']);

  const env = fixture(t, {clockMs: Date.parse('2026-12-14T11:30:00+08:00')});
  const {handlers} = env.wt;

  // Invalid category fails closed
  await expectCode(handlers.watchout_lesson({
    action: 'add',
    trigger: '测试',
    advice: '测试建议',
    category: 'unknown_cat',
  }), 'invalid_watchout_lesson_category');

  // Invalid app_names fails closed
  await expectCode(handlers.watchout_lesson({
    action: 'add',
    trigger: '测试',
    advice: '测试建议',
    app_names: [''],
  }), 'invalid_watchout_app_name');

  // 1. app_names resolves Chinese aliases + direct valid package names + substring match, deduped & capped at 10
  const byNames = await handlers.watchout_lesson({
    action: 'add',
    category: 'experience',
    trigger: '出行买票下单前',
    advice: '核对车站与身份证',
    app_names: ['12306', '携程APP', '小红书', 'com.custom.travel', 'com.xingin.xhs'],
  });
  assert.equal(byNames.lesson.category, 'experience');
  assert.deepEqual(byNames.lesson.app_packages, ['com.MobileTicket', 'ctrip.android.view', 'com.xingin.xhs', 'com.custom.travel']);

  // 2. Trigger auto-detection when app_packages/app_names omitted & time is null
  const taobaoAuto = await handlers.watchout_lesson({
    action: 'add',
    trigger: '逛淘宝下单',
    advice: '核对收货城市',
  });
  assert.equal(taobaoAuto.lesson.category, 'reminder');
  assert.deepEqual(taobaoAuto.lesson.app_packages, ['com.taobao.taobao', 'com.tmall.wireless']);

  // "点美团外卖" matches 美团 packages without pulling in me.ele from "外卖"
  const meituanAuto = await handlers.watchout_lesson({
    action: 'add',
    trigger: '点美团外卖',
    advice: '备注少油少盐',
  });
  assert.deepEqual(meituanAuto.lesson.app_packages, ['com.sankuai.meituan', 'com.sankuai.meituan.takeoutnew']);

  // "淘宝闪购" matches me.ele without pulling in com.taobao.taobao from "淘宝"
  const shangouAuto = await handlers.watchout_lesson({
    action: 'add',
    trigger: '用淘宝闪购买水果',
    advice: '检查满减',
  });
  assert.deepEqual(shangouAuto.lesson.app_packages, ['me.ele']);

  // 3. food_blacklist / food_whitelist default to takeaway packages when no app alias in trigger & time is null
  const foodBlacklist = await handlers.watchout_lesson({
    action: 'add',
    category: 'food_blacklist',
    trigger: '晚饭忌重辣',
    advice: '肠胃敏感期别点麻辣烫',
  });
  assert.deepEqual(foodBlacklist.lesson.app_packages, ['com.sankuai.meituan', 'com.sankuai.meituan.takeoutnew', 'me.ele']);

  const foodWhitelist = await handlers.watchout_lesson({
    action: 'add',
    category: 'food_whitelist',
    trigger: '清淡加餐推荐',
    advice: '蒸蛋、粥、白灼青菜',
  });
  assert.deepEqual(foodWhitelist.lesson.app_packages, ['com.sankuai.meituan', 'com.sankuai.meituan.takeoutnew', 'me.ele']);

  // Scheduled time suppresses auto-binding, and explicit app_packages: [] is respected even with trigger keywords
  const timedFood = await handlers.watchout_lesson({
    action: 'add',
    category: 'food_blacklist',
    trigger: '点美团外卖别喝冰饮',
    advice: '选温热饮品',
    time: '12:00',
  });
  assert.deepEqual(timedFood.lesson.app_packages, []);

  const explicitEmpty = await handlers.watchout_lesson({
    action: 'add',
    category: 'food_blacklist',
    trigger: '逛淘宝买零食',
    advice: '少吃高糖零食',
    app_packages: [],
  });
  assert.deepEqual(explicitEmpty.lesson.app_packages, []);

  // Cap at 10 packages when merging many aliases
  const capped = await handlers.watchout_lesson({
    action: 'add',
    trigger: '多平台比价',
    advice: '看清运费险',
    app_names: ['淘宝', '外卖', '京东', '拼多多', '盒马', '叮咚', '山姆', '闲鱼', '支付宝', '微信'],
  });
  assert.equal(capped.lesson.app_packages.length, 10);

  // 4. Update category, replace via app_names, merge app_packages + app_names, ignore empty app_names: [], clear via app_packages: []
  const upd1 = await handlers.watchout_lesson({
    action: 'update',
    id: explicitEmpty.lesson.id,
    category: 'food_whitelist',
    app_names: ['山姆', '盒马'],
  });
  assert.equal(upd1.lesson.category, 'food_whitelist');
  assert.deepEqual(upd1.lesson.app_packages, ['cn.samsclub.app', 'com.wudaokou.hippo']);

  // Sesame empty array app_names: [] when updating advice must NOT clear existing app_packages
  const updSesame = await handlers.watchout_lesson({
    action: 'update',
    id: explicitEmpty.lesson.id,
    advice: '优先买原味坚果和酸奶',
    app_names: [],
  });
  assert.deepEqual(updSesame.lesson.app_packages, ['cn.samsclub.app', 'com.wudaokou.hippo']);

  // Merge direct app_packages + app_names on update
  const updMerge = await handlers.watchout_lesson({
    action: 'update',
    id: explicitEmpty.lesson.id,
    app_packages: ['com.custom.shop'],
    app_names: ['点评'],
  });
  assert.deepEqual(updMerge.lesson.app_packages, ['com.custom.shop', 'com.dianping.v1']);

  // Clear with explicit app_packages: [] without app_names
  const updClear = await handlers.watchout_lesson({
    action: 'update',
    id: explicitEmpty.lesson.id,
    app_packages: [],
  });
  assert.deepEqual(updClear.lesson.app_packages, []);

  // active_lessons in watchout_today includes category
  const today = await handlers.watchout_today({});
  assert.equal(today.active_lessons.find(l => l.id === explicitEmpty.lesson.id).category, 'food_whitelist');
});

test('persistent workout session state machine: start, multi-set advance, adjust, undo, outline auto-done, end, and 04:00 expiry', async t => {
  // 2026-12-14 is Monday (core_strength is scheduled on Mon/Thu)
  const env = fixture(t, {withOutline: false, clockMs: Date.parse('2026-12-14T19:00:00+08:00')});
  writeFileSync(join(env.watchoutDir, 'outline.json'), JSON.stringify(SYNTHETIC_DAILY_OUTLINE_V1, null, 2));
  const {handlers} = env.wt;

  // Fail closed when no active workout
  await expectCode(handlers.watchout_item({action: 'workout_advance'}), 'watchout_no_active_workout');
  await expectCode(handlers.watchout_item({action: 'workout_adjust', focus_note: '测试'}), 'watchout_no_active_workout');
  await expectCode(handlers.watchout_item({action: 'workout_end'}), 'watchout_no_active_workout');
  await expectCode(handlers.watchout_item({action: 'workout_undo'}), 'watchout_nothing_to_undo');

  // Empty workout_steps fails closed
  await expectCode(handlers.watchout_item({
    action: 'workout_start',
    title: '空训练',
    workout_steps: [],
  }), 'invalid_watchout_workout_steps');

  // Start workout linked to outline_item_id: 'core_strength' with Sesame empty optional args
  const started = await handlers.watchout_item({
    action: 'workout_start',
    title: '晚间腰背核心定制跟练',
    focus_note: '今天腰比较僵，重点放松腰',
    outline_item_id: 'core_strength',
    note: '',
    date: '',
    workout_steps: [
      {title: '小幅猫式伸展', sets: 3, duration_seconds: 30, cue: '慢呼吸不塌腰', reps: '',},
      {title: '臀桥激活', sets: 2, reps: '12次', cue: '顶峰停顿1秒'},
      {title: '仰卧腹式呼吸', sets: 1, duration_seconds: 20},
    ],
  });
  assert.equal(started.action, 'workout_start');
  assert.match(started.workout.session_id, /^wk_[0-9a-f]{12}$/);
  assert.equal(started.workout.status, 'active');
  assert.equal(started.workout.total_steps, 3);
  assert.equal(started.workout.completed_steps, 0);
  assert.equal(started.workout.current_step_index, 0);
  assert.equal(started.workout.current_set, 1);
  assert.equal(started.workout.current_step.title, '小幅猫式伸展');
  assert.equal(started.workout.next_step.title, '臀桥激活');
  assert.match(started.workout.progress_summary, /第 1\/3 项「小幅猫式伸展」第 1\/3 组（30秒）/);
  assert.match(started.workout.next_prompt, /call_timer/);

  // Verify workout_session.json format on disk + hot injection in watchout_today & contextBlock
  const onDisk = JSON.parse(readFileSync(join(env.watchoutDir, 'workout_session.json'), 'utf8'));
  assert.equal(onDisk.format, 'watchout-workout-v1');
  const today1 = await handlers.watchout_today({});
  assert.equal(today1.active_workout.session_id, started.workout.session_id);
  const ctx1 = env.wt.contextBlock({frontend: 'sesame'});
  assert.match(ctx1.summary, /进行中训练：晚间腰背核心定制跟练/);
  assert.ok([...ctx1.summary].length <= 360);

  // Advance set 1 -> still step 0, now set 2/3
  const adv1 = await handlers.watchout_item({action: 'workout_advance', note: '第一组腰部略紧'});
  assert.equal(adv1.workout.current_step_index, 0);
  assert.equal(adv1.workout.current_set, 2);
  assert.equal(adv1.workout.current_step.completed_sets, 1);
  assert.equal(adv1.workout.current_step.note, '第一组腰部略紧');
  assert.match(adv1.workout.progress_summary, /第 2\/3 组（30秒）/);

  // Advance set 2 -> now completed_sets=2, current_set=3
  await handlers.watchout_item({action: 'workout_advance'});

  // Adjust current active step (completed_sets=2) with replace_step sets=2 -> clamps completed_sets to 1 (< 2) & current_set = 2!
  // Also append a 4th cooldown step and update focus_note
  const adj = await handlers.watchout_item({
    action: 'workout_adjust',
    focus_note: '改为小幅退阶并增加放松',
    replace_step: {title: '婴儿式放松伸展', sets: 2, duration_seconds: 25, cue: '双膝微开不憋气'},
    append_step: {title: '双膝抱胸滚背', sets: 1, duration_seconds: 15},
  });
  assert.equal(adj.workout.focus_note, '改为小幅退阶并增加放松');
  assert.equal(adj.workout.total_steps, 4);
  assert.equal(adj.workout.current_step.title, '婴儿式放松伸展');
  assert.equal(adj.workout.current_step.status, 'active');
  assert.equal(adj.workout.current_step.completed_sets, 1);
  assert.equal(adj.workout.current_set, 2);
  assert.equal(adj.workout.steps[3].title, '双膝抱胸滚背');

  // workout_undo restores pre-adjust step list (3 steps, 小幅猫式伸展 at set 3/3)
  const undoneAdj = await handlers.watchout_item({action: 'workout_undo'});
  assert.equal(undoneAdj.workout.total_steps, 3);
  assert.equal(undoneAdj.workout.current_step.title, '小幅猫式伸展');
  assert.equal(undoneAdj.workout.current_set, 3);

  // Skip remaining set of step 0 -> moves to step 1 (臀桥激活, set 1/2)
  const skipped = await handlers.watchout_item({action: 'workout_advance', skip_step: true});
  assert.equal(skipped.workout.steps[0].status, 'skipped');
  assert.equal(skipped.workout.current_step_index, 1);
  assert.equal(skipped.workout.current_set, 1);
  assert.equal(skipped.workout.current_step.title, '臀桥激活');

  // Finish step 1 (2 sets) and step 2 (1 set) -> auto-completes session and marks core_strength done!
  await handlers.watchout_item({action: 'workout_advance'}); // step 1 set 1
  await handlers.watchout_item({action: 'workout_advance'}); // step 1 set 2 -> advances to step 2
  const finished = await handlers.watchout_item({action: 'workout_advance'}); // step 2 set 1 -> completed!
  assert.equal(finished.workout.status, 'completed');
  assert.equal(finished.workout.current_step, null);
  assert.equal(finished.workout.next_step, null);
  assert.equal(finished.outline_marked_done, true);
  assert.match(finished.workout.progress_summary, /已完成全部 3 项/);
  assert.match(finished.workout.next_prompt, /log_metric/);

  const afterDone = await handlers.watchout_today({});
  assert.equal(afterDone.active_workout, null);
  assert.equal(afterDone.outline_items.find(i => i.id === 'core_strength').due_state, 'done');

  // workout_undo can step back from completed state
  const undoneFinish = await handlers.watchout_item({action: 'workout_undo'});
  assert.equal(undoneFinish.workout.status, 'active');
  assert.equal(undoneFinish.workout.current_step_index, 2);

  // workout_end with completed: false does NOT mark outline done; start new & workout_end(completed: true) DOES
  await handlers.watchout_item({action: 'workout_end', completed: false, note: '临时中断'});
  assert.equal((await handlers.watchout_today({})).active_workout, null);

  await handlers.watchout_item({
    action: 'workout_start',
    title: '晨间热身速练',
    outline_item_id: 'morning_warmup',
    workout_steps: [{title: '肩绕环', sets: 1, reps: '10次'}],
  });
  const endedDone = await handlers.watchout_item({action: 'workout_end', completed: true});
  assert.equal(endedDone.workout.status, 'completed');
  assert.equal(endedDone.outline_marked_done, true);
  assert.equal((await handlers.watchout_today({})).outline_items.find(i => i.id === 'morning_warmup').due_state, 'done');

  // 04:00 next-day stale session expiry
  await handlers.watchout_item({
    action: 'workout_start',
    title: '深夜拉伸',
    workout_steps: [{title: '猫式伸展', sets: 2, duration_seconds: 30}],
  });
  // At 03:45 next calendar morning: still diary day 2026-12-14 -> still active!
  env.setClock('2026-12-15T03:45:00+08:00');
  assert.equal((await handlers.watchout_today({})).active_workout.title, '深夜拉伸');
  // At 04:00 next calendar morning: new diary day 2026-12-15 -> stale active workout expires to null!
  env.setClock('2026-12-15T04:00:00+08:00');
  assert.equal((await handlers.watchout_today({})).active_workout, null);
  assert.doesNotMatch(env.wt.contextBlock({frontend: 'sesame'}).summary, /进行中训练/);
  await expectCode(handlers.watchout_item({action: 'workout_advance'}), 'watchout_no_active_workout');
});

test('symlinked workout_session.json is refused on read and write', async t => {
  const env = fixture(t, {clockMs: Date.parse('2026-12-14T19:00:00+08:00')});
  const outside = mkdtempSync(join(tmpdir(), 'watchout-wk-outside-'));
  t.after(() => rmSync(outside, {recursive: true, force: true}));
  const secretFile = join(outside, 'secret_workout.json');
  writeFileSync(secretFile, JSON.stringify({format: 'watchout-workout-v1'}));
  try {
    symlinkSync(secretFile, join(env.watchoutDir, 'workout_session.json'));
  } catch (error) {
    if (error.code === 'EPERM') {
      t.skip('Windows symlink privilege not enabled in this environment');
      return;
    }
    throw error;
  }
  await expectCode(env.wt.handlers.watchout_today({}), 'watchout_path_forbidden');
  await expectCode(env.wt.handlers.watchout_item({
    action: 'workout_start',
    title: '测试',
    workout_steps: [{title: '动作1'}],
  }), 'watchout_path_forbidden');
});

test('Feature 1: weight_log & weight_trend ledger, 04:00 boundary, daily_series, undo, summary, and contextBlock', async t => {
  const env = fixture(t, {clockMs: Date.parse('2026-12-10T07:30:00+08:00')});
  const {handlers} = env.wt;

  // Empty ledger degrades cleanly
  const emptyTrend = await handlers.weight_trend({});
  assert.equal(emptyTrend.today, '2026-12-10');
  assert.equal(emptyTrend.today_entry, null);
  assert.equal(emptyTrend.latest_entry, null);
  assert.equal(emptyTrend.delta_vs_prev_kg, null);
  assert.equal(emptyTrend.avg_7d_kg, null);
  assert.deepEqual(emptyTrend.daily_series, []);

  // Validation guards
  await expectCode(handlers.weight_log({weight_kg: 15}), 'invalid_weight_kg');
  await expectCode(handlers.weight_log({weight_kg: 301}), 'invalid_weight_kg');
  await expectCode(handlers.weight_log({weight_kg: 70, body_fat_pct: 2}), 'invalid_body_fat_pct');
  await expectCode(handlers.weight_log({weight_kg: 70, timing: 'midnight'}), 'invalid_weight_timing');
  await expectCode(handlers.weight_log({action: 'undo_last'}), 'weight_nothing_to_undo');
  await expectCode(handlers.weight_log({action: 'void_latest'}), 'weight_entry_not_found');

  // Day 1 morning (2026-12-10) + evening same day
  const log1 = await handlers.weight_log({
    weight_kg: 70.456,
    timing: 'morning',
    body_fat_pct: 20.16,
    note: '空腹',
  });
  assert.match(log1.entry.id, /^wt_[0-9a-f]{12}$/);
  assert.equal(log1.entry.date, '2026-12-10');
  assert.equal(log1.entry.weight_kg, 70.46);
  assert.equal(log1.entry.body_fat_pct, 20.2);
  assert.equal(log1.summary.today_kg, 70.46);
  assert.equal(log1.summary.delta_vs_prev_kg, null);

  env.setClock('2026-12-10T22:00:00+08:00');
  const log2 = await handlers.weight_log({weight_kg: 71.0, timing: 'evening', note: '晚饭后'});
  assert.equal(log2.summary.delta_vs_prev_kg, 0.54);

  // 04:00 boundary: 2026-12-11T03:30:00+08:00 still belongs to diary day 2026-12-10
  env.setClock('2026-12-11T03:30:00+08:00');
  const early = await handlers.weight_log({weight_kg: 70.8, timing: 'other'});
  assert.equal(early.entry.date, '2026-12-10');

  // Update latest on 2026-12-10 and clear note via ''
  const updated = await handlers.weight_log({action: 'update_latest', date: '2026-12-10', weight_kg: 70.5, note: ''});
  assert.equal(updated.entry.id, early.entry.id);
  assert.equal(updated.entry.weight_kg, 70.5);
  assert.equal(updated.entry.note, null);

  // Void that extra entry, then log Day 2 (2026-12-11) and Day 3 (2026-12-12)
  const voided = await handlers.weight_log({action: 'void_latest', date: '2026-12-10'});
  assert.equal(voided.entry.id, early.entry.id);

  await handlers.weight_log({date: '2026-12-11', weight_kg: 69.8, timing: 'morning', body_fat_pct: 19.9});
  env.setClock('2026-12-12T08:00:00+08:00');
  const log3 = await handlers.weight_log({weight_kg: 69.4, timing: 'morning', body_fat_pct: 19.7});
  // Old entry outside 7d window affects 30d avg & total_entries, not 7d avg
  await handlers.weight_log({date: '2026-12-01', weight_kg: 72.0, timing: 'morning'});

  const trend7 = await handlers.weight_trend({days: 7});
  assert.equal(trend7.today, '2026-12-12');
  assert.equal(trend7.today_entry.id, log3.entry.id);
  assert.equal(trend7.latest_entry.weight_kg, 69.4);
  assert.equal(trend7.previous_entry.weight_kg, 69.8);
  assert.equal(trend7.delta_vs_prev_kg, -0.4);
  assert.deepEqual(trend7.daily_series.map(d => [d.date, d.weight_kg]), [
    ['2026-12-10', 71.0],
    ['2026-12-11', 69.8],
    ['2026-12-12', 69.4],
  ]);
  // 7d avg uses latest per day: (71.0 + 69.8 + 69.4) / 3 = 70.07
  assert.equal(trend7.avg_7d_kg, 70.07);
  // 30d avg includes 2026-12-01 (72.0): (72.0 + 71.0 + 69.8 + 69.4) / 4 = 70.55
  assert.equal(trend7.avg_30d_kg, 70.55);
  assert.equal(trend7.min_period_kg, 69.4);
  assert.equal(trend7.max_period_kg, 71.0);
  assert.equal(trend7.total_entries, 5);
  assert.equal(trend7.entries.length, 4);

  // List matches trend
  const listed = await handlers.weight_log({action: 'list', days: 7});
  assert.equal(listed.action, 'list');
  assert.equal(listed.daily_series.length, 3);

  // Delete & undo_last restores entry
  await handlers.weight_log({action: 'delete', id: log1.entry.id});
  assert.equal((await handlers.weight_trend({})).total_entries, 4);
  await handlers.weight_log({action: 'undo_last'});
  assert.equal((await handlers.weight_trend({})).total_entries, 5);

  // watchout_today.weight_summary & contextBlock include compact weight info <= 360 chars
  const today = await handlers.watchout_today({});
  assert.deepEqual(today.weight_summary, {
    today_kg: 69.4,
    latest_kg: 69.4,
    latest_date: '2026-12-12',
    delta_vs_prev_kg: -0.4,
    avg_7d_kg: 70.07,
  });
  const ctx = env.wt.contextBlock({frontend: 'sesame'});
  assert.match(ctx.summary, /体重：69\.4kg（较前-0\.4，7日均70\.07）/);
  assert.ok([...ctx.summary].length <= 360);

  // Sesame empty optional args on weight_log & weight_trend
  const sesameLog = await handlers.weight_log({action: 'log', weight_kg: 69.2, date: '', timing: '', note: '', id: '', body_fat_pct: null, days: null});
  assert.equal(sesameLog.entry.timing, 'morning');
  assert.equal(sesameLog.entry.note, null);
  assert.equal((await handlers.weight_trend({date: '', days: null})).today_entry.weight_kg, 69.2);
});

test('Feature 2: watchout_plan editable plan.md, outline.json, expiring overrides, swap_today, and 16-session PT ledger', async t => {
  // 2026-12-14 is Monday; 2026-12-15 Tue; 2026-12-16 Wed; 2026-12-18 Fri.
  const env = fixture(t, {withOutline: false, clockMs: Date.parse('2026-12-14T10:00:00+08:00')});
  const {handlers} = env.wt;

  // 1. Initial get when files do not exist
  const initial = await handlers.watchout_plan({action: 'get'});
  assert.equal(initial.plan_available, false);
  assert.equal(initial.plan_markdown, null);
  assert.deepEqual(initial.active_overrides, []);
  assert.equal(initial.pt_summary.configured, false);
  assert.equal(initial.pt_summary.total_sessions, 16);
  assert.equal(initial.pt_summary.remaining_sessions, 16);
  assert.equal(initial.pt_summary.cost_per_session_cny, 421.88);
  assert.equal(initial.pt_summary.next_suggested_type, 'rehab_correction');

  // 2. Plan editing (replace_all, replace_section, append, undo_plan)
  const basePlan = [
    '# 康复与训练基线',
    '',
    '## 1. 原则',
    '无痛原则。',
    '',
    '## 2. 每周安排',
    '周一核心，周二游泳。',
    '```md',
    '## 3. 代码块里的伪标题',
    '```',
    '',
    '## 3. 禁忌',
    '避免弹震拉伸。',
  ].join('\n');
  const putAll = await handlers.watchout_plan({action: 'update_plan', plan_mode: 'replace_all', content: basePlan});
  assert.equal(putAll.plan_available, true);
  assert.match(putAll.plan_markdown, /周一核心，周二游泳/);

  await expectCode(
    handlers.watchout_plan({action: 'update_plan', section_heading: '不存在的章节', content: 'x'}),
    'watchout_plan_section_not_found',
  );

  // replace_section matches heading containing keyword, keeps original heading when body has no heading, ignores fenced code blocks
  const replaced = await handlers.watchout_plan({
    action: 'update_plan',
    section_heading: '每周安排',
    content: '周二游泳，周三周五晚上休息。',
  });
  assert.match(replaced.plan_markdown, /## 2\. 每周安排\n周二游泳，周三周五晚上休息。/);
  assert.match(replaced.plan_markdown, /## 3\. 禁忌\n避免弹震拉伸。/);

  const appended = await handlers.watchout_plan({
    action: 'update_plan',
    plan_mode: 'append',
    content: '## 4. 备注\n记录晨僵变化。',
  });
  assert.match(appended.plan_markdown, /## 4\. 备注\n记录晨僵变化。/);

  // Undo back through append -> replace_section -> replace_all -> absent
  await handlers.watchout_plan({action: 'undo_plan'});
  assert.doesNotMatch((await handlers.watchout_plan({action: 'get'})).plan_markdown, /## 4\. 备注/);
  await handlers.watchout_plan({action: 'undo_plan'});
  assert.match((await handlers.watchout_plan({action: 'get'})).plan_markdown, /周一核心，周二游泳/);
  await handlers.watchout_plan({action: 'undo_plan'});
  assert.equal((await handlers.watchout_plan({action: 'get'})).plan_available, false);

  // 3. Editable outline.json (upsert creates skeleton, updates item, anchors, remove, undo_outline)
  await handlers.watchout_plan({
    action: 'upsert_outline_item',
    outline_item: {
      id: 'morning_mobility',
      title: '晨间热身激活',
      tier: 'B',
      time: 'W+15m',
      category: 'routine',
      sub_items: ['猫牛式 8 次'],
    },
  });
  await handlers.watchout_plan({
    action: 'upsert_outline_item',
    outline_item: {
      id: 'evening_core_daily',
      title: '晚间核心训练',
      tier: 'B',
      time: '18:30',
      window_end: '19:30',
      category: 'training',
    },
  });
  await handlers.watchout_plan({
    action: 'upsert_outline_item',
    outline_item: {
      id: 'swim_tue',
      title: '晚间游泳训练',
      tier: 'B',
      time: '19:00',
      window_end: '20:00',
      days: ['tue'],
      category: 'exercise',
    },
  });
  await handlers.watchout_plan({action: 'update_anchors', wake_weekday: '07:30', bed_fixed: '23:00'});
  let mon = await handlers.watchout_today({date: '2026-12-14'});
  assert.equal(mon.anchors.W.time, '07:30');
  assert.equal(mon.anchors.B.time, '23:00');
  assert.equal(mon.outline_items.find(i => i.id === 'morning_mobility').time, '07:45');

  // Invalid outline item edit fails closed without corrupting outline.json
  await expectCode(
    handlers.watchout_plan({action: 'upsert_outline_item', outline_item: {id: 'bad_win', title: '坏窗口', time: '20:00', window_end: '18:00'}}),
    'watchout_outline_invalid',
  );
  await handlers.watchout_plan({action: 'remove_outline_item', id: 'morning_mobility'});
  assert.ok(!(await handlers.watchout_today({})).outline_items.some(i => i.id === 'morning_mobility'));
  await handlers.watchout_plan({action: 'undo_outline'});
  assert.ok((await handlers.watchout_today({})).outline_items.some(i => i.id === 'morning_mobility'));

  // 4. Expiring schedule overrides (blocked_window shift_to, suppress_item_ids, inject_items, auto-expiry)
  const internOv = await handlers.watchout_plan({
    action: 'add_override',
    title: '实习通勤期晚训顺延',
    start_date: '2026-12-14',
    end_date: '2026-12-18',
    days: ['weekday'],
    blocked_window: {start: '18:00', end: '20:00', shift_to: '20:30'},
  });
  assert.match(internOv.override.id, /^ov_[0-9a-f]{12}$/);

  const partTimeOv = await handlers.watchout_plan({
    action: 'add_override',
    title: '周三周五晚兼职排课',
    start_date: '2026-12-14',
    end_date: '2026-12-18',
    days: ['wed', 'fri'],
    suppress_item_ids: ['evening_core_daily'],
    inject_items: [{id: 'part_time_class', title: '兼职排课', time: '19:00', tier: 'A', category: 'work'}],
  });

  // Monday 2026-12-14: evening_core_daily shifted 18:30-19:30 -> 20:30-21:30; morning_mobility (routine) untouched!
  mon = await handlers.watchout_today({date: '2026-12-14'});
  const monCore = mon.outline_items.find(i => i.id === 'evening_core_daily');
  assert.equal(monCore.time, '20:30');
  assert.equal(monCore.window_end, '21:30');
  assert.equal(monCore.shifted_from, '18:30');
  assert.equal(mon.active_overrides.length, 1);

  // Wednesday 2026-12-16: evening_core_daily suppressed, part_time_class injected!
  const wed = await handlers.watchout_today({date: '2026-12-16'});
  assert.ok(!wed.outline_items.some(i => i.id === 'evening_core_daily'));
  const ptClass = wed.outline_items.find(i => i.id === 'part_time_class');
  assert.ok(ptClass);
  assert.equal(ptClass.injected, true);
  assert.equal(wed.active_overrides.length, 2);

  // Saturday 2026-12-19 (after end_date 2026-12-18): overrides auto-expire without deletion!
  const afterExpiry = await handlers.watchout_today({date: '2026-12-19'});
  assert.equal(afterExpiry.active_overrides.length, 0);
  const nextMon = await handlers.watchout_today({date: '2026-12-21'});
  assert.equal(nextMon.outline_items.find(i => i.id === 'evening_core_daily').time, '18:30');
  assert.equal((await handlers.watchout_plan({action: 'list_overrides', date: '2026-12-21', include_expired: false})).total, 0);
  assert.equal((await handlers.watchout_plan({action: 'list_overrides', date: '2026-12-21', include_expired: true})).total, 2);

  // update_override & remove_override & undo_override
  await handlers.watchout_plan({action: 'update_override', id: partTimeOv.override.id, blocked_window: null, days: []});
  assert.equal((await handlers.watchout_plan({action: 'list_overrides'})).all_overrides.find(o => o.id === partTimeOv.override.id).days, null);
  await handlers.watchout_plan({action: 'remove_override', id: partTimeOv.override.id});
  assert.equal((await handlers.watchout_plan({action: 'list_overrides'})).total, 1);
  await handlers.watchout_plan({action: 'undo_override'});
  assert.equal((await handlers.watchout_plan({action: 'list_overrides'})).total, 2);

  // 5. swap_today skips today's swim and injects a single-day PT class without leaking to tomorrow
  const swapRes = await handlers.watchout_plan({
    action: 'swap_today',
    date: '2026-12-15',
    skip_query: '游泳',
    add_item: {title: '康复私教课', time: '21:00', category: 'training', tier: 'A'},
  });
  assert.equal(swapRes.skipped_items[0].id, 'swim_tue');
  const tueAfterSwap = await handlers.watchout_today({date: '2026-12-15'});
  assert.equal(tueAfterSwap.outline_items.find(i => i.id === 'swim_tue').due_state, 'skipped');
  assert.ok(tueAfterSwap.outline_items.some(i => i.title === '康复私教课' && i.time === '21:00' && i.injected === true));
  const wedAfterSwap = await handlers.watchout_today({date: '2026-12-16'});
  assert.ok(!wedAfterSwap.outline_items.some(i => i.title === '康复私教课'));

  // 6. 16-session Rehab PT course ledger
  await handlers.watchout_plan({
    action: 'pt_configure',
    package_name: '合成康复私教包',
    total_sessions: 16,
    total_cost_cny: 6400,
    cycle_note: '2次康复矫正 + 1次核心训练',
  });
  const pt1 = await handlers.watchout_plan({
    action: 'pt_log',
    date: '2026-12-14',
    session_type: 'rehab_correction',
    coach_focus: '骨盆中立位调整与胸椎活动度',
    movements: '仰卧呼吸 3x8；胸椎旋转 2x10',
    feeling: '肩背放松明显',
    pain_score: 2,
    homework: '每天睡前呼吸练习 5 分钟',
  });
  assert.match(pt1.session.id, /^pt_[0-9a-f]{12}$/);
  assert.equal(pt1.pt_summary.completed_sessions, 1);
  assert.equal(pt1.pt_summary.remaining_sessions, 15);
  assert.equal(pt1.pt_summary.cost_per_session_cny, 400);
  assert.equal(pt1.pt_summary.next_suggested_type, 'rehab_correction');
  assert.match(pt1.diary_markdown, /【康复私教 #1\/16 · 康复矫正】/);
  assert.match(pt1.diary_markdown, /- 重点：骨盆中立位调整与胸椎活动度/);
  assert.match(pt1.diary_markdown, /- 体感与痛感：肩背放松明显；痛感 2\/10/);
  assert.match(pt1.diary_markdown, /- 课后作业：每天睡前呼吸练习 5 分钟/);

  const pt2 = await handlers.watchout_plan({
    action: 'pt_log',
    date: '2026-12-16',
    session_type: 'rehab_correction',
    coach_focus: '单腿支撑稳定',
  });
  assert.equal(pt2.pt_summary.next_suggested_type, 'core_training');

  const ptUpd = await handlers.watchout_plan({
    action: 'pt_update_latest',
    pain_score: 0,
    feeling: '完全无不适',
    homework: '',
  });
  assert.equal(ptUpd.session.pain_score, 0);
  assert.equal(ptUpd.session.homework, null);
  assert.match(ptUpd.diary_markdown, /痛感 0\/10/);

  const pt3 = await handlers.watchout_plan({
    action: 'pt_log',
    date: '2026-12-18',
    session_type: 'core_training',
    coach_focus: '抗旋转核心控制',
  });
  assert.equal(pt3.pt_summary.completed_sessions, 3);
  assert.equal(pt3.pt_summary.next_suggested_type, 'rehab_correction');
  assert.equal((await handlers.watchout_today({})).pt_summary.remaining_sessions, 13);

  await handlers.watchout_plan({action: 'pt_delete', id: pt3.session.id});
  assert.equal((await handlers.watchout_plan({action: 'pt_list'})).sessions.length, 2);
  await handlers.watchout_plan({action: 'pt_undo'});
  assert.equal((await handlers.watchout_plan({action: 'pt_list'})).sessions.length, 3);
});

test('Feature 3: watchout_lesson linked_event & lead_minutes pre-departure packing projection, override inject, skip/done cancellation', async t => {
  // 2026-12-15 is Tuesday (swim_session at 19:00); 2026-12-16 is Wednesday (no swim).
  const env = fixture(t, {withOutline: false, clockMs: Date.parse('2026-12-15T10:00:00+08:00')});
  writeFileSync(join(env.watchoutDir, 'outline.json'), JSON.stringify(SYNTHETIC_DAILY_OUTLINE_V1, null, 2));
  const {handlers} = env.wt;

  // Add swim packing reminder with linked_event (default lead_minutes [60, 30, 10]) and mention '美团' to ensure NO false app auto-binding
  const swimPack = await handlers.watchout_lesson({
    action: 'add',
    trigger: '游泳前带齐装备（含美团买的泳镜）',
    advice: '核对 14 样装备：泳镜、泳帽、毛巾、拖鞋等',
    linked_event: '游泳',
  });
  assert.equal(swimPack.lesson.linked_event, '游泳');
  assert.deepEqual(swimPack.lesson.lead_minutes, [60, 30, 10]);
  assert.deepEqual(swimPack.lesson.app_packages, []);

  // Custom unordered lead_minutes are deduped & sorted descending
  const ptPack = await handlers.watchout_lesson({
    action: 'add',
    trigger: '私教课前准备',
    advice: '带水杯、换洗衣物和护具',
    linked_event: '私教',
    lead_minutes: [15, 45, 15, 5],
  });
  assert.deepEqual(ptPack.lesson.lead_minutes, [45, 15, 5]);

  // Tuesday 2026-12-15 has swim_session at 19:00 -> applies_today: true with lead_times 18:00, 18:30, 18:50
  const tue = await handlers.watchout_today({date: '2026-12-15'});
  const tueSwimPack = tue.active_lessons.find(l => l.id === swimPack.lesson.id);
  assert.equal(tueSwimPack.applies_today, true);
  assert.equal(tueSwimPack.matched_event_title, '泳池有氧游泳训练');
  assert.equal(tueSwimPack.matched_event_time, '19:00');
  assert.deepEqual(tueSwimPack.lead_times, ['18:00', '18:30', '18:50']);
  assert.deepEqual(tueSwimPack.resolved_lead_times, [
    {lead_minutes: 60, time: '18:00'},
    {lead_minutes: 30, time: '18:30'},
    {lead_minutes: 10, time: '18:50'},
  ]);
  const tuePtPack = tue.active_lessons.find(l => l.id === ptPack.lesson.id);
  assert.equal(tuePtPack.applies_today, false);
  assert.deepEqual(tuePtPack.lead_times, []);

  // Wednesday 2026-12-16 has NO swim -> applies_today: false
  const wed = await handlers.watchout_today({date: '2026-12-16'});
  const wedSwimPack = wed.active_lessons.find(l => l.id === swimPack.lesson.id);
  assert.equal(wedSwimPack.applies_today, false);
  assert.deepEqual(wedSwimPack.lead_times, []);
  assert.equal(wedSwimPack.matched_event_title, null);
  assert.equal(wedSwimPack.matched_event_time, null);

  // Inject morning swim at 08:30 on Wednesday via swap_today -> packing reminder activates automatically!
  await handlers.watchout_plan({
    action: 'swap_today',
    date: '2026-12-16',
    add_item: {id: 'wed_morning_swim', title: '今日早间游泳', time: '08:30', category: 'exercise'},
  });
  const wedWithSwim = await handlers.watchout_today({date: '2026-12-16'});
  const wedSwimActive = wedWithSwim.active_lessons.find(l => l.id === swimPack.lesson.id);
  assert.equal(wedSwimActive.applies_today, true);
  assert.equal(wedSwimActive.matched_event_title, '今日早间游泳');
  assert.equal(wedSwimActive.matched_event_time, '08:30');
  assert.deepEqual(wedSwimActive.lead_times, ['07:30', '08:00', '08:20']);

  // Skipping today's swim immediately turns off the packing reminder!
  await handlers.watchout_plan({action: 'swap_today', date: '2026-12-16', skip_query: '游泳'});
  const wedAfterSkip = await handlers.watchout_today({date: '2026-12-16'});
  assert.equal(wedAfterSkip.active_lessons.find(l => l.id === swimPack.lesson.id).applies_today, false);
  assert.deepEqual(wedAfterSkip.active_lessons.find(l => l.id === swimPack.lesson.id).lead_times, []);

  // Also works with temporary day.items having ISO due_at, and clears when marked done
  const tempPt = await handlers.watchout_item({
    action: 'add',
    date: '2026-12-16',
    title: '临时康复私教评估',
    due_at: '2026-12-16T20:00:00+08:00',
  });
  const wedWithTempPt = await handlers.watchout_today({date: '2026-12-16'});
  const activePtPack = wedWithTempPt.active_lessons.find(l => l.id === ptPack.lesson.id);
  assert.equal(activePtPack.applies_today, true);
  assert.equal(activePtPack.matched_event_time, '20:00');
  assert.deepEqual(activePtPack.lead_times, ['19:15', '19:45', '19:55']);

  await handlers.watchout_item({action: 'done', date: '2026-12-16', id: tempPt.item.id});
  assert.equal((await handlers.watchout_today({date: '2026-12-16'})).active_lessons.find(l => l.id === ptPack.lesson.id).applies_today, false);

  // Update clearing linked_event: '' clears lead_minutes too; undo_last restores both
  const cleared = await handlers.watchout_lesson({action: 'update', id: swimPack.lesson.id, linked_event: ''});
  assert.equal(cleared.lesson.linked_event, null);
  assert.equal(cleared.lesson.lead_minutes, null);
  await handlers.watchout_lesson({action: 'undo_last'});
  const listAfterUndo = await handlers.watchout_lesson({action: 'list'});
  const restored = listAfterUndo.lessons.find(l => l.id === swimPack.lesson.id);
  assert.equal(restored.linked_event, '游泳');
  assert.deepEqual(restored.lead_minutes, [60, 30, 10]);

  // Update clearing lead_minutes: []
  const clearedLeads = await handlers.watchout_lesson({action: 'update', id: ptPack.lesson.id, lead_minutes: []});
  assert.equal(clearedLeads.lesson.linked_event, '私教');
  assert.equal(clearedLeads.lesson.lead_minutes, null);

  // Validation errors
  await expectCode(
    handlers.watchout_lesson({action: 'add', trigger: '测试', advice: '建议', linked_event: '游泳', lead_minutes: [0]}),
    'invalid_watchout_lead_minutes',
  );
  await expectCode(
    handlers.watchout_lesson({action: 'add', trigger: '测试', advice: '建议', linked_event: '游泳', lead_minutes: [10, 20, 30, 40, 50, 60]}),
    'invalid_watchout_lead_minutes',
  );
});

test('symlinked M2.6 files (weight.json, plan.md, overrides.json, pt_ledger.json) are refused', async t => {
  const env = fixture(t, {clockMs: Date.parse('2026-12-14T19:00:00+08:00')});
  const outside = mkdtempSync(join(tmpdir(), 'watchout-m26-outside-'));
  t.after(() => rmSync(outside, {recursive: true, force: true}));
  const targets = [
    ['weight.json', JSON.stringify({format: 'watchout-weight-v1', entries: []})],
    ['plan.md', '# secret\n'],
    ['overrides.json', JSON.stringify({format: 'watchout-overrides-v1', items: []})],
    ['pt_ledger.json', JSON.stringify({format: 'watchout-pt-v1', sessions: []})],
  ];
  try {
    for (const [name, content] of targets) {
      const secret = join(outside, name);
      writeFileSync(secret, content);
      symlinkSync(secret, join(env.watchoutDir, name));
    }
  } catch (error) {
    if (error.code === 'EPERM') {
      t.skip('Windows symlink privilege not enabled in this environment');
      return;
    }
    throw error;
  }
  await expectCode(env.wt.handlers.weight_trend({}), 'watchout_path_forbidden');
  await expectCode(env.wt.handlers.weight_log({weight_kg: 70}), 'watchout_path_forbidden');
  await expectCode(env.wt.handlers.watchout_plan({action: 'get'}), 'watchout_path_forbidden');
  await expectCode(env.wt.handlers.watchout_plan({action: 'update_plan', content: 'x'}), 'watchout_path_forbidden');
  await expectCode(env.wt.handlers.watchout_plan({action: 'list_overrides'}), 'watchout_path_forbidden');
  await expectCode(env.wt.handlers.watchout_plan({action: 'pt_list'}), 'watchout_path_forbidden');
});

test('critical rest-day meals and daily stretch project with native scheduling metadata', async t => {
  const env = fixture(t, {withOutline: false});
  writeFileSync(join(env.watchoutDir, 'outline.json'), JSON.stringify({
    format: 'watchout-outline-v1',
    updated_at: '2026-12-28T08:00:00+08:00',
    items: [
      {id: 'lunch_check', title: '午饭', tier: 'A', time: '12:30', category: 'meal', absence_check: 'food_lunch', days: ['sat', 'sun'], critical: true},
      {id: 'dinner_check', title: '晚饭', tier: 'A', time: '17:00', category: 'meal', absence_check: 'food_dinner', days: ['sat', 'sun'], critical: true},
      {id: 'bedtime_stretch', title: '睡前拉伸', tier: 'A', time: '23:10', category: 'sleep', critical: true},
      {id: 'ordinary', title: '普通提醒', tier: 'A', time: '18:00', category: 'other'},
    ],
  }));
  const monday = await env.wt.handlers.watchout_today({date: '2026-12-28'});
  assert.ok(!monday.outline_items.some(item => item.id === 'lunch_check' || item.id === 'dinner_check'));
  assert.equal(monday.outline_items.find(item => item.id === 'bedtime_stretch').critical, true);
  assert.equal(monday.outline_items.find(item => item.id === 'ordinary').critical, false);

  const saturday = await env.wt.handlers.watchout_today({date: '2027-01-02'});
  const dinner = saturday.outline_items.find(item => item.id === 'dinner_check');
  assert.equal(dinner.time, '17:00');
  assert.equal(dinner.critical, true);
  assert.equal(dinner.absence_check, 'food_dinner');
  assert.equal(saturday.outline_items.find(item => item.id === 'lunch_check').time, '12:30');
});

