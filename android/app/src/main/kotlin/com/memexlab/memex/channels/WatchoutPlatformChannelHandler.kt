package com.memexlab.memex.channels

import android.app.AppOpsManager
import android.app.NotificationManager
import android.app.usage.UsageEvents
import android.app.usage.UsageStatsManager
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.os.Process
import android.os.UserManager
import android.provider.Settings
import android.util.Log
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel

/**
 * Application-context-scoped Watch-out M2 platform channel.
 *
 * Designed to register on BOTH the main FlutterEngine and the background
 * foreground-service isolate FlutterEngine without holding any Activity ref.
 */
class WatchoutPlatformChannelHandler(context: Context) {

    private val appContext: Context = context.applicationContext
    private val focusLock = Any()
    private var duckFocusRequest: AudioFocusRequest? = null

    private val duckFocusListener = AudioManager.OnAudioFocusChangeListener { change ->
        Log.d(TAG, "duck audio focus changed: $change")
    }

    companion object {
        private const val TAG = "WatchoutPlatformChannel"
        const val CHANNEL = "com.memexlab.memex/watchout_platform"

        // Value of UsageEvents.Event.ACTIVITY_RESUMED (API 29+) and legacy
        // MOVE_TO_FOREGROUND (API < 29).
        private const val EVENT_ACTIVITY_RESUMED = 1

        fun register(flutterEngine: FlutterEngine, context: Context) {
            val handler = WatchoutPlatformChannelHandler(context.applicationContext)
            MethodChannel(flutterEngine.dartExecutor.binaryMessenger, CHANNEL)
                .setMethodCallHandler { call, result ->
                    when (call.method) {
                        "getAudioOutputState" -> result.success(handler.getAudioOutputState())
                        "acquireDuckFocus" -> result.success(handler.acquireDuckFocus())
                        "abandonDuckFocus" -> result.success(handler.abandonDuckFocus())
                        "isUsageAccessGranted" -> result.success(handler.isUsageAccessGranted())
                        "openUsageAccessSettings" -> result.success(handler.openUsageAccessSettings())
                        "queryRecentForegroundPackages" -> {
                            val args = call.arguments as? Map<*, *>
                            val startMs = (args?.get("startMs") as? Number)?.toLong()
                            val endMs = (args?.get("endMs") as? Number)?.toLong()
                            val rawPackages = args?.get("packages") as? List<*>
                            val packages = rawPackages
                                ?.mapNotNull { (it as? String)?.trim() }
                                ?.filter { it.isNotEmpty() }
                                ?: emptyList()
                            result.success(
                                handler.queryRecentForegroundPackages(
                                    startMs = startMs,
                                    endMs = endMs,
                                    packages = packages,
                                ),
                            )
                        }
                        else -> result.notImplemented()
                    }
                }
        }
    }

    private val audioManager: AudioManager?
        get() = appContext.getSystemService(Context.AUDIO_SERVICE) as? AudioManager

    private val notificationManager: NotificationManager?
        get() = appContext.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager

