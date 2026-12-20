import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:memex/data/services/background_voice_session.dart';
import 'package:memex/data/services/watchout/watchout_contracts.dart';
import 'package:memex/data/services/watchout/watchout_models.dart';
import 'package:memex/ui/core/themes/spring_rain_ui_tokens.dart';
import 'package:memex/ui/settings/widgets/watchout_settings_page.dart';

class _FakeWatchoutSettingsController implements WatchoutSettingsController {
  _FakeWatchoutSettingsController({
    WatchoutDashboardSnapshot? initial,
  }) : snapshot = initial ?? _defaultSnapshot();

  WatchoutDashboardSnapshot snapshot;

  bool? lastEnabled;
  WatchoutPlaceMode? lastPlaceMode;
  WatchoutDisturbMode? lastDisturbMode;
  int? lastDisturbDurationMinutes;
  bool? lastPackageTriggerEnabled;
  int? lastDailyCallCap;
  int openUsageAccessCalls = 0;
  int syncNowCalls = 0;
  final List<String> markedDoneIds = [];
  bool nextAddLessonResult = true;
  bool nextMutateLessonResult = true;
  final List<Map<String, dynamic>> addLessonCalls = [];
  final List<(String, bool)> setLessonEnabledCalls = [];
  final List<String> deleteLessonCalls = [];

  @override
  List<WatchoutLesson> get lessons => snapshot.lessons;

  static WatchoutDashboardSnapshot _defaultSnapshot() {
    final now = DateTime.now();
    final syncTime = DateTime(now.year, now.month, now.day, 9, 15);
    final quietUntil = DateTime(now.year, now.month, now.day, 15, 30);
    final logTime1 = DateTime(now.year, now.month, now.day, 8, 30);
    final logTime2 = DateTime(now.year, now.month, now.day, 9, 0);
    return WatchoutDashboardSnapshot(
      enabled: true,
      placeMode: WatchoutPlaceMode.home,
      disturbMode: WatchoutDisturbMode.normal,
      disturbUntilIso: quietUntil.toIso8601String(),
      packageTriggerEnabled: true,
      usageAccessGranted: false,
      dailyCallCap: 2,
      callsUsedToday: 1,
      lastSyncedAtIso: syncTime.toIso8601String(),
      outlineRows: const [
        WatchoutOutlineRowSummary(
          id: 'item_wake',
          title: '吃早饭并带好门禁卡和工牌（超长标题用于测试窄屏下自动截断或换行不溢出）',
          tier: WatchoutTier.a,
          dueState: 'pending',
          timeLabel: '08:30',
        ),
        WatchoutOutlineRowSummary(
          id: 'item_water',
          title: '喝水并起身活动肩颈',
          tier: WatchoutTier.b,
          dueState: 'done',
          timeLabel: '10:00',
        ),
      ],
      recentLogs: [
        WatchoutLogEntry(
          id: 'log_1',
          atIso: logTime1.toIso8601String(),
          title: '出门前检查钥匙与耳机电量',
          tier: 'A',
          channel: 'headsetDuckTts',
        ),
        WatchoutLogEntry(
          id: 'log_2',
          atIso: logTime2.toIso8601String(),
          title: '已经坐下快四十分钟了，起来伸个懒腰',
          tier: 'C',
          channel: 'silentNotification',
        ),
      ],
    );
  }

  @override
  Future<WatchoutDashboardSnapshot> loadSnapshot() async => snapshot;

  @override
  Future<void> setEnabled(bool enabled) async {
    lastEnabled = enabled;
    snapshot = _copy(enabled: enabled);
  }

  @override
  Future<void> setPlaceMode(WatchoutPlaceMode mode) async {
    lastPlaceMode = mode;
    snapshot = _copy(placeMode: mode);
  }

  @override
  Future<void> setDisturbMode(
    WatchoutDisturbMode mode, {
    int? durationMinutes,
  }) async {
    lastDisturbMode = mode;
    lastDisturbDurationMinutes = durationMinutes;
    final until = durationMinutes == null
        ? null
        : DateTime.now().add(Duration(minutes: durationMinutes)).toIso8601String();
    snapshot = _copy(
      disturbMode: mode,
      disturbUntilIso: until,
      clearDisturbUntil: durationMinutes == null,
    );
  }

  @override
  Future<void> setPackageTriggerEnabled(bool enabled) async {
    lastPackageTriggerEnabled = enabled;
    snapshot = _copy(packageTriggerEnabled: enabled);
  }

