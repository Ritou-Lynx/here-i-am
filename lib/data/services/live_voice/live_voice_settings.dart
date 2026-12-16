import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'haru_live_protocol.dart';
import 'live_voice_provider.dart';
import 'moss_live_voice.dart';

/// 全双工模型选择、音色与各家的密钥。OpenAI 密钥仍在 GPT-Live 设置里。
class LiveVoiceSettings {
  LiveVoiceSettings._();

  static const _keyProvider = 'live_voice.provider';
  static const _keyGemini = 'live_voice.gemini_api_key';
  static const _keyMoss = 'live_voice.moss_api_key';
  static const _keyStep = 'live_voice.step_api_key';
  static const _keyStepUsePlan = 'live_voice.step_use_plan';
  static const _legacyStepPlanKey = 'live_voice.step_plan_api_key';
  static const _keyStepVoice = 'live_voice.step_voice';
  static const _legacyStep25Voice = 'live_voice.step25_voice';
  static const _keyGeminiVoice = 'live_voice.gemini_voice';
  static const _keyMossVoice = 'live_voice.moss_voice';
  static const _keyHaru = 'live_voice.haru_api_key';
  static const _keyHaruBase = 'live_voice.haru_base_url';
  static const _keyHaruReference = 'live_voice.haru_reference_path';
  static const _keyHaruLanguage = 'live_voice.haru_language';

  static FlutterSecureStorage storage = const FlutterSecureStorage();

  static Future<LiveVoiceProvider> getProvider() async {
    final prefs = await SharedPreferences.getInstance();
    return LiveVoiceProvider.parse(prefs.getString(_keyProvider));
  }

  static Future<void> setProvider(
    LiveVoiceProvider provider, {
    bool? stepUsePlan,
  }) async {
    final prefs = await SharedPreferences.getInstance();
    final usePlan = provider.isStep25
        ? provider == LiveVoiceProvider.stepAudio25Plan
        : stepUsePlan;
    if (usePlan != null) await prefs.setBool(_keyStepUsePlan, usePlan);
    await prefs.setString(_keyProvider, provider.id);
  }

  // 2.5 的已保存路由决定扣费方式。切到其他模型后也记住上次开关。
  static Future<bool> getStepUsePlan() async {
    final provider = await getProvider();
    if (provider.isStep25) return provider == LiveVoiceProvider.stepAudio25Plan;
    final prefs = await SharedPreferences.getInstance();
    return prefs.getBool(_keyStepUsePlan) ?? false;
  }

  static Future<String?> getGeminiApiKey() => _read(_keyGemini);

  static Future<void> setGeminiApiKey(String? key) => _write(_keyGemini, key);

  static Future<String?> getMossApiKey() => _read(_keyMoss);

  static Future<void> setMossApiKey(String? key) => _write(_keyMoss, key);

  // 升级时优先取当前使用的旧值。读取不改写，保存后只保留一份。
  static Future<String?> getStepApiKey() async {
    final provider = await getProvider();
    if (provider == LiveVoiceProvider.stepAudio25Plan) {
      return await _read(_legacyStepPlanKey) ?? await _read(_keyStep);
    }
    return await _read(_keyStep) ?? await _read(_legacyStepPlanKey);
  }

  static Future<void> setStepApiKey(String? key) async {
    await _write(_keyStep, key);
    await storage.delete(key: _legacyStepPlanKey);
  }

  /// Haru hosted beta 的密钥；自建无鉴权服务时留空（null）。
  static Future<String?> getHaruApiKey() => _read(_keyHaru);

  static Future<void> setHaruApiKey(String? key) => _write(_keyHaru, key);

  /// Haru 服务端地址（hosted 平台或自建）。空表示用协议层默认值。
  static Future<String?> getHaruBaseUrl() async {
    final prefs = await SharedPreferences.getInstance();
    final value = prefs.getString(_keyHaruBase)?.trim();
    return (value == null || value.isEmpty) ? null : value;
  }

  static Future<void> setHaruBaseUrl(String? url) async {
    final prefs = await SharedPreferences.getInstance();
    final value = url?.trim() ?? '';
    if (value.isEmpty) {
      await prefs.remove(_keyHaruBase);
    } else {
      await prefs.setString(_keyHaruBase, value);
    }
  }

  /// 参考音频的本地文件路径。Haru 的音色靠这段音频克隆，通话前上传。
  static Future<String?> getHaruReferencePath() async {
    final prefs = await SharedPreferences.getInstance();
    final value = prefs.getString(_keyHaruReference)?.trim();
    return (value == null || value.isEmpty) ? null : value;
  }

  static Future<void> setHaruReferencePath(String? path) async {
    final prefs = await SharedPreferences.getInstance();
    final value = path?.trim() ?? '';
    if (value.isEmpty) {
      await prefs.remove(_keyHaruReference);
    } else {
      await prefs.setString(_keyHaruReference, value);
    }
  }

  /// Haru 通话语言（会话级约定，一通一种）。只认 zh/en，其余回落到默认。
  static Future<String> getHaruLanguage() async {
    final prefs = await SharedPreferences.getInstance();
    final value = prefs.getString(_keyHaruLanguage)?.trim();
    return (value == 'zh' || value == 'en')
        ? value!
        : HaruLiveProtocol.callLanguage;
  }

  static Future<void> setHaruLanguage(String language) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_keyHaruLanguage, language);
  }

  static Future<MossLiveVoice> getMossVoice() async {
    final prefs = await SharedPreferences.getInstance();
    return MossLiveVoice.parse(prefs.getString(_keyMossVoice));
  }

  static Future<void> setMossVoice(MossLiveVoice voice) async {
    final prefs = await SharedPreferences.getInstance();
    final id = voice.id;
    if (id == null) {
      await prefs.remove(_keyMossVoice);
    } else {
      await prefs.setString(_keyMossVoice, id);
    }
  }

  static Future<String?> getStepVoice() async {
    final provider = await getProvider();
    final voice = await _getVoiceName(_keyStepVoice);
    final legacy = await _getVoiceName(_legacyStep25Voice);
    return provider.isStep25 ? (legacy ?? voice) : (voice ?? legacy);
  }

  static Future<void> setStepVoice(String? voice) async {
    await _setVoiceName(_keyStepVoice, voice);
    await (await SharedPreferences.getInstance()).remove(_legacyStep25Voice);
  }

  /// Gemini 的音色名（prebuiltVoiceConfig.voiceName）。空表示用模型默认声音。
  static Future<String?> getGeminiVoice() => _getVoiceName(_keyGeminiVoice);

  static Future<void> setGeminiVoice(String? voice) =>
      _setVoiceName(_keyGeminiVoice, voice);

  static Future<String?> _getVoiceName(String key) async {
    final prefs = await SharedPreferences.getInstance();
    final value = prefs.getString(key)?.trim();
    return (value == null || value.isEmpty) ? null : value;
  }

  static Future<void> _setVoiceName(String key, String? voice) async {
    final prefs = await SharedPreferences.getInstance();
    final value = voice?.trim() ?? '';
    if (value.isEmpty) {
      await prefs.remove(key);
    } else {
      await prefs.setString(key, value);
    }
  }

  static Future<String?> _read(String key) async {
    try {
      final value = await storage.read(key: key);
      return (value == null || value.trim().isEmpty) ? null : value.trim();
    } catch (_) {
      return null;
    }
  }

  static Future<void> _write(String key, String? value) async {
    final trimmed = value?.trim() ?? '';
    if (trimmed.isEmpty) {
      await storage.delete(key: key);
    } else {
      await storage.write(key: key, value: trimmed);
    }
  }
}
