import 'dart:io';
import 'dart:async';
import 'package:path_provider/path_provider.dart';
import 'package:intl/intl.dart';
import 'package:logging/logging.dart';
import 'package:flutter/foundation.dart';
import 'package:synchronized/synchronized.dart';

/// File logging: one log file per day, auto-clean logs older than 15 days. Uses IOSink for performance.
class FileLoggerService {
  static FileLoggerService? _instance;
  static FileLoggerService get instance {
    _instance ??= FileLoggerService._();
    return _instance!;
  }

  FileLoggerService._();

  Directory? _logDirectory;
  static const int _retentionDays = 15;
  static const String _logDirName = 'logs';

  // keep file handle open for performance
  IOSink? _sink;
  String? _currentSinkDate;
  final _lock = Lock();
  DateTime _lastFlushTime = DateTime.now();

  // ------- diagnostic counters (LogViewer reads these) -------
  bool _initializeCalled = false;
  bool _initializeSucceeded = false;
  String? _initializeError;
  int _writeAttempts = 0;
  int _writeSuccesses = 0;
  String? _lastWriteError;
  DateTime? _lastWriteErrorTime;
  DateTime? _lastSuccessTime;

  /// Snapshot of the service's recent activity. LogViewer surfaces this
  /// when the user can't see any log content — turns "the logs are empty,
  /// dunno why" into actionable info.
  Map<String, dynamic> diagnosticSnapshot() => {
        'initialize_called': _initializeCalled,
        'initialize_succeeded': _initializeSucceeded,
        'initialize_error': _initializeError,
        'log_directory': _logDirectory?.path,
        'sink_open': _sink != null,
        'current_sink_date': _currentSinkDate,
        'write_attempts': _writeAttempts,
        'write_successes': _writeSuccesses,
        'last_success_time': _lastSuccessTime?.toIso8601String(),
        'last_write_error': _lastWriteError,
        'last_write_error_time': _lastWriteErrorTime?.toIso8601String(),
      };

  /// Whether initialize() completed and the log directory is usable. Callers
  /// (e.g. setupLogger) use this to decide whether file logging is live.
  bool get isReady => _initializeSucceeded && _logDirectory != null;

  static final RegExp _bearerRedaction =
      RegExp(r'Bearer\s+[A-Za-z0-9._\-]{12,}', caseSensitive: false);
  static final RegExp _skRedaction =
      RegExp(r'\bsk-[A-Za-z0-9_\-]{12,}\b');
  static final RegExp _querySecretRedaction = RegExp(
    r'([?&](?:api_key|key|token)=)[^&\s"' "'" r']+',
    caseSensitive: false,
  );

  /// Redact bearer tokens, API keys, and query secrets before writing to disk.
  static String redactSensitive(String input) {
    if (input.isEmpty) return input;
    return input
        .replaceAll(_bearerRedaction, 'Bearer [REDACTED]')
        .replaceAll(_skRedaction, 'sk-[REDACTED]')
        .replaceAllMapped(_querySecretRedaction, (m) => '${m[1]}[REDACTED]');
  }

  /// Initialize logging.
  ///
  /// On Android (when [logDirectory] is not explicitly overridden), logs are
  /// stored in the app-scoped external files directory
  /// (`/sdcard/Android/data/<pkg>/files/logs`) so USB `adb` can read/pull logs
  /// even on non-debuggable Release builds without exposing logs to other apps.
  /// Any pre-existing internal `app_flutter/logs/*.log` files are migrated once.
  Future<void> initialize({
    Directory? logDirectory,
    @visibleForTesting Directory? legacyInternalDocDirectory,
  }) async {
    _initializeCalled = true;
    try {
      Directory? internalLogsDir;
      if (legacyInternalDocDirectory != null) {
        internalLogsDir =
            Directory('${legacyInternalDocDirectory.path}/$_logDirName');
      }
      if (logDirectory != null) {
        _logDirectory = logDirectory;
      } else {
        final appDocDir = await getApplicationDocumentsDirectory();
        internalLogsDir ??= Directory('${appDocDir.path}/$_logDirName');
        Directory? preferredDir;
        if (!kIsWeb && Platform.isAndroid) {
          try {
            final extDir = await getExternalStorageDirectory();
            if (extDir != null) {
              preferredDir = Directory('${extDir.path}/$_logDirName');
            }
          } catch (_) {
            preferredDir = null;
          }
        }
        _logDirectory = preferredDir ?? internalLogsDir;
      }
      if (!await _logDirectory!.exists()) {
        await _logDirectory!.create(recursive: true);
      }
      if (internalLogsDir != null) {
        await _migrateLegacyLogsIfNeeded(internalLogsDir, _logDirectory!);
      }
      _initializeSucceeded = true;
      // clean old logs on startup
      await _cleanOldLogs();
    } catch (e) {
      // if init fails, use debugPrint as fallback
      _initializeError = e.toString();
      debugPrint('Failed to initialize FileLoggerService: $e');
    }
  }

