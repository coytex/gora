package com.gora.mobile.native.media

import android.content.Context
import android.net.Uri
import android.util.Log
import androidx.annotation.OptIn
import androidx.media3.common.util.UnstableApi
import androidx.media3.database.StandaloneDatabaseProvider
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.TransferListener
import androidx.media3.datasource.cache.CacheDataSource
import androidx.media3.datasource.cache.CacheWriter
import androidx.media3.datasource.cache.LeastRecentlyUsedCacheEvictor
import androidx.media3.datasource.cache.SimpleCache
import androidx.media3.datasource.okhttp.OkHttpDataSource
import com.gora.mobile.native.OwnerRuntime
import okhttp3.OkHttpClient
import java.io.File
import java.io.IOException
import java.net.Proxy
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * 2.0.0-beta.23 in-app media: shared by the audio service and the video screen.
 *
 * Items are addressed by stable `gora://file/<path>` / `gora://asset/<id>` URIs (also the cache keys); [TunnelDataSource] turns
 * them into `<tunnel>/files/raw?path=…` / `<tunnel>/assets/<id>` with the device token on every open (the server answers Range with
 * 206, so seeking does not download everything). Everything played goes through a 2 GB on-device cache, and the current track plus
 * the next two are prefetched whole: a device lock ends the session and closes the tunnel (by design), and cached tracks keep
 * playing on the lock screen. «Сохранить офлайн» is the same prefetch, kept apart from eviction by a pin list.
 */
@OptIn(UnstableApi::class)
object GoraMedia {
    private const val TAG = "GoraMedia"
    @Volatile private var cache: SimpleCache? = null
    private val prefetching = ConcurrentHashMap<String, CacheWriter>()
    private val pool = Executors.newFixedThreadPool(2) { r -> Thread(r, "gora-media-prefetch").apply { isDaemon = true } }
    private val http by lazy {
        OkHttpClient.Builder().proxy(Proxy.NO_PROXY).followRedirects(false).retryOnConnectionFailure(true)
            .connectTimeout(15, TimeUnit.SECONDS).readTimeout(60, TimeUnit.SECONDS).build()
    }

    fun fileUri(path: String): Uri = Uri.Builder().scheme("gora").authority("file").appendQueryParameter("path", path).build()
    fun assetUri(id: String): Uri = Uri.Builder().scheme("gora").authority("asset").appendPath(id).build()

    @Synchronized fun cache(context: Context): SimpleCache = cache ?: SimpleCache(
        File(context.applicationContext.cacheDir, "media"), LeastRecentlyUsedCacheEvictor(2L * 1024 * 1024 * 1024), StandaloneDatabaseProvider(context.applicationContext),
    ).also { cache = it }

    /** `gora://` → the live tunnel URL with the device token; anything else (content://, file://) passes through untouched. */
    class TunnelDataSource(private val context: Context) : DataSource {
        private var delegate: DataSource? = null
        private val listeners = mutableListOf<TransferListener>()
        override fun addTransferListener(transferListener: TransferListener) { listeners += transferListener }
        override fun open(dataSpec: DataSpec): Long {
            val uri = dataSpec.uri
            if (uri.scheme != "gora") throw IOException("UNSUPPORTED_URI")
            val client = try { OwnerRuntime.get(context).session.live() } catch (failure: Exception) { throw IOException("NOT_CONNECTED", failure) }
            val endpoint = try { client.streamEndpoint() } catch (failure: Exception) { throw IOException("NOT_CONNECTED", failure) }
            val real = when (uri.authority) {
                "file" -> endpoint.base.newBuilder().addPathSegments("files/raw").addQueryParameter("path", uri.getQueryParameter("path")).build()
                "asset" -> endpoint.base.newBuilder().addPathSegments("assets/${uri.lastPathSegment}").build()
                else -> throw IOException("UNSUPPORTED_URI")
            }
            val source = OkHttpDataSource.Factory(http)
                .setDefaultRequestProperties(mapOf("Authorization" to "Bearer ${endpoint.token}", "X-Gora-Protocol-Version" to "1"))
                .createDataSource()
            listeners.forEach(source::addTransferListener)
            delegate = source
            return source.open(dataSpec.buildUpon().setUri(Uri.parse(real.toString())).build())
        }
        override fun read(buffer: ByteArray, offset: Int, length: Int): Int = delegate?.read(buffer, offset, length) ?: throw IOException("NOT_OPEN")
        override fun getUri(): Uri? = delegate?.uri
        override fun getResponseHeaders(): Map<String, List<String>> = delegate?.responseHeaders ?: emptyMap()
        override fun close() { try { delegate?.close() } finally { delegate = null } }
    }

