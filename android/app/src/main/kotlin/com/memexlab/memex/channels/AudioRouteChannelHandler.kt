package com.memexlab.memex.channels

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Build
import android.util.Log
import androidx.core.app.NotificationCompat
import com.memexlab.memex.CallToForegroundBridgeReceiver
import com.memexlab.memex.MediaButtonBridge
import com.memexlab.memex.R
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel

/**
 * Host channels for the global call:
 *
 * `com.memexlab.memex/audio_route`
 *   - setSpeakerphone({enabled: bool}) — route call audio to loudspeaker /
 *     earpiece (AudioManager.setSpeakerphoneOn; effective in
 *     MODE_IN_COMMUNICATION which the call session holds).
 *   - getSpeakerphone() -> bool
 *
 * `com.memexlab.memex/call_control`
 *   - show({muted, speaker, name}) — show/refresh the in-call control
 *     notification (mute / speaker / hang-up actions).
 *   - cancel() — remove it.
 *
 * Uses applicationContext only, so it can be registered on BOTH the main
 * Flutter engine (ChannelRegistrar) and the foreground-task isolate engine
 * (HereIAmApplication lifecycle listener) — the call audio pipeline runs in
 * the isolate, so it is the one that calls these methods.
 */
class AudioRouteChannelHandler(private val context: Context) {

    companion object {
        private const val TAG = "AudioRouteChannel"

        const val AUDIO_ROUTE_CHANNEL = "com.memexlab.memex/audio_route"
        const val CALL_CONTROL_CHANNEL = "com.memexlab.memex/call_control"

        fun register(flutterEngine: FlutterEngine, context: Context) {
            val handler = AudioRouteChannelHandler(context.applicationContext)
            MethodChannel(flutterEngine.dartExecutor.binaryMessenger, AUDIO_ROUTE_CHANNEL)
                .setMethodCallHandler { call, result ->
                    when (call.method) {
                        "setSpeakerphone" -> {
                            val enabled = (call.arguments as? Map<*, *>)?.get("enabled") as? Boolean
                                ?: true
                            handler.setSpeakerphone(enabled)
                            result.success(true)
                        }
                        "getSpeakerphone" -> result.success(handler.isSpeakerphoneOn())
                        // While a call is active the media-button bridge must not
                        // claim USAGE_MEDIA audio focus (route bouncing).
                        "setCallActive" -> {
                            val active = (call.arguments as? Map<*, *>)?.get("active") as? Boolean
                                ?: false
                            handler.setCallActive(active)
                            result.success(true)
                        }
                        else -> result.notImplemented()
                    }
                }
            MethodChannel(flutterEngine.dartExecutor.binaryMessenger, CALL_CONTROL_CHANNEL)
                .setMethodCallHandler { call, result ->
                    when (call.method) {
                        "show" -> {
                            val args = call.arguments as? Map<*, *>
                            handler.showCallControls(
                                muted = args?.get("muted") as? Boolean ?: false,
                                speaker = args?.get("speaker") as? Boolean ?: true,
                                name = args?.get("name") as? String ?: "Memex",
                            )
                            result.success(true)
                        }
                        "cancel" -> {
                            CallControlNotification.cancel(context)
                            result.success(true)
                        }
                        else -> result.notImplemented()
                    }
                }
        }
    }

    private val audioManager: AudioManager?
        get() = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager

    private var callActive = false
    private var speakerRequested = true
    private var deviceCallback: AudioDeviceCallback? = null

