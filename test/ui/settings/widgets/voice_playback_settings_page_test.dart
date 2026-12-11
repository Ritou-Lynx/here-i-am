import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:memex/data/services/call_engine_settings.dart';
import 'package:memex/data/services/home_turbo_tts_service.dart';
import 'package:memex/data/services/live_voice/live_voice_provider.dart';
import 'package:memex/ui/settings/widgets/personal_center_detail_pages.dart';
import 'package:memex/utils/user_storage.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// 设置页的长文案（下拉项、模型号、音色区）在 360dp 窄屏上不能撑破布局。
/// RenderFlex overflow 在测试里会直接让用例失败，所以这里只断言不抛异常。
void main() {
  final originalKvRead = HomeTurboTtsService.kvRead;

  Future<void> pumpPage(
    WidgetTester tester, {
    double widthDp = 360,
    double textScale = 1.0,
  }) async {
    SharedPreferences.setMockInitialValues({});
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
  }

  testWidgets('换全双工模型、换通话引擎都不出现 overflow', (tester) async {
    // 320dp 宽 + 1.5 倍字号：比常见手机更苛刻，能逼出窄屏和大字下的溢出。
    await pumpPage(tester, widthDp: 320, textScale: 1.5);
    expect(find.text('全双工通话'), findsOneWidget);
    expect(tester.takeException(), isNull);

    // 最长的一档模型名：Gemini Live 4（gemini-4-live）
    await tester.tap(find.byType(DropdownButtonFormField<LiveVoiceProvider>));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Gemini Live 4（gemini-4-live）').last);
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
    expect(find.textContaining('声音：'), findsOneWidget);

    // MOSS 没有音色可选，页面要写明原因
    await tester.tap(find.byType(DropdownButtonFormField<LiveVoiceProvider>));
    await tester.pumpAndSettle();
    await tester.tap(find.text('MOSS Live（moss-live-1.0）').last);
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
    expect(find.textContaining('MOSS Live 的音色由模型固定'), findsOneWidget);

    // 通话引擎里最长的一项
    await tester.tap(find.byType(DropdownButtonFormField<CallEngine>));
    await tester.pumpAndSettle();
    await tester.tap(find.text('原通话（用聊天模型 + 所选声音）').last);
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
  });
}
