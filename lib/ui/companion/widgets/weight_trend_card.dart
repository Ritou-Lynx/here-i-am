import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:memex/data/services/weight_mcp_service.dart';

const _healthAccent = Color(0xFF737B46);
const _healthInk = Color(0xFF293025);
const _healthMuted = Color(0xFF667061);
const _healthSurface = Color(0xEDE7E8D1);
const _healthSheetSurface = Color(0xFFF4F3E6);
const _healthGreen = Color(0xFF5F7658);
const _healthWarm = Color(0xFF9A702E);
const _healthHeart = Color(0xFF9B5B52);

/// Daily weight tracking & 30-day trend card at the top of `CompanionHealthPanel`.
class WeightTrendCard extends StatefulWidget {
  const WeightTrendCard({
    super.key,
    this.service,
  });

  final WeightMcpService? service;

  @override
  State<WeightTrendCard> createState() => WeightTrendCardState();
}

class WeightTrendCardState extends State<WeightTrendCard> {
  late WeightMcpService _service;
  WeightTrendSnapshot? _snapshot;
  bool _initialLoading = true;
  bool _refreshing = false;
  bool _mutating = false;

  @override
  void initState() {
    super.initState();
    _service = widget.service ?? WeightMcpService();
    unawaited(_initLoad());
  }