    fun setCallActive(active: Boolean) {
        MediaButtonBridge.setCallActive(active)
        if (active == callActive) return
        callActive = active
        val manager = audioManager ?: return
        try {
            if (active) {
                val callback = object : AudioDeviceCallback() {
                    override fun onAudioDevicesAdded(addedDevices: Array<out AudioDeviceInfo>) {
                        onDevicesAdded(addedDevices)
                    }

                    override fun onAudioDevicesRemoved(removedDevices: Array<out AudioDeviceInfo>) {
                        onDevicesRemoved(removedDevices)
                    }
                }
                deviceCallback = callback
                manager.registerAudioDeviceCallback(callback, null)
            } else {
                deviceCallback?.let { manager.unregisterAudioDeviceCallback(it) }
                deviceCallback = null
                // 显式选中的通信设备会压住系统默认路由；通话结束必须清掉，
                // 否则下一通电话/媒体播放还停在上一通选的外放上。
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    manager.clearCommunicationDevice()
                }
            }
        } catch (e: Exception) {
            Log.w(TAG, "setCallActive route watch failed: ${e.message}")
        }
    }

    private fun kindOf(type: Int): CallAudioRoutePolicy.DeviceKind = when (type) {
        AudioDeviceInfo.TYPE_BUILTIN_SPEAKER -> CallAudioRoutePolicy.DeviceKind.SPEAKER
        AudioDeviceInfo.TYPE_BUILTIN_EARPIECE -> CallAudioRoutePolicy.DeviceKind.EARPIECE
        AudioDeviceInfo.TYPE_WIRED_HEADSET,
        AudioDeviceInfo.TYPE_WIRED_HEADPHONES -> CallAudioRoutePolicy.DeviceKind.WIRED
        AudioDeviceInfo.TYPE_USB_DEVICE,
        AudioDeviceInfo.TYPE_USB_HEADSET,
        AudioDeviceInfo.TYPE_USB_ACCESSORY -> CallAudioRoutePolicy.DeviceKind.USB
        AudioDeviceInfo.TYPE_BLUETOOTH_SCO,
        AudioDeviceInfo.TYPE_BLE_HEADSET -> CallAudioRoutePolicy.DeviceKind.BLUETOOTH
        else -> CallAudioRoutePolicy.DeviceKind.OTHER_EXTERNAL
    }

    private fun onDevicesAdded(addedDevices: Array<out AudioDeviceInfo>) {
        val manager = audioManager ?: return
        val sinks = addedDevices.filter { it.isSink }
        val action = CallAudioRoutePolicy.onDevicesAdded(callActive, sinks.map { kindOf(it.type) })
        if (action != CallAudioRoutePolicy.Action.ROUTE_EXTERNAL) return
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val preferred = CallAudioRoutePolicy.preferredExternal(sinks.map { kindOf(it.type) })
                val target = sinks.firstOrNull { kindOf(it.type) == preferred }
                val ok = target != null && manager.setCommunicationDevice(target)
                if (ok) {
                    Log.d(TAG, "headset attached, communication device -> ${target!!.type}")
                    return
                }
                // 选不中就让系统默认策略接管（默认会优先外接输出）。
                manager.clearCommunicationDevice()
                Log.d(TAG, "headset attached, cleared pinned communication device")
            } else {
                // API < 31：外放标志压住有线耳机，关掉它系统就切到耳机。
                manager.isSpeakerphoneOn = false
                Log.d(TAG, "headset attached, speakerphone off")
            }
        } catch (e: Exception) {
            Log.w(TAG, "route to headset failed: ${e.message}")
        }
    }

    private fun onDevicesRemoved(removedDevices: Array<out AudioDeviceInfo>) {
        val manager = audioManager ?: return
        val removedKinds = removedDevices.filter { it.isSink }.map { kindOf(it.type) }
        val remainingKinds = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            manager.availableCommunicationDevices.map { kindOf(it.type) }
        } else {
            buildList {
                if (manager.isWiredHeadsetOn) add(CallAudioRoutePolicy.DeviceKind.WIRED)
                if (manager.isBluetoothScoOn || manager.isBluetoothA2dpOn) {
                    add(CallAudioRoutePolicy.DeviceKind.BLUETOOTH)
                }
            }
        }
        val action = CallAudioRoutePolicy.onDevicesRemoved(callActive, removedKinds, remainingKinds)
        if (action != CallAudioRoutePolicy.Action.RESTORE_BUILTIN) return
        Log.d(TAG, "last headset detached, restore speaker preference=$speakerRequested")
        setSpeakerphone(speakerRequested)
    }

    fun setSpeakerphone(enabled: Boolean) {
        speakerRequested = enabled
        try {
            val manager = audioManager
            if (manager == null) return
            // NOTE: do NOT force AudioManager.mode here. Setting MODE_IN_COMMUNICATION
            // before an AudioRecord session exists can put the audio pipeline in a
            // state where the voice-communication stream produces no output at all
            // (silent call). The mode is set by record.startStream (audioManagerMode:
            // modeInCommunication) — this method is called after the mic opens.
            //
            // API 31+: setCommunicationDevice is the modern, unguarded route
            // switcher. On several OEMs (notably Samsung One UI) the legacy
            // setSpeakerphoneOn() is protected and throws "Audio Settings
            // Permission Denial", silently leaving the route on the earpiece.
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val devices = manager.availableCommunicationDevices
                // If an external audio output (wired headset / Bluetooth / USB / ... )
                // is already connected, do NOT force the built-in speaker / earpiece;
                // the system already routes voice-call audio to that device.
                val hasExternalOutput = devices.any {
                    it.type != AudioDeviceInfo.TYPE_BUILTIN_SPEAKER &&
                        it.type != AudioDeviceInfo.TYPE_BUILTIN_EARPIECE
                }
                if (hasExternalOutput) {
                    Log.d(TAG, "external audio output connected, skip forced route")
                    return
                }
                val device = if (enabled) {
                    devices.firstOrNull { it.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER }
                } else {
                    devices.firstOrNull { it.type == AudioDeviceInfo.TYPE_BUILTIN_EARPIECE }
                }
                val ok = if (device != null) manager.setCommunicationDevice(device) else false
                if (ok) {
                    Log.d(TAG, "setCommunicationDevice=${if (enabled) "SPEAKER" else "EARPIECE"}")
                    return
                }
                Log.w(TAG, "setCommunicationDevice returned false; fallback setSpeakerphoneOn")
            } else {
                // API < 31: only force the legacy speakerphone flag when no wired
                // headset / Bluetooth SCO device is attached.
                val wired = manager.isWiredHeadsetOn
                val bt = manager.isBluetoothScoOn || manager.isBluetoothA2dpOn
                if (wired || bt) {
                    Log.d(TAG, "external audio output connected, skip legacy setSpeakerphoneOn")
                    return
                }
            }
            manager.isSpeakerphoneOn = enabled
            Log.d(TAG, "setSpeakerphoneOn=$enabled")
        } catch (e: Exception) {
            Log.w(TAG, "setSpeakerphone failed: ${e.message}")
        }
    }

    fun isSpeakerphoneOn(): Boolean = audioManager?.isSpeakerphoneOn ?: false

    fun showCallControls(muted: Boolean, speaker: Boolean, name: String) {
        CallControlNotification.show(context, muted = muted, speaker = speaker, name = name)
    }
}

