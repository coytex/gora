package com.gora.mobile.native

import android.app.Activity
import android.content.pm.ActivityInfo
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import com.gora.mobile.live.ProtocolFailure
import com.gora.mobile.preview.PreviewLoopbackProxy
import com.gora.mobile.preview.PreviewUnavailable
import com.gora.mobile.preview.PreviewUpstream

/**
 * «Превью» native side (area B 0.7, B05, B10): the loopback proxy over the pinned tunnel and the full-screen mode. The proxy asks the connected
 * client for the live tunnel port and the device token on EVERY connection, so a reconnected tunnel (a new port) is used at once and the token never
 * leaves native code. It is closed (and its secret forgotten) when the app locks or the device is forgotten; JS closes it on leaving the project.
 */
class PreviewBridge(private val session:SessionOwner,onBlocked:(String)->Unit) {
    private val proxy=PreviewLoopbackProxy({upstream()},onBlocked)
    private var savedOrientation:Int?=null

    private fun upstream():PreviewUpstream {
        val endpoint=try {session.live().streamEndpoint()} catch(failure:ProtocolFailure) {throw PreviewUnavailable(failure.code.lowercase().replace('_','-'))}
        return PreviewUpstream(endpoint.base.port,endpoint.token)
    }

    init {
        session.onLock {proxy.close()}
        session.onForget {proxy.close()}
    }

    /** Starts the proxy or renews its lease; the answer is `{"base":"http://p-<secret>.localhost:<port>"}` and never holds the token. */
    fun open():String {
        upstream() // LOCKED / NOT_ENROLLED / TUNNEL_CLOSED surface here, before a page is asked for
        return openJson(proxy.open())
    }
    fun close() {proxy.close()}

    fun clearSiteData(promise:com.facebook.react.bridge.Promise) {
        val cookies=android.webkit.CookieManager.getInstance()
        cookies.removeAllCookies {cookies.flush();android.webkit.WebStorage.getInstance().deleteAllData();promise.resolve(null)}
    }

    /** B08 «Снимок»: what the shown WebView draws now (the preview has one window), as a bitmap; PREVIEW_NO_PAGE when none is on the screen. */
    fun snapshot(activity:Activity?):android.graphics.Bitmap {
        val web=activity?.window?.decorView?.let {findShownWebView(it)} ?: throw ProtocolFailure("PREVIEW_NO_PAGE")
        if(web.width<=0 || web.height<=0) throw ProtocolFailure("PREVIEW_NO_PAGE")
        val bitmap=android.graphics.Bitmap.createBitmap(web.width,web.height,android.graphics.Bitmap.Config.ARGB_8888)
        web.draw(android.graphics.Canvas(bitmap))
        return bitmap
    }
    private fun findShownWebView(view:android.view.View):android.webkit.WebView? {
        if(view is android.webkit.WebView && view.isShown) return view
        if(view is android.view.ViewGroup) for(index in 0 until view.childCount) findShownWebView(view.getChildAt(index))?.let {return it}
        return null
    }

    fun orientation(activity:Activity?,mode:String) {
        activity ?: return
        when(mode) {
            "sensor"->{if(savedOrientation==null) savedOrientation=activity.requestedOrientation;activity.requestedOrientation=ActivityInfo.SCREEN_ORIENTATION_FULL_SENSOR}
            "app"->{activity.requestedOrientation=savedOrientation ?: ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED;savedOrientation=null}
            else->throw IllegalArgumentException("mode")
        }
    }
    fun immersive(activity:Activity?,enabled:Boolean) {
        val window=activity?.window ?: return
        val controller=WindowCompat.getInsetsController(window,window.decorView)
        if(enabled) {
            controller.systemBarsBehavior=WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            controller.hide(WindowInsetsCompat.Type.systemBars())
        } else controller.show(WindowInsetsCompat.Type.systemBars())
    }

    companion object {
        /** The JSON JS receives: the origin only. */
        fun openJson(origin:String):String=kotlinx.serialization.json.buildJsonObject {put("base",kotlinx.serialization.json.JsonPrimitive(origin))}.toString()
    }
}
