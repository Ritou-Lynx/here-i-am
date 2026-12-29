# Watch-out 关键事项原生追盯与林埃来电

日期：2026-12-28  
分支：`codex/watchout-critical-voice-20261228`  
基线：`origin/v3-lab`  
状态：代码与 debug APK 已验证；未合入、未部署生产 MCP、未修改真实 outline、未安装手机。

## 目标与范围

只强化三类明确确认的事项，不改变普通 A/B/C Watch-out 的强度：

- 周六、周日午饭：12:30；已记录午饭则当天取消。
- 周六、周日晚饭：17:00；已记录晚饭则当天取消。
- 每天睡前拉伸：23:10。

每条关键事项建立三次系统预约：首次通知 T、第二次追盯 T+10 分钟、全屏来电样式通知 T+20 分钟。点击接听进入自研 App 的林埃语音；林埃拿到对应事项背景，并可通过 `watchout_item` 写回完成或推迟。

工作日不投影饭点，不预约饭点通知或来电。目前“休息日”仅指周六、周日，不自动识别法定节假日，也没有手动休息/上班覆盖。

## 实现

- `watchout_native_scheduler.dart`：读取当天及未来 7 天，共 8 天；为 `critical: true` 的事项建立、取消和重排原生计划。任何一天拉取失败都保留旧计划，避免不完整数据清空系统提醒。
- `notification_service.dart`：`zonedSchedule + exactAllowWhileIdle`；普通关键通知有声音、震动、完成和推迟按钮；第三阶段使用 call category 与 full-screen intent。
- `watchout_companion_service.dart`：接入原生调度、通知动作、饭点记录、开关清理和林埃 pending call/call brief。
- `watchout_engine.dart`：原生接管后不再重复提醒同一关键事项；原生未接管时保留 10 分钟引擎兜底；兼容 `lunch`/`dinner` 旧 absence 写法。
- `watchout_models.dart` / `watchout_tools.mjs`：贯通 `critical` 字段与原生计划持久化。
- `main.dart`：区分原生 Watch-out payload 与普通角色 payload，冷启动可进入林埃通话或正确角色页面。

“来电”的第一版边界：它是系统预约的全屏来电样式通知，用户接听后进入自研语音；不是 App 被杀后由 Dart 主动执行 CallKit 45 秒 ringing。系统通知仍使用系统提示音，尚未替换为预生成林埃音频。

## 生产 outline 待应用

生产部署时需要保留现有条目其他字段，并完成以下语义变更；不要直接拿测试 fixture 覆盖真实 outline：

```json
{
  "id": "lunch_check",
  "tier": "A",
  "time": "12:30",
  "days": ["sat", "sun"],
  "absence_check": "food_lunch",
  "critical": true
}
```

```json
{
  "id": "dinner_check",
  "title": "晚饭",
  "tier": "A",
  "time": "17:00",
  "days": ["sat", "sun"],
  "category": "meal",
  "absence_check": "food_dinner",
  "critical": true
}
```

```json
{
  "id": "bedtime_stretch",
  "title": "睡前拉伸",
  "tier": "A",
  "time": "23:10",
  "critical": true
}
```

若原 `night_winddown` 内仍包含同一个拉伸动作，应把拉伸文案从原流程拆出，避免重复监督；不要删除原流程里的洗漱、收拾等其他内容。

## 验证记录

- 完整 `test/data/services/watchout`：51/51 通过（含新增 16 项原生调度/服务集成测试）。
- `notification_service_test.dart` + `critical_fixes_test.dart`：全部通过。
- MCP `watchout_tools.test.mjs` + `watchout_m1_integration.test.mjs`：24 项中 21 通过、3 项因 Windows symlink 权限跳过、0 失败。
- 改动的 Dart 文件无 analyzer error；仍有分支原有 warning/info。
- Android 构建通过：

```powershell
flutter build apk --debug --flavor hereiamv3 --no-pub
```

产物：`build/app/outputs/flutter-apk/app-hereiamv3-debug.apk`。这是 debug 包，不等于生产发布包。

本机 worktree 首次构建时，`flutter pub get` 因 Windows 插件 symlink 失败，导致 `GeneratedPluginRegistrant` 缺失。已在生成目录中用目录 junction 补齐插件链接并成功执行 `flutter pub get`；另从主工作区复制了已被 gitignore 的 `android/app/debug.keystore`。这些环境修复和签名文件均未提交。

## 真机验收门槛

部署后必须在目标三星手机逐项验证，不能以单元测试代替：

1. 授予通知、精确闹钟和全屏通知权限；将 App 设为不受电池限制，关闭会冻结它的后台策略。
2. 建一个未来 5 分钟的测试关键事项，强制停止 App 并锁屏，确认 T/T+10/T+20 三次均由系统主动出现。
3. 来电阶段锁屏可见，接听后林埃主动说出具体事项，不是普通聊天页，也不需要用户先开口。
4. 在语音中说“做完了”，确认 `watchout_item done` 写回，后续同组提醒取消；说“推迟 20 分钟”，确认整组三次提醒按服务器返回时间重排。
5. 在通知按钮上分别验证完成、推迟；冷启动和热启动都要测。
6. 记录午饭后只取消当天午饭，不影响晚饭、拉伸或其他日期；工作日整天不出现饭点。
7. 重启手机后不打开 App，确认后续预约仍在；隔天不打开 App 也继续提醒。
8. 23:10 拉伸必须落在当天晚上，23:20/23:30 追盯不能落到错误的 diary date。

## 后续可选项

- 预生成林埃语音提示音，让未接听时也能听出是她。
- 手动“今天休息/今天上班”覆盖与法定节假日。
- 备用机 ntfy 独立兜底。
- 修复旧大纲 `periodic` 与引擎 `timer` 的口径差异；它不属于本次三条关键事项主链路。
