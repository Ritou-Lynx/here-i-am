import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

String _readSource(String relativePath) {
  final file = File(relativePath);
  expect(
    file.existsSync(),
    isTrue,
    reason: 'Missing expected source file: $relativePath',
  );
  return file.readAsStringSync();
}

void main() {
  group('Critical fixes guard', () {
    test('Fix 1: chat input stays enabled during AI streaming', () {
      const path = 'lib/ui/character/widgets/persona_chat_screen.dart';
      const marker = 'Input stays enabled during streaming';
      final content = _readSource(path);

      expect(
        content.contains(marker),
        isTrue,
        reason:
            '$path is missing "$marker" '
            '(TextField must NOT have enabled: !isStreaming).',
      );
    });

    test('Fix 2: sleep date semantics (WAKE-UP date) in agent prompts', () {
      const files = [
        'lib/agent/built_in_tools/coros_mcp_tool.dart',
        'lib/agent/skills/companion_agent/companion_agent_skill.dart',
        'lib/agent/companion_agent/companion_agent.dart',
      ];
      final pattern = RegExp(r'WAKE-UP date|wake-up date|睡眠数据');

      for (final path in files) {
        final content = _readSource(path);
        expect(
          pattern.hasMatch(content),
          isTrue,
          reason:
              '$path is missing sleep date semantics guidance '
              '(expected pattern: WAKE-UP date|wake-up date|睡眠数据).',
        );
      }
    });

    test('Fix 3: health_strategies.dart documents WAKE UP (dateTo) design', () {
      const path = 'lib/data/services/health_strategies.dart';
      const marker = 'WAKE UP (dateTo)';
      final content = _readSource(path);

      expect(
        content.contains(marker),
        isTrue,
        reason:
            '$path is missing "$marker" '
            '(_aggregateSleep must document why it uses dateTo / wake-up date).',
      );
    });

    test('Fix 4: watchout_lesson add documents required trigger + advice', () {
      // The model looped on invalid_request (guessing content/text/title) and
      // burned all 20 turns, producing a silent no-reply. Every path that
      // demonstrates the add call must name the required trigger + advice.
      const files = [
        'lib/agent/built_in_tools/i_mcp_action_tool.dart',
        'lib/agent/skills/companion_agent/companion_agent_skill.dart',
        'lib/data/services/live_voice/live_voice_persona.dart',
        'lib/data/services/gpt_live/gpt_live_client_delegate.dart',
      ];
      for (final path in files) {
        final content = _readSource(path);
        expect(content.contains('watchout_lesson'), isTrue,
            reason: '$path lost watchout_lesson guidance');
        expect(content.contains('trigger'), isTrue,
            reason: '$path must document the required trigger field');
        expect(content.contains('advice'), isTrue,
            reason: '$path must document the required advice field');
      }
    });

    test('Fix 5: loopDetection recovery extracts visible_reply from thought', () {
      const sanitizer = 'lib/data/services/persona_reply_sanitizer.dart';
      const agent = 'lib/agent/companion_agent/companion_agent.dart';
      expect(_readSource(sanitizer).contains('extractVisibleReplyBlock'), isTrue,
          reason: 'sanitizer must expose explicit visible_reply extraction');
      final agentSrc = _readSource(agent);
      expect(agentSrc.contains('extractVisibleReplyBlock'), isTrue,
          reason: 'recovery must call extractVisibleReplyBlock');
      expect(agentSrc.contains('msg.thought'), isTrue,
          reason: 'recovery must read the thought channel, not just textOutput');
    });

    test('Fix 6: reminders deliver via native fallback without opening the app',
        () {
      // Root cause: user-set reminders relied solely on the android_alarm_manager
      // Dart isolate (frozen by Samsung) + the while-in-use companion foreground
      // service (killed in background). A native scheduled notification must be
      // armed at creation so the OS delivers even when both are dead.
      const notification = 'lib/data/services/notification_service.dart';
      const checkin = 'lib/data/services/checkin_service.dart';
      const checkinTool = 'lib/agent/built_in_tools/checkin_tool.dart';
      const logger = 'lib/utils/logger.dart';

      final notificationSrc = _readSource(notification);
      expect(notificationSrc.contains('scheduleReminderNotification'), isTrue,
          reason: 'NotificationService must expose a native scheduled fallback');
      expect(notificationSrc.contains('zonedSchedule'), isTrue,
          reason: 'fallback must use native zonedSchedule, not Dart-isolate show');
      expect(notificationSrc.contains('reminderFallbackGrace'), isTrue,
          reason: 'fallback must fire after a grace window so primary can cancel');

      final checkinSrc = _readSource(checkin);
      expect(checkinSrc.contains('scheduleReminderNotification'), isTrue,
          reason: 'scheduleReminderAlarm must arm the native fallback');
      expect(checkinSrc.contains('_cancelReminderFallback'), isTrue,
          reason: 'delivered reminders must cancel the native fallback (no double)');
      // The alarm callback must not silently mark a failed call delivery done.
      expect(checkinSrc.contains("delivered ? 'done' : 'pending'"), isTrue,
          reason: 'failed call delivery must stay pending for fallback/retry');
      expect(checkinSrc.contains('_alarmLogger'), isTrue,
          reason: 'alarm callback must use file logging, not release-suppressed '
              'debugPrint');

      final toolSrc = _readSource(checkinTool);
      expect(toolSrc.contains('isCall: isCall'), isTrue,
          reason: 'reminder creation must pass call flag to the native fallback');

      final loggerSrc = _readSource(logger);
      expect(loggerSrc.contains('isReady'), isTrue,
          reason: 'setupLogger must only latch once file logging is ready, so a '
              'failed init can retry on the next alarm fire');
    });
  });
}
