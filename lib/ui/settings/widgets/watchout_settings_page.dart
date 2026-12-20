import 'package:flutter/material.dart';
import 'package:memex/data/services/watchout/watchout_contracts.dart';
import 'package:memex/data/services/watchout/watchout_models.dart';
import 'package:memex/ui/core/themes/spring_rain_ui_tokens.dart';

/// Settings and today's dashboard page for the Watch-out companion reminder
/// system.
class WatchoutSettingsPage extends StatefulWidget {
  const WatchoutSettingsPage({super.key, this.controller});

  /// Optional global factory set during app wiring (e.g.
  /// `() => WatchoutCompanionService.instance`) so routes pushed without an
  /// explicit controller still bind automatically.
  static WatchoutSettingsController Function()? defaultControllerFactory;

  final WatchoutSettingsController? controller;

  @override
  State<WatchoutSettingsPage> createState() => _WatchoutSettingsPageState();
}

class _WatchoutSettingsPageState extends State<WatchoutSettingsPage>
    with WidgetsBindingObserver {
  WatchoutSettingsController? _controller;
  WatchoutDashboardSnapshot? _snapshot;
  bool _loading = true;
  bool _busy = false;
  bool _syncing = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _controller = _resolveController();
    _loadSnapshot();
  }

  @override
  void didUpdateWidget(covariant WatchoutSettingsPage oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.controller != oldWidget.controller || _controller == null) {
      final resolved = _resolveController();
      if (resolved != _controller) {
        _controller = resolved;
        _loadSnapshot();
      }
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed && _controller != null) {
      _loadSnapshot(silent: true);
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  WatchoutSettingsController? _resolveController() {
    return widget.controller ??
        WatchoutSettingsPage.defaultControllerFactory?.call();
  }

  Future<void> _loadSnapshot({bool silent = false}) async {
    final controller = _controller ?? _resolveController();
    if (controller == null) {
      if (!mounted) return;
      setState(() {
        _controller = null;
        _loading = false;
        _error = null;
      });
      return;
    }
    _controller = controller;
    if (!silent && mounted) {
      setState(() {
        _loading = _snapshot == null;
        _error = null;
      });
    }
    try {
      final snapshot = await controller.loadSnapshot();
      if (!mounted) return;
      setState(() {
        _snapshot = snapshot;
        _loading = false;
        _error = null;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _error = '读取随身提醒状态失败：$e';
      });
    }
  }

  Future<void> _mutate(
    Future<dynamic> Function(WatchoutSettingsController controller) action, {
    bool isSync = false,
  }) async {
    final controller = _controller;
    if (controller == null || _busy) return;
    setState(() {
      _busy = true;
      if (isSync) _syncing = true;
    });
    try {
      final result = await action(controller);
      final updated = await controller.loadSnapshot();
      if (!mounted) return;
      setState(() {
        _snapshot = updated;
        _error = null;
      });
      if (result == false) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('操作未能同步到 i MCP，请检查连接后重试')),
        );
      }
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('操作未完成：$e')),
      );
    } finally {
      if (mounted) {
        setState(() {
          _busy = false;
          if (isSync) _syncing = false;
        });
      }
    }
  }

  Future<void> _openUsageAccess(WatchoutSettingsController controller) async {
    if (_busy) return;
    setState(() => _busy = true);
    try {
      await controller.openUsageAccessSettings();
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('无法打开系统授权页：$e')),
        );
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final tokens = context.springRainUi;
    return Scaffold(
      key: const ValueKey('watchout_settings_page'),
      backgroundColor: tokens.canvas,
      appBar: AppBar(title: const Text('随身提醒与今日看板')),
      body: SafeArea(
        child: _buildBody(tokens),
      ),
    );
  }

  Widget _buildBody(SpringRainUiTokens tokens) {
    if (_loading) {
      return const Center(child: CircularProgressIndicator());
    }
    final controller = _controller;
    if (controller == null) {
      return _buildUnboundState(tokens);
    }
    final snapshot = _snapshot;
    if (snapshot == null) {
      return _buildErrorState(tokens);
    }

    return RefreshIndicator(
      onRefresh: () => _loadSnapshot(silent: true),
      child: ListView(
        padding: EdgeInsets.fromLTRB(
          tokens.space16,
          tokens.space12,
          tokens.space16,
          tokens.space32,
        ),
        children: [
          if (_error != null) ...[
            _MessageBanner(
              text: _error!,
              icon: Icons.error_outline_rounded,
              color: tokens.error,
              background: tokens.errorSoft,
              tokens: tokens,
            ),
            SizedBox(height: tokens.space12),
          ],
          _buildMasterSwitchCard(tokens, snapshot),
          if (snapshot.activeWorkout != null) ...[
            SizedBox(height: tokens.space12),
            _buildActiveWorkoutCard(tokens, snapshot.activeWorkout!),
          ],
          if (snapshot.ptSummary != null ||
              snapshot.activeOverrides.isNotEmpty) ...[
            SizedBox(height: tokens.space12),
            _buildRehabAndScheduleCard(tokens, snapshot),
          ],
          SizedBox(height: tokens.space12),
          _buildPlaceModeCard(tokens, snapshot),
          SizedBox(height: tokens.space12),
          _buildDisturbAndCallCard(tokens, snapshot),
          SizedBox(height: tokens.space12),
          _buildPackageTriggerCard(tokens, controller, snapshot),
          SizedBox(height: tokens.space12),
          _buildOutlineCard(tokens, snapshot),
          SizedBox(height: tokens.space12),
          _buildLessonsCard(tokens, controller),
          SizedBox(height: tokens.space12),
          _buildRecentLogsCard(tokens, snapshot),
        ],
      ),
    );
  }

  Widget _buildUnboundState(SpringRainUiTokens tokens) {
    return Center(
      child: Padding(
        padding: EdgeInsets.all(tokens.space24),
        child: Card(
          child: Padding(
            padding: EdgeInsets.all(tokens.space20),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Icon(
                  Icons.notifications_paused_outlined,
                  size: 40,
                  color: tokens.iconMuted,
                ),
                SizedBox(height: tokens.space12),
                Text(
                  '随身提醒服务初始化中',
                  style: Theme.of(context).textTheme.titleMedium,
                  textAlign: TextAlign.center,
                ),
                SizedBox(height: tokens.space8),
                Text(
                  '尚未绑定随身提醒控制器，请稍后重试或返回设置页重新进入。',
                  style: Theme.of(context).textTheme.bodySmall?.copyWith(
                        color: tokens.textSecondary,
                      ),
                  textAlign: TextAlign.center,
                ),
                SizedBox(height: tokens.space16),
                FilledButton.tonal(
                  onPressed: () {
                    setState(() {
                      _controller = _resolveController();
                      _loading = _controller != null;
                    });
                    _loadSnapshot();
                  },
                  child: const Text('重新检查'),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }

  Widget _buildErrorState(SpringRainUiTokens tokens) {
    return Center(
      child: Padding(
        padding: EdgeInsets.all(tokens.space24),
        child: Card(
          child: Padding(
            padding: EdgeInsets.all(tokens.space20),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Icon(Icons.error_outline_rounded, size: 36, color: tokens.error),
                SizedBox(height: tokens.space12),
                Text(
                  _error ?? '暂时无法读取随身提醒数据',
                  style: Theme.of(context).textTheme.bodyMedium,
                  textAlign: TextAlign.center,
                ),
                SizedBox(height: tokens.space16),
                FilledButton(
                  onPressed: () => _loadSnapshot(),
                  child: const Text('重试'),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }

  Widget _buildMasterSwitchCard(
    SpringRainUiTokens tokens,
    WatchoutDashboardSnapshot snapshot,
  ) {
    return _SectionCard(
      tokens: tokens,
      children: [
        SwitchListTile(
          key: const ValueKey('watchout_enabled_switch'),
          contentPadding: EdgeInsets.zero,
          title: const Text('随身注意事项提醒'),
          subtitle: const Text('后台同步今日大纲、坐姿/外出节点与情境教训'),
          value: snapshot.enabled,
          onChanged: _busy
              ? null
              : (value) => _mutate((c) => c.setEnabled(value)),
        ),
        const Divider(height: 16),
        Row(
          children: [
            Expanded(
              child: Text(
                '上次同步：${_formatSyncTime(snapshot.lastSyncedAtIso)}',
                maxLines: 2,
                overflow: TextOverflow.ellipsis,
                style: Theme.of(context).textTheme.bodySmall?.copyWith(
                      color: tokens.textSecondary,
                    ),
              ),
            ),
            SizedBox(width: tokens.space8),
            OutlinedButton.icon(
              key: const ValueKey('watchout_sync_now_button'),
              onPressed:
                  _busy ? null : () => _mutate((c) => c.syncNow(), isSync: true),
              icon: _syncing
                  ? const SizedBox(
                      width: 14,
                      height: 14,
                      child: CircularProgressIndicator(strokeWidth: 2),
                    )
                  : const Icon(Icons.sync_rounded, size: 18),
              label: const Text('立即同步'),
            ),
          ],
        ),
      ],
    );
  }

  Widget _buildActiveWorkoutCard(
    SpringRainUiTokens tokens,
    WatchoutActiveWorkout workout,
  ) {
    final badges = <String>[
      if (workout.totalSteps > 0)
        '第 ${workout.completedSteps}/${workout.totalSteps} 步',
      if (workout.currentSet > 0) '第 ${workout.currentSet} 组',
    ];
    final badgeText = badges.join(' · ');
    final summary = workout.progressSummary.trim().isNotEmpty
        ? workout.progressSummary.trim()
        : (workout.totalSteps > 0
            ? '已完成 ${workout.completedSteps} / ${workout.totalSteps} 步'
            : '训练进行中');
    final focusNote = workout.focusNote?.trim();
    final nextPrompt = workout.nextPrompt?.trim();

    return Card(
      key: const ValueKey('watchout_active_workout_card'),
      color: tokens.surfaceRaised,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(tokens.radius18),
        side: BorderSide(color: tokens.accent.withValues(alpha: 0.35)),
      ),
      child: Padding(
        padding: EdgeInsets.all(tokens.space16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Container(
                  padding: EdgeInsets.all(tokens.space6),
                  decoration: BoxDecoration(
                    color: tokens.accentSoft,
                    borderRadius: BorderRadius.circular(tokens.radius10),
                  ),
                  child: Icon(
                    Icons.fitness_center_rounded,
                    size: 18,
                    color: tokens.accent,
                  ),
                ),
                SizedBox(width: tokens.space8),
                Expanded(
                  child: Text(
                    '进行中训练单',
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: Theme.of(context).textTheme.titleMedium?.copyWith(
                          color: tokens.accent,
                          fontWeight: FontWeight.w600,
                        ),
                  ),
                ),
                if (badgeText.isNotEmpty) ...[
                  SizedBox(width: tokens.space8),
                  Container(
                    padding: EdgeInsets.symmetric(
                      horizontal: tokens.space8,
                      vertical: tokens.space2,
                    ),
                    decoration: BoxDecoration(
                      color: tokens.accentSoft,
                      borderRadius: BorderRadius.circular(tokens.radiusPill),
                    ),
                    child: Text(
                      badgeText,
                      style: Theme.of(context).textTheme.labelMedium?.copyWith(
                            color: tokens.accent,
                            fontWeight: FontWeight.w600,
                          ),
                    ),
                  ),
                ],
              ],
            ),
            SizedBox(height: tokens.space12),
            Text(
              workout.title,
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
              style: Theme.of(context).textTheme.titleSmall?.copyWith(
                    fontWeight: FontWeight.w600,
                  ),
            ),
            SizedBox(height: tokens.space6),
            Text(
              summary,
              style: Theme.of(context).textTheme.bodyMedium?.copyWith(
                    color: tokens.textSecondary,
                  ),
            ),
            if (focusNote != null && focusNote.isNotEmpty) ...[
              SizedBox(height: tokens.space12),
              Container(
                width: double.infinity,
                padding: EdgeInsets.all(tokens.space12),
                decoration: BoxDecoration(
                  color: tokens.goldSoft,
                  borderRadius: BorderRadius.circular(tokens.radius10),
                ),
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Icon(
                      Icons.tips_and_updates_outlined,
                      size: 16,
                      color: tokens.warning,
                    ),
                    SizedBox(width: tokens.space8),
                    Expanded(
                      child: Text(
                        focusNote,
                        style: Theme.of(context).textTheme.bodySmall?.copyWith(
                              color: tokens.textPrimary,
                            ),
                      ),
                    ),
                  ],
                ),
              ),
            ],
            if (nextPrompt != null && nextPrompt.isNotEmpty) ...[
              SizedBox(height: tokens.space8),
              Text(
                '下一步：$nextPrompt',
                style: Theme.of(context).textTheme.bodySmall?.copyWith(
                      color: tokens.textSecondary,
                    ),
              ),
            ],
          ],
        ),
      ),
    );
  }

  String _formatPtTypeLabel(String? raw) {
    return switch (raw) {
      'rehab_correction' => '康复矫正',
      'core_training' => '核心训练',
      'other' => '综合训练',
      _ => raw ?? '',
    };
  }

  Widget _buildRehabAndScheduleCard(
    SpringRainUiTokens tokens,
    WatchoutDashboardSnapshot snapshot,
  ) {
    final pt = snapshot.ptSummary;
    final overrides = snapshot.activeOverrides;

    return _SectionCard(
      cardKey: const ValueKey('watchout_rehab_schedule_card'),
      tokens: tokens,
      children: [
        _CardHeader(
          title: '康复私教 & 阶段排期',
          tokens: tokens,
          trailing: pt != null && pt.totalSessions > 0
              ? Container(
                  padding: EdgeInsets.symmetric(
                    horizontal: tokens.space8,
                    vertical: tokens.space2,
                  ),
                  decoration: BoxDecoration(
                    color: tokens.accentSoft,
                    borderRadius: BorderRadius.circular(tokens.radiusPill),
                  ),
                  child: Text(
                    '已上 ${pt.completedSessions}/${pt.totalSessions} 节',
                    style: Theme.of(context).textTheme.labelMedium?.copyWith(
                          color: tokens.accent,
                          fontWeight: FontWeight.w600,
                        ),
                  ),
                )
              : null,
        ),
        if (pt != null) ...[
          SizedBox(height: tokens.space12),
          ClipRRect(
            borderRadius: BorderRadius.circular(tokens.radiusPill),
            child: LinearProgressIndicator(
              minHeight: 6,
              value: pt.totalSessions > 0
                  ? (pt.completedSessions / pt.totalSessions).clamp(0.0, 1.0)
                  : 0.0,
              backgroundColor: tokens.surfaceMuted,
              valueColor: AlwaysStoppedAnimation<Color>(tokens.accent),
            ),
          ),
          SizedBox(height: tokens.space8),
          Wrap(
            spacing: tokens.space8,
            runSpacing: tokens.space4,
            children: [
              Text(
                '${pt.packageName ?? '康复私教'} · 剩余 ${pt.remainingSessions} 节',
                style: Theme.of(context).textTheme.bodySmall?.copyWith(
                      color: tokens.textPrimary,
                      fontWeight: FontWeight.w600,
                    ),
              ),
              if (pt.nextSuggestedType != null &&
                  pt.nextSuggestedType!.trim().isNotEmpty)
                Text(
                  '下次建议：${_formatPtTypeLabel(pt.nextSuggestedType)}',
                  style: Theme.of(context).textTheme.bodySmall?.copyWith(
                        color: tokens.accent,
                      ),
                ),
            ],
          ),
          if (pt.latestSessionFocus != null &&
              pt.latestSessionFocus!.trim().isNotEmpty) ...[
            SizedBox(height: tokens.space6),
            Text(
              '上次重点${pt.latestSessionDate != null ? '（${pt.latestSessionDate}）' : ''}：${pt.latestSessionFocus}',
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
              style: Theme.of(context).textTheme.bodySmall?.copyWith(
                    color: tokens.textSecondary,
                  ),
            ),
          ],
          if (pt.latestHomework != null &&
              pt.latestHomework!.trim().isNotEmpty) ...[
            SizedBox(height: tokens.space4),
            Text(
              '课后作业：${pt.latestHomework}',
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
              style: Theme.of(context).textTheme.bodySmall?.copyWith(
                    color: tokens.textSecondary,
                  ),
            ),
          ],
        ],
        if (pt != null && overrides.isNotEmpty) ...[
          SizedBox(height: tokens.space12),
          const Divider(height: 1),
        ],
        if (overrides.isNotEmpty) ...[
          SizedBox(height: tokens.space12),
          Text(
            '今日生效的短期阶段排期（随时可对林埃口头调整）',
            style: Theme.of(context).textTheme.labelMedium?.copyWith(
                  color: tokens.textSecondary,
                ),
          ),
          SizedBox(height: tokens.space8),
          for (var i = 0; i < overrides.length; i++) ...[
            if (i > 0) SizedBox(height: tokens.space6),
            Container(
              width: double.infinity,
              padding: EdgeInsets.symmetric(
                horizontal: tokens.space12,
                vertical: tokens.space8,
              ),
              decoration: BoxDecoration(
                color: tokens.surfaceMuted,
                borderRadius: BorderRadius.circular(tokens.radius10),
              ),
              child: Row(
                children: [
                  Icon(
                    Icons.event_repeat_rounded,
                    size: 16,
                    color: tokens.accent,
                  ),
                  SizedBox(width: tokens.space8),
                  Expanded(
                    child: Text(
                      overrides[i].title,
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: Theme.of(context).textTheme.bodySmall?.copyWith(
                            color: tokens.textPrimary,
                          ),
                    ),
                  ),
                  if (overrides[i].endDate != null &&
                      overrides[i].endDate!.isNotEmpty) ...[
                    SizedBox(width: tokens.space8),
                    Text(
                      '至 ${overrides[i].endDate}',
                      style: Theme.of(context).textTheme.labelSmall?.copyWith(
                            color: tokens.textSecondary,
                          ),
                    ),
                  ],
                ],
              ),
            ),
          ],
        ],
      ],
    );
  }

  Widget _buildPlaceModeCard(
    SpringRainUiTokens tokens,
    WatchoutDashboardSnapshot snapshot,
  ) {
    final isHome = snapshot.placeMode == WatchoutPlaceMode.home;
    return _SectionCard(
      tokens: tokens,
      children: [
        _CardHeader(title: '场所与外放策略', tokens: tokens),
        SizedBox(height: tokens.space12),
        SizedBox(
          width: double.infinity,
          child: SegmentedButton<WatchoutPlaceMode>(
            key: const ValueKey('watchout_place_mode_selector'),
            showSelectedIcon: false,
            segments: const [
              ButtonSegment<WatchoutPlaceMode>(
                value: WatchoutPlaceMode.home,
                icon: Icon(Icons.home_outlined, size: 18),
                label: Text(
                  '居家 / 独处',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                ),
              ),
              ButtonSegment<WatchoutPlaceMode>(
                value: WatchoutPlaceMode.outing,
                icon: Icon(Icons.work_outline_rounded, size: 18),
                label: Text(
                  '外出 / 办公',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                ),
              ),
            ],
            selected: {snapshot.placeMode},
            onSelectionChanged: _busy
                ? null
                : (selection) {
                    if (selection.isEmpty) return;
                    _mutate((c) => c.setPlaceMode(selection.first));
                  },
          ),
        ),
        SizedBox(height: tokens.space12),
        Container(
          width: double.infinity,
          padding: EdgeInsets.all(tokens.space12),
          decoration: BoxDecoration(
            color: tokens.surfaceMuted,
            borderRadius: BorderRadius.circular(tokens.radius10),
          ),
          child: Text(
            isHome
                ? '居家 / 独处：未戴耳机时允许手机轻声外放短句（系统静音、安静或睡眠模式除外）。'
                : '外出 / 办公：仅在耳机内播报；未戴耳机时严禁外放，自动转为静音震动通知。',
            style: Theme.of(context).textTheme.bodySmall?.copyWith(
                  color: tokens.textSecondary,
                ),
          ),
        ),
      ],
    );
  }

  Widget _buildDisturbAndCallCard(
    SpringRainUiTokens tokens,
    WatchoutDashboardSnapshot snapshot,
  ) {
    final until = snapshot.disturbUntilIso?.trim();
    return _SectionCard(
      tokens: tokens,
      children: [
        _CardHeader(title: '当前打扰模式', tokens: tokens),
        SizedBox(height: tokens.space12),
        Wrap(
          spacing: tokens.space8,
          runSpacing: tokens.space8,
          children: [
            ChoiceChip(
              key: const ValueKey('watchout_disturb_normal'),
              label: const Text('正常'),
              selected: snapshot.disturbMode == WatchoutDisturbMode.normal,
              onSelected: _busy
                  ? null
                  : (_) => _mutate(
                        (c) => c.setDisturbMode(WatchoutDisturbMode.normal),
                      ),
            ),
            ChoiceChip(
              key: const ValueKey('watchout_disturb_quiet_1h'),
              label: const Text('安静 1 小时'),
              selected: snapshot.disturbMode == WatchoutDisturbMode.quiet,
              onSelected: _busy
                  ? null
                  : (_) => _mutate(
                        (c) => c.setDisturbMode(
                          WatchoutDisturbMode.quiet,
                          durationMinutes: 60,
                        ),
                      ),
            ),
            ChoiceChip(
              key: const ValueKey('watchout_disturb_sleep'),
              label: const Text('睡眠'),
              selected: snapshot.disturbMode == WatchoutDisturbMode.sleep,
              onSelected: _busy
                  ? null
                  : (_) => _mutate(
                        (c) => c.setDisturbMode(WatchoutDisturbMode.sleep),
                      ),
            ),
          ],
        ),
        if (until != null && until.isNotEmpty) ...[
          SizedBox(height: tokens.space8),
          Text(
            '预计恢复时间：${_formatIsoTime(until)}',
            style: Theme.of(context).textTheme.bodySmall?.copyWith(
                  color: tokens.info,
                ),
          ),
        ],
        const Divider(height: 20),
        Row(
          children: [
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    '每日 A 档红线来电上限',
                    style: Theme.of(context).textTheme.titleSmall,
                  ),
                  SizedBox(height: tokens.space2),
                  Text(
                    '今日已呼 ${snapshot.callsUsedToday} / ${snapshot.dailyCallCap} 通',
                    style: Theme.of(context).textTheme.bodySmall?.copyWith(
                          color: tokens.textSecondary,
                        ),
                  ),
                ],
              ),
            ),
            Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                IconButton(
                  key: const ValueKey('watchout_call_cap_dec'),
                  tooltip: '减少上限',
                  onPressed: _busy || snapshot.dailyCallCap <= 0
                      ? null
                      : () => _mutate(
                            (c) => c.setDailyCallCap(snapshot.dailyCallCap - 1),
                          ),
                  icon: const Icon(Icons.remove_circle_outline_rounded),
                ),
                Text(
                  '${snapshot.dailyCallCap} 通',
                  style: Theme.of(context).textTheme.titleSmall,
                ),
                IconButton(
                  key: const ValueKey('watchout_call_cap_inc'),
                  tooltip: '增加上限',
                  onPressed: _busy || snapshot.dailyCallCap >= 5
                      ? null
                      : () => _mutate(
                            (c) => c.setDailyCallCap(snapshot.dailyCallCap + 1),
                          ),
                  icon: const Icon(Icons.add_circle_outline_rounded),
                ),
              ],
            ),
          ],
        ),
      ],
    );
  }

  Widget _buildPackageTriggerCard(
    SpringRainUiTokens tokens,
    WatchoutSettingsController controller,
    WatchoutDashboardSnapshot snapshot,
  ) {
    final granted = snapshot.usageAccessGranted;
    return _SectionCard(
      tokens: tokens,
      children: [
        SwitchListTile(
          key: const ValueKey('watchout_package_trigger_switch'),
          contentPadding: EdgeInsets.zero,
          title: const Text('情境教训应用白名单触发'),
          value: snapshot.packageTriggerEnabled,
          onChanged: _busy
              ? null
              : (value) => _mutate((c) => c.setPackageTriggerEnabled(value)),
        ),
        SizedBox(height: tokens.space6),
        Row(
          children: [
            Icon(
              granted
                  ? Icons.check_circle_rounded
                  : Icons.warning_amber_rounded,
              size: 18,
              color: granted ? tokens.success : tokens.warning,
            ),
            SizedBox(width: tokens.space8),
            Expanded(
              child: Text(
                '使用情况访问权限：${granted ? '已授权' : '未授权'}',
                maxLines: 2,
                overflow: TextOverflow.ellipsis,
                style: Theme.of(context).textTheme.bodyMedium?.copyWith(
                      color: granted ? tokens.success : tokens.warning,
                      fontWeight: FontWeight.w500,
                    ),
              ),
            ),
            if (!granted) ...[
              SizedBox(width: tokens.space8),
              OutlinedButton(
                key: const ValueKey('watchout_open_usage_access_button'),
                onPressed: _busy ? null : () => _openUsageAccess(controller),
                child: const Text('去开启权限'),
              ),
            ],
          ],
        ),
        SizedBox(height: tokens.space8),
        Text(
          '仅在本地匹配你在教训中绑定的白名单应用包名，绝不读取屏幕文字',
          style: Theme.of(context).textTheme.bodySmall?.copyWith(
                color: tokens.textSecondary,
              ),
        ),
      ],
    );
  }

  Widget _buildOutlineCard(
    SpringRainUiTokens tokens,
    WatchoutDashboardSnapshot snapshot,
  ) {
    final rows = snapshot.outlineRows;
    final doneCount = rows.where((r) => _isDoneState(r.dueState)).length;
    return _SectionCard(
      tokens: tokens,
      children: [
        _CardHeader(
          title: '今日大纲进度',
          trailing: Container(
            padding: EdgeInsets.symmetric(
              horizontal: tokens.space8,
              vertical: tokens.space2,
            ),
            decoration: BoxDecoration(
              color: tokens.surfaceMuted,
              borderRadius: BorderRadius.circular(tokens.radiusPill),
            ),
            child: Text(
              '$doneCount / ${rows.length}',
              style: Theme.of(context).textTheme.labelMedium?.copyWith(
                    color: tokens.textSecondary,
                  ),
            ),
          ),
          tokens: tokens,
        ),
        SizedBox(height: tokens.space12),
        if (rows.isEmpty)
          Text(
            '今日暂无大纲安排',
            style: Theme.of(context).textTheme.bodySmall?.copyWith(
                  color: tokens.textSecondary,
                ),
          )
        else
          for (var i = 0; i < rows.length; i++) ...[
            if (i > 0) const Divider(height: 16),
            _buildOutlineRow(tokens, rows[i]),
          ],
      ],
    );
  }

  Widget _buildOutlineRow(
    SpringRainUiTokens tokens,
    WatchoutOutlineRowSummary row,
  ) {
    final done = _isDoneState(row.dueState);
    final time = row.timeLabel?.trim();
    final meta = (time != null && time.isNotEmpty)
        ? '$time · ${_dueStateLabel(row.dueState)}'
        : _dueStateLabel(row.dueState);

    return Row(
      crossAxisAlignment: CrossAxisAlignment.center,
      children: [
        _TierBadge(tier: row.tier.name.toUpperCase(), tokens: tokens),
        SizedBox(width: tokens.space12),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                row.title,
                maxLines: 2,
                overflow: TextOverflow.ellipsis,
                style: Theme.of(context).textTheme.bodyMedium?.copyWith(
                      decoration: done ? TextDecoration.lineThrough : null,
                      color: done ? tokens.textTertiary : tokens.textPrimary,
                    ),
              ),
              SizedBox(height: tokens.space2),
              Text(
                meta,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: Theme.of(context).textTheme.bodySmall?.copyWith(
                      color: tokens.textSecondary,
                    ),
              ),
            ],
          ),
        ),
        SizedBox(width: tokens.space8),
        if (done)
          Text(
            '已完成',
            style: Theme.of(context).textTheme.labelMedium?.copyWith(
                  color: tokens.success,
                ),
          )
        else
          TextButton(
            key: ValueKey('watchout_outline_done_${row.id}'),
            onPressed: _busy ? null : () => _mutate((c) => c.markItemDone(row.id)),
            child: const Text('完成'),
          ),
      ],
    );
  }

  Future<void> _openAddLessonDialog(
    WatchoutSettingsController controller,
  ) async {
    if (_busy) return;
    final added = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => _AddWatchoutLessonDialog(
        controller: controller,
        tokens: dialogContext.springRainUi,
      ),
    );
    if (added == true && mounted) {
      await _loadSnapshot(silent: true);
    }
  }

  Widget _buildLessonsCard(
    SpringRainUiTokens tokens,
    WatchoutSettingsController controller,
  ) {
    final lessons = controller.lessons;
    return _SectionCard(
      cardKey: const ValueKey('watchout_lessons_card'),
      tokens: tokens,
      children: [
        Row(
          crossAxisAlignment: CrossAxisAlignment.center,
          children: [
            Expanded(
              child: Wrap(
                crossAxisAlignment: WrapCrossAlignment.center,
                spacing: tokens.space8,
                runSpacing: tokens.space4,
                children: [
                  Text(
                    '吃一堑长一智（情境教训 & 红黑榜）',
                    style: Theme.of(context).textTheme.titleMedium,
                  ),
                  Container(
                    key: const ValueKey('watchout_lessons_count_badge'),
                    padding: EdgeInsets.symmetric(
                      horizontal: tokens.space8,
                      vertical: tokens.space2,
                    ),
                    decoration: BoxDecoration(
                      color: tokens.surfaceMuted,
                      borderRadius: BorderRadius.circular(tokens.radiusPill),
                    ),
                    child: Text(
                      '${lessons.length}',
                      style: Theme.of(context).textTheme.labelMedium?.copyWith(
                            color: tokens.textSecondary,
                          ),
                    ),
                  ),
                ],
              ),
            ),
            SizedBox(width: tokens.space8),
            TextButton.icon(
              key: const Key('watchout_add_lesson_btn'),
              onPressed:
                  _busy ? null : () => _openAddLessonDialog(controller),
              icon: const Icon(Icons.add_rounded, size: 18),
              label: const Text('新增'),
            ),
          ],
        ),
        SizedBox(height: tokens.space12),
        if (lessons.isEmpty)
          Text(
            '平时跟林埃随口说“这家外卖难吃下次别点”、“打开淘宝提醒改地址”或点右上角新增，都会记在这里。',
            style: Theme.of(context).textTheme.bodySmall?.copyWith(
                  color: tokens.textSecondary,
                ),
          )
        else
          for (var i = 0; i < lessons.length; i++) ...[
            if (i > 0) const Divider(height: 16),
            _buildLessonRow(tokens, lessons[i]),
          ],
      ],
    );
  }

  Widget _buildLessonRow(SpringRainUiTokens tokens, WatchoutLesson lesson) {
    final (Color tagFg, Color tagBg) =
        (lesson.linkedEvent != null && lesson.linkedEvent!.isNotEmpty)
            ? (tokens.info, tokens.infoSoft)
            : switch (lesson.category) {
                'food_blacklist' => (tokens.error, tokens.errorSoft),
                'food_whitelist' => (tokens.success, tokens.successSoft),
                'experience' => (tokens.info, tokens.infoSoft),
                _ => (lesson.time != null && lesson.time!.isNotEmpty)
                    ? (tokens.warning, tokens.warningSoft)
                    : (tokens.accent, tokens.accentSoft),
              };
    final appLabels = lesson.friendlyAppLabels;
    final scheduledTime = lesson.resolvedTime ?? lesson.time;
    final hasTime = scheduledTime != null && scheduledTime.trim().isNotEmpty;
    final linkedEvent = lesson.linkedEvent?.trim();
    final hasLinkedEvent = linkedEvent != null && linkedEvent.isNotEmpty;
    final matchedEventTime = lesson.matchedEventTime?.trim();
    final hasMatchedEventTime =
        matchedEventTime != null && matchedEventTime.isNotEmpty;

    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Wrap(
                spacing: tokens.space6,
                runSpacing: tokens.space4,
                crossAxisAlignment: WrapCrossAlignment.center,
                children: [
                  Container(
                    padding: EdgeInsets.symmetric(
                      horizontal: tokens.space8,
                      vertical: tokens.space2,
                    ),
                    decoration: BoxDecoration(
                      color: tagBg,
                      borderRadius: BorderRadius.circular(tokens.radiusPill),
                    ),
                    child: Text(
                      lesson.categoryLabel,
                      style: Theme.of(context).textTheme.labelSmall?.copyWith(
                            color: tagFg,
                            fontWeight: FontWeight.w600,
                          ),
                    ),
                  ),
                  if (hasLinkedEvent) ...[
                    _LessonMetaChip(
                      icon: Icons.event_available_rounded,
                      label: lesson.leadMinutes.isNotEmpty
                          ? '关联：$linkedEvent（提前 ${lesson.leadMinutes.join("/")} 分钟）'
                          : '关联：$linkedEvent',
                      tokens: tokens,
                    ),
                    if (hasMatchedEventTime)
                      _LessonMetaChip(
                        icon: Icons.alarm_rounded,
                        label: '今日 $matchedEventTime 生效',
                        tokens: tokens,
                      ),
                  ],
                  if (hasTime)
                    _LessonMetaChip(
                      icon: Icons.schedule_rounded,
                      label: scheduledTime.trim(),
                      tokens: tokens,
                    ),
                  for (final appLabel in appLabels)
                    _LessonMetaChip(
                      icon: Icons.apps_rounded,
                      label: appLabel,
                      tokens: tokens,
                    ),
                ],
              ),
              SizedBox(height: tokens.space6),
              Text(
                lesson.trigger,
                style: Theme.of(context).textTheme.bodyMedium?.copyWith(
                      fontWeight: FontWeight.w600,
                      color: lesson.enabled
                          ? tokens.textPrimary
                          : tokens.textTertiary,
                    ),
              ),
              SizedBox(height: tokens.space2),
              Text(
                lesson.advice,
                style: Theme.of(context).textTheme.bodySmall?.copyWith(
                      color: lesson.enabled
                          ? tokens.textSecondary
                          : tokens.textTertiary,
                    ),
              ),
            ],
          ),
        ),
        SizedBox(width: tokens.space8),
        Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Switch(
              key: ValueKey('watchout_lesson_switch_${lesson.id}'),
              materialTapTargetSize: MaterialTapTargetSize.shrinkWrap,
              value: lesson.enabled,
              onChanged: _busy
                  ? null
                  : (v) => _mutate((c) => c.setLessonEnabled(lesson.id, v)),
            ),
            IconButton(
              key: ValueKey('watchout_lesson_delete_${lesson.id}'),
              tooltip: '删除',
              visualDensity: VisualDensity.compact,
              constraints: const BoxConstraints(minWidth: 36, minHeight: 36),
              padding: EdgeInsets.zero,
              onPressed: _busy
                  ? null
                  : () => _mutate((c) => c.deleteLesson(lesson.id)),
              icon: Icon(
                Icons.delete_outline_rounded,
                size: 20,
                color: tokens.textSecondary,
              ),
            ),
          ],
        ),
      ],
    );
  }

  Widget _buildRecentLogsCard(
    SpringRainUiTokens tokens,
    WatchoutDashboardSnapshot snapshot,
  ) {
    final logs = snapshot.recentLogs;
    return _SectionCard(
      tokens: tokens,
      children: [
        _CardHeader(title: '最近提醒记录', tokens: tokens),
        SizedBox(height: tokens.space12),
        if (logs.isEmpty)
          Text(
            '暂无提醒记录',
            style: Theme.of(context).textTheme.bodySmall?.copyWith(
                  color: tokens.textSecondary,
                ),
          )
        else
          for (var i = 0; i < logs.length; i++) ...[
            if (i > 0) const Divider(height: 16),
            _buildLogRow(tokens, logs[i]),
          ],
      ],
    );
  }

  Widget _buildLogRow(SpringRainUiTokens tokens, WatchoutLogEntry log) {
    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        _TierBadge(tier: log.tier.toUpperCase(), tokens: tokens),
        SizedBox(width: tokens.space12),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                log.title,
                maxLines: 2,
                overflow: TextOverflow.ellipsis,
                style: Theme.of(context).textTheme.bodyMedium,
              ),
              SizedBox(height: tokens.space2),
              Text(
                '${_formatIsoTime(log.atIso)} · ${_channelLabel(log.channel)}',
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: Theme.of(context).textTheme.bodySmall?.copyWith(
                      color: tokens.textSecondary,
                    ),
              ),
            ],
          ),
        ),
      ],
    );
  }

  static bool _isDoneState(String raw) {
    final normalized = raw.trim().toLowerCase();
    return normalized == 'done' ||
        normalized == 'completed' ||
        normalized == '已完成';
  }

  static String _dueStateLabel(String raw) {
    return switch (raw.trim().toLowerCase()) {
      'done' || 'completed' || '已完成' => '已完成',
      'pending' || 'upcoming' || 'todo' => '待处理',
      'due' || 'active' => '待提醒',
      'overdue' => '已超时',
      'snoozed' => '已推迟',
      'skipped' => '已跳过',
      _ => raw,
    };
  }

  static String _channelLabel(String raw) {
    return switch (raw.trim()) {
      'headsetDuckTts' => '耳机播报',
      'homeSpeakerTts' => '居家外放',
      'silentNotification' => '静音通知',
      'incomingCall' => '红线来电',
      'suppressed' => '已静默',
      _ => raw,
    };
  }

  static String _formatSyncTime(String? iso) {
    final trimmed = iso?.trim();
    if (trimmed == null || trimmed.isEmpty) return '尚未同步';
    return _formatIsoTime(trimmed);
  }

  static String _formatIsoTime(String iso) {
    final parsed = DateTime.tryParse(iso)?.toLocal();
    if (parsed == null) return iso;
    final hh = parsed.hour.toString().padLeft(2, '0');
    final mm = parsed.minute.toString().padLeft(2, '0');
    final now = DateTime.now();
    if (parsed.year == now.year &&
        parsed.month == now.month &&
        parsed.day == now.day) {
      return '$hh:$mm';
    }
    final mo = parsed.month.toString().padLeft(2, '0');
    final da = parsed.day.toString().padLeft(2, '0');
    return '$mo-$da $hh:$mm';
  }
}