  Future<void> _migrateLegacyLogsIfNeeded(
    Directory sourceDir,
    Directory targetDir,
  ) async {
    try {
      if (!await sourceDir.exists()) return;
      if (sourceDir.absolute.path == targetDir.absolute.path) return;
      final entries = sourceDir.listSync();
      for (final entity in entries) {
        if (entity is! File || !entity.path.endsWith('.log')) continue;
        try {
          final fileName = _extractFileName(entity.path);
          if (fileName.isEmpty) continue;
          final rawBytes = await entity.readAsBytes();
          final text = redactSensitive(
            const SystemEncoding().decode(rawBytes),
          );
          final targetFile = File('${targetDir.path}/$fileName');
          if (text.trim().isNotEmpty) {
            if (!await targetFile.exists()) {
              await targetFile.writeAsString(text, flush: true);
            } else {
              final existing = await targetFile.readAsString();
              final merged = existing.isEmpty
                  ? text
                  : '${text.trimRight()}\n$existing';
              await targetFile.writeAsString(merged, flush: true);
            }
          }
          await entity.delete();
        } catch (e) {
          debugPrint('Failed to migrate legacy log file ${entity.path}: $e');
        }
      }
    } catch (e) {
      debugPrint('Failed to scan legacy log directory: $e');
    }
  }

  static String _extractFileName(String path) {
    final normalized = path.replaceAll('\\', '/');
    final idx = normalized.lastIndexOf('/');
    return idx >= 0 ? normalized.substring(idx + 1) : normalized;
  }

  @visibleForTesting
  Future<void> resetForTesting() async {
    await dispose();
    _logDirectory = null;
    _currentSinkDate = null;
    _initializeCalled = false;
    _initializeSucceeded = false;
    _initializeError = null;
    _writeAttempts = 0;
    _writeSuccesses = 0;
    _lastWriteError = null;
    _lastWriteErrorTime = null;
    _lastSuccessTime = null;
  }

  /// Get today's date string
  String _getTodayDate() {
    return DateFormat('yyyy-MM-dd').format(DateTime.now());
  }

  /// Get today's log file path
  String _getLogFilePath(String date) {
    if (_logDirectory == null) return '';
    return '${_logDirectory!.path}/app_$date.log';
  }

  /// Ensure sink is open and points to correct date file. Must be called within lock.
  Future<void> _ensureSinkOpen() async {
    if (_logDirectory == null) return;

    final today = _getTodayDate();

    // if sink not open or date changed, reopen
    if (_sink == null || _currentSinkDate != today) {
      await _closeCurrentSink();
      _openNewSink(today);
    }
  }

  Future<void> _closeCurrentSink() async {
    try {
      await _sink?.flush();
      await _sink?.close();
    } catch (e) {
      // Ignore close errors
    }
    _sink = null;
  }

  void _openNewSink(String date) {
    _currentSinkDate = date;
    final logFile = File(_getLogFilePath(date));
    // Buffer writes for performance, but we force flush on severe logs
    _sink = logFile.openWrite(mode: FileMode.append);
    _lastFlushTime = DateTime.now(); // Reset flush timer

    // Clean logs occasionally
    _cleanOldLogs();
  }

