import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:file_picker/file_picker.dart';
import 'package:path_provider/path_provider.dart';
import 'package:record/record.dart';
import 'package:image_picker/image_picker.dart';
import 'package:memex/config/app_flavor.dart';
import 'package:memex/data/services/call_engine_settings.dart';
import 'package:memex/data/services/checkin_service.dart';
import 'package:memex/data/services/gpt_live/gpt_live_protocol.dart';
import 'package:memex/data/services/gpt_live/gpt_live_settings.dart';
import 'package:memex/data/services/live_voice/gemini_voice_catalog.dart';
import 'package:memex/data/services/live_voice/live_voice_probe.dart';
import 'package:memex/data/services/live_voice/live_voice_provider.dart';
import 'package:memex/data/services/live_voice/live_voice_settings.dart';
import 'package:memex/data/services/live_voice/moss_live_voice.dart';
import 'package:memex/data/services/live_voice/step_audio_protocol.dart';
import 'package:memex/data/services/sleep_nudge/sleep_nudge_policy.dart';
import 'package:memex/data/services/sleep_nudge/sleep_nudge_store.dart';
import 'package:flutter_callkit_incoming/flutter_callkit_incoming.dart';
import 'package:memex/data/services/home_turbo_tts_service.dart';
import 'package:memex/data/services/character_service.dart';
import 'package:memex/data/services/media_service.dart';
import 'package:memex/data/services/proactive_outing_service.dart';
import 'package:memex/data/services/voice_call_health.dart';
import 'package:memex/domain/models/character_model.dart';
import 'package:memex/ui/core/themes/spring_rain_chat_color_controller.dart';
import 'package:memex/ui/core/themes/spring_rain_chat_tokens.dart';
import 'package:memex/ui/core/themes/spring_rain_ui_tokens.dart';
import 'package:memex/ui/settings/widgets/early_update_settings_card.dart';
import 'package:memex/utils/toast_helper.dart';
import 'package:memex/utils/user_storage.dart';
import 'package:package_info_plus/package_info_plus.dart';
import 'package:provider/provider.dart';
import 'package:url_launcher/url_launcher.dart';

class LanguageSettingsPage extends StatefulWidget {
  const LanguageSettingsPage({super.key});

  @override
  State<LanguageSettingsPage> createState() => _LanguageSettingsPageState();
}

class _LanguageSettingsPageState extends State<LanguageSettingsPage> {
  String? _language;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final locale = await UserStorage.getLocale();
    if (mounted) setState(() => _language = locale.languageCode);
  }

  Future<void> _select(String code) async {
    if (_language == code) return;
    await UserStorage.setLocale(Locale(code));
    await UserStorage.initL10n();
    if (!mounted) return;
    setState(() => _language = code);
    _showSaved(context, '语言设置已保存');
  }

  @override
  Widget build(BuildContext context) {
    return _DetailPage(
      title: '语言',
      children: [
        const _PageIntro(
          title: '界面与回复语言',
          body: '选择应用界面使用的语言。新的设置会同时用于林埃的系统提示语言。',
        ),
        const SizedBox(height: 20),
        if (_language == null)
          const Center(child: CircularProgressIndicator())
        else
          _SettingsSurface(
            child: Column(
              children: [
                _ChoiceRow(
                  title: '简体中文',
                  subtitle: '中文界面与中文系统提示',
                  selected: _language == 'zh',
                  onTap: () => _select('zh'),
                ),
                const Divider(),
                _ChoiceRow(
                  title: 'English',
                  subtitle: 'English interface and system prompts',
                  selected: _language == 'en',
                  onTap: () => _select('en'),
                ),
              ],
            ),
          ),
      ],
    );
  }
}

class AppearanceSettingsPage extends StatelessWidget {
  const AppearanceSettingsPage({super.key});

  @override
  Widget build(BuildContext context) {
    return _DetailPage(
      title: '外观',
      children: [
        const _PageIntro(
          title: '春雨昼眠',
          body: '这是当前唯一生效的视觉方向。已废弃的旧主题不再提供切换。',
        ),
        const SizedBox(height: 20),
        _SettingsSurface(
          child: Column(
            children: [
              _AppearanceRow(
                icon: Icons.chat_bubble_outline_rounded,
                title: '聊天外观',
                subtitle: '聊天背景与用户消息文字颜色',
                onTap: () => Navigator.push(
                  context,
                  MaterialPageRoute(
                    builder: (_) => const ChatAppearanceSettingsPage(),
                  ),
                ),
              ),
              const Divider(),
              const _AppearanceRow(
                icon: Icons.water_drop_outlined,
                title: '生活空间',
                subtitle: '雨玻璃底图与黄绿色局部承载层',
              ),
              const Divider(),
              const _AppearanceRow(
                icon: Icons.tune_rounded,
                title: '设置与详情',
                subtitle: '偏白偏黄的暖雾昼面，不使用蓝紫色主题',
              ),
            ],
          ),
        ),
      ],
    );
  }
}

class ChatAppearanceSettingsPage extends StatefulWidget {
  const ChatAppearanceSettingsPage({super.key});

  @override
  State<ChatAppearanceSettingsPage> createState() =>
      _ChatAppearanceSettingsPageState();
}