  @override
  void didUpdateWidget(covariant WeightTrendCard oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.service != oldWidget.service) {
      _service = widget.service ?? WeightMcpService();
      unawaited(refresh());
    }
  }

  Future<void> _initLoad() async {
    final cached = await _service.loadCached();
    if (!mounted) return;
    if (cached != null) {
      setState(() {
        _snapshot = cached;
        _initialLoading = false;
      });
    }
    await refresh();
  }

  /// Refreshes the weight trend from i MCP (falling back to cache offline).
  Future<void> refresh() async {
    if (_refreshing) return;
    if (mounted) {
      setState(() => _refreshing = true);
    }
    try {
      final fresh = await _service.fetchTrend();
      if (!mounted) return;
      setState(() {
        if (fresh != null) {
          _snapshot = fresh;
        }
        _initialLoading = false;
        _refreshing = false;
      });
    } catch (_) {
      if (mounted) {
        setState(() {
          _initialLoading = false;
          _refreshing = false;
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final snapshot = _snapshot;
    final latest = snapshot?.latestEntry;
    final hasToday = snapshot?.hasTodayEntry ?? false;
    final series = snapshot?.dailySeries ?? const <WeightEntry>[];

    return Container(
      padding: const EdgeInsets.all(18),
      decoration: BoxDecoration(
        color: _healthSurface,
        borderRadius: BorderRadius.circular(20),
        border: Border.all(color: const Color(0xA8FFFFFF), width: 0.8),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          _buildHeader(hasToday),
          const SizedBox(height: 14),
          if (_initialLoading && snapshot == null)
            const Padding(
              padding: EdgeInsets.symmetric(vertical: 12),
              child: Row(
                children: [
                  SizedBox(
                    width: 16,
                    height: 16,
                    child: CircularProgressIndicator(
                      strokeWidth: 2,
                      color: _healthAccent,
                    ),
                  ),
                  SizedBox(width: 10),
                  Text(
                    '正在读取体重记录…',
                    style: TextStyle(fontSize: 13, color: _healthMuted),
                  ),
                ],
              ),
            )
          else if (latest == null)
            _buildEmptyState()
          else
            _buildMetricsBody(snapshot!, latest, series),
        ],
      ),
    );
  }

  Widget _buildHeader(bool hasToday) {
    return Row(
      children: [
        Container(
          width: 34,
          height: 34,
          decoration: BoxDecoration(
            color: _healthAccent.withValues(alpha: 0.12),
            borderRadius: BorderRadius.circular(10),
          ),
          child: const Icon(
            Icons.monitor_weight_outlined,
            size: 19,
            color: _healthAccent,
          ),
        ),
        const SizedBox(width: 10),
        const Text(
          '每日体重',
          style: TextStyle(
            fontSize: 16,
            fontWeight: FontWeight.w600,
            color: _healthInk,
          ),
        ),
        const SizedBox(width: 8),
        Container(
          padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
          decoration: BoxDecoration(
            color: hasToday
                ? _healthGreen.withValues(alpha: 0.14)
                : _healthMuted.withValues(alpha: 0.11),
            borderRadius: BorderRadius.circular(999),
          ),
          child: Text(
            hasToday ? '今日已记' : '今日待记',
            style: TextStyle(
              fontSize: 11,
              fontWeight: FontWeight.w500,
              color: hasToday ? _healthGreen : _healthMuted,
            ),
          ),
        ),
        const Spacer(),
        TextButton(
          key: const Key('weight_card_add_btn'),
          onPressed: _mutating ? null : () => _openWeightSheet(),
          style: TextButton.styleFrom(
            foregroundColor: Colors.white,
            backgroundColor: _healthAccent,
            disabledBackgroundColor: _healthAccent.withValues(alpha: 0.45),
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 7),
            minimumSize: const Size(0, 32),
            tapTargetSize: MaterialTapTargetSize.shrinkWrap,
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(999),
            ),
          ),
          child: const Text(
            '+ 记体重',
            style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600),
          ),
        ),
      ],
    );
  }

  Widget _buildEmptyState() {
    return const Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          '尚未记录',
          style: TextStyle(
            fontSize: 22,
            fontWeight: FontWeight.w600,
            color: _healthInk,
          ),
        ),
        SizedBox(height: 6),
        Text(
          '也可以直接对林埃说“帮我记一下今天体重”',
          style: TextStyle(
            fontSize: 13,
            height: 1.4,
            color: _healthMuted,
          ),
        ),
      ],
    );
  }

  Widget _buildMetricsBody(
    WeightTrendSnapshot snapshot,
    WeightEntry latest,
    List<WeightEntry> series,
  ) {
    final deltaText = _formatDelta(snapshot.deltaVsPrevKg);
    final deltaColor = _deltaColor(snapshot.deltaVsPrevKg);
    final avg7d = snapshot.avg7dKg;
    final timingLabel = _timingLabel(latest.timing);

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          crossAxisAlignment: CrossAxisAlignment.end,
          children: [
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    crossAxisAlignment: CrossAxisAlignment.baseline,
                    textBaseline: TextBaseline.alphabetic,
                    children: [
                      Text(
                        latest.weightKg.toStringAsFixed(1),
                        style: const TextStyle(
                          fontSize: 30,
                          fontWeight: FontWeight.w700,
                          color: _healthInk,
                          height: 1.08,
                        ),
                      ),
                      const SizedBox(width: 4),
                      const Text(
                        'kg',
                        style: TextStyle(
                          fontSize: 14,
                          fontWeight: FontWeight.w500,
                          color: _healthMuted,
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 4),
                  Text(
                    [
                      if (latest.date.isNotEmpty) latest.date,
                      timingLabel,
                      if (latest.note != null && latest.note!.isNotEmpty)
                        latest.note!,
                    ].join(' · '),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(fontSize: 12, color: _healthMuted),
                  ),
                ],
              ),
            ),
            const SizedBox(width: 12),
            Column(
              crossAxisAlignment: CrossAxisAlignment.end,
              children: [
                if (deltaText != null)
                  Container(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 8,
                      vertical: 3,
                    ),
                    decoration: BoxDecoration(
                      color: deltaColor.withValues(alpha: 0.12),
                      borderRadius: BorderRadius.circular(8),
                    ),
                    child: Text(
                      deltaText,
                      style: TextStyle(
                        fontSize: 12,
                        fontWeight: FontWeight.w600,
                        color: deltaColor,
                      ),
                    ),
                  ),
                if (avg7d != null) ...[
                  const SizedBox(height: 6),
                  Text(
                    '7日均 ${avg7d.toStringAsFixed(1)} kg',
                    style: const TextStyle(
                      fontSize: 12,
                      fontWeight: FontWeight.w500,
                      color: _healthMuted,
                    ),
                  ),
                ],
              ],
            ),
          ],
        ),
        if (series.length >= 2) ...[
          const SizedBox(height: 14),
          _buildSparkline(snapshot, series),
        ],
        const SizedBox(height: 10),
        Row(
          children: [
            TextButton.icon(
              key: const Key('weight_card_edit_latest_btn'),
              onPressed: _mutating
                  ? null
                  : () => _openWeightSheet(editingEntry: latest),
              icon: const Icon(Icons.edit_outlined, size: 14),
              label: const Text('改上一笔'),
              style: TextButton.styleFrom(
                foregroundColor: _healthAccent,
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                minimumSize: const Size(0, 30),
                tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                textStyle: const TextStyle(
                  fontSize: 12,
                  fontWeight: FontWeight.w500,
                ),
              ),
            ),
            const SizedBox(width: 6),
            TextButton.icon(
              key: const Key('weight_card_void_latest_btn'),
              onPressed: _mutating ? null : _voidLatest,
              icon: const Icon(Icons.undo_rounded, size: 14),
              label: const Text('撤回上一笔'),
              style: TextButton.styleFrom(
                foregroundColor: _healthMuted,
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                minimumSize: const Size(0, 30),
                tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                textStyle: const TextStyle(
                  fontSize: 12,
                  fontWeight: FontWeight.w500,
                ),
              ),
            ),
            if (_mutating || _refreshing) ...[
              const Spacer(),
              const SizedBox(
                width: 14,
                height: 14,
                child: CircularProgressIndicator(
                  strokeWidth: 1.8,
                  color: _healthAccent,
                ),
              ),
            ],
          ],
        ),
      ],
    );
  }

  Widget _buildSparkline(
    WeightTrendSnapshot snapshot,
    List<WeightEntry> series,
  ) {
    final weights = series.map((e) => e.weightKg).toList(growable: false);
    final minVal = snapshot.minPeriodKg ?? weights.reduce(math.min);
    final maxVal = snapshot.maxPeriodKg ?? weights.reduce(math.max);

    return Container(
      padding: const EdgeInsets.fromLTRB(12, 10, 12, 8),
      decoration: BoxDecoration(
        color: Colors.white.withValues(alpha: 0.45),
        borderRadius: BorderRadius.circular(14),
        border: Border.all(
          color: _healthAccent.withValues(alpha: 0.14),
          width: 0.8,
        ),
      ),
      child: Column(
        children: [
          SizedBox(
            height: 64,
            width: double.infinity,
            child: CustomPaint(
              painter: _WeightSparklinePainter(
                weights: weights,
                lineColor: _healthAccent,
              ),
            ),
          ),
          const SizedBox(height: 6),
          Row(
            children: [
              Text(
                '最低 ${minVal.toStringAsFixed(1)} kg',
                style: const TextStyle(fontSize: 11, color: _healthMuted),
              ),
              const Spacer(),
              Text(
                '最高 ${maxVal.toStringAsFixed(1)} kg',
                style: const TextStyle(fontSize: 11, color: _healthMuted),
              ),
            ],
          ),
        ],
      ),
    );
  }

  Future<void> _voidLatest() async {
    if (_mutating) return;
    setState(() => _mutating = true);
    try {
      final res = await _service.voidLatest();
      if (!mounted) return;
      setState(() {
        if (res.ok) {
          _snapshot = res.snapshot;
        }
        _mutating = false;
      });
      _showSnackBar(res.message);
    } catch (e) {
      if (!mounted) return;
      setState(() => _mutating = false);
      _showSnackBar('撤回失败：$e');
    }
  }

  Future<void> _openWeightSheet({WeightEntry? editingEntry}) async {
    final result = await showModalBottomSheet<
        ({String message, WeightTrendSnapshot? snapshot})>(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      builder: (_) => _WeightEntrySheet(
        service: _service,
        editingEntry: editingEntry,
      ),
    );
    if (!mounted || result == null) return;
    setState(() {
      if (result.snapshot != null) {
        _snapshot = result.snapshot;
      }
    });
    _showSnackBar(result.message);
  }

  void _showSnackBar(String message) {
    final messenger = ScaffoldMessenger.maybeOf(context);
    messenger?.showSnackBar(
      SnackBar(
        content: Text(message),
        duration: const Duration(seconds: 3),
      ),
    );
  }

  static String? _formatDelta(double? delta) {
    if (delta == null) return null;
    if (delta.abs() < 0.05) return '较上次 持平';
    final sign = delta > 0 ? '+' : '';
    return '较上次 $sign${delta.toStringAsFixed(1)} kg';
  }

  static Color _deltaColor(double? delta) {
    if (delta == null || delta.abs() < 0.05) return _healthMuted;
    return delta > 0 ? _healthWarm : _healthGreen;
  }

  static String _timingLabel(String timing) {
    return switch (timing) {
      'morning' => '晨起空腹',
      'evening' => '晚间',
      _ => '其他',
    };
  }
}

