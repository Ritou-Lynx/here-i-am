import 'dart:io';
import 'package:logging/logging.dart';
import 'package:flutter/foundation.dart';
import 'package:memex/data/services/file_logger_service.dart';

bool _isLoggerSetup = false;

/// Initialize the logger configuration
Future<void> setupLogger({Directory? logDirectory}) async {
  if (_isLoggerSetup) return;

  // initialize file logger
  await FileLoggerService.instance.initialize(logDirectory: logDirectory);

  // Only latch once the file sink is actually ready. FileLoggerService swallows
  // its own init errors, so checking readiness here lets a later call (e.g. the
  // next alarm fire) retry instead of silently leaving the background isolate
  // with no file logging at all.
  if (!FileLoggerService.instance.isReady) return;
  _isLoggerSetup = true;

  Logger.root.level = Level.ALL; // Defaults to Level.INFO
  Logger.root.onRecord.listen((record) {
    // Write filelog
    FileLoggerService.instance.writeLog(record);

    // also print to console in debug mode
    if (kDebugMode) {
      debugPrint('${record.level.name}: ${record.time}: ${record.message}');
    }
  });
}

/// Convenience to get a Logger instance
Logger getLogger(String name) {
  return Logger(name);
}
