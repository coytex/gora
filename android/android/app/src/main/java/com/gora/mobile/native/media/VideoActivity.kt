package com.gora.mobile.native.media

import android.app.PictureInPictureParams
import android.content.Context
import android.content.pm.ActivityInfo
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.media.AudioManager
import android.os.Bundle
import android.util.Rational
import android.util.TypedValue
import android.view.GestureDetector
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.annotation.OptIn
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.ui.PlayerView
import kotlin.math.abs

/**
 * 2.0.0-beta.23 in-app video: full screen (immersive), follows the sensor (landscape for wide video), PlayerView's controls with
 * speed in its settings, double-tap left/right = −/+10 s, vertical swipe on the left half = brightness, right half = volume,
 * picture-in-picture when leaving the app. Bytes through [GoraMedia] (Range over the tunnel); its own audio focus pauses the music.
 */
@OptIn(UnstableApi::class)
class VideoActivity : ComponentActivity() {
    private lateinit var player: ExoPlayer
    private lateinit var view: PlayerView
    private lateinit var hint: TextView
    private val audio by lazy { getSystemService(Context.AUDIO_SERVICE) as AudioManager }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_FULL_SENSOR
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON or WindowManager.LayoutParams.FLAG_SECURE)   // A-15: private video, like the rest of the app
        WindowCompat.setDecorFitsSystemWindows(window, false)
        WindowInsetsControllerCompat(window, window.decorView).run {
            hide(WindowInsetsCompat.Type.systemBars())
            systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        }
        val uri = intent.data ?: return finish()
        player = ExoPlayer.Builder(this)
            .setMediaSourceFactory(DefaultMediaSourceFactory(GoraMedia.dataSourceFactory(this)))
            .setAudioAttributes(AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MOVIE).build(), true)
            .setSeekBackIncrementMs(10_000).setSeekForwardIncrementMs(10_000)
            .build()
        val key = uri.toString()
        player.setMediaItem(MediaItem.Builder().setUri(uri).setMediaId(key).setMediaMetadata(MediaMetadata.Builder().setTitle(intent.getStringExtra("title")).build()).build(),
            GoraMedia.savedPosition(this, key).takeIf { it > 0 } ?: C.TIME_UNSET)
        player.prepare(); player.playWhenReady = true
        player.addListener(object : Player.Listener {
            override fun onPlayerError(error: PlaybackException) { flash(if (error.cause?.message?.contains("NOT_CONNECTED") == true) "Нет связи с сервером" else "Не удалось воспроизвести видео") }
        })
        view = PlayerView(this).apply {
            this.player = this@VideoActivity.player
            setBackgroundColor(Color.BLACK)
            setShowNextButton(false); setShowPreviousButton(false)
            setShowFastForwardButton(true); setShowRewindButton(true)
            controllerShowTimeoutMs = 3500
            setFullscreenButtonClickListener { finish() }
            contentDescription = intent.getStringExtra("title") ?: "Видео"
        }
        hint = TextView(this).apply {
            setTextColor(Color.WHITE); setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f); gravity = Gravity.CENTER
            setPadding(36, 18, 36, 18); visibility = View.GONE
            background = GradientDrawable().apply { cornerRadius = 40f; setColor(0x99000000.toInt()) }
        }
        val title = TextView(this).apply {
            text = intent.getStringExtra("title").orEmpty(); setTextColor(Color.WHITE); setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
            setPadding(48, 48, 48, 24); maxLines = 1
        }
        view.setControllerVisibilityListener(PlayerView.ControllerVisibilityListener { visibility -> title.visibility = visibility })
        setContentView(FrameLayout(this).apply {
            addView(view, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
            addView(title, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.TOP))
            addView(hint, FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER))
        })
        installGestures()
    }

    private fun flash(text: String) {
        hint.text = text; hint.visibility = View.VISIBLE
        hint.removeCallbacks(hideHint); hint.postDelayed(hideHint, 900)
    }
    private val hideHint = Runnable { hint.visibility = View.GONE }

    private fun installGestures() {
        var swipeStartY = 0f; var swipeMode = 0 // 0 none, 1 brightness, 2 volume
        var startValue = 0f
        val detector = GestureDetector(this, object : GestureDetector.SimpleOnGestureListener() {
            override fun onDoubleTap(e: MotionEvent): Boolean {
                val forward = e.x > view.width / 2f
                player.seekTo((player.currentPosition + if (forward) 10_000 else -10_000).coerceIn(0, if (player.duration > 0) player.duration else Long.MAX_VALUE))
                flash(if (forward) "+10 с" else "−10 с"); return true
            }
            override fun onSingleTapConfirmed(e: MotionEvent): Boolean { if (view.isControllerFullyVisible) view.hideController() else view.showController(); return true }
            override fun onDown(e: MotionEvent): Boolean { swipeMode = 0; swipeStartY = e.y; return true }
            override fun onScroll(e1: MotionEvent?, e2: MotionEvent, dx: Float, dy: Float): Boolean {
                val start = e1 ?: return false
                if (swipeMode == 0) {
                    if (abs(e2.y - start.y) < 40 || abs(e2.y - start.y) < abs(e2.x - start.x)) return false
                    swipeMode = if (start.x < view.width / 2f) 1 else 2
                    startValue = if (swipeMode == 1) (window.attributes.screenBrightness.takeIf { it >= 0 } ?: 0.5f)
                        else audio.getStreamVolume(AudioManager.STREAM_MUSIC).toFloat() / audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
                    swipeStartY = start.y
                }
                val delta = (swipeStartY - e2.y) / (view.height * 0.8f)
                val value = (startValue + delta).coerceIn(0.01f, 1f)
                if (swipeMode == 1) {
                    window.attributes = window.attributes.apply { screenBrightness = value }; flash("Яркость ${(value * 100).toInt()}%")
                } else {
                    val max = audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
                    audio.setStreamVolume(AudioManager.STREAM_MUSIC, (value * max).toInt(), 0); flash("Громкость ${(value * 100).toInt()}%")
                }
                return true
            }
        })
        // The controller's own buttons get their touches; the empty video area goes to the gesture detector.
        view.setOnTouchListener { _, event -> detector.onTouchEvent(event); true }
    }

    override fun onUserLeaveHint() {
        super.onUserLeaveHint()
        if (::player.isInitialized && player.isPlaying && packageManager.hasSystemFeature("android.software.picture_in_picture")) {
            val size = player.videoSize
            val ratio = if (size.width > 0 && size.height > 0) Rational(size.width, size.height).let { r -> if (r.toFloat() > 2.39f) Rational(239, 100) else if (r.toFloat() < 0.42f) Rational(42, 100) else r } else Rational(16, 9)
            try { enterPictureInPictureMode(PictureInPictureParams.Builder().setAspectRatio(ratio).build()) } catch (_: Exception) {}
        }
    }
    override fun onPictureInPictureModeChanged(isInPictureInPictureMode: Boolean, newConfig: Configuration) {
        super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig)
        view.useController = !isInPictureInPictureMode
    }
    override fun onStop() {
        super.onStop()
        if (::player.isInitialized && !isInPictureInPictureMode) {
            GoraMedia.savePosition(this, intent.data.toString(), player.currentPosition, player.duration)
            player.pause()
        }
    }
    override fun onDestroy() {
        if (::player.isInitialized) { GoraMedia.savePosition(this, intent.data.toString(), player.currentPosition, player.duration); player.release() }
        super.onDestroy()
    }
}
