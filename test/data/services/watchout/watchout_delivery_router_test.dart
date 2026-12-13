import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:flutter_local_notifications/flutter_local_notifications.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:memex/data/services/watchout/watchout_contracts.dart';
import 'package:memex/data/services/watchout/watchout_delivery_router.dart';
import 'package:memex/data/services/watchout/watchout_platform_bridge.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  WatchoutNudgeRequest makeRequest({
    String id = '2026-12-13:hydrate:1',
    String title = '喝水提醒',
    String spokenText = '忙了一小时了，喝口水歇会儿。',
    WatchoutTier tier = WatchoutTier.b,
    String? itemId = 'item_water_1',
    bool escalateToCall = false,
    bool allowQuickActions = true,
    String? callBriefPurpose,
  }) {
    return WatchoutNudgeRequest(
      id: id,
      title: title,
      spokenText: spokenText,
      tier: tier,
      itemId: itemId,
      escalateToCall: escalateToCall,
      allowQuickActions: allowQuickActions,
      callBriefPurpose: callBriefPurpose,
    );
  }

  group('WatchoutDeliveryRouter', () {
    test('wired headset acquires duck focus, speaks TTS, and abandons focus',
        () async {
      final platform = _FakeWatchoutPlatform(
        audioState: const WatchoutAudioOutputState(
          wiredHeadsetConnected: true,
          bluetoothHeadsetConnected: false,
          ringerSilentOrDnd: false,
        ),
      );
      final events = <String>[];
      final notifications = <_RecordedNotification>[];
      final spoken = <String>[];

      final router = WatchoutDeliveryRouter(
        platform: platform,
        now: () => DateTime(2026, 12, 13, 10, 30),
        showNotification: ({
          required requestId,
          required title,
          required body,
          required silent,
          itemId,
          payload,
          actions = const [],
        }) async {
          events.add('notify:$silent');
          notifications.add(
            _RecordedNotification(
              requestId: requestId,
              title: title,
              body: body,
              silent: silent,
              itemId: itemId,
              payload: payload,
              actions: actions,
            ),
          );
        },
        speakTts: (text, {voiceId}) async {
          events.add('speak:$voiceId');
          spoken.add(text);
        },
      );

      platform.onAcquire = () => events.add('acquire');
      platform.onAbandon = () => events.add('abandon');

      final receipt = await router.deliver(
        request: makeRequest(),
        placeMode: WatchoutPlaceMode.outing,
        disturbMode: WatchoutDisturbMode.normal,
        voiceId: 'voice_123',
      );

      expect(receipt.channel, WatchoutDeliveryChannel.headsetDuckTts);
      expect(receipt.deliveredAt, DateTime(2026, 12, 13, 10, 30));
      expect(platform.acquireCount, 1);
      expect(platform.abandonCount, 1);
      expect(spoken, ['忙了一小时了，喝口水歇会儿。']);
      expect(events, ['notify:true', 'acquire', 'speak:voice_123', 'abandon']);

      expect(notifications, hasLength(1));
      final notif = notifications.single;
      expect(notif.silent, isTrue);
      expect(notif.actions.map((a) => a.id), [
        WatchoutDeliveryRouter.actionDoneId,
        WatchoutDeliveryRouter.actionSnooze20mId,
      ]);
      expect(notif.actions.map((a) => a.title), ['已完成', '推迟20分钟']);
      expect(notif.actions.every((a) => a.showsUserInterface == false), isTrue);
      expect(
        jsonDecode(notif.payload!),
        {'kind': 'watchout', 'itemId': 'item_water_1'},
      );
    });

    test('wired headset ALWAYS abandons duck focus in finally when TTS throws',
        () async {
      final platform = _FakeWatchoutPlatform(
        audioState: const WatchoutAudioOutputState(
          wiredHeadsetConnected: true,
          bluetoothHeadsetConnected: false,
        ),
      );

      final router = WatchoutDeliveryRouter(
        platform: platform,
        showNotification: ({
          required requestId,
          required title,
          required body,
          required silent,
          itemId,
          payload,
          actions = const [],
        }) async {},
        speakTts: (text, {voiceId}) async {
          throw StateError('TTS network timeout');
        },
      );

      final receipt = await router.deliver(
        request: makeRequest(),
        placeMode: WatchoutPlaceMode.home,
        disturbMode: WatchoutDisturbMode.normal,
      );

      expect(receipt.channel, WatchoutDeliveryChannel.headsetDuckTts);
      expect(receipt.detail, contains('tts_error'));
      expect(platform.acquireCount, 1);
      expect(platform.abandonCount, 1);
    });

    test('bluetooth headset routes to headsetDuckTts even when silent/outing',
        () async {
      final platform = _FakeWatchoutPlatform(
        audioState: const WatchoutAudioOutputState(
          wiredHeadsetConnected: false,
          bluetoothHeadsetConnected: true,
          ringerSilentOrDnd: true,
        ),
      );
      var spoke = false;

      final router = WatchoutDeliveryRouter(
        platform: platform,
        showNotification: ({
          required requestId,
          required title,
          required body,
          required silent,
          itemId,
          payload,
          actions = const [],
        }) async {},
        speakTts: (text, {voiceId}) async {
          spoke = true;
        },
      );

      final receipt = await router.deliver(
        request: makeRequest(),
        placeMode: WatchoutPlaceMode.outing,
        disturbMode: WatchoutDisturbMode.normal,
      );

      expect(receipt.channel, WatchoutDeliveryChannel.headsetDuckTts);
      expect(spoke, isTrue);
      expect(platform.acquireCount, 1);
      expect(platform.abandonCount, 1);
    });

    test('no headset + home + normal ringer routes to homeSpeakerTts',
        () async {
      final platform = _FakeWatchoutPlatform(
        audioState: const WatchoutAudioOutputState(
          wiredHeadsetConnected: false,
          bluetoothHeadsetConnected: false,
          ringerSilentOrDnd: false,
        ),
      );
      final spoken = <String>[];
      final notifications = <_RecordedNotification>[];

      final router = WatchoutDeliveryRouter(
        platform: platform,
        showNotification: ({
          required requestId,
          required title,
          required body,
          required silent,
          itemId,
          payload,
          actions = const [],
        }) async {
          notifications.add(
            _RecordedNotification(
              requestId: requestId,
              title: title,
              body: body,
              silent: silent,
              itemId: itemId,
              payload: payload,
              actions: actions,
            ),
          );
        },
        speakTts: (text, {voiceId}) async {
          spoken.add(text);
        },
      );

      final receipt = await router.deliver(
        request: makeRequest(),
        placeMode: WatchoutPlaceMode.home,
        disturbMode: WatchoutDisturbMode.normal,
      );

      expect(receipt.channel, WatchoutDeliveryChannel.homeSpeakerTts);
      expect(spoken, ['忙了一小时了，喝口水歇会儿。']);
      expect(platform.acquireCount, 1);
      expect(platform.abandonCount, 1);
      expect(notifications.single.actions, hasLength(2));
    });

    test(
        'no headset + home + ringerSilentOrDnd degrades to silentNotification with NO TTS',
        () async {
      final platform = _FakeWatchoutPlatform(
        audioState: const WatchoutAudioOutputState(
          wiredHeadsetConnected: false,
          bluetoothHeadsetConnected: false,
          ringerSilentOrDnd: true,
        ),
      );
      var spoke = false;
      final notifications = <_RecordedNotification>[];

      final router = WatchoutDeliveryRouter(
        platform: platform,
        showNotification: ({
          required requestId,
          required title,
          required body,
          required silent,
          itemId,
          payload,
          actions = const [],
        }) async {
          notifications.add(
            _RecordedNotification(
              requestId: requestId,
              title: title,
              body: body,
              silent: silent,
              itemId: itemId,
              payload: payload,
              actions: actions,
            ),
          );
        },
        speakTts: (text, {voiceId}) async {
          spoke = true;
        },
      );

      final receipt = await router.deliver(
        request: makeRequest(),
        placeMode: WatchoutPlaceMode.home,
        disturbMode: WatchoutDisturbMode.normal,
      );

      expect(receipt.channel, WatchoutDeliveryChannel.silentNotification);
      expect(spoke, isFalse);
      expect(platform.acquireCount, 0);
      expect(platform.abandonCount, 0);
      expect(notifications, hasLength(1));
      expect(notifications.single.silent, isFalse);
    });

    test('no headset + outing forbids TTS and sends silentNotification',
        () async {
      final platform = _FakeWatchoutPlatform(
        audioState: const WatchoutAudioOutputState(
          wiredHeadsetConnected: false,
          bluetoothHeadsetConnected: false,
          ringerSilentOrDnd: false,
        ),
      );
      var spoke = false;
      final notifications = <_RecordedNotification>[];

      final router = WatchoutDeliveryRouter(
        platform: platform,
        showNotification: ({
          required requestId,
          required title,
          required body,
          required silent,
          itemId,
          payload,
          actions = const [],
        }) async {
          notifications.add(
            _RecordedNotification(
              requestId: requestId,
              title: title,
              body: body,
              silent: silent,
              itemId: itemId,
              payload: payload,
              actions: actions,
            ),
          );
        },
        speakTts: (text, {voiceId}) async {
          spoke = true;
        },
      );

      final receipt = await router.deliver(
        request: makeRequest(),
        placeMode: WatchoutPlaceMode.outing,
        disturbMode: WatchoutDisturbMode.normal,
      );

      expect(receipt.channel, WatchoutDeliveryChannel.silentNotification);
      expect(spoke, isFalse);
      expect(platform.acquireCount, 0);
      expect(platform.abandonCount, 0);
      expect(notifications, hasLength(1));
      expect(notifications.single.actions, hasLength(2));
    });

    test('Tier-A escalateToCall routes to incomingCall', () async {
      final platform = _FakeWatchoutPlatform(
        audioState: const WatchoutAudioOutputState(
          wiredHeadsetConnected: false,
          bluetoothHeadsetConnected: false,
        ),
      );
      var callCount = 0;
      String? calledCharId;
      String? calledCharName;
      var notifyCount = 0;
      var spoke = false;

      final router = WatchoutDeliveryRouter(
        platform: platform,
        triggerIncomingCall: ({
          required request,
          characterId,
          characterName,
          characterAvatar,
        }) async {
          callCount++;
          calledCharId = characterId;
          calledCharName = characterName;
          return true;
        },
        showNotification: ({
          required requestId,
          required title,
          required body,
          required silent,
          itemId,
          payload,
          actions = const [],
        }) async {
          notifyCount++;
        },
        speakTts: (text, {voiceId}) async {
          spoke = true;
        },
      );

      final receipt = await router.deliver(
        request: makeRequest(
          tier: WatchoutTier.a,
          escalateToCall: true,
          callBriefPurpose: '出门前记得带身份证和充电器',
        ),
        placeMode: WatchoutPlaceMode.outing,
        disturbMode: WatchoutDisturbMode.normal,
        characterId: 'linai',
        characterName: '林埃',
      );

      expect(receipt.channel, WatchoutDeliveryChannel.incomingCall);
      expect(callCount, 1);
      expect(calledCharId, 'linai');
      expect(calledCharName, '林埃');
      expect(notifyCount, 0);
      expect(spoke, isFalse);
      expect(platform.queryAudioCount, 0);
    });

    test('escalateToCall without character info falls back to notification',
        () async {
      final platform = _FakeWatchoutPlatform(
        audioState: const WatchoutAudioOutputState(
          wiredHeadsetConnected: true,
          bluetoothHeadsetConnected: false,
        ),
      );
      var notifyCount = 0;
      var spoke = false;

      final router = WatchoutDeliveryRouter(
        platform: platform,
        showNotification: ({
          required requestId,
          required title,
          required body,
          required silent,
          itemId,
          payload,
          actions = const [],
        }) async {
          notifyCount++;
        },
        speakTts: (text, {voiceId}) async {
          spoke = true;
        },
      );

      final receipt = await router.deliver(
        request: makeRequest(
          tier: WatchoutTier.a,
          escalateToCall: true,
        ),
        placeMode: WatchoutPlaceMode.home,
        disturbMode: WatchoutDisturbMode.normal,
        characterId: null,
        characterName: null,
      );

      expect(receipt.channel, WatchoutDeliveryChannel.silentNotification);
      expect(notifyCount, 1);
      expect(spoke, isFalse);
    });

    test('quiet and sleep modes return suppressed without any output',
        () async {
      for (final mode in [
        WatchoutDisturbMode.quiet,
        WatchoutDisturbMode.sleep,
      ]) {
        final platform = _FakeWatchoutPlatform(
          audioState: const WatchoutAudioOutputState(
            wiredHeadsetConnected: true,
            bluetoothHeadsetConnected: true,
          ),
        );
        var notifyCount = 0;
        var spoke = false;
        var callCount = 0;

        final router = WatchoutDeliveryRouter(
          platform: platform,
          showNotification: ({
            required requestId,
            required title,
            required body,
            required silent,
            itemId,
            payload,
            actions = const [],
          }) async {
            notifyCount++;
          },
          speakTts: (text, {voiceId}) async {
            spoke = true;
          },
          triggerIncomingCall: ({
            required request,
            characterId,
            characterName,
            characterAvatar,
          }) async {
            callCount++;
            return true;
          },
        );

        final receipt = await router.deliver(
          request: makeRequest(tier: WatchoutTier.a, escalateToCall: true),
          placeMode: WatchoutPlaceMode.home,
          disturbMode: mode,
          characterId: 'linai',
          characterName: '林埃',
        );

        expect(receipt.channel, WatchoutDeliveryChannel.suppressed);
        expect(notifyCount, 0);
        expect(spoke, isFalse);
        expect(callCount, 0);
        expect(platform.queryAudioCount, 0);
      }
    });

    test('omits quick actions when allowQuickActions is false or itemId null',
        () async {
      final platform = _FakeWatchoutPlatform(
        audioState: const WatchoutAudioOutputState(
          wiredHeadsetConnected: false,
          bluetoothHeadsetConnected: false,
        ),
      );
      final notifications = <_RecordedNotification>[];

      final router = WatchoutDeliveryRouter(
        platform: platform,
        showNotification: ({
          required requestId,
          required title,
          required body,
          required silent,
          itemId,
          payload,
          actions = const [],
        }) async {
          notifications.add(
            _RecordedNotification(
              requestId: requestId,
              title: title,
              body: body,
              silent: silent,
              itemId: itemId,
              payload: payload,
              actions: actions,
            ),
          );
        },
      );

      await router.deliver(
        request: makeRequest(allowQuickActions: false, itemId: 'item_1'),
        placeMode: WatchoutPlaceMode.outing,
        disturbMode: WatchoutDisturbMode.normal,
      );
      await router.deliver(
        request: makeRequest(allowQuickActions: true, itemId: null),
        placeMode: WatchoutPlaceMode.outing,
        disturbMode: WatchoutDisturbMode.normal,
      );

      expect(notifications[0].actions, isEmpty);
      expect(notifications[1].actions, isEmpty);
      expect(notifications[1].payload, isNull);
    });
  });

  group('tryParseNotificationResponse', () {
    test('parses watchout_done and watchout_snooze_20m payloads', () {
      final payload =
          WatchoutDeliveryRouter.encodeNotificationPayload(itemId: 'med_am');
      expect(payload, isNotNull);

      final done = WatchoutDeliveryRouter.tryParseNotificationResponse(
        actionId: 'watchout_done',
        payload: payload,
      );
      expect(done, isNotNull);
      expect(done!.itemId, 'med_am');
      expect(done.action, WatchoutNotificationActionKind.done);

      final snooze = WatchoutDeliveryRouter.tryParseNotificationResponse(
        actionId: 'watchout_snooze_20m',
        payload: payload,
      );
      expect(snooze, isNotNull);
      expect(snooze!.itemId, 'med_am');
      expect(snooze.action, WatchoutNotificationActionKind.snooze20m);
    });

    test('returns null for unrelated or malformed responses', () {
      expect(
        WatchoutDeliveryRouter.tryParseNotificationResponse(
          actionId: 'other_action',
          payload: '{"kind":"watchout","itemId":"1"}',
        ),
        isNull,
      );
      expect(
        WatchoutDeliveryRouter.tryParseNotificationResponse(
          actionId: 'watchout_done',
          payload: '{"kind":"other","itemId":"1"}',
        ),
        isNull,
      );
      expect(
        WatchoutDeliveryRouter.tryParseNotificationResponse(
          actionId: 'watchout_done',
          payload: '{"kind":"watchout"}',
        ),
        isNull,
      );
      expect(
        WatchoutDeliveryRouter.tryParseNotificationResponse(
          actionId: 'watchout_done',
          payload: 'not-json',
        ),
        isNull,
      );
    });
  });

  group('MethodChannelWatchoutPlatform', () {
    const channel = MethodChannel(MethodChannelWatchoutPlatform.channelName);

    tearDown(() {
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(channel, null);
    });

    test('degrades safely on non-Android platforms without throwing', () async {
      const bridge = MethodChannelWatchoutPlatform(isAndroidOverride: false);

      final audio = await bridge.getAudioOutputState();
      expect(audio.wiredHeadsetConnected, isFalse);
      expect(audio.bluetoothHeadsetConnected, isFalse);
      expect(audio.ringerSilentOrDnd, isFalse);
      expect(await bridge.acquireDuckFocus(), isFalse);
      await bridge.abandonDuckFocus();
      expect(await bridge.isUsageAccessGranted(), isFalse);
      expect(await bridge.openUsageAccessSettings(), isFalse);
      expect(
        await bridge.queryRecentForegroundPackages(
          startMs: 1000,
          endMs: 2000,
          whitelistPackages: {'com.example.app'},
        ),
        isEmpty,
      );
    });

    test('parses audio state and filters whitelisted foreground packages',
        () async {
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(channel, (call) async {
        switch (call.method) {
          case 'getAudioOutputState':
            return {
              'wiredHeadsetConnected': false,
              'bluetoothHeadsetConnected': true,
              'ringerSilentOrDnd': true,
            };
          case 'acquireDuckFocus':
            return true;
          case 'abandonDuckFocus':
            return true;
          case 'queryRecentForegroundPackages':
            return [
              {'packageName': 'com.taobao.taobao', 'resumedAtMs': 1700000001000},
              {'packageName': 'com.not.in.whitelist', 'resumedAtMs': 1700000002000},
            ];
          default:
            return null;
        }
      });

      const bridge = MethodChannelWatchoutPlatform(isAndroidOverride: true);
      final audio = await bridge.getAudioOutputState();
      expect(audio.wiredHeadsetConnected, isFalse);
      expect(audio.bluetoothHeadsetConnected, isTrue);
      expect(audio.ringerSilentOrDnd, isTrue);
      expect(await bridge.acquireDuckFocus(), isTrue);
      await bridge.abandonDuckFocus();

      final hits = await bridge.queryRecentForegroundPackages(
        startMs: 1700000000000,
        endMs: 1700000010000,
        whitelistPackages: {'com.taobao.taobao'},
      );
      expect(hits, hasLength(1));
      expect(hits.single.packageName, 'com.taobao.taobao');
      expect(hits.single.resumedAtMs, 1700000001000);
    });

    test('returns safe defaults when channel throws PlatformException',
        () async {
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(channel, (call) async {
        throw PlatformException(code: 'ERR', message: 'boom');
      });

      const bridge = MethodChannelWatchoutPlatform(isAndroidOverride: true);
      final audio = await bridge.getAudioOutputState();
      expect(audio.hasHeadset, isFalse);
      expect(await bridge.acquireDuckFocus(), isFalse);
      await bridge.abandonDuckFocus();
      expect(await bridge.isUsageAccessGranted(), isFalse);
      expect(await bridge.openUsageAccessSettings(), isFalse);
      expect(
        await bridge.queryRecentForegroundPackages(
          startMs: 1000,
          endMs: 2000,
          whitelistPackages: {'com.taobao.taobao'},
        ),
        isEmpty,
      );
    });
  });
}