/**
 * In-call control notification: mute / speaker / hang-up actions that work
 * while the app is backgrounded (the CallKit CallStyle notification only
 * supports a hang-up action on Android 14+). Actions fire explicit broadcasts
 * that [CallToForegroundBridgeReceiver] forwards into the foreground-task
 * isolate, where the call session lives.
 */
object CallControlNotification {
    private const val TAG = "CallControlNotification"
    private const val CHANNEL_ID = "companion_call_controls"
    private const val NOTIFICATION_ID = 0x4841 // "HIA" hex-ish

    const val ACTION_MUTE = "ACTION_CALL_CONTROL_MUTE"
    const val ACTION_SPEAKER = "ACTION_CALL_CONTROL_SPEAKER"
    const val ACTION_HANGUP = "ACTION_CALL_CONTROL_HANGUP"

    fun show(context: Context, muted: Boolean, speaker: Boolean, name: String) {
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        ensureChannel(nm)

        val title = "📞 与 $name 通话中"
        val text = when {
            muted && !speaker -> "已静音 · 听筒"
            muted -> "已静音 · 外放"
            !speaker -> "通话中 · 听筒"
            else -> "通话中 · 外放"
        }

        val builder = NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_here_i_am)
            .setContentTitle(title)
            .setContentText(text)
            .setOngoing(true)
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setPriority(NotificationCompat.PRIORITY_HIGH)

        builder.addAction(
            if (muted) 0 else R.drawable.ic_stat_here_i_am,
            if (muted) "取消静音" else "静音",
            pendingIntent(context, ACTION_MUTE, muted = !muted),
        )
        builder.addAction(
            if (speaker) R.drawable.ic_stat_here_i_am else 0,
            if (speaker) "听筒" else "外放",
            pendingIntent(context, ACTION_SPEAKER, enabled = !speaker),
        )
        builder.addAction(
            R.drawable.ic_stat_here_i_am,
            "挂断",
            pendingIntent(context, ACTION_HANGUP),
        )

        try {
            nm.notify(NOTIFICATION_ID, builder.build())
        } catch (e: Exception) {
            Log.w(TAG, "call controls notify failed: ${e.message}")
        }
    }

    fun cancel(context: Context) {
        try {
            (context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager)
                .cancel(NOTIFICATION_ID)
        } catch (e: Exception) {
            Log.w(TAG, "call controls cancel failed: ${e.message}")
        }
    }

    private fun ensureChannel(nm: NotificationManager) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val channel = NotificationChannel(
            CHANNEL_ID,
            "通话控制",
            // IMPORTANCE_LOW: silent, no vibration/sound on update. HIGH would
            // vibrate on every notify() (each mute/speaker toggle), and the
            // haptic buzz gets picked up by the mic and transcribed as "111".
            NotificationManager.IMPORTANCE_LOW,
        ).apply {
            description = "通话中的静音 / 外放 / 挂断控制"
            setShowBadge(false)
        }
        nm.createNotificationChannel(channel)
    }

    private fun pendingIntent(context: Context, action: String, muted: Boolean? = null, enabled: Boolean? = null): PendingIntent {
        val intent = CallToForegroundBridgeReceiver.intent(
            context,
            action,
            muted = muted,
            enabled = enabled,
        )
        val requestCode = when (action) {
            ACTION_MUTE -> 2001
            ACTION_SPEAKER -> 2002
            ACTION_HANGUP -> 2003
            else -> 2000
        }
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) PendingIntent.FLAG_IMMUTABLE else 0
        return PendingIntent.getBroadcast(context, requestCode, intent, flags)
    }
}