    fun getAudioOutputState(): Map<String, Boolean> {
        return try {
            val am = audioManager
            val devices = am?.getDevices(AudioManager.GET_DEVICES_OUTPUTS) ?: emptyArray()

            var wiredConnected = false
            var bluetoothConnected = false

            for (device in devices) {
                when (device.type) {
                    AudioDeviceInfo.TYPE_WIRED_HEADSET,
                    AudioDeviceInfo.TYPE_WIRED_HEADPHONES,
                    AudioDeviceInfo.TYPE_USB_HEADSET,
                    AudioDeviceInfo.TYPE_USB_DEVICE -> wiredConnected = true

                    AudioDeviceInfo.TYPE_BLUETOOTH_A2DP,
                    AudioDeviceInfo.TYPE_BLUETOOTH_SCO -> bluetoothConnected = true

                    else -> {
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
                            (device.type == AudioDeviceInfo.TYPE_BLE_HEADSET ||
                                device.type == AudioDeviceInfo.TYPE_BLE_SPEAKER)
                        ) {
                            bluetoothConnected = true
                        }
                    }
                }
            }

            val ringerNotNormal = am != null && am.ringerMode != AudioManager.RINGER_MODE_NORMAL
            val filter = notificationManager?.currentInterruptionFilter
            val dndActive = filter != null &&
                filter != NotificationManager.INTERRUPTION_FILTER_ALL &&
                filter != NotificationManager.INTERRUPTION_FILTER_UNKNOWN

            mapOf(
                "wiredHeadsetConnected" to wiredConnected,
                "bluetoothHeadsetConnected" to bluetoothConnected,
                "ringerSilentOrDnd" to (ringerNotNormal || dndActive),
            )
        } catch (e: Exception) {
            Log.w(TAG, "getAudioOutputState failed: ${e.message}")
            mapOf(
                "wiredHeadsetConnected" to false,
                "bluetoothHeadsetConnected" to false,
                "ringerSilentOrDnd" to false,
            )
        }
    }

    fun acquireDuckFocus(): Boolean {
        return try {
            val am = audioManager ?: return false
            synchronized(focusLock) {
                duckFocusRequest?.let { existing ->
                    try {
                        am.abandonAudioFocusRequest(existing)
                    } catch (_: Exception) {
                    }
                    duckFocusRequest = null
                }

                val attributes = AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ASSISTANCE_NAVIGATION_GUIDANCE)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build()
                val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
                    .setAudioAttributes(attributes)
                    .setAcceptsDelayedFocusGain(false)
                    .setOnAudioFocusChangeListener(duckFocusListener)
                    .build()

                val status = am.requestAudioFocus(request)
                if (status == AudioManager.AUDIOFOCUS_REQUEST_GRANTED) {
                    duckFocusRequest = request
                    true
                } else {
                    false
                }
            }
        } catch (e: Exception) {
            Log.w(TAG, "acquireDuckFocus failed: ${e.message}")
            false
        }
    }

    fun abandonDuckFocus(): Boolean {
        return try {
            synchronized(focusLock) {
                val request = duckFocusRequest ?: return true
                duckFocusRequest = null
                val am = audioManager ?: return false
                val status = am.abandonAudioFocusRequest(request)
                status == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
            }
        } catch (e: Exception) {
            Log.w(TAG, "abandonDuckFocus failed: ${e.message}")
            false
        }
    }

    @Suppress("DEPRECATION")
    fun isUsageAccessGranted(): Boolean {
        return try {
            val appOps = appContext.getSystemService(Context.APP_OPS_SERVICE) as? AppOpsManager
                ?: return false
            val mode = appOps.checkOpNoThrow(
                AppOpsManager.OPSTR_GET_USAGE_STATS,
                Process.myUid(),
                appContext.packageName,
            )
            mode == AppOpsManager.MODE_ALLOWED
        } catch (e: Exception) {
            Log.w(TAG, "isUsageAccessGranted failed: ${e.message}")
            false
        }
    }

    fun openUsageAccessSettings(): Boolean {
        return try {
            val intent = Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS).apply {
                data = Uri.parse("package:${appContext.packageName}")
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            appContext.startActivity(intent)
            true
        } catch (_: ActivityNotFoundException) {
            openUsageAccessSettingsFallback()
        } catch (e: Exception) {
            Log.w(TAG, "openUsageAccessSettings primary failed: ${e.message}")
            openUsageAccessSettingsFallback()
        }
    }

    private fun openUsageAccessSettingsFallback(): Boolean {
        return try {
            val genericUsage = Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            appContext.startActivity(genericUsage)
            true
        } catch (_: Exception) {
            try {
                val settingsIntent = Intent(Settings.ACTION_SETTINGS).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                appContext.startActivity(settingsIntent)
                true
            } catch (e: Exception) {
                Log.w(TAG, "openUsageAccessSettings fallback failed: ${e.message}")
                false
            }
        }
    }

    fun queryRecentForegroundPackages(
        startMs: Long?,
        endMs: Long?,
        packages: List<String>,
    ): List<Map<String, Any>> {
        if (startMs == null || endMs == null || endMs <= startMs || packages.isEmpty()) {
            return emptyList()
        }
        if (!isUsageAccessGranted()) {
            return emptyList()
        }

        val userManager = appContext.getSystemService(Context.USER_SERVICE) as? UserManager
        if (userManager != null && !userManager.isUserUnlocked) {
            return emptyList()
        }

        val whitelistSet = packages.toHashSet()
        return try {
            val usageManager = appContext.getSystemService(Context.USAGE_STATS_SERVICE) as? UsageStatsManager
                ?: return emptyList()
            val stream = usageManager.queryEvents(startMs, endMs) ?: return emptyList()
            val event = UsageEvents.Event()
            val hits = mutableListOf<Map<String, Any>>()
            while (stream.hasNextEvent() && stream.getNextEvent(event)) {
                val isResumed = event.eventType == EVENT_ACTIVITY_RESUMED ||
                    (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q &&
                        event.eventType == UsageEvents.Event.ACTIVITY_RESUMED)
                val pkg = event.packageName
                if (isResumed && pkg != null && whitelistSet.contains(pkg)) {
                    hits.add(
                        mapOf(
                            "packageName" to pkg,
                            "resumedAtMs" to event.timeStamp,
                        ),
                    )
                }
            }
            hits
        } catch (e: SecurityException) {
            Log.w(TAG, "queryRecentForegroundPackages permission denied: ${e.message}")
            emptyList()
        } catch (e: Exception) {
            Log.w(TAG, "queryRecentForegroundPackages failed: ${e.message}")
            emptyList()
        }
    }
}