    /** Reads through the cache; misses go to the tunnel and are written into the cache. Cache key = the stable `gora://` URI. */
    fun dataSourceFactory(context: Context): CacheDataSource.Factory = CacheDataSource.Factory()
        .setCache(cache(context))
        .setUpstreamDataSourceFactory { TunnelDataSource(context.applicationContext) }
        .setCacheKeyFactory { spec -> spec.uri.toString() }
        .setFlags(CacheDataSource.FLAG_IGNORE_CACHE_ON_ERROR)

    /** Downloads the whole item into the cache in the background (no-op when it is already there or already running). */
    fun prefetch(context: Context, uri: Uri, done: ((Boolean) -> Unit)? = null) {
        val key = uri.toString()
        if (prefetching.containsKey(key)) return
        val writer = CacheWriter(dataSourceFactory(context).createDataSource(), DataSpec(uri), null, null)
        prefetching[key] = writer
        pool.execute {
            val ok = try { writer.cache(); true } catch (failure: Exception) { Log.i(TAG, "prefetch failed ${failure.javaClass.simpleName}"); false } finally { prefetching.remove(key) }
            done?.invoke(ok)
        }
    }
    fun cancelPrefetch(uri: Uri) { prefetching.remove(uri.toString())?.cancel() }

    /** True when the item is fully on the device (playable without the tunnel). */
    fun isCached(context: Context, uri: Uri): Boolean {
        val c = cache(context); val key = uri.toString()
        val length = androidx.media3.datasource.cache.ContentMetadata.getContentLength(c.getContentMetadata(key))
        return length > 0 && c.isCached(key, 0, length)
    }

    /** A-10: forget everything cached for the previous server: every cached resource, the offline pins and the resume positions. */
    fun wipe(context: Context) {
        val c = cache(context)
        for (key in c.keys.toList()) { prefetching.remove(key)?.cancel(); try { c.removeResource(key) } catch (_: Exception) {} }
        pins(context).edit().clear().commit()
    }

    // «Сохранить офлайн»: pinned keys are re-fetched if the LRU evicted them and listed for the UI.
    private fun pins(context: Context) = context.getSharedPreferences("gora_media", Context.MODE_PRIVATE)
    fun pinned(context: Context): Set<String> = pins(context).getStringSet("offline", emptySet()) ?: emptySet()
    fun setPinned(context: Context, uri: Uri, on: Boolean) {
        val next = pinned(context).toMutableSet().apply { if (on) add(uri.toString()) else remove(uri.toString()) }
        pins(context).edit().putStringSet("offline", next).apply()
        if (on) prefetch(context, uri)
    }

    // Resume position for long files (≥ 10 min): saved on pause / track change, used when the item is started again.
    fun savePosition(context: Context, key: String, positionMs: Long, durationMs: Long) {
        val prefs = pins(context).edit()
        if (durationMs >= 10 * 60_000L && positionMs > 15_000L && positionMs < durationMs - 20_000L) prefs.putLong("pos:$key", positionMs) else prefs.remove("pos:$key")
        prefs.apply()
    }
    fun savedPosition(context: Context, key: String): Long = pins(context).getLong("pos:$key", 0L)
}
