package com.memexlab.memex.channels

/**
 * 通话中音频路由的纯决策逻辑（无 Android 依赖，JVM 单测覆盖）。
 *
 * 背景：API 31+ 用 setCommunicationDevice 显式选中外放后，中途插入耳机
 * 系统不会自动改路由——显式选择会一直压住默认策略。所以通话期间要监听
 * 设备插拔：插入外部输出就切过去，拔光外部输出就恢复用户的外放/听筒偏好。
 */
object CallAudioRoutePolicy {

    enum class DeviceKind { SPEAKER, EARPIECE, WIRED, USB, BLUETOOTH, OTHER_EXTERNAL }

    enum class Action { IGNORE, ROUTE_EXTERNAL, RESTORE_BUILTIN }

    fun isExternal(kind: DeviceKind): Boolean =
        kind != DeviceKind.SPEAKER && kind != DeviceKind.EARPIECE

    /** 多个外部输出同时可用时的优先顺序：有线 > USB > 蓝牙 > 其他。 */
    fun preferredExternal(kinds: List<DeviceKind>): DeviceKind? =
        listOf(DeviceKind.WIRED, DeviceKind.USB, DeviceKind.BLUETOOTH, DeviceKind.OTHER_EXTERNAL)
            .firstOrNull { it in kinds }

    fun onDevicesAdded(callActive: Boolean, added: List<DeviceKind>): Action =
        if (callActive && preferredExternal(added) != null) Action.ROUTE_EXTERNAL else Action.IGNORE

    fun onDevicesRemoved(
        callActive: Boolean,
        removed: List<DeviceKind>,
        remaining: List<DeviceKind>,
    ): Action =
        if (callActive && removed.any { isExternal(it) } && preferredExternal(remaining) == null) {
            Action.RESTORE_BUILTIN
        } else {
            Action.IGNORE
        }
}