import 'dart:async';

import 'package:flutter/material.dart';
import 'package:memex/data/services/live_voice/live_voice_provider.dart';
import 'package:memex/data/services/live_voice/live_voice_settings.dart';
import 'package:memex/ui/core/themes/spring_rain_ui_tokens.dart';

/// Opens a compact bottom sheet for switching chat auto-read TTS and
/// full-duplex live voice model without leaving the conversation.
Future<void> showChatVoiceQuickSheet({
  required BuildContext context,
  required bool autoReadEnabled,
  required String activeTtsProvider,
  required Future<void> Function(String provider) onSelectTtsProvider,
  required VoidCallback onOpenVoiceSettings,
}) {
  return showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    useSafeArea: true,
    backgroundColor: Colors.transparent,
    builder: (_) => SpringRainUiScope(
      child: ChatVoiceQuickSheet(
        autoReadEnabled: autoReadEnabled,
        activeTtsProvider: activeTtsProvider,
        onSelectTtsProvider: onSelectTtsProvider,
        onOpenVoiceSettings: onOpenVoiceSettings,
      ),
    ),
  );
}

/// Quick voice switcher sheet for message auto-read TTS and live call models.
class ChatVoiceQuickSheet extends StatefulWidget {
  const ChatVoiceQuickSheet({
    super.key,
    required this.autoReadEnabled,
    required this.activeTtsProvider,
    required this.onSelectTtsProvider,
    required this.onOpenVoiceSettings,
  });

  final bool autoReadEnabled;
  final String activeTtsProvider;
  final Future<void> Function(String provider) onSelectTtsProvider;
  final VoidCallback onOpenVoiceSettings;

  @override
  State<ChatVoiceQuickSheet> createState() => _ChatVoiceQuickSheetState();
}

class _ChatVoiceQuickSheetState extends State<ChatVoiceQuickSheet> {
  static const _ttsOptions = <_TtsOption>[
    _TtsOption(
      id: 'off',
      key: Key('voice_quick_tts_off'),
      label: '关闭自动朗读',
      icon: Icons.volume_off_outlined,
    ),
    _TtsOption(
      id: 'elevenlabs',
      key: Key('voice_quick_tts_elevenlabs'),
      label: 'ElevenLabs 朗读',
      icon: Icons.record_voice_over_outlined,
    ),
    _TtsOption(
      id: 'minimax',
      key: Key('voice_quick_tts_minimax'),
      label: 'MiniMax 朗读',
      icon: Icons.graphic_eq_outlined,
    ),
    _TtsOption(
      id: 'home_turbo',
      key: Key('voice_quick_tts_home_turbo'),
      label: '家里电脑朗读（英文）',
      icon: Icons.computer_outlined,
    ),
  ];

  late bool _autoReadEnabled;
  late String _activeTtsProvider;
  LiveVoiceProvider? _liveProvider;

  @override
  void initState() {
    super.initState();
    _autoReadEnabled = widget.autoReadEnabled;
    _activeTtsProvider = widget.activeTtsProvider;
    unawaited(_loadLiveProvider());
  }

  Future<void> _loadLiveProvider() async {
    final provider = await LiveVoiceSettings.getProvider();
    if (!mounted) return;
    setState(() => _liveProvider = provider);
  }

  bool _isTtsSelected(String id) {
    if (id == 'off') return !_autoReadEnabled;
    return _autoReadEnabled && _activeTtsProvider == id;
  }

  Future<void> _handleSelectTts(String id) async {
    if (id == 'off') {
      if (!_autoReadEnabled) return;
      final providerToTurnOff = _activeTtsProvider;
      setState(() => _autoReadEnabled = false);
      await widget.onSelectTtsProvider(providerToTurnOff);
      return;
    }
    if (_autoReadEnabled && _activeTtsProvider == id) return;
    setState(() {
      _autoReadEnabled = true;
      _activeTtsProvider = id;
    });
    await widget.onSelectTtsProvider(id);
  }

  Future<void> _handleSelectLiveProvider(LiveVoiceProvider provider) async {
    setState(() => _liveProvider = provider);
    await LiveVoiceSettings.setProvider(provider);
  }

  void _handleOpenSettings() {
    if (Navigator.of(context).canPop()) {
      Navigator.of(context).pop();
    }
    widget.onOpenVoiceSettings();
  }

