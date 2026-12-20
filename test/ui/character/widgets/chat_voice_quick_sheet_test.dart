import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:memex/data/services/live_voice/live_voice_provider.dart';
import 'package:memex/data/services/live_voice/live_voice_settings.dart';
import 'package:memex/ui/character/widgets/chat_voice_quick_sheet.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues({});
  });

  testWidgets('selecting TTS options invokes callback and updates selection', (
    tester,
  ) async {
    final selectedProviders = <String>[];

    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: ChatVoiceQuickSheet(
            autoReadEnabled: false,
            activeTtsProvider: 'minimax',
            onSelectTtsProvider: (provider) async {
              selectedProviders.add(provider);
            },
            onOpenVoiceSettings: () {},
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    // Tap MiniMax while auto-read is off -> enables MiniMax.
    await tester.tap(find.byKey(const Key('voice_quick_tts_minimax')));
    await tester.pump();
    expect(selectedProviders, ['minimax']);

    // Tap ElevenLabs -> switches active provider to ElevenLabs.
    await tester.tap(find.byKey(const Key('voice_quick_tts_elevenlabs')));
    await tester.pump();
    expect(selectedProviders, ['minimax', 'elevenlabs']);

    // Tap 家里电脑朗读（英文） -> switches active provider to home_turbo.
    await tester.tap(find.byKey(const Key('voice_quick_tts_home_turbo')));
    await tester.pump();
    expect(selectedProviders, ['minimax', 'elevenlabs', 'home_turbo']);

    // Tap 关闭自动朗读 -> turns off current active provider (home_turbo).
    await tester.tap(find.byKey(const Key('voice_quick_tts_off')));
    await tester.pump();
    expect(
      selectedProviders,
      ['minimax', 'elevenlabs', 'home_turbo', 'home_turbo'],
    );

    // Tapping 关闭自动朗读 again while already off is a no-op.
    await tester.tap(find.byKey(const Key('voice_quick_tts_off')));
    await tester.pump();
    expect(selectedProviders.length, 4);
  });

  testWidgets('switching LiveVoiceProvider persists to LiveVoiceSettings', (
    tester,
  ) async {
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: ChatVoiceQuickSheet(
            autoReadEnabled: true,
            activeTtsProvider: 'elevenlabs',
            onSelectTtsProvider: (_) async {},
            onOpenVoiceSettings: () {},
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    await tester.tap(find.text(LiveVoiceProvider.mossLive.label));
    await tester.pumpAndSettle();
    expect(await LiveVoiceSettings.getProvider(), LiveVoiceProvider.mossLive);

    await tester.tap(find.text(LiveVoiceProvider.stepAudio25.label));
    await tester.pumpAndSettle();
    expect(
      await LiveVoiceSettings.getProvider(),
      LiveVoiceProvider.stepAudio25,
    );
  });

  testWidgets('tapping 语音详细设置 closes sheet and triggers callback', (
    tester,
  ) async {
    var openedSettings = false;

    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Builder(
            builder: (context) => TextButton(
              onPressed: () {
                showChatVoiceQuickSheet(
                  context: context,
                  autoReadEnabled: false,
                  activeTtsProvider: 'minimax',
                  onSelectTtsProvider: (_) async {},
                  onOpenVoiceSettings: () => openedSettings = true,
                );
              },
              child: const Text('open'),
            ),
          ),
        ),
      ),
    );

    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();

    expect(find.text('声音与语音'), findsOneWidget);
    await tester.tap(find.byKey(const Key('voice_quick_sheet_open_settings')));
    await tester.pumpAndSettle();

    expect(openedSettings, isTrue);
    expect(find.text('声音与语音'), findsNothing);
  });
}