class _SectionCard extends StatelessWidget {
  const _SectionCard({
    this.cardKey,
    required this.tokens,
    required this.children,
  });

  final Key? cardKey;
  final SpringRainUiTokens tokens;
  final List<Widget> children;

  @override
  Widget build(BuildContext context) {
    return Card(
      key: cardKey,
      child: Padding(
        padding: EdgeInsets.all(tokens.space16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: children,
        ),
      ),
    );
  }
}

class _LessonMetaChip extends StatelessWidget {
  const _LessonMetaChip({
    required this.icon,
    required this.label,
    required this.tokens,
  });

  final IconData icon;
  final String label;
  final SpringRainUiTokens tokens;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: EdgeInsets.symmetric(
        horizontal: tokens.space6,
        vertical: tokens.space2,
      ),
      decoration: BoxDecoration(
        color: tokens.surfaceMuted,
        borderRadius: BorderRadius.circular(tokens.radius6),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(icon, size: 12, color: tokens.textSecondary),
          SizedBox(width: tokens.space4),
          Flexible(
            child: Text(
              label,
              style: Theme.of(context).textTheme.labelSmall?.copyWith(
                    color: tokens.textSecondary,
                  ),
            ),
          ),
        ],
      ),
    );
  }
}

enum _LessonDraftKind {
  reminder('reminder', '情境提醒'),
  foodBlacklist('food_blacklist', '外卖避雷'),
  foodWhitelist('food_whitelist', '好吃复购'),
  scheduled('reminder', '定时提醒');

