package com.gora.mobile.native.media

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.BitmapFactory
import android.os.Handler
import android.os.Looper
import android.util.Base64
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackException
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.session.MediaController
import androidx.media3.session.SessionToken
import com.gora.mobile.NativeEvents
import com.google.common.util.concurrent.MoreExecutors
import kotlinx.serialization.json.*
import java.io.ByteArrayOutputStream
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * 2.0.0-beta.23: React Native's handle on [PlaybackService] (a MediaController on the main thread). Commands come from GoraNativeModule
 * (any thread, hopped to main); state goes out as `playerState` events (on every change, and every second while playing) with the
 * queue, the current item's tags (title / artist / artwork from the file, else what the caller passed), position, rate, repeat and
 * shuffle. A queue item: {id, title, artist?, path? | assetId?, mime?}.
 */
@OptIn(UnstableApi::class)
class PlayerBridge(private val context: Context) {
    private val main = Handler(Looper.getMainLooper())
    @Volatile private var controller: MediaController? = null
    private var pendingConnect = false
    private val artwork = HashMap<String, String?>()
    private var lastError: String? = null

    private fun withController(block: (MediaController) -> Unit) {
        main.post {
            controller?.let { block(it); return@post }
            val queued = { c: MediaController -> block(c) }
            waiting += queued
            if (pendingConnect) return@post
            pendingConnect = true
            val future = MediaController.Builder(context, SessionToken(context, ComponentName(context, PlaybackService::class.java))).buildAsync()
            future.addListener({
                pendingConnect = false
                val c = try { future.get() } catch (_: Exception) { null } ?: return@addListener
                controller = c
                c.addListener(listener)
                waiting.toList().also { waiting.clear() }.forEach { it(c) }
                emit()
            }, MoreExecutors.directExecutor())
        }
    }
    private val waiting = mutableListOf<(MediaController) -> Unit>()

    private val ticker = object : Runnable {
        override fun run() { emit(); if (controller?.isPlaying == true) main.postDelayed(this, 1000) }
    }
    private val listener = object : Player.Listener {
        override fun onEvents(player: Player, events: Player.Events) {
            if (events.contains(Player.EVENT_PLAYER_ERROR).not() && events.contains(Player.EVENT_MEDIA_ITEM_TRANSITION)) lastError = null
            emit()
            if (player.isPlaying) { main.removeCallbacks(ticker); main.postDelayed(ticker, 1000) }
        }
        override fun onPlayerError(error: PlaybackException) {
            lastError = if (error.errorCode == PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED || error.cause?.message?.contains("NOT_CONNECTED") == true)
                "Нет связи с сервером — играют только сохранённые треки" else error.localizedMessage ?: "Не удалось воспроизвести"
            emit()
        }
    }

    private fun itemOf(raw: JsonObject): MediaItem {
        val path = raw["path"]?.jsonPrimitive?.contentOrNull
        val asset = raw["assetId"]?.jsonPrimitive?.contentOrNull
        val uri = if (asset != null) GoraMedia.assetUri(asset) else GoraMedia.fileUri(path ?: throw IllegalArgumentException("PATH_REQUIRED"))
        val id = raw["id"]?.jsonPrimitive?.contentOrNull ?: uri.toString()
        // The caller's names (guessed from the file name) are only a fallback: displayTitle/subtitle, so the file's own tags
        // (title / artist / album / artwork, read by ExoPlayer) win in the notification, the lock screen and the app.
        val meta = MediaMetadata.Builder()
            .setDisplayTitle(raw["title"]?.jsonPrimitive?.contentOrNull)
            .setSubtitle(raw["artist"]?.jsonPrimitive?.contentOrNull)
            .build()
        return MediaItem.Builder().setMediaId(id).setUri(uri).setMediaMetadata(meta)
            .apply { raw["mime"]?.jsonPrimitive?.contentOrNull?.let(::setMimeType) }.build()
    }

