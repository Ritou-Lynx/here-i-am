package com.memexlab.memex.channels

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import android.os.Build
import android.os.Process
import android.util.Log
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import kotlin.math.max

/**
 * `com.memexlab.memex/pcm_stream` — 通话音频的连续播放流。
 *
 * - `ping()` -> bool
 * - `start({sampleRate})` -> bool：开一条 16-bit 单声道 AudioTrack（MODE_STREAM）。
 * - `write(Uint8List)` -> int：把 PCM 排进队列，写线程按顺序阻塞写进 AudioTrack。
 * - `playedFrames()` -> int：AudioTrack 真正播出去的帧数，用来对齐播放回执。
 * - `stop()` -> bool：停播、清空队列并释放。
 *
 * 为什么不用 MediaPlayer 逐块播：每块起播的开销远大于块本身（100ms 的块实测
 * 134~328ms，队列一路积压），而且通话中途起播会动音频焦点和音频模式，麦克风
 * 那头可能跟着停。AudioTrack 长流两样都不会。
 *
 * 只用 applicationContext，主引擎和前台任务 isolate 都能注册。
 */
class PcmStreamChannelHandler {

    companion object {
        private const val TAG = "PcmStreamChannel"

        const val PCM_STREAM_CHANNEL = "com.memexlab.memex/pcm_stream"

        fun register(flutterEngine: FlutterEngine, context: Context) {
            val handler = PcmStreamChannelHandler()
            MethodChannel(flutterEngine.dartExecutor.binaryMessenger, PCM_STREAM_CHANNEL)
                .setMethodCallHandler { call, result ->
                    when (call.method) {
                        "ping" -> result.success(true)
                        "start" -> {
                            val args = call.arguments as? Map<*, *>
                            val rate = (args?.get("sampleRate") as? Number)?.toInt() ?: 48000
                            result.success(handler.start(rate))
                        }
                        "write" -> {
                            val bytes = call.arguments as? ByteArray
                            if (bytes == null || bytes.isEmpty()) {
                                result.success(0)
                            } else {
                                result.success(handler.write(bytes))
                            }
                        }
                        "playedFrames" -> result.success(handler.playedFrames())
                        "stop" -> {
                            handler.stop()
                            result.success(true)
                        }
                        else -> result.notImplemented()
                    }
                }
        }
    }

    private val lock = Object()
    private val queue = ArrayDeque<ByteArray>()

    private var track: AudioTrack? = null
    private var worker: Thread? = null
    private var sampleRate = 0

    @Volatile
    private var running = false

    // playbackHeadPosition 是 32 位帧计数，播满会回绕；这里累加回绕的圈数。
    private var playedWrap = 0L
    private var lastHead = 0

    fun start(rate: Int): Boolean {
        if (rate <= 0) return false
        synchronized(lock) {
            if (running && track != null && rate == sampleRate) return true
        }
        stop()
        val minBuffer = AudioTrack.getMinBufferSize(
            rate,
            AudioFormat.CHANNEL_OUT_MONO,
            AudioFormat.ENCODING_PCM_16BIT,
        )
        if (minBuffer <= 0) {
            Log.w(TAG, "getMinBufferSize failed for $rate: $minBuffer")
            return false
        }
        // 缓冲给到 200ms：够挡住网络抖动，又不至于把回执拖晚。
        val bufferSize = max(minBuffer * 2, rate * 2 / 5)
        val builder = AudioTrack.Builder()
            .setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build(),
            )
            .setAudioFormat(
                AudioFormat.Builder()
                    .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                    .setSampleRate(rate)
                    .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                    .build(),
            )
            .setBufferSizeInBytes(bufferSize)
            .setTransferMode(AudioTrack.MODE_STREAM)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            builder.setPerformanceMode(AudioTrack.PERFORMANCE_MODE_LOW_LATENCY)
        }
        val created = try {
            builder.build()
        } catch (e: Exception) {
            Log.w(TAG, "AudioTrack build failed: ${e.message}")
            return false
        }
        if (created.state != AudioTrack.STATE_INITIALIZED) {
            Log.w(TAG, "AudioTrack not initialized: ${created.state}")
            created.release()
            return false
        }
        return try {
            created.play()
            track = created
            sampleRate = rate
            playedWrap = 0L
            lastHead = 0
            running = true
            worker = Thread({ drain(created) }, "pcm-stream-writer").also { it.start() }
            true
        } catch (e: Exception) {
            Log.w(TAG, "AudioTrack play failed: ${e.message}")
            created.release()
            track = null
            running = false
            false
        }
    }

    private fun drain(target: AudioTrack) {
        Process.setThreadPriority(Process.THREAD_PRIORITY_URGENT_AUDIO)
        while (running) {
            val chunk: ByteArray = synchronized(lock) {
                while (running && queue.isEmpty()) {
                    try {
                        lock.wait(50)
                    } catch (e: InterruptedException) {
                        return
                    }
                }
                if (!running) return
                queue.removeFirst()
            }
            var offset = 0
            while (offset < chunk.size && running) {
                val written = try {
                    target.write(chunk, offset, chunk.size - offset, AudioTrack.WRITE_BLOCKING)
                } catch (e: Exception) {
                    Log.w(TAG, "write failed: ${e.message}")
                    break
                }
                if (written <= 0) {
                    Log.w(TAG, "write returned $written")
                    break
                }
                offset += written
            }
        }
    }

    fun write(bytes: ByteArray): Int {
        synchronized(lock) {
            if (!running || track == null) return -1
            queue.addLast(bytes)
            lock.notifyAll()
        }
        return bytes.size
    }

    fun playedFrames(): Long {
        val current = track ?: return 0L
        val head = try {
            current.playbackHeadPosition
        } catch (e: Exception) {
            return 0L
        }
        synchronized(lock) {
            if (head < lastHead) playedWrap += 0xFFFFFFFFL
            lastHead = head
            return playedWrap + head
        }
    }

    fun stop() {
        running = false
        synchronized(lock) {
            queue.clear()
            lock.notifyAll()
        }
        val current = track
        track = null
        val thread = worker
        worker = null
        // 先 pause + flush 把阻塞中的 write 放出来，再等写线程收尾，最后才 release。
        try {
            current?.pause()
            current?.flush()
        } catch (e: Exception) {
            Log.w(TAG, "pause/flush failed: ${e.message}")
        }
        try {
            thread?.join(300)
        } catch (e: InterruptedException) {
            Thread.currentThread().interrupt()
        }
        try {
            current?.release()
        } catch (e: Exception) {
            Log.w(TAG, "release failed: ${e.message}")
        }
        sampleRate = 0
        playedWrap = 0L
        lastHead = 0
    }
}