  const _LessonDraftKind(this.categoryValue, this.label);
  final String categoryValue;
  final String label;
}

class _AddWatchoutLessonDialog extends StatefulWidget {
  const _AddWatchoutLessonDialog({
    required this.controller,
    required this.tokens,
  });

  final WatchoutSettingsController controller;
  final SpringRainUiTokens tokens;

  @override
  State<_AddWatchoutLessonDialog> createState() =>
      _AddWatchoutLessonDialogState();
}

class _AddWatchoutLessonDialogState extends State<_AddWatchoutLessonDialog> {
  static const List<String> _commonApps = ['淘宝', '美团', '饿了么', '京东', '拼多多'];
  static final RegExp _hhmmRe = RegExp(r'^([01]\d|2[0-3]):([0-5]\d)$');
  static final RegExp _singleHourHhmmRe = RegExp(r'^(\d):([0-5]\d)$');

  final _triggerController = TextEditingController();
  final _adviceController = TextEditingController();
  final _timeController = TextEditingController();
  final Set<String> _selectedApps = {};
  _LessonDraftKind _selectedKind = _LessonDraftKind.reminder;
  bool _submitting = false;
  String? _errorText;

  @override
  void dispose() {
    _triggerController.dispose();
    _adviceController.dispose();
    _timeController.dispose();
    super.dispose();
  }

