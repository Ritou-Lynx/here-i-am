import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:memex/data/services/watchout/watchout_contracts.dart';
import 'package:memex/utils/logger.dart';

/// [WatchoutPlatformPort] backed by the application-context Android
/// MethodChannel (`com.memexlab.memex/watchout_platform`).
///
/// Degrades safely to conservative defaults on non-Android platforms or when
/// the native channel is unavailable/throws.
class MethodChannelWatchoutPlatform implements WatchoutPlatformPort {
  const MethodChannelWatchoutPlatform({
    MethodChannel channel = _defaultChannel,
    bool? isAndroidOverride,
  })  : _channel = channel,
        _isAndroidOverride = isAndroidOverride;

  static const String channelName = 'com.memexlab.memex/watchout_platform';
  static const MethodChannel _defaultChannel = MethodChannel(channelName);
  static final _log = getLogger('WatchoutPlatformBridge');

  static const WatchoutAudioOutputState _defaultAudioState =
      WatchoutAudioOutputState(
    wiredHeadsetConnected: false,
    bluetoothHeadsetConnected: false,
    ringerSilentOrDnd: false,
  );

  final MethodChannel _channel;
  final bool? _isAndroidOverride;

  bool get _isSupported => _isAndroidOverride ?? (!kIsWeb && Platform.isAndroid);

  @override
  Future<WatchoutAudioOutputState> getAudioOutputState() async {
    if (!_isSupported) return _defaultAudioState;
    try {
      final raw =
          await _channel.invokeMapMethod<dynamic, dynamic>('getAudioOutputState');
      if (raw == null) return _defaultAudioState;
      return WatchoutAudioOutputState(
        wiredHeadsetConnected: raw['wiredHeadsetConnected'] == true,
        bluetoothHeadsetConnected: raw['bluetoothHeadsetConnected'] == true,
        ringerSilentOrDnd: raw['ringerSilentOrDnd'] == true,
      );
    } catch (e) {
      _log.warning('getAudioOutputState failed: $e');
      return _defaultAudioState;
    }
  }

  @override
  Future<bool> acquireDuckFocus() async {
    if (!_isSupported) return false;
    try {
      return await _channel.invokeMethod<bool>('acquireDuckFocus') ?? false;
    } catch (e) {
      _log.warning('acquireDuckFocus failed: $e');
      return false;
    }
  }

  @override
  Future<void> abandonDuckFocus() async {
    if (!_isSupported) return;
    try {
      await _channel.invokeMethod<bool>('abandonDuckFocus');
    } catch (e) {
      _log.warning('abandonDuckFocus failed: $e');
    }
  }

  @override
  Future<bool> isUsageAccessGranted() async {
    if (!_isSupported) return false;
    try {
      return await _channel.invokeMethod<bool>('isUsageAccessGranted') ?? false;
    } catch (e) {
      _log.warning('isUsageAccessGranted failed: $e');
      return false;
    }
  }

  @override
  Future<bool> openUsageAccessSettings() async {
    if (!_isSupported) return false;
    try {
      return await _channel.invokeMethod<bool>('openUsageAccessSettings') ??
          false;
    } catch (e) {
      _log.warning('openUsageAccessSettings failed: $e');
      return false;
    }
  }

  @override
  Future<List<WatchoutForegroundPackageHit>> queryRecentForegroundPackages({
    required int startMs,
    required int endMs,
    required Set<String> whitelistPackages,
  }) async {
    if (!_isSupported || whitelistPackages.isEmpty || endMs <= startMs) {
      return const [];
    }
    try {
      final rows = await _channel.invokeListMethod<dynamic>(
        'queryRecentForegroundPackages',
        <String, dynamic>{
          'startMs': startMs,
          'endMs': endMs,
          'packages': whitelistPackages.toList(growable: false),
        },
      );
      if (rows == null || rows.isEmpty) return const [];
      final hits = <WatchoutForegroundPackageHit>[];
      for (final row in rows) {
        if (row is! Map) continue;
        final packageName = row['packageName']?.toString() ?? '';
        final resumedAtMs = (row['resumedAtMs'] as num?)?.toInt() ?? 0;
        if (packageName.isEmpty ||
            resumedAtMs <= 0 ||
            !whitelistPackages.contains(packageName)) {
          continue;
        }
        hits.add(
          WatchoutForegroundPackageHit(
            packageName: packageName,
            resumedAtMs: resumedAtMs,
          ),
        );
      }
      return hits;
    } catch (e) {
      _log.warning('queryRecentForegroundPackages failed: $e');
      return const [];
    }
  }
}
