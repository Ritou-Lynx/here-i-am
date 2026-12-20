import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:dio/dio.dart';
import 'package:memex/agent/mcp/mcp_protocol.dart';
import 'package:memex/data/services/i_mcp_service.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// A single daily weight entry returned by `weight_trend` / `weight_log`.
class WeightEntry {
  const WeightEntry({
    required this.id,
    required this.date,
    required this.weightKg,
    required this.timing,
    this.bodyFatPct,
    this.note,
    this.recordedAt,
  });

  final String id;
  final String date;
  final double weightKg;
  final String timing;
  final double? bodyFatPct;
  final String? note;
  final String? recordedAt;

  factory WeightEntry.fromJson(Map<String, dynamic> json) {
    return WeightEntry(
      id: json['id']?.toString() ?? '',
      date: json['date']?.toString() ?? '',
      weightKg: _parseDouble(
            json['weight_kg'] ?? json['weightKg'] ?? json['weight'],
          ) ??
          0.0,
      timing: _parseTiming(json['timing']),
      bodyFatPct: _parseDouble(json['body_fat_pct'] ?? json['bodyFatPct']),
      note: _parseNullableString(json['note']),
      recordedAt: _parseNullableString(
        json['recorded_at'] ?? json['recordedAt'],
      ),
    );
  }

  Map<String, dynamic> toJson() => {
        'id': id,
        'date': date,
        'weight_kg': weightKg,
        'timing': timing,
        if (bodyFatPct != null) 'body_fat_pct': bodyFatPct,
        if (note != null) 'note': note,
        if (recordedAt != null) 'recorded_at': recordedAt,
      };
}

/// Aggregated weight trend snapshot returned by `weight_trend`.
class WeightTrendSnapshot {
  const WeightTrendSnapshot({
    this.today,
    this.todayEntry,
    this.latestEntry,
    this.deltaVsPrevKg,
    this.avg7dKg,
    this.avg30dKg,
    this.minPeriodKg,
    this.maxPeriodKg,
    this.dailySeries = const [],
    this.entries = const [],
  });

  final String? today;
  final WeightEntry? todayEntry;
  final WeightEntry? latestEntry;
  final double? deltaVsPrevKg;
  final double? avg7dKg;
  final double? avg30dKg;
  final double? minPeriodKg;
  final double? maxPeriodKg;
  final List<WeightEntry> dailySeries;
  final List<WeightEntry> entries;

  bool get hasTodayEntry =>
      todayEntry != null ||
      (today != null && today!.isNotEmpty && latestEntry?.date == today);

  factory WeightTrendSnapshot.fromJson(Map<String, dynamic> json) {
    final today = _parseNullableString(json['today']);
    final todayEntry = _parseEntry(json['today_entry'] ?? json['todayEntry']);
    final latestEntry = _parseEntry(
      json['latest_entry'] ?? json['latestEntry'],
    );
    final dailySeries = _parseEntries(
      json['daily_series'] ?? json['dailySeries'],
    );
    final entries = _parseEntries(json['entries']);

    return WeightTrendSnapshot(
      today: today,
      todayEntry: todayEntry,
      latestEntry: latestEntry ?? (entries.isNotEmpty ? entries.first : null),
      deltaVsPrevKg: _parseDouble(
        json['delta_vs_prev_kg'] ?? json['deltaVsPrevKg'],
      ),
      avg7dKg: _parseDouble(json['avg_7d_kg'] ?? json['avg7dKg']),
      avg30dKg: _parseDouble(json['avg_30d_kg'] ?? json['avg30dKg']),
      minPeriodKg: _parseDouble(json['min_period_kg'] ?? json['minPeriodKg']),
      maxPeriodKg: _parseDouble(json['max_period_kg'] ?? json['maxPeriodKg']),
      dailySeries: dailySeries,
      entries: entries,
    );
  }

  Map<String, dynamic> toJson() => {
        if (today != null) 'today': today,
        if (todayEntry != null) 'today_entry': todayEntry!.toJson(),
        if (latestEntry != null) 'latest_entry': latestEntry!.toJson(),
        if (deltaVsPrevKg != null) 'delta_vs_prev_kg': deltaVsPrevKg,
        if (avg7dKg != null) 'avg_7d_kg': avg7dKg,
        if (avg30dKg != null) 'avg_30d_kg': avg30dKg,
        if (minPeriodKg != null) 'min_period_kg': minPeriodKg,
        if (maxPeriodKg != null) 'max_period_kg': maxPeriodKg,
        'daily_series': dailySeries.map((e) => e.toJson()).toList(),
        'entries': entries.map((e) => e.toJson()).toList(),
      };
}