  @override
  Future<void> setDailyCallCap(int cap) async {
    lastDailyCallCap = cap;
    snapshot = _copy(dailyCallCap: cap);
  }

  @override
  Future<void> openUsageAccessSettings() async {
    openUsageAccessCalls++;
  }

  @override
  Future<void> syncNow() async {
    syncNowCalls++;
    snapshot = _copy(lastSyncedAtIso: DateTime.now().toIso8601String());
  }

  @override
  Future<void> markItemDone(String itemId) async {
    markedDoneIds.add(itemId);
    final updatedRows = snapshot.outlineRows.map((row) {
      if (row.id != itemId) return row;
      return WatchoutOutlineRowSummary(
        id: row.id,
        title: row.title,
        tier: row.tier,
        dueState: 'done',
        timeLabel: row.timeLabel,
      );
    }).toList();
    snapshot = _copy(outlineRows: updatedRows);
  }

  @override
  Future<bool> addLesson({
    required String trigger,
    required String advice,
    String category = 'reminder',
    List<String> appNames = const [],
    String? time,
  }) async {
    addLessonCalls.add({
      'trigger': trigger,
      'advice': advice,
      'category': category,
      'appNames': appNames,
      'time': time,
    });
    if (!nextAddLessonResult) return false;
    const appNameToPkg = {
      '淘宝': 'com.taobao.taobao',
      '美团': 'com.sankuai.meituan',
      '饿了么': 'me.ele',
      '京东': 'com.jingdong.app.mall',
      '拼多多': 'com.xunmeng.pinduoduo',
    };
    final pkgs = appNames.map((n) => appNameToPkg[n] ?? n).toList();
    final created = WatchoutLesson(
      id: 'ls_added_${snapshot.lessons.length + 1}',
      trigger: trigger,
      advice: advice,
      category: category,
      appPackages: pkgs,
      time: time,
      resolvedTime: time,
      enabled: true,
    );
    snapshot = _copy(lessons: [...snapshot.lessons, created]);
    return true;
  }

  @override
  Future<bool> setLessonEnabled(String id, bool enabled) async {
    setLessonEnabledCalls.add((id, enabled));
    if (!nextMutateLessonResult) return false;
    final updated = snapshot.lessons.map((l) {
      if (l.id != id) return l;
      return WatchoutLesson(
        id: l.id,
        trigger: l.trigger,
        advice: l.advice,
        category: l.category,
        appPackages: l.appPackages,
        cooldownMinutes: l.cooldownMinutes,
        time: l.time,
        resolvedTime: l.resolvedTime,
        days: l.days,
        appliesToday: l.appliesToday,
        enabled: enabled,
      );
    }).toList();
    snapshot = _copy(lessons: updated);
    return true;
  }

  @override
  Future<bool> deleteLesson(String id) async {
    deleteLessonCalls.add(id);
    if (!nextMutateLessonResult) return false;
    snapshot = _copy(
      lessons: snapshot.lessons.where((l) => l.id != id).toList(),
    );
    return true;
  }

  WatchoutDashboardSnapshot _copy({
    bool? enabled,
    WatchoutPlaceMode? placeMode,
    WatchoutDisturbMode? disturbMode,
    String? disturbUntilIso,
    bool clearDisturbUntil = false,
    bool? packageTriggerEnabled,
    bool? usageAccessGranted,
    int? dailyCallCap,
    int? callsUsedToday,
    String? lastSyncedAtIso,
    List<WatchoutOutlineRowSummary>? outlineRows,
    List<WatchoutLogEntry>? recentLogs,
    WatchoutActiveWorkout? activeWorkout,
    List<WatchoutLesson>? lessons,
    WatchoutPtSummary? ptSummary,
    List<WatchoutOverrideSummary>? activeOverrides,
    WatchoutWeightSummary? weightSummary,
  }) {
    return WatchoutDashboardSnapshot(
      enabled: enabled ?? snapshot.enabled,
      placeMode: placeMode ?? snapshot.placeMode,
      disturbMode: disturbMode ?? snapshot.disturbMode,
      disturbUntilIso: clearDisturbUntil
          ? null
          : (disturbUntilIso ?? snapshot.disturbUntilIso),
      packageTriggerEnabled:
          packageTriggerEnabled ?? snapshot.packageTriggerEnabled,
      usageAccessGranted: usageAccessGranted ?? snapshot.usageAccessGranted,
      dailyCallCap: dailyCallCap ?? snapshot.dailyCallCap,
      callsUsedToday: callsUsedToday ?? snapshot.callsUsedToday,
      lastSyncedAtIso: lastSyncedAtIso ?? snapshot.lastSyncedAtIso,
      outlineRows: outlineRows ?? snapshot.outlineRows,
      recentLogs: recentLogs ?? snapshot.recentLogs,
      activeWorkout: activeWorkout ?? snapshot.activeWorkout,
      lessons: lessons ?? snapshot.lessons,
      ptSummary: ptSummary ?? snapshot.ptSummary,
      activeOverrides: activeOverrides ?? snapshot.activeOverrides,
      weightSummary: weightSummary ?? snapshot.weightSummary,
    );
  }
}

