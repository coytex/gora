package com.gora.mobile.native.media

import android.app.PendingIntent
import android.content.Intent
import androidx.annotation.OptIn
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.ForwardingPlayer
import androidx.media3.common.MediaMetadata
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService
import com.gora.mobile.MainActivity

/**
 * 2.0.0-beta.23 background audio. One ExoPlayer inside a MediaSessionService: Media3 gives the media notification, lock-screen and
 * Bluetooth/headset controls; ExoPlayer handles audio focus (pauses for a call, ducks for a navigation prompt, pauses when the
 * headphones are unplugged). Bytes come through [GoraMedia]'s cache + tunnel. The queue's next two items are prefetched whole so
 * they play even after the phone locks (and the tunnel with it).
 */
@OptIn(UnstableApi::class)
class PlaybackService : MediaSessionService() {
    private var session: MediaSession? = null

    override fun onCreate() {
        super.onCreate()
        val player = ExoPlayer.Builder(this)
            .setMediaSourceFactory(DefaultMediaSourceFactory(GoraMedia.dataSourceFactory(this)))
            .setAudioAttributes(AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MUSIC).build(), true)
            .setHandleAudioBecomingNoisy(true)
            .setWakeMode(C.WAKE_MODE_NETWORK)
            .setSeekBackIncrementMs(15_000).setSeekForwardIncrementMs(15_000)
            .build()
        player.addListener(object : Player.Listener {
            override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) { prefetchAhead(player) }
            override fun onIsPlayingChanged(isPlaying: Boolean) {
                val item = player.currentMediaItem ?: return
                if (!isPlaying) GoraMedia.savePosition(this@PlaybackService, item.mediaId, player.currentPosition, player.duration)
            }
        })
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP).putExtra("gora_open_player", true),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        session = MediaSession.Builder(this, TagsFirst(player)).setSessionActivity(open).setCallback(AccessCallback()).build()
    }

    /**
     * A-02: the player belongs to this app. Controllers other than our own UI, the system media notification and trusted system
     * controllers (SystemUI, Bluetooth, with MEDIA_CONTENT_CONTROL) are refused, and only our own UI may put items in the queue
     * (a `gora://` item makes the service fetch with the device token).
     */
    private inner class AccessCallback : MediaSession.Callback {
        private fun own(controller: MediaSession.ControllerInfo) = PlaybackAccess.isOwn(controller.packageName, packageName, controller.uid, android.os.Process.myUid())
        override fun onConnect(session: MediaSession, controller: MediaSession.ControllerInfo): MediaSession.ConnectionResult =
            if (PlaybackAccess.mayConnect(own(controller), controller.isTrusted, session.isMediaNotificationController(controller))) super.onConnect(session, controller)
            else MediaSession.ConnectionResult.reject()
        override fun onAddMediaItems(mediaSession: MediaSession, controller: MediaSession.ControllerInfo, mediaItems: MutableList<MediaItem>): com.google.common.util.concurrent.ListenableFuture<MutableList<MediaItem>> =
            if (PlaybackAccess.mayAddItems(own(controller))) super.onAddMediaItems(mediaSession, controller, mediaItems)
            else com.google.common.util.concurrent.Futures.immediateFailedFuture(SecurityException("foreign controller"))
    }

    /** The current item and the next two (in play order) go into the cache whole. */
    private fun prefetchAhead(player: Player) {
        var index = player.currentMediaItemIndex
        for (step in 0..2) {
            if (index == C.INDEX_UNSET || index >= player.mediaItemCount) break
            player.getMediaItemAt(index).localConfiguration?.uri?.let { GoraMedia.prefetch(this, it) }
            index = player.currentTimeline.getNextWindowIndex(index, player.repeatMode.let { if (it == Player.REPEAT_MODE_ONE) Player.REPEAT_MODE_OFF else it }, player.shuffleModeEnabled)
        }
    }

    /**
     * The app passes names guessed from the file name as displayTitle/subtitle (a fallback); Media3's notification prefers
     * displayTitle, so once ExoPlayer has read the file's own tags they are promoted into displayTitle/subtitle.
     */
    private class TagsFirst(player: Player) : ForwardingPlayer(player) {
        override fun getMediaMetadata(): MediaMetadata = super.getMediaMetadata().let { meta ->
            if (meta.title == null && meta.artist == null) meta
            else meta.buildUpon().setDisplayTitle(meta.title ?: meta.displayTitle).setSubtitle(meta.artist ?: meta.subtitle).build()
        }
    }

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaSession? = session

    /** Swiped away from recents while paused: stop the service; while playing it keeps going (like any music app). */
    override fun onTaskRemoved(rootIntent: Intent?) {
        val player = session?.player
        if (player == null || !player.playWhenReady || player.mediaItemCount == 0) stopSelf()
    }

    override fun onDestroy() {
        session?.run {
            player.currentMediaItem?.let { GoraMedia.savePosition(this@PlaybackService, it.mediaId, player.currentPosition, player.duration) }
            player.release(); release()
        }
        session = null
        super.onDestroy()
    }
}