  /// Write log to file
  Future<void> writeLog(LogRecord record) async {
    _writeAttempts++;
    if (_logDirectory == null) {
      _lastWriteError = 'log directory not initialized';
      _lastWriteErrorTime = DateTime.now();
      return;
    }

    // 1. Prepare content (no lock needed)
    final timestamp = DateFormat('yyyy-MM-dd HH:mm:ss.SSS').format(record.time);
    final level = record.level.name.toUpperCase().padRight(5);
    final tag =
        record.loggerName.isNotEmpty ? ' [${record.loggerName}]' : '';
    final message = record.message;
    final error = record.error != null ? ' | Error: ${record.error}' : '';
    final stackTrace =
        record.stackTrace != null ? '\n${record.stackTrace}' : '';
    final logLine =
        redactSensitive('[$timestamp] $level$tag: $message$error$stackTrace');

    // 2. Critical section: file operations
    // Serialize access to the sink because IOSink.flush() prohibits concurrent usage.
    await _lock.synchronized(() async {
      try {
        await _ensureSinkOpen();

        // write to buffer
        _sink?.writeln(logLine);

        // on warning/severe or every 2s, flush to disk so ADB sees recent calls immediately
        final now = DateTime.now();
        if (record.level >= Level.WARNING ||
            now.difference(_lastFlushTime).inSeconds >= 2) {
          await _sink?.flush();
          _lastFlushTime = now;
        }
        _writeSuccesses++;
        _lastSuccessTime = now;
      } catch (e) {
        // Handle "Bad state: StreamSink is bound to a stream" or "closed"
        _lastWriteError = e.toString();
        _lastWriteErrorTime = DateTime.now();
        debugPrint('Failed to write log to file: $e');

        // Attempt recovery: Close and force null so next write tries to re-open
        try {
          // We are already inside the lock, so we can safely modify _sink
          _sink = null;
        } catch (_) {}
      }
    });
  }

  /// Direct write that bypasses the Logger.root listener pipe — used by
  /// LogViewer's diagnostic button to verify that the file-write side of
  /// the system is healthy independently of whether Logger.root.onRecord
  /// has any listeners attached.
  Future<bool> writeDirectProbe(String message) async {
    final record = LogRecord(
      Level.INFO,
      message,
      'DirectProbe',
    );
    await writeLog(record);
    await _lock.synchronized(() async {
      await _sink?.flush();
    });
    return _lastSuccessTime != null &&
        _lastSuccessTime!
            .isAfter(DateTime.now().subtract(const Duration(seconds: 5)));
  }

  /// Remove log files older than retention days
  Future<void> _cleanOldLogs() async {
    if (_logDirectory == null) {
      return;
    }

    try {
      final now = DateTime.now();
      final cutoffDate = now.subtract(const Duration(days: _retentionDays));

      final files = _logDirectory!.listSync();
      for (var file in files) {
        if (file is File && file.path.endsWith('.log')) {
          try {
            // extract date from filename: app_2025-12-25.log -> 2025-12-25
            final fileName = _extractFileName(file.path);
            if (fileName.startsWith('app_') && fileName.endsWith('.log')) {
              final dateStr = fileName.substring(4, fileName.length - 4);
              final fileDate = DateFormat('yyyy-MM-dd').parse(dateStr);

              if (fileDate.isBefore(cutoffDate)) {
                await file.delete();
              }
            }
          } catch (e) {
            // if parse fails, skip file
            debugPrint(
                'Failed to parse log file date: ${file.path}, error: $e');
          }
        }
      }
    } catch (e) {
      debugPrint('Failed to clean old logs: $e');
    }
  }

  /// Manually trigger cleanup (e.g. on app startup)
  Future<void> cleanOldLogs() => _cleanOldLogs();

  /// Close file stream (call on app exit; not guaranteed on Flutter)
  Future<void> dispose() async {
    await _lock.synchronized(() async {
      await _sink?.flush();
      await _sink?.close();
      _sink = null;
    });
  }

  /// Get all log files (path and name)
  Future<List<File>> getAllLogFiles() async {
    if (_logDirectory == null) {
      return [];
    }

    try {
      // flush buffer so we read latest content
      await _lock.synchronized(() async {
        await _sink?.flush();
      });

      final files = _logDirectory!.listSync();
      final logFiles = <File>[];

      for (var file in files) {
        if (file is File && file.path.endsWith('.log')) {
          logFiles.add(file);
        }
      }

      // sort by filename (newest first)
      logFiles.sort((a, b) => b.path.compareTo(a.path));

      return logFiles;
    } catch (e) {
      debugPrint('Failed to get log files: $e');
      return [];
    }
  }

  /// Get log directory path
  String? getLogDirectoryPath() {
    return _logDirectory?.path;
  }
}