  String _normalizeTime(String raw) {
    final trimmed = raw.trim();
    final shortMatch = _singleHourHhmmRe.firstMatch(trimmed);
    if (shortMatch != null) {
      return '0${shortMatch.group(1)}:${shortMatch.group(2)}';
    }
    return trimmed;
  }

  Future<void> _submit() async {
    if (_submitting) return;
    final trigger = _triggerController.text.trim();
    final advice = _adviceController.text.trim();
    final normalizedTime = _normalizeTime(_timeController.text);

    if (trigger.isEmpty) {
      setState(() => _errorText = '请填写触发场景');
      return;
    }
    if (advice.isEmpty) {
      setState(() => _errorText = '请填写提醒内容');
      return;
    }
    if (_selectedKind == _LessonDraftKind.scheduled && normalizedTime.isEmpty) {
      setState(() => _errorText = '定时提醒请填写 HH:MM 时间');
      return;
    }
    if (normalizedTime.isNotEmpty && !_hhmmRe.hasMatch(normalizedTime)) {
      setState(() => _errorText = '定时格式请使用 HH:MM（如 09:30）');
      return;
    }

    setState(() {
      _submitting = true;
      _errorText = null;
    });

    try {
      final ok = await widget.controller.addLesson(
        trigger: trigger,
        advice: advice,
        category: _selectedKind.categoryValue,
        appNames: _selectedApps.toList(growable: false),
        time: normalizedTime.isEmpty ? null : normalizedTime,
      );
      if (!mounted) return;
      if (ok) {
        Navigator.of(context).pop(true);
      } else {
        setState(() {
          _submitting = false;
          _errorText = '保存失败，请确认 i MCP 已连接';
        });
      }
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _submitting = false;
        _errorText = '保存失败：$e';
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final tokens = widget.tokens;
    return AlertDialog(
      backgroundColor: tokens.surfaceRaised,
      insetPadding: EdgeInsets.symmetric(
        horizontal: tokens.space16,
        vertical: tokens.space24,
      ),
      title: const Text('新增情境教训 / 红黑榜'),
      content: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Wrap(
              spacing: tokens.space8,
              runSpacing: tokens.space6,
              children: [
                for (final kind in _LessonDraftKind.values)
                  ChoiceChip(
                    key: ValueKey('watchout_lesson_cat_${kind.name}'),
                    label: Text(kind.label),
                    selected: _selectedKind == kind,
                    onSelected: _submitting
                        ? null
                        : (_) => setState(() => _selectedKind = kind),
                  ),
              ],
            ),
            SizedBox(height: tokens.space12),
            TextField(
              key: const ValueKey('watchout_lesson_trigger_input'),
              controller: _triggerController,
              enabled: !_submitting,
              textInputAction: TextInputAction.next,
              decoration: const InputDecoration(
                labelText: '触发场景',
                hintText: '触发场景（如：点外卖 / XX黄焖鸡 / 逛淘宝）',
                border: OutlineInputBorder(),
                isDense: true,
              ),
            ),
            SizedBox(height: tokens.space12),
            TextField(
              key: const ValueKey('watchout_lesson_advice_input'),
              controller: _adviceController,
              enabled: !_submitting,
              maxLines: 2,
              decoration: const InputDecoration(
                labelText: '提醒内容',
                hintText: '提醒内容（如：太咸别再点 / 核对收货地址）',
                border: OutlineInputBorder(),
                isDense: true,
              ),
            ),
            SizedBox(height: tokens.space12),
            Text(
              '关联应用白名单（可选）',
              style: Theme.of(context).textTheme.labelMedium?.copyWith(
                    color: tokens.textSecondary,
                  ),
            ),
            SizedBox(height: tokens.space6),
            Wrap(
              spacing: tokens.space8,
              runSpacing: tokens.space6,
              children: [
                for (final app in _commonApps)
                  FilterChip(
                    key: ValueKey('watchout_lesson_app_$app'),
                    label: Text(app),
                    selected: _selectedApps.contains(app),
                    onSelected: _submitting
                        ? null
                        : (selected) {
                            setState(() {
                              if (selected) {
                                _selectedApps.add(app);
                              } else {
                                _selectedApps.remove(app);
                              }
                            });
                          },
                  ),
              ],
            ),
            SizedBox(height: tokens.space12),
            TextField(
              key: const ValueKey('watchout_lesson_time_input'),
              controller: _timeController,
              enabled: !_submitting,
              keyboardType: TextInputType.datetime,
              decoration: const InputDecoration(
                labelText: '定时 HH:MM（可选）',
                hintText: '例如 09:30',
                border: OutlineInputBorder(),
                isDense: true,
              ),
            ),
            if (_errorText != null) ...[
              SizedBox(height: tokens.space12),
              Text(
                _errorText!,
                style: Theme.of(context).textTheme.bodySmall?.copyWith(
                      color: tokens.error,
                    ),
              ),
            ],
          ],
        ),
      ),
      actions: [
        TextButton(
          onPressed: _submitting ? null : () => Navigator.of(context).pop(false),
          child: const Text('取消'),
        ),
        FilledButton(
          key: const ValueKey('watchout_lesson_submit_btn'),
          onPressed: _submitting ? null : _submit,
          child: _submitting
              ? const SizedBox(
                  width: 16,
                  height: 16,
                  child: CircularProgressIndicator(strokeWidth: 2),
                )
              : const Text('保存'),
        ),
      ],
    );
  }
}