    fun play(queueJson: String, startIndex: Int) {
        val items = Json.parseToJsonElement(queueJson).jsonArray.map { itemOf(it.jsonObject) }
        if (items.isEmpty()) return
        val start = startIndex.coerceIn(0, items.size - 1)
        val resume = GoraMedia.savedPosition(context, items[start].mediaId)
        lastError = null
        withController { c ->
            c.setMediaItems(items, start, if (resume > 0) resume else C.TIME_UNSET)
            c.prepare(); c.play()
        }
    }
    fun toggle() = withController { c -> if (c.isPlaying) c.pause() else { if (c.playbackState == Player.STATE_ENDED) c.seekTo(0); if (c.playbackState == Player.STATE_IDLE) c.prepare(); c.play() } }
    fun pause() = withController { it.pause() }
    fun resume() = withController { c -> if (c.playbackState == Player.STATE_IDLE) c.prepare(); c.play() }
    fun seekTo(ms: Double) = withController { it.seekTo(ms.toLong().coerceAtLeast(0)) }
    fun skip(deltaMs: Double) = withController { c -> c.seekTo((c.currentPosition + deltaMs.toLong()).coerceIn(0, if (c.duration > 0) c.duration else Long.MAX_VALUE)) }
    fun next() = withController { it.seekToNextMediaItem() }
    fun previous() = withController { c -> if (c.currentPosition > 3000 || !c.hasPreviousMediaItem()) c.seekTo(0) else c.seekToPreviousMediaItem() }
    fun jump(index: Int) = withController { c -> if (index in 0 until c.mediaItemCount) { c.seekTo(index, C.TIME_UNSET); c.play() } }
    fun setRate(rate: Double) = withController { it.playbackParameters = PlaybackParameters(rate.toFloat().coerceIn(0.5f, 3f)) }
    fun setRepeat(mode: String) = withController { it.repeatMode = when (mode) { "one" -> Player.REPEAT_MODE_ONE; "all" -> Player.REPEAT_MODE_ALL; else -> Player.REPEAT_MODE_OFF } }
    fun setShuffle(on: Boolean) = withController { it.shuffleModeEnabled = on }
    fun stop() = withController { c -> c.currentMediaItem?.let { GoraMedia.savePosition(context, it.mediaId, c.currentPosition, c.duration) }; c.stop(); c.clearMediaItems() }
    /** Gora's voice mode takes the speaker: music pauses, and resumes when voice mode ends if it was playing. */
    @Volatile private var pausedForVoice = false
    fun voice(active: Boolean) = withController { c ->
        if (active && c.isPlaying) { pausedForVoice = true; c.pause() }
        else if (!active && pausedForVoice) { pausedForVoice = false; c.play() }
    }
    fun setOffline(on: Boolean) = withController { c -> c.currentMediaItem?.localConfiguration?.uri?.let { GoraMedia.setPinned(context, it, on); main.postDelayed({ emit() }, 300) } }
    fun offlineFor(path: String?, assetId: String?, on: Boolean) {
        val uri = if (assetId != null) GoraMedia.assetUri(assetId) else GoraMedia.fileUri(path ?: return)
        GoraMedia.setPinned(context, uri, on)
    }

    /** Blocking snapshot for `playerState()` (connects to the service first if needed). */
    fun stateJson(): String {
        val latch = CountDownLatch(1); var out = "null"
        withController { c -> out = snapshot(c).toString(); latch.countDown() }
        latch.await(3, TimeUnit.SECONDS)
        return out
    }
    private fun emit() { controller?.let { NativeEvents.emit("playerState", snapshot(it).toString()) } }

    private fun cover(item: MediaItem, meta: MediaMetadata): String? {
        if (artwork.containsKey(item.mediaId)) return artwork[item.mediaId]
        val bytes = meta.artworkData ?: return null
        val uri = try {
            val bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.size) ?: return null
            val side = 512; val scale = minOf(1f, side.toFloat() / maxOf(bitmap.width, bitmap.height))
            val scaled = if (scale < 1f) android.graphics.Bitmap.createScaledBitmap(bitmap, (bitmap.width * scale).toInt(), (bitmap.height * scale).toInt(), true) else bitmap
            val out = ByteArrayOutputStream(); scaled.compress(android.graphics.Bitmap.CompressFormat.JPEG, 82, out)
            "data:image/jpeg;base64," + Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
        } catch (_: Exception) { null }
        artwork[item.mediaId] = uri
        if (artwork.size > 40) artwork.remove(artwork.keys.first())
        return uri
    }

    private fun snapshot(c: MediaController): JsonObject = buildJsonObject {
        val item = c.currentMediaItem
        val meta = c.mediaMetadata
        put("index", c.currentMediaItemIndex)
        put("count", c.mediaItemCount)
        put("playing", c.isPlaying)
        put("buffering", c.playbackState == Player.STATE_BUFFERING)
        put("ended", c.playbackState == Player.STATE_ENDED)
        put("position", c.currentPosition.coerceAtLeast(0))
        put("duration", if (c.duration == C.TIME_UNSET) -1 else c.duration)
        put("buffered", c.bufferedPosition.coerceAtLeast(0))
        put("rate", c.playbackParameters.speed.toDouble())
        put("repeat", when (c.repeatMode) { Player.REPEAT_MODE_ONE -> "one"; Player.REPEAT_MODE_ALL -> "all"; else -> "off" })
        put("shuffle", c.shuffleModeEnabled)
        lastError?.let { put("error", it) }
        if (item != null) {
            put("id", item.mediaId)
            put("title", (meta.title ?: meta.displayTitle ?: item.mediaMetadata.displayTitle)?.toString())
            put("artist", (meta.artist ?: meta.subtitle ?: item.mediaMetadata.subtitle)?.toString())
            put("album", meta.albumTitle?.toString())
            put("artwork", cover(item, meta))
            val uri = item.localConfiguration?.uri
            put("offline", uri != null && GoraMedia.pinned(context).contains(uri.toString()))
            put("cached", uri != null && GoraMedia.isCached(context, uri))
        }
        put("queue", buildJsonArray {
            for (i in 0 until c.mediaItemCount) {
                val q = c.getMediaItemAt(i)
                add(buildJsonObject { put("id", q.mediaId); put("title", (q.mediaMetadata.title ?: q.mediaMetadata.displayTitle)?.toString()); put("artist", (q.mediaMetadata.artist ?: q.mediaMetadata.subtitle)?.toString()) })
            }
        })
    }

    /** Video: the full-screen in-app player (its own ExoPlayer; the music service pauses through audio focus). */
    fun openVideo(path: String?, assetId: String?, title: String?) {
        val uri = if (assetId != null) GoraMedia.assetUri(assetId) else GoraMedia.fileUri(path ?: return)
        context.startActivity(Intent(context, VideoActivity::class.java).setData(uri).putExtra("title", title).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }
}