/// Service for daily weight tracking backed by i MCP (`weight_trend` /
/// `weight_log`) with an instant local `SharedPreferences` cache.
class WeightMcpService {
  WeightMcpService({IMcpQueryService? mcpService})
      : _mcp = mcpService ?? IMcpService.instance;

  static const String cacheKey = 'watchout.weight_trend_cache.v1';

  final IMcpQueryService _mcp;

  /// Loads the latest cached snapshot from `SharedPreferences`, if any.
  Future<WeightTrendSnapshot?> loadCached() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final raw = prefs.getString(cacheKey);
      if (raw == null || raw.trim().isEmpty) return null;
      final decoded = jsonDecode(raw);
      if (decoded is! Map) return null;
      return WeightTrendSnapshot.fromJson(Map<String, dynamic>.from(decoded));
    } catch (_) {
      return null;
    }
  }

  /// Fetches the weight trend from i MCP and persists it to local cache.
  ///
  /// Falls back to [loadCached] when MCP is disconnected or unavailable.
  Future<WeightTrendSnapshot?> fetchTrend({int days = 30}) async {
    try {
      await _mcp.ensureConnected();
      if (!_mcp.isConnected) {
        return await loadCached();
      }

      final result = await _mcp.callTool(
        'weight_trend',
        arguments: {'days': days},
      );
      if (result.isError) {
        return await loadCached();
      }

      final decoded = _decodeJsonMap(result);
      if (decoded == null || _hasPayloadError(decoded)) {
        return await loadCached();
      }

      final snapshot = WeightTrendSnapshot.fromJson(decoded);
      await _saveCached(snapshot);
      return snapshot;
    } catch (_) {
      return await loadCached();
    }
  }

  /// Logs a new daily weight entry via `weight_log` and refreshes the trend.
  Future<({bool ok, String message, WeightTrendSnapshot? snapshot})> logWeight({
    required double weightKg,
    String timing = 'morning',
    double? bodyFatPct,
    String? note,
    String? date,
  }) async {
    final trimmedNote = note?.trim();
    return _mutateAndRefresh(
      arguments: <String, dynamic>{
        'action': 'log',
        'weight_kg': weightKg,
        'timing': timing,
        if (bodyFatPct != null) 'body_fat_pct': bodyFatPct,
        if (trimmedNote != null && trimmedNote.isNotEmpty) 'note': trimmedNote,
        if (date != null && date.trim().isNotEmpty) 'date': date.trim(),
      },
      successMessage: '已记录 ${weightKg.toStringAsFixed(1)} kg',
    );
  }

  /// Updates the latest logged weight entry via `weight_log`.
  Future<({bool ok, String message, WeightTrendSnapshot? snapshot})>
      updateLatest({
    required double weightKg,
    String? note,
  }) async {
    final trimmedNote = note?.trim();
    return _mutateAndRefresh(
      arguments: <String, dynamic>{
        'action': 'update_latest',
        'weight_kg': weightKg,
        if (trimmedNote != null && trimmedNote.isNotEmpty) 'note': trimmedNote,
      },
      successMessage: '已更新为 ${weightKg.toStringAsFixed(1)} kg',
    );
  }

  /// Voids the latest logged weight entry via `weight_log`.
  Future<({bool ok, String message, WeightTrendSnapshot? snapshot})>
      voidLatest() async {
    return _mutateAndRefresh(
      arguments: const <String, dynamic>{'action': 'void_latest'},
      successMessage: '已撤回上一笔体重记录',
    );
  }

  Future<({bool ok, String message, WeightTrendSnapshot? snapshot})>
      _mutateAndRefresh({
    required Map<String, dynamic> arguments,
    required String successMessage,
  }) async {
    try {
      await _mcp.ensureConnected();
      if (!_mcp.isConnected) {
        return (
          ok: false,
          message: _formatConnectionError(_mcp.lastError),
          snapshot: await loadCached(),
        );
      }

      final result = await _mcp.callTool('weight_log', arguments: arguments);
      if (result.isError) {
        return (
          ok: false,
          message: _formatToolError(result.text),
          snapshot: await loadCached(),
        );
      }

      final decoded = _decodeJsonMap(result);
      if (decoded != null && _hasPayloadError(decoded)) {
        final rawError = [
          decoded['error']?.toString(),
          decoded['message']?.toString(),
        ].whereType<String>().where((s) => s.trim().isNotEmpty).join(' ');
        return (
          ok: false,
          message: _formatToolError(rawError),
          snapshot: await loadCached(),
        );
      }

      final snapshot = await fetchTrend();
      return (
        ok: true,
        message: successMessage,
        snapshot: snapshot,
      );
    } catch (error) {
      return (
        ok: false,
        message: _formatException(error),
        snapshot: await loadCached(),
      );
    }
  }

  Future<void> _saveCached(WeightTrendSnapshot snapshot) async {
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.setString(cacheKey, jsonEncode(snapshot.toJson()));
    } catch (_) {
      // Cache persistence is best-effort.
    }
  }

  static Map<String, dynamic>? _decodeJsonMap(McpToolCallResult result) {
    final text = result.text.trim();
    if (text.isEmpty) return null;
    try {
      final decoded = jsonDecode(text);
      if (decoded is Map<String, dynamic>) return decoded;
      if (decoded is Map) return Map<String, dynamic>.from(decoded);
      return null;
    } catch (_) {
      return null;
    }
  }

  static bool _hasPayloadError(Map<String, dynamic> decoded) {
    if (decoded['ok'] == false) return true;
    final error = decoded['error']?.toString();
    return error != null && error.trim().isNotEmpty;
  }

  static String _formatConnectionError(String? lastError) {
    final raw = lastError?.trim() ?? '';
    if (raw.isEmpty) {
      return '还没连接 i MCP，请先到设置里连接';
    }
    return _formatToolError(raw);
  }

  static String _formatException(Object error) {
    if (error is IMcpException) {
      return _formatToolError(error.message);
    }
    if (error is SocketException ||
        error is TimeoutException ||
        error is HandshakeException ||
        error is DioException) {
      return '暂时连不上家里电脑，请确认电脑在线后再试';
    }
    return _formatToolError(error.toString());
  }

  static String _formatToolError(String raw) {
    final text = raw.trim();
    final lower = text.toLowerCase();

    if (lower.contains('insufficient_scope') ||
        lower.contains('i.write') ||
        lower.contains('scope') ||
        lower.contains('403') ||
        lower.contains('forbidden')) {
      return '当前 i MCP 授权缺少写入权限，请到设置里重新授权后再试';
    }
    if (text.contains('授权已失效') ||
        lower.contains('401') ||
        lower.contains('unauthorized') ||
        lower.contains('invalid_grant')) {
      return 'i MCP 授权已失效，请到设置里重新连接';
    }
    if (text.contains('还没连接') ||
        text.contains('请到设置里') ||
        text.contains('没有可用的用户') ||
        lower.contains('not connected')) {
      return text.isNotEmpty ? text : '还没连接 i MCP，请先到设置里连接';
    }
    if (text.contains('离线') ||
        text.contains('连不上') ||
        text.contains('连接失败') ||
        text.contains('超时') ||
        lower.contains('socketexception') ||
        lower.contains('timeoutexception') ||
        lower.contains('connection refused') ||
        lower.contains('failed host lookup') ||
        lower.contains('timed out')) {
      return '暂时连不上家里电脑，请确认电脑在线后再试';
    }
    if (lower.contains('unknown tool') || lower.contains('not found')) {
      return '家里电脑尚未支持体重记录工具，请先更新服务';
    }
    if (text.isNotEmpty) {
      return text;
    }
    return '操作失败，请稍后重试';
  }
}

double? _parseDouble(Object? value) {
  if (value is num) return value.toDouble();
  if (value is String) return double.tryParse(value.trim());
  return null;
}

String? _parseNullableString(Object? value) {
  if (value == null) return null;
  final str = value.toString().trim();
  return str.isEmpty ? null : str;
}

String _parseTiming(Object? value) {
  final raw = value?.toString().trim().toLowerCase() ?? '';
  if (raw == 'morning' || raw == 'evening' || raw == 'other') {
    return raw;
  }
  return raw.isNotEmpty ? raw : 'other';
}

WeightEntry? _parseEntry(Object? value) {
  if (value is Map<String, dynamic>) return WeightEntry.fromJson(value);
  if (value is Map) return WeightEntry.fromJson(Map<String, dynamic>.from(value));
  return null;
}

List<WeightEntry> _parseEntries(Object? value) {
  if (value is! List) return const [];
  final result = <WeightEntry>[];
  for (final item in value) {
    final entry = _parseEntry(item);
    if (entry != null) result.add(entry);
  }
  return result;
}