class _CardHeader extends StatelessWidget {
  const _CardHeader({
    required this.title,
    required this.tokens,
    this.trailing,
  });

  final String title;
  final SpringRainUiTokens tokens;
  final Widget? trailing;

  @override
  Widget build(BuildContext context) {
    return Row(
      children: [
        Expanded(
          child: Text(
            title,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: Theme.of(context).textTheme.titleMedium,
          ),
        ),
        if (trailing != null) ...[
          SizedBox(width: tokens.space8),
          trailing!,
        ],
      ],
    );
  }
}

class _TierBadge extends StatelessWidget {
  const _TierBadge({
    required this.tier,
    required this.tokens,
  });

  final String tier;
  final SpringRainUiTokens tokens;

  @override
  Widget build(BuildContext context) {
    final normalized = tier.trim().toUpperCase();
    final (Color fg, Color bg) = switch (normalized) {
      'A' => (tokens.error, tokens.errorSoft),
      'B' => (tokens.warning, tokens.warningSoft),
      _ => (tokens.accent, tokens.accentSoft),
    };
    return Container(
      width: 26,
      height: 26,
      alignment: Alignment.center,
      decoration: BoxDecoration(
        color: bg,
        borderRadius: BorderRadius.circular(tokens.radius6),
      ),
      child: Text(
        normalized.isEmpty ? 'C' : normalized,
        style: Theme.of(context).textTheme.labelMedium?.copyWith(
              color: fg,
              fontWeight: FontWeight.w700,
            ),
      ),
    );
  }
}

class _MessageBanner extends StatelessWidget {
  const _MessageBanner({
    required this.text,
    required this.icon,
    required this.color,
    required this.background,
    required this.tokens,
  });

  final String text;
  final IconData icon;
  final Color color;
  final Color background;
  final SpringRainUiTokens tokens;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: EdgeInsets.all(tokens.space12),
      decoration: BoxDecoration(
        color: background,
        borderRadius: BorderRadius.circular(tokens.radius10),
      ),
      child: Row(
        children: [
          Icon(icon, size: 18, color: color),
          SizedBox(width: tokens.space8),
          Expanded(
            child: Text(
              text,
              style: Theme.of(context).textTheme.bodySmall?.copyWith(
                    color: color,
                  ),
            ),
          ),
        ],
      ),
    );
  }
}
