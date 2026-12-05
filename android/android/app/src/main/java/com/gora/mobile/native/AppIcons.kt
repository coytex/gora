package com.gora.mobile.native

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.util.Base64
import android.util.LruCache
import java.io.ByteArrayOutputStream

/** Launcher icon of an installed app as a PNG data URI (device-action cards). Resolved through the existing MAIN/LAUNCHER `<queries>`. */
object AppIcons {
    private val cache = LruCache<String, String>(48)
    private val packageName = Regex("[A-Za-z0-9_]+(\\.[A-Za-z0-9_]+)+")
    fun icon(context: Context, pkg: String, size: Int): String? {
        if (!packageName.matches(pkg)) return null
        val px = size.coerceIn(16, 256)
        val key = "$pkg@$px"
        cache.get(key)?.let { return it }
        return try {
            val drawable = context.packageManager.getApplicationIcon(pkg)
            val bitmap = Bitmap.createBitmap(px, px, Bitmap.Config.ARGB_8888)
            drawable.setBounds(0, 0, px, px); drawable.draw(Canvas(bitmap))
            val out = ByteArrayOutputStream(); bitmap.compress(Bitmap.CompressFormat.PNG, 100, out); bitmap.recycle()
            ("data:image/png;base64," + Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)).also { cache.put(key, it) }
        } catch (_: Exception) { null }
    }
}