  @override
  Widget build(BuildContext context) {
    final t = context.springRainUi;
    final theme = Theme.of(context);
    final maxHeight = MediaQuery.sizeOf(context).height * 0.82;

    return Container(
      constraints: BoxConstraints(maxHeight: maxHeight),
      decoration: BoxDecoration(
        color: t.surfaceRaised,
        borderRadius: BorderRadius.vertical(top: Radius.circular(t.radius28)),
        border: Border(top: BorderSide(color: t.divider)),
        boxShadow: t.shadowMedium,
      ),
      child: SafeArea(
        top: false,
        child: SingleChildScrollView(
          padding: EdgeInsets.fromLTRB(
            t.space20,
            t.space12,
            t.space20,
            t.space20,
          ),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Center(
                child: Container(
                  width: 36,
                  height: 4,
                  decoration: BoxDecoration(
                    color: t.outline,
                    borderRadius: BorderRadius.circular(t.radiusPill),
                  ),
                ),
              ),
              SizedBox(height: t.space12),
              Row(
                children: [
                  Expanded(
                    child: Text(
                      '声音与语音',
                      style: theme.textTheme.titleMedium?.copyWith(
                        color: t.textPrimary,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                  ),
                  TextButton(
                    key: const Key('voice_quick_sheet_open_settings'),
                    onPressed: _handleOpenSettings,
                    style: TextButton.styleFrom(
                      foregroundColor: t.accent,
                      padding: EdgeInsets.symmetric(
                        horizontal: t.space8,
                        vertical: t.space4,
                      ),
                      minimumSize: Size.zero,
                      tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                    ),
                    child: const Text('语音详细设置 →'),
                  ),
                ],
              ),
              SizedBox(height: t.space16),
              Text(
                '消息自动朗读',
                style: theme.textTheme.labelMedium?.copyWith(
                  color: t.textSecondary,
                  fontWeight: FontWeight.w600,
                ),
              ),
              SizedBox(height: t.space8),
              for (var i = 0; i < _ttsOptions.length; i++) ...[
                _TtsChoiceTile(
                  option: _ttsOptions[i],
                  selected: _isTtsSelected(_ttsOptions[i].id),
                  onTap: () => unawaited(_handleSelectTts(_ttsOptions[i].id)),
                ),
                if (i != _ttsOptions.length - 1) SizedBox(height: t.space8),
              ],
              SizedBox(height: t.space20),
              Text(
                '全双工通话模型',
                style: theme.textTheme.labelMedium?.copyWith(
                  color: t.textSecondary,
                  fontWeight: FontWeight.w600,
                ),
              ),
              SizedBox(height: t.space8),
              Wrap(
                spacing: t.space8,
                runSpacing: t.space8,
                children: [
                  for (final provider in LiveVoiceProvider.values)
                    _LiveModelChip(
                      key: Key('voice_quick_live_${provider.id}'),
                      label: provider.label,
                      selected: _liveProvider == provider,
                      onTap: () =>
                          unawaited(_handleSelectLiveProvider(provider)),
                    ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _TtsOption {
  const _TtsOption({
    required this.id,
    required this.key,
    required this.label,
    required this.icon,
  });

  final String id;
  final Key key;
  final String label;
  final IconData icon;
}

class _TtsChoiceTile extends StatelessWidget {
  const _TtsChoiceTile({
    required this.option,
    required this.selected,
    required this.onTap,
  });

  final _TtsOption option;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final t = context.springRainUi;
    final theme = Theme.of(context);

    return Semantics(
      selected: selected,
      button: true,
      child: Material(
        color: selected ? t.accentSoft : t.surface,
        borderRadius: BorderRadius.circular(t.radius14),
        child: InkWell(
          key: option.key,
          onTap: onTap,
          borderRadius: BorderRadius.circular(t.radius14),
          child: AnimatedContainer(
            duration: SpringRainUiTokens.motionFast,
            padding: EdgeInsets.symmetric(
              horizontal: t.space12,
              vertical: t.space12,
            ),
            decoration: BoxDecoration(
              borderRadius: BorderRadius.circular(t.radius14),
              border: Border.all(
                color: selected ? t.accent : t.divider,
              ),
            ),
            child: Row(
              children: [
                Icon(
                  option.icon,
                  size: t.iconMedium,
                  color: selected ? t.accent : t.iconMuted,
                ),
                SizedBox(width: t.space12),
                Expanded(
                  child: Text(
                    option.label,
                    style: theme.textTheme.bodyMedium?.copyWith(
                      color: t.textPrimary,
                      fontWeight: selected ? FontWeight.w600 : FontWeight.w500,
                    ),
                  ),
                ),
                if (selected)
                  Icon(
                    Icons.check_circle_rounded,
                    size: t.iconMedium,
                    color: t.accent,
                  )
                else
                  Icon(
                    Icons.radio_button_unchecked_rounded,
                    size: t.iconMedium,
                    color: t.outline,
                  ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _LiveModelChip extends StatelessWidget {
  const _LiveModelChip({
    super.key,
    required this.label,
    required this.selected,
    required this.onTap,
  });

  final String label;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final t = context.springRainUi;
    final theme = Theme.of(context);

    return Semantics(
      selected: selected,
      button: true,
      child: Material(
        color: selected ? t.accentSoft : t.surface,
        borderRadius: BorderRadius.circular(t.radiusPill),
        child: InkWell(
          onTap: onTap,
          borderRadius: BorderRadius.circular(t.radiusPill),
          child: AnimatedContainer(
            duration: SpringRainUiTokens.motionFast,
            padding: EdgeInsets.symmetric(
              horizontal: t.space12,
              vertical: t.space8,
            ),
            decoration: BoxDecoration(
              borderRadius: BorderRadius.circular(t.radiusPill),
              border: Border.all(
                color: selected ? t.accent : t.divider,
              ),
            ),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                if (selected) ...[
                  Icon(
                    Icons.check_rounded,
                    size: t.iconSmall,
                    color: t.accent,
                  ),
                  SizedBox(width: t.space4),
                ],
                Text(
                  label,
                  style: theme.textTheme.labelMedium?.copyWith(
                    color: selected ? t.accent : t.textPrimary,
                    fontWeight: selected ? FontWeight.w600 : FontWeight.w500,
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