class _WeightEntrySheet extends StatefulWidget {
  const _WeightEntrySheet({
    required this.service,
    this.editingEntry,
  });

  final WeightMcpService service;
  final WeightEntry? editingEntry;

  @override
  State<_WeightEntrySheet> createState() => _WeightEntrySheetState();
}

class _WeightEntrySheetState extends State<_WeightEntrySheet> {
  late final TextEditingController _weightController;
  late final TextEditingController _noteController;
  late String _selectedTiming;
  String? _formError;
  bool _saving = false;

  bool get _isEdit => widget.editingEntry != null;

  @override
  void initState() {
    super.initState();
    final entry = widget.editingEntry;
    _weightController = TextEditingController(
      text: entry != null ? entry.weightKg.toStringAsFixed(1) : '',
    );
    _noteController = TextEditingController(text: entry?.note ?? '');
    final timing = entry?.timing ?? 'morning';
    _selectedTiming =
        (timing == 'morning' || timing == 'evening' || timing == 'other')
            ? timing
            : 'other';
  }

  @override
  void dispose() {
    _weightController.dispose();
    _noteController.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    final raw = _weightController.text.trim();
    final parsed = double.tryParse(raw);
    if (parsed == null || parsed <= 0 || parsed >= 500) {
      setState(() {
        _formError = '请输入有效的体重数值（kg）';
      });
      return;
    }

    setState(() {
      _saving = true;
      _formError = null;
    });

    final result = _isEdit
        ? await widget.service.updateLatest(
            weightKg: parsed,
            note: _noteController.text,
          )
        : await widget.service.logWeight(
            weightKg: parsed,
            timing: _selectedTiming,
            note: _noteController.text,
          );

    if (!mounted) return;
    if (result.ok) {
      Navigator.of(context).pop((
        message: result.message,
        snapshot: result.snapshot,
      ));
    } else {
      setState(() {
        _saving = false;
        _formError = result.message;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: EdgeInsets.only(
        bottom: MediaQuery.viewInsetsOf(context).bottom,
      ),
      child: Container(
        decoration: const BoxDecoration(
          color: _healthSheetSurface,
          borderRadius: BorderRadius.vertical(
            top: Radius.circular(24),
          ),
        ),
        padding: const EdgeInsets.fromLTRB(20, 16, 20, 24),
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Center(
                child: Container(
                  width: 36,
                  height: 4,
                  decoration: BoxDecoration(
                    color: _healthMuted.withValues(alpha: 0.25),
                    borderRadius: BorderRadius.circular(2),
                  ),
                ),
              ),
              const SizedBox(height: 14),
              Text(
                _isEdit ? '修改上一笔体重' : '记录今日体重',
                style: const TextStyle(
                  fontSize: 17,
                  fontWeight: FontWeight.w600,
                  color: _healthInk,
                ),
              ),
              const SizedBox(height: 14),
              TextField(
                key: const Key('weight_input_field'),
                controller: _weightController,
                autofocus: true,
                keyboardType: const TextInputType.numberWithOptions(
                  decimal: true,
                ),
                decoration: InputDecoration(
                  labelText: '体重 (kg)',
                  hintText: '例如 52.4',
                  suffixText: 'kg',
                  filled: true,
                  fillColor: Colors.white.withValues(alpha: 0.75),
                  border: OutlineInputBorder(
                    borderRadius: BorderRadius.circular(14),
                    borderSide: BorderSide(
                      color: _healthAccent.withValues(alpha: 0.25),
                    ),
                  ),
                  enabledBorder: OutlineInputBorder(
                    borderRadius: BorderRadius.circular(14),
                    borderSide: BorderSide(
                      color: _healthAccent.withValues(alpha: 0.25),
                    ),
                  ),
                  focusedBorder: OutlineInputBorder(
                    borderRadius: BorderRadius.circular(14),
                    borderSide: const BorderSide(
                      color: _healthAccent,
                      width: 1.4,
                    ),
                  ),
                ),
              ),
              const SizedBox(height: 12),
              Wrap(
                spacing: 8,
                runSpacing: 8,
                children: [
                  _timingChip(label: '晨起空腹', value: 'morning'),
                  _timingChip(label: '晚间', value: 'evening'),
                  _timingChip(label: '其他', value: 'other'),
                ],
              ),
              const SizedBox(height: 12),
              TextField(
                key: const Key('weight_note_field'),
                controller: _noteController,
                maxLines: 2,
                minLines: 1,
                decoration: InputDecoration(
                  labelText: '备注（可选）',
                  hintText: '如：运动后、餐后等',
                  filled: true,
                  fillColor: Colors.white.withValues(alpha: 0.75),
                  border: OutlineInputBorder(
                    borderRadius: BorderRadius.circular(14),
                    borderSide: BorderSide(
                      color: _healthAccent.withValues(alpha: 0.25),
                    ),
                  ),
                  enabledBorder: OutlineInputBorder(
                    borderRadius: BorderRadius.circular(14),
                    borderSide: BorderSide(
                      color: _healthAccent.withValues(alpha: 0.25),
                    ),
                  ),
                  focusedBorder: OutlineInputBorder(
                    borderRadius: BorderRadius.circular(14),
                    borderSide: const BorderSide(
                      color: _healthAccent,
                      width: 1.4,
                    ),
                  ),
                ),
              ),
              if (_formError != null) ...[
                const SizedBox(height: 10),
                Text(
                  _formError!,
                  style: const TextStyle(
                    fontSize: 12,
                    color: _healthHeart,
                  ),
                ),
              ],
              const SizedBox(height: 16),
              Row(
                mainAxisAlignment: MainAxisAlignment.end,
                children: [
                  TextButton(
                    onPressed:
                        _saving ? null : () => Navigator.of(context).pop(),
                    style: TextButton.styleFrom(
                      foregroundColor: _healthMuted,
                    ),
                    child: const Text('取消'),
                  ),
                  const SizedBox(width: 8),
                  FilledButton(
                    key: const Key('weight_save_btn'),
                    onPressed: _saving ? null : _submit,
                    style: FilledButton.styleFrom(
                      backgroundColor: _healthAccent,
                      foregroundColor: Colors.white,
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(12),
                      ),
                    ),
                    child: _saving
                        ? const SizedBox(
                            width: 16,
                            height: 16,
                            child: CircularProgressIndicator(
                              strokeWidth: 2,
                              color: Colors.white,
                            ),
                          )
                        : const Text('保存'),
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _timingChip({
    required String label,
    required String value,
  }) {
    final selected = _selectedTiming == value;
    return ChoiceChip(
      key: Key('weight_timing_chip_$value'),
      label: Text(label),
      selected: selected,
      onSelected: _saving
          ? null
          : (_) => setState(() => _selectedTiming = value),
      selectedColor: _healthAccent.withValues(alpha: 0.20),
      backgroundColor: Colors.white.withValues(alpha: 0.7),
      labelStyle: TextStyle(
        fontSize: 12,
        fontWeight: selected ? FontWeight.w600 : FontWeight.w400,
        color: selected ? _healthInk : _healthMuted,
      ),
      side: BorderSide(
        color: selected ? _healthAccent : _healthAccent.withValues(alpha: 0.2),
      ),
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(999),
      ),
    );
  }
}

class _WeightSparklinePainter extends CustomPainter {
  const _WeightSparklinePainter({
    required this.weights,
    required this.lineColor,
  });

  final List<double> weights;
  final Color lineColor;

  @override
  void paint(Canvas canvas, Size size) {
    if (weights.length < 2 || size.width <= 0 || size.height <= 0) return;

    const horizontalPad = 6.0;
    const verticalPad = 8.0;
    final drawWidth = math.max(1.0, size.width - horizontalPad * 2);
    final drawHeight = math.max(1.0, size.height - verticalPad * 2);

    final minWeight = weights.reduce(math.min);
    final maxWeight = weights.reduce(math.max);
    final span = maxWeight - minWeight;

    final points = <Offset>[];
    for (var i = 0; i < weights.length; i++) {
      final t = i / (weights.length - 1);
      final x = horizontalPad + t * drawWidth;
      final normalized =
          span < 0.0001 ? 0.5 : (weights[i] - minWeight) / span;
      final y = verticalPad + (1.0 - normalized) * drawHeight;
      points.add(Offset(x, y));
    }

    final guidePaint = Paint()
      ..color = lineColor.withValues(alpha: 0.14)
      ..strokeWidth = 0.8;
    canvas.drawLine(
      Offset(horizontalPad, verticalPad + drawHeight),
      Offset(size.width - horizontalPad, verticalPad + drawHeight),
      guidePaint,
    );

    final linePath = Path()..moveTo(points.first.dx, points.first.dy);
    for (var i = 1; i < points.length; i++) {
      linePath.lineTo(points[i].dx, points[i].dy);
    }

    final fillPath = Path.from(linePath)
      ..lineTo(points.last.dx, size.height - verticalPad)
      ..lineTo(points.first.dx, size.height - verticalPad)
      ..close();

    final fillPaint = Paint()
      ..shader = LinearGradient(
        begin: Alignment.topCenter,
        end: Alignment.bottomCenter,
        colors: [
          lineColor.withValues(alpha: 0.22),
          lineColor.withValues(alpha: 0.0),
        ],
      ).createShader(Rect.fromLTWH(0, 0, size.width, size.height));
    canvas.drawPath(fillPath, fillPaint);

    final strokePaint = Paint()
      ..color = lineColor
      ..strokeWidth = 2.2
      ..style = PaintingStyle.stroke
      ..strokeCap = StrokeCap.round
      ..strokeJoin = StrokeJoin.round;
    canvas.drawPath(linePath, strokePaint);

    final dotPaint = Paint()
      ..color = lineColor.withValues(alpha: 0.45)
      ..style = PaintingStyle.fill;
    for (var i = 0; i < points.length - 1; i++) {
      canvas.drawCircle(points[i], 2.2, dotPaint);
    }

    final latestBorder = Paint()
      ..color = Colors.white
      ..style = PaintingStyle.fill;
    final latestDot = Paint()
      ..color = lineColor
      ..style = PaintingStyle.fill;
    canvas.drawCircle(points.last, 4.5, latestBorder);
    canvas.drawCircle(points.last, 3.2, latestDot);
  }

  @override
  bool shouldRepaint(covariant _WeightSparklinePainter oldDelegate) {
    if (oldDelegate.lineColor != lineColor) return true;
    if (oldDelegate.weights.length != weights.length) return true;
    for (var i = 0; i < weights.length; i++) {
      if (oldDelegate.weights[i] != weights[i]) return true;
    }
    return false;
  }
}
