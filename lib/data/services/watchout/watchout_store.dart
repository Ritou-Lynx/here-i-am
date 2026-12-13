import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'package:logging/logging.dart';
import 'package:path/path.dart' as p;
import 'package:synchronized/synchronized.dart';

import 'package:memex/data/services/file_system_service.dart';
import 'package:memex/utils/logger.dart';

import 'watchout_models.dart';

/// Cross-isolate safe file-backed store for Watch-out M2 runtime state.
///
/// The persistent foreground service (`CompanionTaskHandler`) and the main UI
/// run in separate Dart isolates where `SharedPreferences` in-memory caches do
/// not stay coherent. This store persists exclusively via atomic `.tmp` write +
/// `rename` in `${getUserSettingsPath(userId)}/watchout/watchout_m2_state.json`
/// (or an injected test [Directory]).
class WatchoutStore {
  WatchoutStore({
    Directory? directory,
    String Function(String userId)? pathResolver,
  })  : _directory = directory,
        _pathResolver = pathResolver;

  static const String stateFileName = 'watchout_m2_state.json';

  static final Logger _logger = getLogger('WatchoutStore');
  static final Map<String, Lock> _pathLocks = {};
  static final Random _random = Random.secure();
  static int _writeSeq = 0;

  final Directory? _directory;
  final String Function(String userId)? _pathResolver;

  static Lock _lockFor(String filePath) {
    return _pathLocks.putIfAbsent(p.normalize(filePath), () => Lock());
  }

  /// Resolves the target file path for [userId], or `null` if no custom
  /// directory was injected and [FileSystemService] is not yet initialized.
  File? resolveStateFile(String userId) {
    if (_directory != null) {
      return File(p.join(_directory.path, stateFileName));
    }
    if (_pathResolver != null) {
      return File(_pathResolver(userId));
    }
    try {
      final settingsPath =
          FileSystemService.instance.getUserSettingsPath(userId);
      return File(p.join(settingsPath, 'watchout', stateFileName));
    } on StateError {
      return null;
    }
  }

  /// Reads the current persisted state for [userId], falling back safely to
  /// [WatchoutLocalState.initial] if the file does not exist or is corrupted.
  Future<WatchoutLocalState> read(String userId) async {
    final file = resolveStateFile(userId);
    if (file == null) return WatchoutLocalState.initial();
    return _lockFor(file.path).synchronized(() => _readUnlocked(file));
  }

  /// Atomically writes [state] for [userId] using a unique sibling `.tmp` file
  /// followed by `rename`.
  Future<void> write(String userId, WatchoutLocalState state) async {
    final file = resolveStateFile(userId);
    if (file == null) {
      _logger.warning(
        'FileSystemService not initialized; skipping WatchoutStore write for $userId',
      );
      return;
    }
    await _lockFor(file.path).synchronized(() => _writeUnlocked(file, state));
  }

  /// Atomically reads the latest on-disk state, applies [transform], and writes
  /// the resulting state back via `.tmp` + `rename`.
  Future<WatchoutLocalState> update(
    String userId,
    FutureOr<WatchoutLocalState> Function(WatchoutLocalState current) transform,
  ) async {
    final file = resolveStateFile(userId);
    if (file == null) {
      final initial = WatchoutLocalState.initial();
      return await transform(initial);
    }
    return _lockFor(file.path).synchronized(() async {
      final current = await _readUnlocked(file);
      final next = await transform(current);
      await _writeUnlocked(file, next);
      return next;
    });
  }

  Future<WatchoutLocalState> _readUnlocked(File file) async {
    try {
      if (!await file.exists()) {
        return WatchoutLocalState.initial();
      }
      final raw = await file.readAsString(encoding: utf8);
      if (raw.trim().isEmpty) {
        return WatchoutLocalState.initial();
      }
      final decoded = jsonDecode(raw);
      if (decoded is Map<String, dynamic>) {
        return WatchoutLocalState.fromJson(decoded);
      }
      if (decoded is Map) {
        return WatchoutLocalState.fromJson(Map<String, dynamic>.from(decoded));
      }
      _logger.warning('Invalid Watchout state JSON shape in ${file.path}');
      return WatchoutLocalState.initial();
    } catch (e) {
      _logger.warning('Failed to read Watchout state from ${file.path}: $e');
      return WatchoutLocalState.initial();
    }
  }

  Future<void> _writeUnlocked(File file, WatchoutLocalState state) async {
    await file.parent.create(recursive: true);
    final seq = _writeSeq++;
    final nonce = _random.nextInt(0x7fffffff).toRadixString(16);
    final tmpFile = File(
      '${file.path}.$pid.${DateTime.now().microsecondsSinceEpoch}.$seq.$nonce.tmp',
    );
    final payload = const JsonEncoder.withIndent('  ').convert(state.toJson());
    try {
      await tmpFile.writeAsString('$payload\n', encoding: utf8, flush: true);
      await tmpFile.rename(file.path);
    } catch (e) {
      try {
        if (await tmpFile.exists()) {
          await tmpFile.delete();
        }
      } catch (_) {}
      _logger.severe('Atomic Watchout state write failed for ${file.path}: $e');
      rethrow;
    }
  }
}
