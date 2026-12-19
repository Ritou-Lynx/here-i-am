import 'package:flutter_test/flutter_test.dart';
import 'package:memex/data/services/notification_service.dart';

void main() {
  group('NotificationService.notificationIdForReminder', () {
    test('is deterministic for the same reminder id', () {
      const id = 'ebbda048-1111-2222-3333-444455556666';
      expect(
        NotificationService.notificationIdForReminder(id),
        NotificationService.notificationIdForReminder(id),
      );
    });

    test('stays within signed int32 range required by the plugin', () {
      for (final id in [
        '',
        'a',
        'ebbda048-1111-2222-3333-444455556666',
        '提醒-中文-🔔',
        'x' * 512,
      ]) {
        final nid = NotificationService.notificationIdForReminder(id);
        expect(nid, greaterThanOrEqualTo(0));
        expect(nid, lessThanOrEqualTo(0x7fffffff));
      }
    });

    test('uses a namespace distinct from alarm ids and fixed notification ids',
        () {
      // Alarm ids live in 0x40000000…; the fallback must not collide with them
      // nor with the fixed check-in (0) / call (1) notification ids.
      for (final id in ['a', 'b', 'ebbda048', 'reminder-123']) {
        final nid = NotificationService.notificationIdForReminder(id);
        expect(nid & 0x40000000, 0,
            reason: 'must not overlap the alarm-id namespace');
        expect(nid & 0x20000000, isNonZero,
            reason: 'must sit in the dedicated fallback namespace');
        expect(nid, isNot(NotificationService.agentCheckinNotificationId));
        expect(nid, isNot(NotificationService.companionCallNotificationId));
      }
    });

    test('different reminder ids map to different notification ids', () {
      final a = NotificationService.notificationIdForReminder('reminder-a');
      final b = NotificationService.notificationIdForReminder('reminder-b');
      expect(a, isNot(b));
    });
  });
}