class _ChatAppearanceSettingsPageState
    extends State<ChatAppearanceSettingsPage> {
  CharacterModel? _character;
  String? _chatBackgroundPreview;
  bool _isLoading = true;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final userId = await UserStorage.getUserId();
    final character = userId == null
        ? null
        : await CharacterService.instance.getPrimaryCompanion(userId);
    if (!mounted) return;
    setState(() {
      _character = character;
      _chatBackgroundPreview = character?.chatBackground;
      _isLoading = false;
    });
  }

  Future<void> _pickChatBackground() async {
    try {
      final picked = await ImagePicker().pickImage(
        source: ImageSource.gallery,
        maxWidth: 1920,
        maxHeight: 1920,
        imageQuality: 90,
      );
      if (picked == null) return;
      final userId = await UserStorage.getUserId();
      final character = _character;
      if (userId == null || character == null) return;
      final imported = await MediaService.instance.importImage(
        userId: userId,
        sourcePath: picked.path,
      );
      final updated = await CharacterService.instance.updateCharacter(
        userId: userId,
        characterId: character.id,
        updates: {'chat_background': imported.relativePath},
      );
      if (!mounted || updated == null) return;
      setState(() {
        _character = updated;
        _chatBackgroundPreview = updated.chatBackground;
      });
      _showSaved(context, '聊天背景已更新');
    } catch (e) {
      if (mounted) {
        ToastHelper.showError(
          context,
          UserStorage.l10n.operationFailed(e.toString()),
        );
      }
    }
  }

  Future<void> _restoreDefaultBackground() async {
    final userId = await UserStorage.getUserId();
    final character = _character;
    if (userId == null || character == null) return;
    try {
      final updated = await CharacterService.instance.updateCharacter(
        userId: userId,
        characterId: character.id,
        updates: {'chat_background': null},
      );
      if (!mounted || updated == null) return;
      setState(() {
        _character = updated;
        _chatBackgroundPreview = null;
      });
      _showSaved(context, '已恢复春雨昼眠默认背景');
    } catch (e) {
      if (mounted) {
        ToastHelper.showError(
          context,
          UserStorage.l10n.operationFailed(e.toString()),
        );
      }
    }
  }

  bool get _hasCustomBackground {
    final path = _chatBackgroundPreview;
    return path != null && path.isNotEmpty && File(path).existsSync();
  }

  @override
  Widget build(BuildContext context) {
    return _DetailPage(
      title: '聊天外观',
      children: [
        const _PageIntro(
          title: '你们聊天时看到的空间',
          body: '默认使用春雨昼眠。选择自己的图片后，只会覆盖当前林埃聊天页的背景。',
        ),
        const SizedBox(height: 20),
        if (_isLoading)
          const Center(child: CircularProgressIndicator())
        else ...[
          _SettingsSurface(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text('聊天背景',
                    style: Theme.of(context).textTheme.titleMedium),
                const SizedBox(height: 12),
                _buildBackgroundPreview(),
                const SizedBox(height: 14),
                FilledButton.icon(
                  onPressed:
                      _character == null ? null : _pickChatBackground,
                  icon: const Icon(Icons.photo_library_outlined),
                  label: Text(_hasCustomBackground ? '更换图片' : '从相册选择'),
                ),
                if (_hasCustomBackground) ...[
                  const SizedBox(height: 4),
                  TextButton(
                    onPressed: _restoreDefaultBackground,
                    child: const Text('恢复春雨昼眠默认背景'),
                  ),
                ],
              ],
            ),
          ),
          const SizedBox(height: 16),
        ],
        _SettingsSurface(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text('用户消息文字颜色',
                  style: Theme.of(context).textTheme.titleMedium),
              const SizedBox(height: 6),
              Text(
                '只调整你在 Chat 中发送的文字，不改变林埃的文字与其他界面。',
                style: Theme.of(context).textTheme.bodySmall,
              ),
              const SizedBox(height: 14),
              _buildUserColorPicker(),
            ],
          ),
        ),
      ],
    );
  }

  Widget _buildBackgroundPreview() {
    final path = _chatBackgroundPreview;
    final custom = _hasCustomBackground;
    final tokens = context.springRainUi;
    return ClipRRect(
      borderRadius: BorderRadius.circular(tokens.radius14),
      child: AspectRatio(
        aspectRatio: 16 / 10,
        child: Stack(
          fit: StackFit.expand,
          children: [
            if (custom && path != null)
              Image.file(File(path), fit: BoxFit.cover)
            else
              Image.asset(
                'assets/images/spring_rain_daydream_chat_bg.png',
                fit: BoxFit.cover,
              ),
            const DecoratedBox(
              decoration: BoxDecoration(
                gradient: LinearGradient(
                  begin: Alignment.topCenter,
                  end: Alignment.bottomCenter,
                  colors: [Colors.transparent, Color(0xB3090B09)],
                ),
              ),
            ),
            Positioned(
              left: 14,
              right: 14,
              bottom: 12,
              child: Text(
                custom ? '自定义背景' : '春雨昼眠 · 默认',
                style: const TextStyle(
                  color: Color(0xFFF5EEE0),
                  fontWeight: FontWeight.w600,
                  shadows: [Shadow(color: Colors.black54, blurRadius: 4)],
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildUserColorPicker() {
    final controller = context.watch<SpringRainChatColorController>();
    const chat = SpringRainChatTokens.springRainDaydream;
    const options = SpringRainChatColorController.options;
    return Row(
      children: [
        for (var i = 0; i < options.length; i++) ...[
          if (i > 0) const SizedBox(width: 10),
          Expanded(
            child: _UserColorSwatch(
              option: options[i],
              chat: chat,
              selected: controller.selectedId == options[i].id,
              onTap: () => controller.select(options[i].id),
            ),
          ),
        ],
      ],
    );
  }
}

class _UserColorSwatch extends StatelessWidget {
  const _UserColorSwatch({
    required this.option,
    required this.chat,
    required this.selected,
    required this.onTap,
  });

  final SpringRainUserColorOption option;
  final SpringRainChatTokens chat;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final tokens = context.springRainUi;
    return InkWell(
      borderRadius: BorderRadius.circular(tokens.radius14),
      onTap: onTap,
      child: AnimatedContainer(
        duration: SpringRainUiTokens.motionFast,
        padding: const EdgeInsets.symmetric(vertical: 14, horizontal: 8),
        decoration: BoxDecoration(
          color: chat.background,
          borderRadius: BorderRadius.circular(tokens.radius14),
          border: Border.all(
            color: selected ? tokens.accent : tokens.outline,
            width: selected ? 2 : 1,
          ),
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(
              '用户消息',
              style: TextStyle(
                fontSize: 15,
                fontWeight: FontWeight.w600,
                fontFamily: chat.fontFamily,
                color: option.color,
              ),
            ),
            const SizedBox(height: 9),
            Row(
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                if (selected) ...[
                  Icon(Icons.check_circle, size: 14, color: tokens.accent),
                  const SizedBox(width: 4),
                ],
                Flexible(
                  child: Text(
                    option.label,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      fontSize: 12,
                      color:
                          selected ? tokens.textPrimary : tokens.textSecondary,
                    ),
                  ),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

class VersionUpdateSettingsPage extends StatelessWidget {
  const VersionUpdateSettingsPage({super.key});

  @override
  Widget build(BuildContext context) {
    return _DetailPage(
      title: '版本更新',
      children: [
        const _PageIntro(
          title: '保持当前版本',
          body: '这里仅管理更新检查与安装偏好，不再混入语言、语音或其他设置。',
        ),
        const SizedBox(height: 20),
        if (Platform.isAndroid && AppFlavor.isEarly)
          EarlyUpdateSettingsCard()
        else
          const _SettingsSurface(
            child: _StatusMessage(
              icon: Icons.system_update_alt_rounded,
              title: '当前渠道不支持应用内更新',
              body: '请使用与你当前渠道一致的安装包进行覆盖安装。',
            ),
          ),
      ],
    );
  }
}

class AboutHereIamPage extends StatefulWidget {
  const AboutHereIamPage({super.key});

  @override
  State<AboutHereIamPage> createState() => _AboutHereIamPageState();
}

class _AboutHereIamPageState extends State<AboutHereIamPage> {
  PackageInfo? _info;

  @override
  void initState() {
    super.initState();
    PackageInfo.fromPlatform().then((value) {
      if (mounted) setState(() => _info = value);
    });
  }

  @override
  Widget build(BuildContext context) {
    final info = _info;
    return _DetailPage(
      title: '故我在 V3',
      children: [
        const _PageIntro(
          title: 'Here I am',
          body: '一个本地优先、围绕持续陪伴与共同记忆构建的应用。',
        ),
        const SizedBox(height: 20),
        _SettingsSurface(
          child: Column(
            children: [
              _ValueRow(
                label: '版本',
                value: info == null
                    ? '读取中'
                    : '${info.version} (${info.buildNumber})',
              ),
              const Divider(),
              const _ValueRow(label: '开发通道', value: 'v3-lab'),
              const Divider(),
              _ValueRow(
                label: '包名',
                value: info?.packageName ?? 'com.memexlab.hereiam.v3',
              ),
            ],
          ),
        ),
        const SizedBox(height: 16),
        _SettingsSurface(
          child: _ActionRow(
            icon: Icons.description_outlined,
            title: '开源许可',
            subtitle: '查看 Flutter 与第三方组件许可',
            onTap: () => showLicensePage(
              context: context,
              applicationName: '故我在 V3',
              applicationVersion:
                  info == null ? null : '${info.version} (${info.buildNumber})',
            ),
          ),
        ),
      ],
    );
  }
}

class VoicePlaybackSettingsPage extends StatefulWidget {
  const VoicePlaybackSettingsPage({super.key});

  @override
  State<VoicePlaybackSettingsPage> createState() =>
      _VoicePlaybackSettingsPageState();
}

class _VoicePlaybackSettingsPageState extends State<VoicePlaybackSettingsPage> {
  final _elevenLabsController = TextEditingController();
  final _elevenLabsVoiceIdController = TextEditingController();
  final _miniMaxController = TextEditingController();
  final _miniMaxGroupController = TextEditingController();
  final _miniMaxVoiceIdController = TextEditingController();
  final _homeTurboUrlController = TextEditingController();
  final _gptLiveKeyController = TextEditingController();
  final _geminiKeyController = TextEditingController();
  final _stepKeyController = TextEditingController();
  final _stepVoiceController = TextEditingController();
  bool _stepUsePlan = false;
  final _mossKeyController = TextEditingController();
  final _mossVoiceIdController = TextEditingController();
  final _mossVoiceIdFocus = FocusNode();
  final _haruKeyController = TextEditingController();
  final _haruBaseController = TextEditingController();
  final _gptLiveExtraController = TextEditingController();
  final _gptLiveIdleController = TextEditingController();
  GptLiveCallRecord? _gptLiveLastCall;
  LiveVoiceProvider _liveProvider = LiveVoiceProvider.gptLive;
  LiveVoiceProvider get _liveRoute => _liveProvider.withStepPlan(_stepUsePlan);
  String _gptLiveVoice = GptLiveProtocol.defaultVoice;
  String _gptLiveDelegateModel = GptLiveProtocol.clientDelegationMode;
  CallEngine _callEngine = CallEngine.gptLive;
  final _nudgeServerController = TextEditingController();
  final _nudgeTopicController = TextEditingController();
  final _nudgeGapController = TextEditingController();
  final _nudgeCapController = TextEditingController();
  final _nudgeMaxCallController = TextEditingController();
  bool _nudgeEnabled = false;
  String? _nudgeStatus;
  bool? _fullScreenAllowed;
  String? _homeTurboDerivedUrl;
  String? _homeTurboTestResult;
  bool _homeTurboTesting = false;
  List<VoiceCallSession> _callHealth = const [];
  String? _provider;
  String? _geminiVoice;
  MossVoiceOption _mossOption = MossVoiceOption.serverDefault;
  bool _showMossIdError = false;
  String? _haruReferencePath;
  String _haruLanguage = 'en';
  bool _haruRecording = false;
  AudioRecorder? _haruRecorder;
  Timer? _haruRecTimer;
  String? _liveProbeResult;
  bool _liveProbeTesting = false;
  int _liveProbeRevision = 0;
  List<GeminiVoiceOption>? _geminiVoices;
  bool _geminiVoicesLoading = false;
  String? _geminiVoicesError;
  String _geminiVoiceQuery = '';

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final values = await Future.wait<Object?>([
      UserStorage.getTtsProvider(),
      UserStorage.getElevenLabsApiKey(),
      UserStorage.getMiniMaxApiKey(),
      UserStorage.getMiniMaxGroupId(),
      UserStorage.getElevenLabsVoiceId(),
      UserStorage.getMiniMaxVoiceId(),
      HomeTurboTtsService.getSavedUrl(),
      HomeTurboTtsService.getDerivedUrl(),
      GptLiveSettings.getApiKey(),
      GptLiveSettings.getVoice(),
      GptLiveSettings.getExtraInstructions(),
      GptLiveSettings.getLastCallRecord(),
      GptLiveSettings.getIdleHangupMinutes(),
      GptLiveSettings.getDelegateModel(),
      CallEngineSettings.get(),
      LiveVoiceSettings.getProvider(),
      LiveVoiceSettings.getGeminiApiKey(),
      LiveVoiceSettings.getMossApiKey(),
      LiveVoiceSettings.getGeminiVoice(),
      LiveVoiceSettings.getHaruApiKey(),
      LiveVoiceSettings.getHaruBaseUrl(),
      LiveVoiceSettings.getHaruReferencePath(),
      LiveVoiceSettings.getHaruLanguage(),
      LiveVoiceSettings.getMossVoice(),
      LiveVoiceSettings.getStepApiKey(),
      LiveVoiceSettings.getStepVoice(),
      LiveVoiceSettings.getStepUsePlan(),
    ]);
    if (!mounted) return;
    _elevenLabsController.text = values[1] as String? ?? '';
    _miniMaxController.text = values[2] as String? ?? '';
    _miniMaxGroupController.text = values[3] as String? ?? '';
    _elevenLabsVoiceIdController.text = values[4] as String? ?? '';
    _miniMaxVoiceIdController.text = values[5] as String? ?? '';
    _homeTurboUrlController.text = values[6] as String? ?? '';
    _homeTurboDerivedUrl = values[7] as String?;
    _gptLiveKeyController.text = values[8] as String? ?? '';
    _gptLiveVoice = GptLiveProtocol.normalizeVoice(
        values[9] as String? ?? GptLiveProtocol.defaultVoice);
    _gptLiveExtraController.text = values[10] as String? ?? '';
    _gptLiveLastCall = values[11] as GptLiveCallRecord?;
    _gptLiveIdleController.text = (values[12] as int).toString();
    _gptLiveDelegateModel = values[13] as String;
    _callEngine = values[14] as CallEngine;
    _liveProvider = (values[15] as LiveVoiceProvider).modelSelection;
    _geminiKeyController.text = values[16] as String? ?? '';
    _mossKeyController.text = values[17] as String? ?? '';
    _geminiVoice = values[18] as String?;
    _haruKeyController.text = values[19] as String? ?? '';
    _haruBaseController.text = values[20] as String? ?? '';
    _haruReferencePath = values[21] as String?;
    _haruLanguage = values[22] as String;
    final mossVoice = values[23] as MossLiveVoice;
    _mossOption = mossVoice.option;
    if (_mossOption == MossVoiceOption.custom) {
      _mossVoiceIdController.text = mossVoice.id!;
    }
    _stepKeyController.text = values[24] as String? ?? '';
    _stepVoiceController.text = values[25] as String? ?? '';
    _stepUsePlan = values[26] as bool;
    _callHealth = await VoiceCallHealth.instance.load();
    await _loadNudge();
    if (!mounted) return;
    setState(() => _provider = values[0]! as String);
  }

  Future<void> _loadNudge() async {
    try {
      final c = await SleepNudgeStore.loadConfig();
      _nudgeEnabled = c.enabled;
      _nudgeServerController.text = c.server;
      _nudgeTopicController.text = c.topic;
      _nudgeGapController.text = c.minGapMinutes.toString();
      _nudgeCapController.text = c.maxPerNight.toString();
      _nudgeMaxCallController.text = c.maxCallMinutes.toString();
      _nudgeStatus = await SleepNudgeStore.lastStatus();
    } catch (_) {}
    try {
      _fullScreenAllowed = await FlutterCallkitIncoming.canUseFullScreenIntent();
    } catch (_) {
      _fullScreenAllowed = null;
    }
  }

  int _nudgeInt(TextEditingController c, int fallback) {
    final n = int.tryParse(c.text.trim());
    return n == null || n < 0 ? fallback : n;
  }

  Future<void> _saveNudge() async {
    await SleepNudgeStore.saveConfig(SleepNudgeConfig(
      enabled: _nudgeEnabled,
      server: _nudgeServerController.text.trim().isEmpty
          ? SleepNudgeConfig.defaultServer
          : _nudgeServerController.text.trim(),
      topic: _nudgeTopicController.text.trim(),
      engine: _callEngine,
      minGapMinutes: _nudgeInt(
          _nudgeGapController, SleepNudgeConfig.defaultMinGapMinutes),
      maxPerNight: _nudgeInt(
          _nudgeCapController, SleepNudgeConfig.defaultMaxPerNight),
      maxCallMinutes: _nudgeInt(
          _nudgeMaxCallController, SleepNudgeConfig.defaultMaxCallMinutes),
    ));
  }

  @override
  void dispose() {
    _nudgeServerController.dispose();
    _nudgeTopicController.dispose();
    _nudgeGapController.dispose();
    _nudgeCapController.dispose();
    _nudgeMaxCallController.dispose();
    _elevenLabsController.dispose();
    _elevenLabsVoiceIdController.dispose();
    _miniMaxController.dispose();
    _miniMaxGroupController.dispose();
    _miniMaxVoiceIdController.dispose();
    _homeTurboUrlController.dispose();
    _gptLiveKeyController.dispose();
    _geminiKeyController.dispose();
    _stepKeyController.dispose();
    _stepVoiceController.dispose();
    _mossKeyController.dispose();
    _mossVoiceIdController.dispose();
    _mossVoiceIdFocus.dispose();
    _haruKeyController.dispose();
    _haruBaseController.dispose();
    _haruRecTimer?.cancel();
    _haruRecorder?.dispose();
    _gptLiveExtraController.dispose();
    _gptLiveIdleController.dispose();
    super.dispose();
  }

  Future<void> _selectProvider(String provider) async {
    await UserStorage.setTtsProvider(provider);
    if (!mounted) return;
    setState(() => _provider = provider);
  }

  MossLiveVoice? _readMossVoice() {
    final voice = MossLiveVoice.resolve(_mossOption, _mossVoiceIdController.text);
    if (voice == null && _liveProvider == LiveVoiceProvider.mossLive) {
      setState(() => _showMossIdError = true);
      _mossVoiceIdFocus.requestFocus();
    }
    return voice;
  }

  Future<void> _save() async {
    final mossVoice = _readMossVoice();
    if (_liveProvider == LiveVoiceProvider.mossLive && mossVoice == null) return;
    await HomeTurboTtsService.saveUrl(_homeTurboUrlController.text);
    await GptLiveSettings.setApiKey(_gptLiveKeyController.text);
    await LiveVoiceSettings.setGeminiApiKey(_geminiKeyController.text);
    await LiveVoiceSettings.setStepApiKey(_stepKeyController.text);
    await LiveVoiceSettings.setStepVoice(_stepVoiceController.text);
    await LiveVoiceSettings.setMossApiKey(_mossKeyController.text);
    await LiveVoiceSettings.setHaruApiKey(_haruKeyController.text);
    await LiveVoiceSettings.setHaruBaseUrl(_haruBaseController.text);
    await LiveVoiceSettings.setHaruReferencePath(_haruReferencePath);
    await LiveVoiceSettings.setHaruLanguage(_haruLanguage);
    await LiveVoiceSettings.setGeminiVoice(_geminiVoice);
    if (mossVoice != null) await LiveVoiceSettings.setMossVoice(mossVoice);
    await LiveVoiceSettings.setProvider(_liveRoute, stepUsePlan: _stepUsePlan);
    await GptLiveSettings.setVoice(_gptLiveVoice);
    await GptLiveSettings.setExtraInstructions(_gptLiveExtraController.text);
    await GptLiveSettings.setIdleHangupMinutes(
        _nudgeInt(_gptLiveIdleController, 5));
    await GptLiveSettings.setDelegateModel(_gptLiveDelegateModel);
    await CallEngineSettings.set(_callEngine);
    await _saveNudge();
    // 家里电脑声音失败时用 MiniMax 顶上，所以也保存 MiniMax 的配置。
    if (_provider == 'minimax' || _provider == 'home_turbo') {
      await UserStorage.setMiniMaxApiKey(_miniMaxController.text.trim());
      await UserStorage.setMiniMaxGroupId(_miniMaxGroupController.text.trim());
      await UserStorage.setMiniMaxVoiceId(_miniMaxVoiceIdController.text.trim());
    } else {
      await UserStorage.setElevenLabsApiKey(
        _elevenLabsController.text.trim(),
      );
      await UserStorage.setElevenLabsVoiceId(
        _elevenLabsVoiceIdController.text.trim(),
      );
    }
    if (mounted) _showSaved(context, '语音播放设置已保存');
  }

  Widget _buildSleepNudgeSection(BuildContext context) {
    final small = Theme.of(context).textTheme.bodySmall;
    return _SettingsSurface(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          SwitchListTile(
            contentPadding: EdgeInsets.zero,
            title: Text(
              '催睡来电（床头哨兵）',
              style: Theme.of(context).textTheme.titleSmall,
            ),
            subtitle: Text(
              '床头哨兵判断你还醒着就推送到 ntfy，App 收到后直接响铃来电。不受主动联系开关影响。',
              style: small,
            ),
            value: _nudgeEnabled,
            onChanged: (v) => setState(() => _nudgeEnabled = v),
          ),
          TextField(
            controller: _nudgeServerController,
            decoration: const InputDecoration(
              labelText: 'ntfy 服务器',
              hintText: SleepNudgeConfig.defaultServer,
            ),
          ),
          const SizedBox(height: 12),
          TextField(
            controller: _nudgeTopicController,
            obscureText: true,
            decoration: const InputDecoration(
              labelText: 'topic',
              helperText: '和床头哨兵里填的同一个私有 topic',
            ),
          ),
          const SizedBox(height: 12),
          Text(
            '接听后用上面的通话引擎',
            style: small,
          ),
          const SizedBox(height: 12),
          Row(
            children: [
              Expanded(
                child: TextField(
                  controller: _nudgeGapController,
                  keyboardType: TextInputType.number,
                  decoration: const InputDecoration(labelText: '间隔(分钟)'),
                ),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: TextField(
                  controller: _nudgeCapController,
                  keyboardType: TextInputType.number,
                  decoration: const InputDecoration(labelText: '每晚最多'),
                ),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: TextField(
                  controller: _nudgeMaxCallController,
                  keyboardType: TextInputType.number,
                  decoration: const InputDecoration(labelText: '单通上限(分)'),
                ),
              ),
            ],
          ),
          const SizedBox(height: 12),
          if (_fullScreenAllowed == false)
            Row(
              children: [
                Expanded(
                  child: Text('锁屏全屏来电需要“全屏通知”权限，现在没开。', style: small),
                ),
                TextButton(
                  onPressed: () async {
                    try {
                      await FlutterCallkitIncoming.requestFullIntentPermission();
                    } catch (_) {}
                  },
                  child: const Text('去开启'),
                ),
              ],
            ),
          Text('最近：${_nudgeStatus ?? '还没收到过推送'}', style: small),
        ],
      ),
    );
  }

  Future<void> _copyCallHealth() async {
    await Clipboard.setData(
      ClipboardData(text: VoiceCallHealth.formatForCopy(_callHealth)),
    );
    if (mounted) _showSaved(context, '通话体检已复制');
  }

  void _invalidateLiveProbe() {
    _liveProbeRevision++;
    _liveProbeResult = null;
  }

  TextEditingController get _liveKeyController => switch (_liveProvider) {
        LiveVoiceProvider.gptLive => _gptLiveKeyController,
        LiveVoiceProvider.geminiLive => _geminiKeyController,
        LiveVoiceProvider.mossLive => _mossKeyController,
        LiveVoiceProvider.stepAudio ||
        LiveVoiceProvider.stepAudio25 ||
        LiveVoiceProvider.stepAudio25Plan => _stepKeyController,
        LiveVoiceProvider.haruLive => _haruKeyController,
      };

  void _onProbeInputChanged(String _) {
    if (_liveProbeTesting || _liveProbeResult != null) {
      setState(_invalidateLiveProbe);
    }
  }

  /// 用当前密钥和页面上未保存的 MOSS / StepAudio 音色测试，不占麦克风。
  Future<void> _testLiveVoice() async {
    final mossVoice = _readMossVoice();
    if (_liveProvider == LiveVoiceProvider.mossLive && mossVoice == null) return;
    final revision = _liveProbeRevision;
    setState(() {
      _liveProbeTesting = true;
      _liveProbeResult = null;
    });
    final result = await LiveVoiceProbe.run(
      provider: _liveRoute,
      apiKey: _liveKeyController.text,
      mossVoice: mossVoice,
      stepVoice: _stepVoiceController.text.trim(),
    );
    if (!mounted) return;
    setState(() {
      _liveProbeTesting = false;
      if (revision == _liveProbeRevision) _liveProbeResult = result.summary;
    });
  }

  /// Haru 的音色靠参考音频克隆：只收 WAV（采样率/声道通话前自动归一）。
  Future<void> _pickHaruReference() async {
    final result = await FilePicker.platform.pickFiles(
      type: FileType.custom,
      allowedExtensions: ['wav'],
      allowMultiple: false,
    );
    final path = result?.files.single.path;
    if (path == null || !mounted) return;
    setState(() => _haruReferencePath = path);
  }

  /// 直接录一段 24kHz 单声道 WAV，格式天然合规；180 秒自动停。
  Future<void> _toggleHaruRecording() async {
    if (_haruRecording) {
      _haruRecTimer?.cancel();
      _haruRecording = false;
      final path = await _haruRecorder?.stop();
      if (!mounted) return;
      setState(() {
        if (path != null) _haruReferencePath = path;
      });
      return;
    }
    final dir = await getApplicationDocumentsDirectory();
    final path =
        '${dir.path}${Platform.pathSeparator}haru_reference.wav';
    final recorder = _haruRecorder ??= AudioRecorder();
    try {
      await recorder.start(
        const RecordConfig(
          encoder: AudioEncoder.wav,
          sampleRate: 24000,
          numChannels: 1,
          autoGain: true,
          echoCancel: true,
          noiseSuppress: true,
        ),
        path: path,
      );
    } catch (e) {
      if (mounted) _showSaved(context, '录音没开起来：$e');
      return;
    }
    if (!mounted) {
      await recorder.stop();
      return;
    }
    setState(() => _haruRecording = true);
    _haruRecTimer = Timer(const Duration(seconds: 180), () {
      if (mounted && _haruRecording) _toggleHaruRecording();
    });
  }

  Future<void> _loadGeminiVoices() async {
    final key = _geminiKeyController.text.trim();
    if (key.isEmpty) {
      setState(() => _geminiVoicesError = '先填 Gemini API Key，才能拉音色列表。');
      return;
    }
    setState(() {
      _geminiVoicesLoading = true;
      _geminiVoicesError = null;
    });
    try {
      final voices = await GeminiVoiceCatalog.listPrebuilt(key);
      if (!mounted) return;
      setState(() {
        _geminiVoices = voices;
        _geminiVoicesLoading = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _geminiVoicesLoading = false;
        _geminiVoicesError = '拉音色列表失败：$e';
      });
    }
  }

  List<GeminiVoiceOption> get _filteredGeminiVoices {
    final all = _geminiVoices ?? const <GeminiVoiceOption>[];
    final query = _geminiVoiceQuery.trim().toLowerCase();
    if (query.isEmpty) return all;
    return [
      for (final option in all)
        if (option.id.toLowerCase().contains(query) ||
            (option.displayName?.toLowerCase().contains(query) ?? false) ||
            (option.description?.toLowerCase().contains(query) ?? false))
          option,
    ];
  }

  Widget _buildStepVoiceSection() {
    final controller = _stepVoiceController;
    const defaultVoice = StepAudioProtocol.defaultVoice;
    const presets = {
      'wenrounansheng': '温柔男声',
      'cixingnansheng': '磁性男声',
      defaultVoice: '经典女声',
    };
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        TextField(
          key: const ValueKey('step-voice'),
          controller: controller,
          autocorrect: false,
          enableSuggestions: false,
          onChanged: _onProbeInputChanged,
          decoration: const InputDecoration(
            labelText: '阶跃星辰音色 ID',
            hintText: defaultVoice,
            helperText: '选下方音色或粘贴阶跃星辰的音色 ID。留空使用经典女声。点「测试连接」确认可用后保存。',
            helperMaxLines: 5,
          ),
        ),
        const SizedBox(height: 8),
        ValueListenableBuilder<TextEditingValue>(
          valueListenable: controller,
          builder: (context, value, child) {
            final id = value.text.trim();
            return Wrap(
              spacing: 8,
              runSpacing: 4,
              children: [
                for (final preset in presets.entries)
                  ChoiceChip(
                    label: Text(preset.value),
                    selected: (id.isEmpty ? defaultVoice : id) == preset.key,
                    onSelected: (_) {
                      controller.text = preset.key;
                      _onProbeInputChanged(preset.key);
                    },
                  ),
              ],
            );
          },
        ),
      ],
    );
  }

  Widget _buildGeminiVoiceSection(BuildContext context) {
    final small = Theme.of(context).textTheme.bodySmall;
    final voice = _geminiVoice;
    final voices = _geminiVoices;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          voice == null ? '声音：模型默认' : '声音：$voice',
          style: Theme.of(context).textTheme.bodyMedium,
        ),
        const SizedBox(height: 4),
        Text(
          '音色名来自 Google 的预置音色库，点“获取音色列表”现拉现选；不选就用模型默认声音。',
          style: small,
        ),
        const SizedBox(height: 8),
        Wrap(
          spacing: 8,
          runSpacing: 4,
          children: [
            OutlinedButton(
              onPressed: _geminiVoicesLoading ? null : _loadGeminiVoices,
              child: Text(_geminiVoicesLoading ? '获取中…' : '获取音色列表'),
            ),
            if (voice != null)
              TextButton(
                onPressed: () => setState(() => _geminiVoice = null),
                child: const Text('改回默认'),
              ),
          ],
        ),
        if (_geminiVoicesError != null) ...[
          const SizedBox(height: 8),
          Text(_geminiVoicesError!, style: small),
        ],
        if (voices != null) ...[
          const SizedBox(height: 8),
          TextField(
            onChanged: (value) => setState(() => _geminiVoiceQuery = value),
            decoration: const InputDecoration(
              labelText: '搜索音色',
              isDense: true,
            ),
          ),
          const SizedBox(height: 8),
          SizedBox(
            height: 220,
            child: ListView.builder(
              itemCount: _filteredGeminiVoices.length,
              itemBuilder: (context, index) {
                final option = _filteredGeminiVoices[index];
                return ListTile(
                  dense: true,
                  contentPadding: EdgeInsets.zero,
                  title: Text(option.label, overflow: TextOverflow.ellipsis),
                  subtitle: option.detail.isEmpty
                      ? null
                      : Text(
                          option.detail,
                          maxLines: 2,
                          overflow: TextOverflow.ellipsis,
                        ),
                  trailing: option.id == voice
                      ? const Icon(Icons.check, size: 18)
                      : null,
                  onTap: () => setState(() => _geminiVoice = option.id),
                );
              },
            ),
          ),
          Text('共 ${voices.length} 个预置音色，选完记得点保存。', style: small),
        ],
      ],
    );
  }

  /// 先查 health，再念一句，显示耗时。地址用输入框里还没保存的值。
  Future<void> _testHomeTurbo() async {
    setState(() {
      _homeTurboTesting = true;
      _homeTurboTestResult = null;
    });
    await HomeTurboTtsService.saveUrl(_homeTurboUrlController.text);
    final health = await HomeTurboTtsService.checkHealth(
      timeout: const Duration(seconds: 6),
    );
    var result = health.summary;
    if (health.usable) {
      final speak = await HomeTurboTtsService.synthesize(
        "Hey, it's me. Can you hear me?",
        timeout: const Duration(seconds: 15),
      );
      result = speak.audio != null
          ? '可用：一句话往返 ${speak.totalMs} ms（生成 ${speak.genMs ?? '?'} ms，'
              '音频 ${speak.audioMs ?? '?'} ms）'
          : '能连上，但念一句失败（${speak.error}）';
      if (speak.audio != null) HomeTurboTtsService.breaker.reset();
    }
    if (!mounted) return;
    setState(() {
      _homeTurboTesting = false;
      _homeTurboTestResult = result;
    });
  }

  @override
  Widget build(BuildContext context) {
    return _DetailPage(
      title: '语音播放',
      children: [
        const _PageIntro(
          title: 'TTS 服务',
          body: 'ElevenLabs 和 MiniMax 各自需要 API Key 和 Voice ID。“家里电脑（英文）”用电脑上的林埃英文声音，经 Tailscale 连接，不需要密钥；连不上或含中文的句子自动改用 MiniMax。Chat 界面的自动朗读按钮分别对应这三种，点一下开启，再点一下关闭。',
        ),
        const SizedBox(height: 20),
        if (_provider == null)
          const Center(child: CircularProgressIndicator())
        else ...[
          _SettingsSurface(
            child: Column(
              children: [
                _ChoiceRow(
                  title: 'ElevenLabs',
                  subtitle: '使用 ElevenLabs API 生成语音',
                  selected: _provider == 'elevenlabs',
                  onTap: () => _selectProvider('elevenlabs'),
                ),
                const Divider(),
                _ChoiceRow(
                  title: 'MiniMax',
                  subtitle: '使用 MiniMax 语音服务',
                  selected: _provider == 'minimax',
                  onTap: () => _selectProvider('minimax'),
                ),
                const Divider(),
                _ChoiceRow(
                  title: '家里电脑（英文）',
                  subtitle: '林埃的英文声音，失败时用 MiniMax',
                  selected: _provider == 'home_turbo',
                  onTap: () => _selectProvider('home_turbo'),
                ),
              ],
            ),
          ),
          const SizedBox(height: 16),
          // ElevenLabs config — always visible so switching providers never
          // hides the other provider's saved values.
          _SettingsSurface(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  'ElevenLabs',
                  style: Theme.of(context).textTheme.titleSmall,
                ),
                const SizedBox(height: 12),
                TextField(
                  controller: _elevenLabsController,
                  obscureText: true,
                  decoration:
                      const InputDecoration(labelText: 'ElevenLabs API Key'),
                ),
                const SizedBox(height: 12),
                TextField(
                  controller: _elevenLabsVoiceIdController,
                  decoration: const InputDecoration(
                    labelText: 'ElevenLabs Voice ID',
                    hintText: '20 位字符的 voice ID',
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(height: 12),
          _SettingsSurface(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  'MiniMax',
                  style: Theme.of(context).textTheme.titleSmall,
                ),
                const SizedBox(height: 12),
                TextField(
                  controller: _miniMaxController,
                  obscureText: true,
                  decoration:
                      const InputDecoration(labelText: 'MiniMax API Key'),
                ),
                const SizedBox(height: 12),
                TextField(
                  controller: _miniMaxGroupController,
                  decoration:
                      const InputDecoration(labelText: 'MiniMax Group ID'),
                ),
                const SizedBox(height: 12),
                TextField(
                  controller: _miniMaxVoiceIdController,
                  decoration: const InputDecoration(
                    labelText: 'MiniMax Voice ID',
                    hintText: '数字 voice ID',
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(height: 12),
          _SettingsSurface(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  '家里电脑（英文）',
                  style: Theme.of(context).textTheme.titleSmall,
                ),
                const SizedBox(height: 12),
                TextField(
                  controller: _homeTurboUrlController,
                  keyboardType: TextInputType.url,
                  decoration: InputDecoration(
                    labelText: '服务地址（可留空）',
                    hintText: _homeTurboDerivedUrl ?? 'https://电脑名:8445',
                    helperText: _homeTurboDerivedUrl == null
                        ? '留空时用漫画服务所在电脑的 8445 端口'
                        : '留空时用 $_homeTurboDerivedUrl',
                  ),
                ),
                const SizedBox(height: 12),
                Row(
                  children: [
                    OutlinedButton(
                      onPressed: _homeTurboTesting ? null : _testHomeTurbo,
                      child: Text(_homeTurboTesting ? '测试中…' : '测试连接'),
                    ),
                    const SizedBox(width: 12),
                    Expanded(
                      child: Text(
                        _homeTurboTestResult ?? '',
                        style: Theme.of(context).textTheme.bodySmall,
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),
          const SizedBox(height: 12),
          _SettingsSurface(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  '全双工通话',
                  style: Theme.of(context).textTheme.titleSmall,
                ),
                const SizedBox(height: 4),
                Text(
                  _liveProvider.injection,
                  style: Theme.of(context).textTheme.bodySmall,
                ),
                const SizedBox(height: 12),
                DropdownButtonFormField<LiveVoiceProvider>(
                  key: ValueKey(_liveProvider),
                  initialValue: _liveProvider,
                  isExpanded: true,
                  decoration: const InputDecoration(labelText: '全双工模型'),
                  items: [
                    for (final provider in LiveVoiceProvider.values
                        .where((p) => p == p.modelSelection))
                      DropdownMenuItem(
                        value: provider,
                        child: Text(
                          provider.isStepAudio
                              ? provider.label
                              : '${provider.label}（${provider.modelId}）',
                          overflow: TextOverflow.ellipsis,
                        ),
                      ),
                  ],
                  onChanged: (value) {
                    if (value == null) return;
                    setState(() {
                      _liveProvider = value;
                      _invalidateLiveProbe();
                    });
                  },
                ),
                const SizedBox(height: 12),
                DropdownButtonFormField<CallEngine>(
                  key: ValueKey(_callEngine),
                  initialValue: _callEngine,
                  isExpanded: true,
                  decoration: const InputDecoration(labelText: '通话引擎'),
                  items: const [
                    DropdownMenuItem(
                      value: CallEngine.gptLive,
                      child: Text(
                        '全双工（上面所选模型）',
                        overflow: TextOverflow.ellipsis,
                      ),
                    ),
                    DropdownMenuItem(
                      value: CallEngine.classic,
                      child: Text(
                        '原通话（用聊天模型 + 所选声音）',
                        overflow: TextOverflow.ellipsis,
                      ),
                    ),
                  ],
                  onChanged: (v) {
                    if (v != null) setState(() => _callEngine = v);
                  },
                ),
                const SizedBox(height: 12),
                if (_liveProvider.isStep25)
                  SwitchListTile(
                    key: const ValueKey('step-use-plan'),
                    contentPadding: EdgeInsets.zero,
                    title: const Text('使用订阅套餐'),
                    subtitle: Text(_stepUsePlan
                        ? '只用 Step Plan 额度。额度不足时停止，不扣账户余额。'
                        : '按 Token 从账户余额扣费。'),
                    value: _stepUsePlan,
                    onChanged: (enabled) => setState(() {
                      _stepUsePlan = enabled;
                      _invalidateLiveProbe();
                    }),
                  ),
                TextField(
                  key: ValueKey(_liveProvider.isStepAudio
                      ? 'live-key-${LiveVoiceProvider.stepAudio}'
                      : 'live-key-$_liveProvider'),
                  onChanged: _onProbeInputChanged,
                  controller: _liveKeyController,
                  obscureText: true,
                  decoration: InputDecoration(
                    labelText: switch (_liveProvider) {
                      LiveVoiceProvider.gptLive => 'OpenAI API Key',
                      LiveVoiceProvider.geminiLive => 'Gemini API Key',
                      LiveVoiceProvider.mossLive => 'MOSS API Key',
                      LiveVoiceProvider.stepAudio ||
                      LiveVoiceProvider.stepAudio25 ||
                      LiveVoiceProvider.stepAudio25Plan => '阶跃星辰 API Key',
                      LiveVoiceProvider.haruLive => 'Haru API Key（platform 控制台创建）',
                    },
                  ),
                ),
                if (_liveProvider.isStepAudio) ...[
                  const SizedBox(height: 12),
                  _buildStepVoiceSection(),
                ],
                if (_liveProvider == LiveVoiceProvider.mossLive) ...[
                  const SizedBox(height: 12),
                  DropdownButtonFormField<MossVoiceOption>(
                    initialValue: _mossOption,
                    isExpanded: true,
                    decoration: const InputDecoration(
                      labelText: 'MOSS 通话音色',
                      helperText: '保存后，下次通话生效。',
                      helperMaxLines: 2,
                    ),
                    items: [
                      for (final voice in MossVoiceOption.values)
                        DropdownMenuItem(
                          value: voice,
                          child: Text(voice.label, overflow: TextOverflow.ellipsis),
                        ),
                    ],
                    onChanged: (voice) {
                      if (voice == null || voice == _mossOption) return;
                      setState(() {
                        _mossOption = voice;
                        _showMossIdError = false;
                        _invalidateLiveProbe();
                      });
                    },
                  ),
                  if (_mossOption == MossVoiceOption.custom) ...[
                    const SizedBox(height: 12),
                    TextField(
                      key: const ValueKey('moss-voice-id'),
                      controller: _mossVoiceIdController,
                      focusNode: _mossVoiceIdFocus,
                      autocorrect: false,
                      enableSuggestions: false,
                      decoration: InputDecoration(
                        labelText: 'MOSS Voice ID',
                        hintText: '粘贴音色库里的 ID',
                        helperText: '点「测试连接」确认当前账号能否使用这个音色。',
                        helperMaxLines: 3,
                        errorText: _showMossIdError ? '请填写有效的 Voice ID' : null,
                        errorMaxLines: 2,
                      ),
                      onChanged: (_) => setState(() {
                        _showMossIdError = false;
                        _invalidateLiveProbe();
                      }),
                    ),
                  ],
                ],
                const SizedBox(height: 12),
                Row(
                  children: [
                    OutlinedButton(
                      onPressed: _liveProbeTesting ? null : _testLiveVoice,
                      child: Text(_liveProbeTesting ? '测试中…' : '测试连接'),
                    ),
                    const SizedBox(width: 12),
                    Expanded(
                      child: Text(
                        _liveProbeResult ?? '只握手不通话，不占麦克风。',
                        style: Theme.of(context).textTheme.bodySmall,
                      ),
                    ),
                  ],
                ),
                if (_liveProvider == LiveVoiceProvider.geminiLive) ...[
                  const SizedBox(height: 12),
                  _buildGeminiVoiceSection(context),
                ],
                if (_liveProvider == LiveVoiceProvider.haruLive) ...[
                  const SizedBox(height: 12),
                  DropdownButtonFormField<String>(
                    initialValue: _haruLanguage,
                    isExpanded: true,
                    decoration: const InputDecoration(
                      labelText: '通话语言',
                      helperText: '会话级约定：一通电话一种语言，下一通生效；'
                          '不支持对话中自由切换',
                      helperMaxLines: 2,
                    ),
                    items: const [
                      DropdownMenuItem(value: 'zh', child: Text('中文（zh）')),
                      DropdownMenuItem(value: 'en', child: Text('English（en）')),
                    ],
                    onChanged: (v) {
                      if (v != null) setState(() => _haruLanguage = v);
                    },
                  ),
                  const SizedBox(height: 12),
                  TextField(
                    controller: _haruBaseController,
                    decoration: const InputDecoration(
                      labelText: 'Haru 服务地址',
                      helperText: '留空用官方 api.higurashi.ai/v1',
                      helperMaxLines: 2,
                    ),
                  ),
                  const SizedBox(height: 12),
                  Row(
                    children: [
                      OutlinedButton(
                        onPressed: _haruRecording ? null : _pickHaruReference,
                        child: const Text('选 WAV'),
                      ),
                      const SizedBox(width: 8),
                      OutlinedButton(
                        onPressed: _toggleHaruRecording,
                        child: Text(_haruRecording ? '停止并保存' : '录一段'),
                      ),
                      const SizedBox(width: 12),
                      Expanded(
                        child: Text(
                          _haruRecording
                              ? '录音中…最长 3 分钟'
                              : _haruReferencePath == null
                                  ? '还没选：Haru 的音色靠这段音频克隆'
                                  : _haruReferencePath!
                                      .split(Platform.pathSeparator)
                                      .last,
                          style: Theme.of(context).textTheme.bodySmall,
                          overflow: TextOverflow.ellipsis,
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 4),
                  Text(
                    '只认 WAV（采样率/声道会自动归一到 24kHz 单声道），3 秒到 3 分钟单人说话；'
                    'mp3/m4a 请先转 WAV 或直接「录一段」。Haru 只回模型文本，没有用户转写。',
                    style: Theme.of(context).textTheme.bodySmall,
                  ),
                ],
                const SizedBox(height: 12),
                if (_liveProvider == LiveVoiceProvider.gptLive) ...[
                  DropdownButtonFormField<String>(
                    initialValue: _gptLiveVoice,
                    isExpanded: true,
                    decoration: const InputDecoration(
                      labelText: '声音',
                      helperText: '只对 GPT-Live 生效，下一通电话换声音',
                    ),
                    items: [
                      for (final v in GptLiveProtocol.builtInVoices)
                        DropdownMenuItem(
                          value: v,
                          child: Text(
                            v == GptLiveProtocol.defaultVoice
                                ? '$v（默认）'
                                : v,
                            overflow: TextOverflow.ellipsis,
                          ),
                        ),
                    ],
                    onChanged: (v) {
                      if (v != null) setState(() => _gptLiveVoice = v);
                    },
                  ),
                  const SizedBox(height: 12),
                  DropdownButtonFormField<String>(
                    initialValue: _gptLiveDelegateModel,
                    isExpanded: true,
                    decoration: const InputDecoration(
                      labelText: '后台助手（个人数据 / 资料）',
                      helperText:
                          '只对 GPT-Live。手机端助手可查日记、健康、饮食、记账和高驰；gpt-5.6-* 走 OpenAI 联网（另计费）',
                      helperMaxLines: 2,
                    ),
                    items: [
                      for (final option in delegateModelOptions.entries)
                        DropdownMenuItem(
                          value: option.key,
                          child: Text(
                            option.value,
                            overflow: TextOverflow.ellipsis,
                          ),
                        ),
                    ],
                    onChanged: (value) {
                      if (value != null) {
                        setState(() => _gptLiveDelegateModel = value);
                      }
                    },
                  ),
                  const SizedBox(height: 12),
                ],
                TextField(
                  controller: _gptLiveIdleController,
                  keyboardType: TextInputType.number,
                  decoration: const InputDecoration(
                    labelText: '静音自动挂断（分钟）',
                    helperText: '双方都没说话超过这么久就挂断，0 表示不自动挂',
                    helperMaxLines: 2,
                  ),
                ),
                const SizedBox(height: 12),
                TextField(
                  controller: _gptLiveExtraController,
                  minLines: 3,
                  maxLines: 8,
                  decoration: InputDecoration(
                    labelText: '通话附加说明',
                    helperText: switch (_liveProvider) {
                      LiveVoiceProvider.gptLive =>
                        '加在 instructions 末尾，和林埃身份写在同一段',
                      LiveVoiceProvider.geminiLive =>
                        '加在 systemInstruction 末尾，不写进最近聊天',
                      LiveVoiceProvider.mossLive =>
                        '加在 instructions 末尾，不写进人设 persona.prompt',
                      LiveVoiceProvider.stepAudio ||
                      LiveVoiceProvider.stepAudio25 ||
                      LiveVoiceProvider.stepAudio25Plan =>
                        '加在 instructions 末尾，和林埃身份写在同一段',
                      LiveVoiceProvider.haruLive =>
                        '写进角色卡【情境】末尾，不另开字段',
                    },
                    helperMaxLines: 2,
                    alignLabelWithHint: true,
                  ),
                ),
                if (_gptLiveLastCall != null) ...[
                  const SizedBox(height: 12),
                  Text(
                    '上次通话：${_gptLiveLastCall!.describe()}',
                    style: Theme.of(context).textTheme.bodySmall,
                  ),
                ],
              ],
            ),
          ),
          const SizedBox(height: 12),
          _buildSleepNudgeSection(context),
          const SizedBox(height: 16),
          SizedBox(
            width: double.infinity,
            child: FilledButton(
              onPressed: _save,
              child: const Text('保存'),
            ),
          ),
          const SizedBox(height: 16),
          _SettingsSurface(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Expanded(
                      child: Text(
                        '通话体检（最近 ${VoiceCallHealth.maxSessions} 次）',
                        style: Theme.of(context).textTheme.titleSmall,
                      ),
                    ),
                    TextButton(
                      onPressed: _callHealth.isEmpty ? null : _copyCallHealth,
                      child: const Text('复制'),
                    ),
                  ],
                ),
                const SizedBox(height: 4),
                Text(
                  '每次语音对话一条，延迟为各轮中位数（毫秒），只记数字不记内容。',
                  style: Theme.of(context).textTheme.bodySmall,
                ),
                const SizedBox(height: 8),
                if (_callHealth.isEmpty)
                  Text('还没有记录',
                      style: Theme.of(context).textTheme.bodySmall)
                else
                  for (final s in _callHealth)
                    Padding(
                      padding: const EdgeInsets.only(bottom: 8),
                      child: SelectableText(
                        s.summaryLine,
                        style: Theme.of(context).textTheme.bodySmall,
                      ),
                    ),
              ],
            ),
          ),
        ],
      ],
    );
  }
}

class ProactiveCompanionshipSettingsPage extends StatefulWidget {
  const ProactiveCompanionshipSettingsPage({super.key});

  @override
  State<ProactiveCompanionshipSettingsPage> createState() =>
      _ProactiveCompanionshipSettingsPageState();
}

class _ProactiveCompanionshipSettingsPageState
    extends State<ProactiveCompanionshipSettingsPage> {
  bool? _enabled;
  bool _saving = false;

  @override
  void initState() {
    super.initState();
    CheckinService.instance.isEnabled().then((value) {
      if (mounted) setState(() => _enabled = value);
    });
  }

  Future<void> _setEnabled(bool value) async {
    if (_saving) return;
    setState(() => _saving = true);
    await CheckinService.instance.setEnabled(value);
    if (value) {
      await CheckinService.instance.ensureCheckinTaskRegistered();
      await ProactiveOutingService.instance.refreshSchedule();
    } else {
      await CheckinService.instance.cancelCheckinTask();
      await ProactiveOutingService.instance.cancelPendingCheckpoints();
    }
    if (!mounted) return;
    setState(() {
      _enabled = value;
      _saving = false;
    });
  }

  @override
  Widget build(BuildContext context) {
    return _DetailPage(
      title: '主动陪伴',
      children: [
        const _PageIntro(
          title: '让林埃在合适时机主动出现',
          body: '开启后，林埃可以根据日程、节律和已确认的提醒主动发来消息；关闭后会取消待执行的主动检查。',
        ),
        const SizedBox(height: 20),
        _SettingsSurface(
          child: _enabled == null
              ? const SizedBox(
                  height: 52,
                  child: Center(child: CircularProgressIndicator()),
                )
              : SwitchListTile(
                  contentPadding: EdgeInsets.zero,
                  title: const Text('允许主动联系'),
                  subtitle: Text(_enabled! ? '已开启' : '已关闭'),
                  value: _enabled!,
                  onChanged: _saving ? null : _setEnabled,
                ),
        ),
      ],
    );
  }
}

class PrivacyPolicyPage extends StatelessWidget {
  const PrivacyPolicyPage({super.key});

  static final Uri _policyUri = Uri.parse(
    'https://github.com/memex-lab/memex/blob/main/PRIVACY_POLICY.md',
  );

  @override
  Widget build(BuildContext context) {
    return _DetailPage(
      title: '隐私政策',
      children: [
        const _PageIntro(
          title: '本地优先',
          body: '你的聊天、记忆和生活数据默认保存在本机。只有你明确配置并使用的模型、同步或外部服务才会接收完成该功能所需的数据。',
        ),
        const SizedBox(height: 20),
        const _SettingsSurface(
          child: Column(
            children: [
              _AppearanceRow(
                icon: Icons.storage_outlined,
                title: '本机数据',
                subtitle: '应用数据、记忆与附件由你控制',
              ),
              Divider(),
              _AppearanceRow(
                icon: Icons.cloud_outlined,
                title: '外部服务',
                subtitle: '仅在你配置并调用时传输必要内容',
              ),
              Divider(),
              _AppearanceRow(
                icon: Icons.lock_outline_rounded,
                title: '备份与同步',
                subtitle: '加密同步由你主动开启并保管口令',
              ),
            ],
          ),
        ),
        const SizedBox(height: 16),
        _SettingsSurface(
          child: _ActionRow(
            icon: Icons.open_in_new_rounded,
            title: '查看完整隐私政策',
            subtitle: '在浏览器中打开当前政策文档',
            onTap: () => launchUrl(
              _policyUri,
              mode: LaunchMode.externalApplication,
            ),
          ),
        ),
      ],
    );
  }
}

class _DetailPage extends StatelessWidget {
  const _DetailPage({required this.title, required this.children});

  final String title;
  final List<Widget> children;

  @override
  Widget build(BuildContext context) {
    return SpringRainUiScope(
      child: Builder(
        builder: (context) => Scaffold(
          appBar: AppBar(title: Text(title)),
          body: ListView(
            padding: const EdgeInsets.fromLTRB(20, 8, 20, 40),
            children: children,
          ),
        ),
      ),
    );
  }
}

class _PageIntro extends StatelessWidget {
  const _PageIntro({required this.title, required this.body});

  final String title;
  final String body;

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(title, style: Theme.of(context).textTheme.titleLarge),
        const SizedBox(height: 6),
        Text(body, style: Theme.of(context).textTheme.bodyMedium),
      ],
    );
  }
}

class _SettingsSurface extends StatelessWidget {
  const _SettingsSurface({required this.child});

  final Widget child;

  @override
  Widget build(BuildContext context) {
    final tokens = context.springRainUi;
    // The surface color must be carried by a Material so that ink splashes from
    // nested ListTiles paint above it instead of being hidden behind it.
    return Material(
      color: tokens.surface,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(tokens.radius18),
        side: BorderSide(color: tokens.divider),
      ),
      child: Padding(
        padding: EdgeInsets.all(tokens.space16),
        child: child,
      ),
    );
  }
}

class _ChoiceRow extends StatelessWidget {
  const _ChoiceRow({
    required this.title,
    required this.subtitle,
    required this.selected,
    required this.onTap,
  });

  final String title;
  final String subtitle;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final tokens = context.springRainUi;
    return ListTile(
      contentPadding: EdgeInsets.zero,
      title: Text(title),
      subtitle: Text(subtitle),
      trailing: AnimatedContainer(
        duration: SpringRainUiTokens.motionFast,
        width: 22,
        height: 22,
        decoration: BoxDecoration(
          shape: BoxShape.circle,
          color: selected ? tokens.accent : Colors.transparent,
          border: Border.all(color: selected ? tokens.accent : tokens.outline),
        ),
        child: selected
            ? Icon(Icons.check_rounded, size: 15, color: tokens.textOnAccent)
            : null,
      ),
      onTap: onTap,
    );
  }
}

class _AppearanceRow extends StatelessWidget {
  const _AppearanceRow({
    required this.icon,
    required this.title,
    required this.subtitle,
    this.onTap,
  });

  final IconData icon;
  final String title;
  final String subtitle;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final tokens = context.springRainUi;
    return ListTile(
      contentPadding: EdgeInsets.zero,
      leading: Container(
        width: 40,
        height: 40,
        decoration: BoxDecoration(
          color: tokens.accentSoft,
          borderRadius: BorderRadius.circular(tokens.radius14),
        ),
        child: Icon(icon, size: 20, color: tokens.accent),
      ),
      title: Text(title),
      subtitle: Text(subtitle),
      trailing:
          onTap == null ? null : const Icon(Icons.chevron_right_rounded),
      onTap: onTap,
    );
  }
}

class _ValueRow extends StatelessWidget {
  const _ValueRow({required this.label, required this.value});

  final String label;
  final String value;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 13),
      child: Row(
        children: [
          Expanded(child: Text(label)),
          const SizedBox(width: 16),
          Flexible(
            child: Text(
              value,
              textAlign: TextAlign.end,
              style: Theme.of(context).textTheme.bodySmall,
            ),
          ),
        ],
      ),
    );
  }
}

class _ActionRow extends StatelessWidget {
  const _ActionRow({
    required this.icon,
    required this.title,
    required this.subtitle,
    required this.onTap,
  });

  final IconData icon;
  final String title;
  final String subtitle;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return ListTile(
      contentPadding: EdgeInsets.zero,
      leading: Icon(icon),
      title: Text(title),
      subtitle: Text(subtitle),
      trailing: const Icon(Icons.chevron_right_rounded),
      onTap: onTap,
    );
  }
}

class _StatusMessage extends StatelessWidget {
  const _StatusMessage({
    required this.icon,
    required this.title,
    required this.body,
  });

  final IconData icon;
  final String title;
  final String body;

  @override
  Widget build(BuildContext context) {
    final tokens = context.springRainUi;
    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Icon(icon, color: tokens.accent),
        const SizedBox(width: 12),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(title, style: Theme.of(context).textTheme.titleMedium),
              const SizedBox(height: 4),
              Text(body, style: Theme.of(context).textTheme.bodySmall),
            ],
          ),
        ),
      ],
    );
  }
}

void _showSaved(BuildContext context, String message) {
  ScaffoldMessenger.of(context)
    ..hideCurrentSnackBar()
    ..showSnackBar(SnackBar(content: Text(message)));
}
