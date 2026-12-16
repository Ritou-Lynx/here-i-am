import 'package:drift/native.dart';
import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:memex/data/services/call_engine_settings.dart';
import 'package:memex/data/services/home_turbo_tts_service.dart';
import 'package:memex/data/services/live_voice/live_voice_provider.dart';
import 'package:memex/data/services/live_voice/live_voice_settings.dart';
import 'package:memex/data/services/live_voice/moss_live_voice.dart';
import 'package:memex/data/services/voice_call_health.dart';
import 'package:memex/db/app_database.dart';
import 'package:memex/ui/settings/widgets/personal_center_detail_pages.dart';
import 'package:memex/utils/user_storage.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// 设置页的长文案（下拉项、模型号、音色区）在 360dp 窄屏上不能撑破布局。
void main() {
  final originalKvRead = HomeTurboTtsService.kvRead;

  // 单例的待写入 Future 不能绑定到第一个 widget 用例的假时钟。
  setUpAll(() async {
    SharedPreferences.setMockInitialValues({});
    await VoiceCallHealth.instance.load();
  });

  setUp(() {
    SharedPreferences.setMockInitialValues({});
    FlutterSecureStorage.setMockInitialValues({});
  });

  Future<void> pumpPage(
    WidgetTester tester, {
    double widthDp = 360,
    double textScale = 1.0,
  }) async {
    await UserStorage.initL10n();
    HomeTurboTtsService.kvRead = (_) async => null;
    addTearDown(() => HomeTurboTtsService.kvRead = originalKvRead);

    // 手机屏宽度；高度给够，让整页都参与布局。
    tester.view.physicalSize = Size(widthDp * 3, 9000);
    tester.view.devicePixelRatio = 3.0;
    addTearDown(tester.view.reset);

    await tester.pumpWidget(
      MaterialApp(
        builder: (context, child) => MediaQuery(
          data: MediaQuery.of(context)
              .copyWith(textScaler: TextScaler.linear(textScale)),
          child: child!,
        ),
        home: const VoicePlaybackSettingsPage(),
      ),
    );
    await tester.pump();
    // 设置要读密钥、偏好和通话记录，有些等待在假异步下不会推进，放到真实异步里跑完。
    for (var i = 0; i < 20; i++) {
      await tester.runAsync(() async {
        await Future<void>.delayed(const Duration(milliseconds: 50));
      });
      await tester.pump(const Duration(milliseconds: 100));
      if (find.byType(CircularProgressIndicator).evaluate().isEmpty) break;
    }
    expect(find.byType(CircularProgressIndicator), findsNothing);
  }

  Future<void> chooseProvider(
    WidgetTester tester,
    LiveVoiceProvider provider,
  ) async {
    await tester.tap(find.byType(DropdownButtonFormField<LiveVoiceProvider>));
    await tester.pumpAndSettle();
    final label = provider.isStepAudio
        ? provider.label
        : '${provider.label}（${provider.modelId}）';
    await tester.tap(find.text(label).last);
    await tester.pumpAndSettle();
  }

  final stepVoice = find.byKey(const ValueKey('step-voice'));
  final stepKey = find.byKey(
    ValueKey('live-key-${LiveVoiceProvider.stepAudio}'),
  );
  final usePlan = find.byKey(const ValueKey('step-use-plan'));

  testWidgets('换全双工模型、换通话引擎都不出现 overflow', (tester) async {
    // 320dp 宽 + 1.5 倍字号：比常见手机更苛刻，能逼出窄屏和大字下的溢出。
    await pumpPage(tester, widthDp: 320, textScale: 1.5);
    expect(find.text('全双工通话'), findsOneWidget);
    expect(tester.takeException(), isNull);

    await chooseProvider(tester, LiveVoiceProvider.stepAudio);
    expect(find.text('阶跃星辰 API Key'), findsOneWidget);
    expect(stepVoice, findsOneWidget);
    expect(usePlan, findsNothing);
    expect(tester.takeException(), isNull);

    await chooseProvider(tester, LiveVoiceProvider.stepAudio25);
    expect(find.text('阶跃星辰 API Key'), findsOneWidget);
    expect(stepKey, findsOneWidget);
    expect(stepVoice, findsOneWidget);
    expect(find.text('使用订阅套餐'), findsOneWidget);
    expect(usePlan, findsOneWidget);
    expect(tester.takeException(), isNull);

    await tester.tap(find.byType(DropdownButtonFormField<LiveVoiceProvider>));
    await tester.pumpAndSettle();
    expect(
      find.byWidgetPredicate(
        (w) => w is DropdownMenuItem<LiveVoiceProvider> &&
            w.value == LiveVoiceProvider.stepAudio25Plan,
        skipOffstage: false,
      ),
      findsNothing,
    );
    await tester.tap(find.text('Gemini Live 4（gemini-4-live）').last);
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
    expect(find.textContaining('声音：'), findsOneWidget);
    expect(stepVoice, findsNothing);
    expect(usePlan, findsNothing);

    expect(find.byType(DropdownButtonFormField<MossVoiceOption>), findsNothing);
    await tester.tap(find.byType(DropdownButtonFormField<LiveVoiceProvider>));
    await tester.pumpAndSettle();
    await tester.tap(find.text('MOSS Live 1.1（moss-live-1.1）').last);
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
    expect(find.text('模型默认'), findsOneWidget);
    await tester.tap(find.byType(DropdownButtonFormField<MossVoiceOption>));
    await tester.pumpAndSettle();
    expect(find.text('暖暖（女声）'), findsWidgets);
    await tester.tap(find.text('沐沐（男声）').last);
    await tester.pumpAndSettle();
    expect(find.text('沐沐（男声）'), findsOneWidget);
    expect(await LiveVoiceSettings.getMossVoice(), MossLiveVoice.serverDefault);

    // 通话引擎里最长的一项
    await tester.tap(find.byType(DropdownButtonFormField<CallEngine>));
    await tester.pumpAndSettle();
    await tester.tap(find.text('原通话（用聊天模型 + 所选声音）').last);
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
  });

  Future<void> chooseVoice(WidgetTester tester, String label) async {
    await tester.tap(find.byType(DropdownButtonFormField<MossVoiceOption>));
    await tester.pumpAndSettle();
    await tester.tap(find.text(label).last);
    await tester.pumpAndSettle();
  }

  Future<void> tapSave(WidgetTester tester) async {
    await tester.scrollUntilVisible(
      find.text('保存'),
      300,
      scrollable: find.byType(Scrollable).first,
    );
    await tester.pumpAndSettle();
    await tester.tap(find.text('保存'));
    await tester.pumpAndSettle();
  }

  final voiceId = find.byKey(const ValueKey('moss-voice-id'));

  Future<void> useTestDatabase(WidgetTester tester) async {
    final db = AppDatabase.forTesting(NativeDatabase.memory());
    AppDatabase.setTestInstance(db);
    addTearDown(AppDatabase.closeCurrent);
    await tester.runAsync(() => db.customSelect('SELECT 1').get());
  }

  testWidgets('阶跃星辰使用独立密钥和音色，保存后回读，清空后恢复默认', (tester) async {
    await useTestDatabase(tester);
    await LiveVoiceSettings.setProvider(LiveVoiceProvider.mossLive);
    await LiveVoiceSettings.setMossApiKey('test-moss-key');
    await LiveVoiceSettings.setMossVoice(MossLiveVoice.mumu);
    await LiveVoiceSettings.setGeminiVoice('Kore');
    await pumpPage(tester, widthDp: 320);
    await chooseProvider(tester, LiveVoiceProvider.stepAudio);
    expect(tester.widget<TextField>(stepKey).obscureText, isTrue);
    expect(tester.widget<TextField>(stepKey).controller!.text, isEmpty);
    expect(tester.widget<TextField>(stepVoice).controller!.text, isEmpty);
    expect(
      tester.widget<ChoiceChip>(find.widgetWithText(ChoiceChip, '经典女声')).selected,
      isTrue,
    );

    await tester.tap(find.text('测试连接').last);
    await tester.pumpAndSettle();
    expect(find.textContaining('还没填这个模型的 API Key'), findsOneWidget);
    for (final preset in const {
      '温柔男声': 'wenrounansheng',
      '磁性男声': 'cixingnansheng',
      '经典女声': 'jingdiannvsheng',
    }.entries) {
      await tester.tap(find.text(preset.key));
      await tester.pumpAndSettle();
      expect(tester.widget<TextField>(stepVoice).controller!.text, preset.value);
    }
    expect(find.textContaining('还没填这个模型的 API Key'), findsNothing);
    await tester.tap(find.text('测试连接').last);
    await tester.pumpAndSettle();
    expect(find.textContaining('还没填这个模型的 API Key'), findsOneWidget);
    await tester.enterText(stepVoice, '  test-voice  ');
    await tester.pumpAndSettle();
    expect(find.textContaining('还没填这个模型的 API Key'), findsNothing);
    await tester.enterText(stepKey, '  test-step-key  ');
    expect(await LiveVoiceSettings.getStepApiKey(), isNull);
    expect(await LiveVoiceSettings.getStepVoice(), isNull);
    await tapSave(tester);
    expect(find.text('语音播放设置已保存'), findsOneWidget);
    await tester.pumpWidget(const SizedBox.shrink());

    expect(await LiveVoiceSettings.getProvider(), LiveVoiceProvider.stepAudio);
    expect(await LiveVoiceSettings.getStepApiKey(), 'test-step-key');
    expect(await LiveVoiceSettings.getStepVoice(), 'test-voice');
    final prefs = await SharedPreferences.getInstance();
    expect(prefs.getKeys().map(prefs.get), isNot(contains('test-step-key')));
    await pumpPage(tester, widthDp: 320);
    expect(tester.widget<TextField>(stepKey).controller!.text, 'test-step-key');
    expect(tester.widget<TextField>(stepVoice).controller!.text, 'test-voice');

    await tester.enterText(stepKey, '');
    await tester.enterText(stepVoice, '  ');
    await tapSave(tester);
    expect(find.text('语音播放设置已保存'), findsOneWidget);
    expect(await LiveVoiceSettings.getStepApiKey(), isNull);
    expect(await LiveVoiceSettings.getStepVoice(), isNull);
    expect(await LiveVoiceSettings.getMossApiKey(), 'test-moss-key');
    expect(await LiveVoiceSettings.getMossVoice(), MossLiveVoice.mumu);
    expect(await LiveVoiceSettings.getGeminiVoice(), 'Kore');
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('阶跃旧订阅映射到 2.5 开关，切换 3 保留订阅选择并共用密钥和音色', (tester) async {
    await useTestDatabase(tester);
    const model = LiveVoiceProvider.stepAudio25;
    const plan = LiveVoiceProvider.stepAudio25Plan;
    await LiveVoiceSettings.setProvider(plan);
    await LiveVoiceSettings.setStepApiKey('shared-key');
    await LiveVoiceSettings.setStepVoice('shared-voice');
    await pumpPage(tester, widthDp: 320);
    String input(Finder field) => tester.widget<TextField>(field).controller!.text;
    bool planEnabled() => tester.widget<SwitchListTile>(usePlan).value;
    expect(find.text('阶跃 2.5'), findsOneWidget);
    expect(planEnabled(), isTrue);
    expect(input(stepKey), 'shared-key');
    expect(input(stepVoice), 'shared-voice');
    await chooseProvider(tester, LiveVoiceProvider.stepAudio);
    expect(usePlan, findsNothing);
    expect(input(stepKey), 'shared-key');
    expect(input(stepVoice), 'shared-voice');
    await tester.enterText(stepKey, 'updated-key');
    await tester.tap(find.text('温柔男声'));
    await tester.pumpAndSettle();
    await chooseProvider(tester, model);
    expect(planEnabled(), isTrue);
    expect(input(stepKey), 'updated-key');
    expect(input(stepVoice), 'wenrounansheng');
    await tester.tap(usePlan);
    await tester.pumpAndSettle();
    expect(planEnabled(), isFalse);
    expect(await LiveVoiceSettings.getProvider(), plan);
    await tapSave(tester);
    expect(find.text('语音播放设置已保存'), findsOneWidget);
    await tester.pumpWidget(const SizedBox.shrink());
    expect(await LiveVoiceSettings.getProvider(), model);
    expect(await LiveVoiceSettings.getStepApiKey(), 'updated-key');
    expect(await LiveVoiceSettings.getStepVoice(), 'wenrounansheng');

    await pumpPage(tester, widthDp: 320);
    expect(planEnabled(), isFalse);
    expect(input(stepKey), 'updated-key');
    expect(input(stepVoice), 'wenrounansheng');
    await tester.tap(usePlan);
    await tester.pumpAndSettle();
    expect(planEnabled(), isTrue);
    await tester.enterText(stepKey, '');
    await tester.enterText(stepVoice, ' ');
    await tapSave(tester);
    expect(find.text('语音播放设置已保存'), findsOneWidget);
    expect(await LiveVoiceSettings.getProvider(), plan);
    expect(await LiveVoiceSettings.getStepApiKey(), isNull);
    expect(await LiveVoiceSettings.getStepVoice(), isNull);
    await tester.pumpWidget(const SizedBox.shrink());

    await pumpPage(tester, widthDp: 320);
    expect(planEnabled(), isTrue);
    await chooseProvider(tester, LiveVoiceProvider.stepAudio);
    expect(input(stepKey), isEmpty);
    expect(input(stepVoice), isEmpty);
    await tapSave(tester);
    expect(find.text('语音播放设置已保存'), findsOneWidget);
    expect(await LiveVoiceSettings.getProvider(), LiveVoiceProvider.stepAudio);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('自定义 MOSS 音色无效时拦截测试和保存，保留原音色', (tester) async {
    await LiveVoiceSettings.setProvider(LiveVoiceProvider.mossLive);
    await LiveVoiceSettings.setMossVoice(MossLiveVoice.nuannuan);
    await pumpPage(tester, widthDp: 320);
    await chooseVoice(tester, '自定义 Voice ID');
    await tester.enterText(voiceId, '   ');
    await tester.pumpAndSettle();
    await tester.tap(find.text('测试连接').last);
    await tester.pumpAndSettle();
    expect(find.textContaining('请填写有效的 Voice ID'), findsWidgets);
    expect(find.textContaining('还没填这个模型的 API Key'), findsNothing);

    await tester.enterText(voiceId, 'invalid id');
    await tester.pumpAndSettle();
    await tapSave(tester);
    expect(find.textContaining('请填写有效的 Voice ID'), findsWidgets);
    expect(find.text('语音播放设置已保存'), findsNothing);
    expect(await LiveVoiceSettings.getMossVoice(), MossLiveVoice.nuannuan);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('MOSS 自定义音色可回读，切回沐沐和模型默认后不再使用自定义 ID', (tester) async {
    await useTestDatabase(tester);
    await LiveVoiceSettings.setProvider(LiveVoiceProvider.mossLive);
    await LiveVoiceSettings.setGeminiVoice('Kore');

    Future<void> saveAndClose() async {
      await tapSave(tester);
      expect(find.text('语音播放设置已保存'), findsOneWidget);
      await tester.pumpWidget(const SizedBox.shrink());
    }

    const syntheticId = '00000000-0000-4000-8000-000000000001';
    await pumpPage(tester, widthDp: 320);
    await chooseVoice(tester, '自定义 Voice ID');
    await tester.enterText(voiceId, syntheticId);
    await tester.pumpAndSettle();
    await saveAndClose();
    expect((await LiveVoiceSettings.getMossVoice()).id, syntheticId);

    await pumpPage(tester, widthDp: 320);
    expect(find.text('自定义 Voice ID'), findsOneWidget);
    expect(tester.widget<TextField>(voiceId).controller!.text, syntheticId);
    await chooseVoice(tester, '沐沐（男声）');
    expect(voiceId, findsNothing);
    await saveAndClose();
    expect(await LiveVoiceSettings.getMossVoice(), MossLiveVoice.mumu);
    expect(await LiveVoiceSettings.getGeminiVoice(), 'Kore');

    await pumpPage(tester, widthDp: 320);
    expect(find.text('沐沐（男声）'), findsOneWidget);
    expect(voiceId, findsNothing);
    await chooseVoice(tester, '模型默认');
    await saveAndClose();
    expect(await LiveVoiceSettings.getMossVoice(), MossLiveVoice.serverDefault);
  });
}