class _FakeWatchoutPlatform implements WatchoutPlatformPort {
  _FakeWatchoutPlatform({required this.audioState});

  final WatchoutAudioOutputState audioState;
  int queryAudioCount = 0;
  int acquireCount = 0;
  int abandonCount = 0;
  void Function()? onAcquire;
  void Function()? onAbandon;

  @override
  Future<WatchoutAudioOutputState> getAudioOutputState() async {
    queryAudioCount++;
    return audioState;
  }

  @override
  Future<bool> acquireDuckFocus() async {
    acquireCount++;
    onAcquire?.call();
    return true;
  }

  @override
  Future<void> abandonDuckFocus() async {
    abandonCount++;
    onAbandon?.call();
  }

  @override
  Future<bool> isUsageAccessGranted() async => false;

  @override
  Future<bool> openUsageAccessSettings() async => false;

  @override
  Future<List<WatchoutForegroundPackageHit>> queryRecentForegroundPackages({
    required int startMs,
    required int endMs,
    required Set<String> whitelistPackages,
  }) async =>
      const [];
}

class _RecordedNotification {
  const _RecordedNotification({
    required this.requestId,
    required this.title,
    required this.body,
    required this.silent,
    required this.itemId,
    required this.payload,
    required this.actions,
  });

  final String requestId;
  final String title;
  final String body;
  final bool silent;
  final String? itemId;
  final String? payload;
  final List<AndroidNotificationAction> actions;
}