void main() {
  tearDown(() {
    WatchoutSettingsPage.defaultControllerFactory = null;
  });

  Future<void> pumpWatchoutPage(
    WidgetTester tester, {
    WatchoutSettingsController? controller,
    double widthDp = 360,
    double heightDp = 800,
  }) async {
    tester.view.physicalSize = Size(widthDp * 3, heightDp * 3);
    tester.view.devicePixelRatio = 3.0;
    addTearDown(tester.view.reset);

    await tester.pumpWidget(
      MaterialApp(
        theme: SpringRainUiTheme.build(ThemeData.light()),
        home: WatchoutSettingsPage(controller: controller),
      ),
    );
    await tester.pumpAndSettle();
  }

  testWidgets('360x800 narrow screen renders without overflow and supports controls',
      (tester) async {
    final fake = _FakeWatchoutSettingsController();
    await pumpWatchoutPage(tester, controller: fake);

    expect(find.byKey(const ValueKey('watchout_settings_page')), findsOneWidget);
    expect(tester.takeException(), isNull);

    // Master switch & sync button
    await tester.tap(find.byKey(const ValueKey('watchout_enabled_switch')));
    await tester.pumpAndSettle();
    expect(fake.lastEnabled, isFalse);
    expect(tester.takeException(), isNull);

    await tester.tap(find.byKey(const ValueKey('watchout_sync_now_button')));
    await tester.pumpAndSettle();
    expect(fake.syncNowCalls, 1);

    // Place mode toggle home -> outing
    expect(find.textContaining('未戴耳机时允许手机轻声外放短句'), findsOneWidget);
    await tester.tap(find.text('外出 / 办公'));
    await tester.pumpAndSettle();
    expect(fake.lastPlaceMode, WatchoutPlaceMode.outing);
    expect(find.textContaining('未戴耳机时严禁外放'), findsOneWidget);
    expect(tester.takeException(), isNull);

    // Quiet 1 hour passes durationMinutes: 60
    await tester.scrollUntilVisible(
      find.byKey(const ValueKey('watchout_disturb_quiet_1h')),
      200,
      scrollable: find.byType(Scrollable).first,
    );
    await tester.tap(find.byKey(const ValueKey('watchout_disturb_quiet_1h')));
    await tester.pumpAndSettle();
    expect(fake.lastDisturbMode, WatchoutDisturbMode.quiet);
    expect(fake.lastDisturbDurationMinutes, 60);
    expect(find.textContaining('预计恢复时间：'), findsOneWidget);

    // Daily call cap increment
    await tester.tap(find.byKey(const ValueKey('watchout_call_cap_inc')));
    await tester.pumpAndSettle();
    expect(fake.lastDailyCallCap, 3);
    expect(find.text('今日已呼 1 / 3 通'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('shows usage access prompt when ungranted and opens settings',
      (tester) async {
    final fake = _FakeWatchoutSettingsController();
    await pumpWatchoutPage(tester, controller: fake);

    await tester.scrollUntilVisible(
      find.byKey(const ValueKey('watchout_open_usage_access_button')),
      200,
      scrollable: find.byType(Scrollable).first,
    );

    expect(find.text('使用情况访问权限：未授权'), findsOneWidget);
    expect(
      find.text('仅在本地匹配你在教训中绑定的白名单应用包名，绝不读取屏幕文字'),
      findsOneWidget,
    );

    await tester.tap(
      find.byKey(const ValueKey('watchout_open_usage_access_button')),
    );
    await tester.pumpAndSettle();
    expect(fake.openUsageAccessCalls, 1);
    expect(tester.takeException(), isNull);
  });

  testWidgets('displays outline rows, marks item done, and shows recent logs',
      (tester) async {
    final fake = _FakeWatchoutSettingsController();
    await pumpWatchoutPage(tester, controller: fake);

    // Scroll to outline section
    await tester.scrollUntilVisible(
      find.byKey(const ValueKey('watchout_outline_done_item_wake')),
      200,
      scrollable: find.byType(Scrollable).first,
    );

    expect(find.text('1 / 2'), findsOneWidget);
    expect(find.textContaining('吃早饭并带好门禁卡和工牌'), findsOneWidget);
    expect(find.text('08:30 · 待处理'), findsOneWidget);

    await tester.tap(
      find.byKey(const ValueKey('watchout_outline_done_item_wake')),
    );
    await tester.pumpAndSettle();

    expect(fake.markedDoneIds, ['item_wake']);
    expect(find.text('2 / 2'), findsOneWidget);
    expect(
      find.byKey(const ValueKey('watchout_outline_done_item_wake')),
      findsNothing,
    );

    // Scroll to recent logs section
    await tester.scrollUntilVisible(
      find.text('已经坐下快四十分钟了，起来伸个懒腰'),
      200,
      scrollable: find.byType(Scrollable).first,
    );

    expect(find.text('出门前检查钥匙与耳机电量'), findsOneWidget);
    expect(find.textContaining('耳机播报'), findsOneWidget);
    expect(find.textContaining('静音通知'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('handles null controller and uses defaultControllerFactory when set',
      (tester) async {
    await pumpWatchoutPage(tester, controller: null);
    expect(find.text('随身提醒服务初始化中'), findsOneWidget);
    expect(tester.takeException(), isNull);

    final fake = _FakeWatchoutSettingsController();
    WatchoutSettingsPage.defaultControllerFactory = () => fake;

    await pumpWatchoutPage(tester, controller: null);
    expect(find.text('随身注意事项提醒'), findsOneWidget);
    expect(find.text('居家 / 独处'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  test('buildBackgroundVoiceTurnReminder returns static hint only for non-empty input',
      () {
    expect(buildBackgroundVoiceTurnReminder(''), isNull);
    expect(buildBackgroundVoiceTurnReminder('   \n '), isNull);
    final reminder = buildBackgroundVoiceTurnReminder('我坐下开始工作啦');
    expect(reminder, isNotNull);
    expect(reminder, contains('HEADSET VOICE QUICK TURN'));
  });

  testWidgets('renders active workout card when activeWorkout is present and hides when null',
      (tester) async {
    final withoutWorkout = _FakeWatchoutSettingsController();
    await pumpWatchoutPage(tester, controller: withoutWorkout);
    expect(find.text('进行中训练单'), findsNothing);

    final withWorkout = _FakeWatchoutSettingsController(
      initial: const WatchoutDashboardSnapshot(
        enabled: true,
        placeMode: WatchoutPlaceMode.home,
        disturbMode: WatchoutDisturbMode.normal,
        packageTriggerEnabled: true,
        usageAccessGranted: true,
        dailyCallCap: 3,
        callsUsedToday: 0,
        activeWorkout: WatchoutActiveWorkout(
          sessionId: 'wk_1',
          title: '晚间核心与肩颈放松训练单',
          progressSummary: '已完成死虫式 2 组，准备进入最后一组臀桥',
          focusNote: '腰椎保持贴地，呼气收核心不憋气',
          nextPrompt: '做完说“好了”',
          totalSteps: 5,
          completedSteps: 3,
          currentStepIndex: 3,
          currentSet: 2,
        ),
      ),
    );
    await pumpWatchoutPage(tester, controller: withWorkout);

    expect(
      find.byKey(const ValueKey('watchout_active_workout_card')),
      findsOneWidget,
    );
    expect(find.text('进行中训练单'), findsOneWidget);
    expect(find.text('晚间核心与肩颈放松训练单'), findsOneWidget);
    expect(find.text('已完成死虫式 2 组，准备进入最后一组臀桥'), findsOneWidget);
    expect(find.text('腰椎保持贴地，呼气收核心不憋气'), findsOneWidget);
    expect(find.text('第 3/5 步 · 第 2 组'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('renders lessons empty hint, friendly app chips, toggle, delete, and add dialog',
      (tester) async {
    final emptyFake = _FakeWatchoutSettingsController();
    await pumpWatchoutPage(tester, controller: emptyFake);

    await tester.scrollUntilVisible(
      find.byKey(const Key('watchout_add_lesson_btn')),
      200,
      scrollable: find.byType(Scrollable).first,
    );

    expect(find.text('吃一堑长一智（情境教训 & 红黑榜）'), findsOneWidget);
    expect(
      find.text('平时跟林埃随口说“这家外卖难吃下次别点”、“打开淘宝提醒改地址”或点右上角新增，都会记在这里。'),
      findsOneWidget,
    );
    expect(tester.takeException(), isNull);

    // Populated lessons: food_blacklist, food_whitelist, scheduled reminder, experience
    final populated = _FakeWatchoutSettingsController(
      initial: const WatchoutDashboardSnapshot(
        enabled: true,
        placeMode: WatchoutPlaceMode.outing,
        disturbMode: WatchoutDisturbMode.normal,
        packageTriggerEnabled: true,
        usageAccessGranted: true,
        dailyCallCap: 3,
        callsUsedToday: 0,
        lessons: [
          WatchoutLesson(
            id: 'ls_1',
            trigger: 'XX黄焖鸡',
            advice: '太咸别再点',
            category: 'food_blacklist',
            appPackages: ['com.sankuai.meituan', 'com.sankuai.meituan.takeoutnew'],
            enabled: true,
          ),
          WatchoutLesson(
            id: 'ls_2',
            trigger: 'YY轻食',
            advice: '很新鲜可复购',
            category: 'food_whitelist',
            appPackages: ['me.ele'],
            enabled: true,
          ),
          WatchoutLesson(
            id: 'ls_3',
            trigger: '早间签到',
            advice: '记得领积分',
            category: 'reminder',
            time: '09:30',
            enabled: false,
          ),
        ],
      ),
    );
    await pumpWatchoutPage(tester, controller: populated);

    await tester.scrollUntilVisible(
      find.byKey(const ValueKey('watchout_lesson_switch_ls_3')),
      200,
      scrollable: find.byType(Scrollable).first,
    );

    expect(find.text('外卖避雷'), findsOneWidget);
    expect(find.text('好吃复购'), findsOneWidget);
    expect(find.text('定时提醒'), findsOneWidget);
    expect(find.text('美团'), findsOneWidget);
    expect(find.text('饿了么'), findsOneWidget);
    expect(find.text('com.sankuai.meituan'), findsNothing);
    expect(find.text('09:30'), findsOneWidget);
    expect(tester.takeException(), isNull);

    // Toggle switch calls setLessonEnabled
    await tester.tap(find.byKey(const ValueKey('watchout_lesson_switch_ls_1')));
    await tester.pumpAndSettle();
    expect(populated.setLessonEnabledCalls, [('ls_1', false)]);
    expect(tester.takeException(), isNull);

    // Delete button calls deleteLesson and updates UI
    await tester.tap(find.byKey(const ValueKey('watchout_lesson_delete_ls_2')));
    await tester.pumpAndSettle();
    expect(populated.deleteLessonCalls, ['ls_2']);
    expect(find.text('YY轻食'), findsNothing);
    expect(tester.takeException(), isNull);

    // Open Add Lesson dialog
    await tester.scrollUntilVisible(
      find.byKey(const Key('watchout_add_lesson_btn')),
      -200,
      scrollable: find.byType(Scrollable).first,
    );
    await tester.tap(find.byKey(const Key('watchout_add_lesson_btn')));
    await tester.pumpAndSettle();

    // Validation catches empty trigger
    await tester.tap(find.byKey(const ValueKey('watchout_lesson_submit_btn')));
    await tester.pumpAndSettle();
    expect(find.text('请填写触发场景'), findsOneWidget);

    // Select '外卖避雷', fill trigger/advice/time, select '淘宝' & '美团', and submit
    await tester.tap(find.byKey(const ValueKey('watchout_lesson_cat_foodBlacklist')));
    await tester.enterText(
      find.byKey(const ValueKey('watchout_lesson_trigger_input')),
      '逛淘宝买日用品',
    );
    await tester.enterText(
      find.byKey(const ValueKey('watchout_lesson_advice_input')),
      '记得核对最新收货地址',
    );
    await tester.tap(find.byKey(const ValueKey('watchout_lesson_app_淘宝')));
    await tester.enterText(
      find.byKey(const ValueKey('watchout_lesson_time_input')),
      '20:15',
    );
    await tester.tap(find.byKey(const ValueKey('watchout_lesson_submit_btn')));
    await tester.pumpAndSettle();

    expect(populated.addLessonCalls, hasLength(1));
    expect(populated.addLessonCalls.single, {
      'trigger': '逛淘宝买日用品',
      'advice': '记得核对最新收货地址',
      'category': 'food_blacklist',
      'appNames': ['淘宝'],
      'time': '20:15',
    });
    expect(find.text('逛淘宝买日用品'), findsOneWidget);
    expect(find.text('记得核对最新收货地址'), findsOneWidget);
    expect(find.text('淘宝'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('renders event-linked packing lesson chips on narrow screen without overflow',
      (tester) async {
    final fake = _FakeWatchoutSettingsController(
      initial: const WatchoutDashboardSnapshot(
        enabled: true,
        placeMode: WatchoutPlaceMode.outing,
        disturbMode: WatchoutDisturbMode.normal,
        packageTriggerEnabled: true,
        usageAccessGranted: true,
        dailyCallCap: 3,
        callsUsedToday: 0,
        lessons: [
          WatchoutLesson(
            id: 'ls_swim',
            trigger: '游泳行前清点',
            advice: '泳衣、泳镜、防水耳机、护手霜',
            category: 'reminder',
            linkedEvent: '游泳',
            leadMinutes: [60, 30, 10],
            matchedEventTitle: '晚间游泳',
            matchedEventTime: '19:00',
            enabled: true,
          ),
        ],
      ),
    );
    await pumpWatchoutPage(tester, controller: fake);

    await tester.scrollUntilVisible(
      find.text('游泳行前清点'),
      200,
      scrollable: find.byType(Scrollable).first,
    );

    expect(find.text('行前清单（游泳）'), findsOneWidget);
    expect(find.text('关联：游泳（提前 60/30/10 分钟）'), findsOneWidget);
    expect(find.text('今日 19:00 生效'), findsOneWidget);
    expect(find.text('泳衣、泳镜、防水耳机、护手霜'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('renders PT course progress and expiring schedule overrides card',
      (tester) async {
    final fake = _FakeWatchoutSettingsController(
      initial: const WatchoutDashboardSnapshot(
        enabled: true,
        placeMode: WatchoutPlaceMode.outing,
        disturbMode: WatchoutDisturbMode.normal,
        packageTriggerEnabled: true,
        usageAccessGranted: true,
        dailyCallCap: 2,
        callsUsedToday: 0,
        ptSummary: WatchoutPtSummary(
          packageName: '健身房康复私教',
          totalSessions: 16,
          completedSessions: 1,
          remainingSessions: 15,
          nextSuggestedType: 'rehab_correction',
          latestSessionDate: '2026-12-21',
          latestSessionFocus: '骨盆中立位与呼吸激活',
          latestHomework: '死虫式 2x8 次',
        ),
        activeOverrides: [
          WatchoutOverrideSummary(
            id: 'ov_intern',
            title: '实习上班+通勤 10:00-21:00 无地面训练',
            startDate: '2026-12-20',
            endDate: '2027-02-20',
          ),
          WatchoutOverrideSummary(
            id: 'ov_class',
            title: '周三/周五晚兼职课 20:30-22:30 纯恢复',
            startDate: '2026-12-20',
            endDate: '2027-01-31',
          ),
        ],
      ),
    );
    await pumpWatchoutPage(tester, controller: fake);

    expect(
      find.byKey(const ValueKey('watchout_rehab_schedule_card')),
      findsOneWidget,
    );
    expect(find.text('已上 1/16 节'), findsOneWidget);
    expect(find.text('健身房康复私教 · 剩余 15 节'), findsOneWidget);
    expect(find.text('下次建议：康复矫正'), findsOneWidget);
    expect(find.text('上次重点（2026-12-21）：骨盆中立位与呼吸激活'), findsOneWidget);
    expect(find.text('课后作业：死虫式 2x8 次'), findsOneWidget);
    expect(find.text('实习上班+通勤 10:00-21:00 无地面训练'), findsOneWidget);
    expect(find.text('至 2027-02-20'), findsOneWidget);
    expect(find.text('周三/周五晚兼职课 20:30-22:30 纯恢复'), findsOneWidget);
    expect(find.text('至 2027-01-31'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });
}
