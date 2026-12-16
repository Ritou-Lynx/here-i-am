import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:intl/intl.dart';
import 'package:logging/logging.dart';
import 'package:memex/data/services/file_logger_service.dart';

void main() {
  late Directory tempRoot;

  setUp(() async {
    tempRoot = await Directory.systemTemp.createTemp('file_logger_test_');
    await FileLoggerService.instance.resetForTesting();
  });

  tearDown(() async {
    await FileLoggerService.instance.resetForTesting();
    if (await tempRoot.exists()) {
      await tempRoot.delete(recursive: true);
    }
  });

  test('writes logger tag, redacts secrets, and flushes immediately on WARNING',
      () async {
    final logDir = Directory('${tempRoot.path}/ext_logs');
    await FileLoggerService.instance.initialize(logDirectory: logDir);

    await FileLoggerService.instance.writeLog(
      LogRecord(
        Level.WARNING,
        'auth=Bearer secret_token_1234567890 key=sk-abcdef1234567890 url=https://a.test/ws?api_key=my_secret_key&model=v1',
        'PcmDuplexCall',
      ),
    );

    final today = DateFormat('yyyy-MM-dd').format(DateTime.now());
    final file = File('${logDir.path}/app_$today.log');
    expect(await file.exists(), isTrue);
    final content = await file.readAsString();
    expect(content, contains('[PcmDuplexCall]'));
    expect(content, contains('Bearer [REDACTED]'));
    expect(content, contains('sk-[REDACTED]'));
    expect(content, contains('?api_key=[REDACTED]&model=v1'));
    expect(content, isNot(contains('secret_token_1234567890')));
    expect(content, isNot(contains('sk-abcdef1234567890')));
    expect(content, isNot(contains('my_secret_key')));
  });

  test('migrates and redacts legacy internal logs once without duplicating',
      () async {
    final legacyDocDir = Directory('${tempRoot.path}/app_flutter');
    final legacyLogsDir = Directory('${legacyDocDir.path}/logs');
    await legacyLogsDir.create(recursive: true);
    final today = DateFormat('yyyy-MM-dd').format(DateTime.now());
    final legacyFile = File('${legacyLogsDir.path}/app_$today.log');
    await legacyFile.writeAsString(
      '[2026-12-15 22:00:00.000] INFO : old call Bearer old_token_123456789012\n',
      flush: true,
    );

    final externalLogDir = Directory('${tempRoot.path}/sdcard_files/logs');
    await FileLoggerService.instance.initialize(
      logDirectory: externalLogDir,
      legacyInternalDocDirectory: legacyDocDir,
    );

    final migratedFile = File('${externalLogDir.path}/app_$today.log');
    expect(await migratedFile.exists(), isTrue);
    expect(await legacyFile.exists(), isFalse);
    final firstRead = await migratedFile.readAsString();
    expect(firstRead, contains('old call Bearer [REDACTED]'));
    expect(firstRead, isNot(contains('old_token_123456789012')));

    // Re-initializing does not duplicate lines.
    await FileLoggerService.instance.resetForTesting();
    await FileLoggerService.instance.initialize(
      logDirectory: externalLogDir,
      legacyInternalDocDirectory: legacyDocDir,
    );
    expect(await migratedFile.readAsString(), equals(firstRead));
  });

  test('cleanOldLogs removes files older than 15 days across path separators',
      () async {
    final logDir = Directory('${tempRoot.path}/cleanup_logs');
    await logDir.create(recursive: true);
    final oldDate = DateFormat('yyyy-MM-dd')
        .format(DateTime.now().subtract(const Duration(days: 20)));
    final recentDate = DateFormat('yyyy-MM-dd').format(DateTime.now());
    final oldFile = File('${logDir.path}/app_$oldDate.log');
    final recentFile = File('${logDir.path}/app_$recentDate.log');
    await oldFile.writeAsString('old\n');
    await recentFile.writeAsString('recent\n');

    await FileLoggerService.instance.initialize(logDirectory: logDir);
    expect(await oldFile.exists(), isFalse);
    expect(await recentFile.exists(), isTrue);
  });
}
