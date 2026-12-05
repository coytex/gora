package com.gora.mobile.native

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.location.Address
import android.location.Geocoder
import android.location.Location
import android.location.LocationManager
import android.os.Build
import android.os.SystemClock
import kotlinx.serialization.json.*
import java.time.ZoneId
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

/**
 * «Real-life assistant» (add-assistant-device-actions contract §1): the strict `deviceContext` object sent with every hub turn.
 * Keys: location{lat,lon,accuracyM?,city?,region?,country?}, localTime, timeZone, locale, platform. `location` is omitted without the
 * permission or when the owner turned «Передавать местоположение ассистенту» off. The object is built once per send by ChatSessionOwner
 * and frozen into PendingTurn.wirePayload, so retries reuse it byte for byte (a new turn always builds a new one — never cached
 * from the sheet opening or the thread's first message; 2.0.0-beta.12 audit). Never logged. A send waits at most [FIX_WAIT_MS]+[GEOCODE_WAIT_MS] for location.
 */
object DeviceContext {
    private const val PREFS = "gora_device"
    private const val KEY_SHARE = "shareLocation"
    private const val KEY_ASKED = "locationAsked"
    private const val FIX_MAX_AGE_MS = 10 * 60_000L
    private const val FIX_WAIT_MS = 3_000L
    private const val GEOCODE_WAIT_MS = 1_500L
    private const val FAILURE_TTL_MS = 5 * 60_000L
    /**
     * 2.0.0-beta.12 (contract-v2 «Per-turn time context»): `battery{level,charging}` and `location.fixedAt` (when the fix was taken).
     * Server images before turn-context-20261024-v1 reject unknown keys (BAD_REQUEST), so these were enabled once that image went live (2026-10-24).
     */
    @Volatile var TIMESTAMPED_FIELDS = true
    private val io = Executors.newCachedThreadPool { r -> Thread(r, "gora-device-ctx").apply { isDaemon = true } }
    private class Place(val city: String?, val region: String?, val country: String?)
    private val places = ConcurrentHashMap<String, Pair<Long, Place?>>()

    private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    fun shareLocation(context: Context) = prefs(context).getBoolean(KEY_SHARE, true)
    fun setShareLocation(context: Context, on: Boolean) { prefs(context).edit().putBoolean(KEY_SHARE, on).apply() }
    fun markAsked(context: Context) { prefs(context).edit().putBoolean(KEY_ASKED, true).apply() }
    private fun granted(context: Context) =
        context.checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
            context.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
    /** "granted" | "denied" | "unknown" (never asked yet). */
    fun permission(context: Context) = if (granted(context)) "granted" else if (prefs(context).getBoolean(KEY_ASKED, false)) "denied" else "unknown"
    fun statusJson(context: Context) = JsonObject(mapOf("permission" to JsonPrimitive(permission(context)), "shareLocation" to JsonPrimitive(shareLocation(context)))).toString()

    /** The context as it would be sent now; never throws (a failure only drops `location`). Call off the main thread. */
    fun build(context: Context, consumeVoice: Boolean = false): JsonObject {
        val fields = linkedMapOf<String, JsonElement>()
        try { location(context)?.let { fields["location"] = it } } catch (_: Exception) {}
        // Read after the (up to 4.5 s) location wait: the clock and zone are those of the moment the turn leaves the phone.
        val zone = ZoneId.systemDefault()
        fields["localTime"] = JsonPrimitive(iso(System.currentTimeMillis(), zone))
        fields["timeZone"] = JsonPrimitive(zone.id)
        fields["locale"] = JsonPrimitive(Locale.getDefault().toLanguageTag().takeIf { it != "und" } ?: "ru-RU")
        fields["platform"] = JsonPrimitive("android")
        if (TIMESTAMPED_FIELDS) try { battery(context)?.let { fields["battery"] = it } } catch (_: Exception) {}
        // 2.0.0-beta.8: a spoken turn asks for a short, speakable reply. Consumed by the one send that builds the context (frozen into the PendingTurn for retries).
        if (consumeVoice && VoiceTurn.VOICE_FIELD_ENABLED && VoiceTurn.take()) fields["voice"] = JsonPrimitive(true)
        if (VoiceTurn.mode()) fields["voiceMode"] = JsonPrimitive(true)
        // 2.0.0-beta.25 English practice: coaching rules on, plus the analysis of the utterance just sent (english-pronunciation-api.md §3).
        if (consumeVoice && com.gora.mobile.native.voice.Pronunciation.enabled) fields["pronunciation"] = buildJsonObject {
            put("practice", true); com.gora.mobile.native.voice.Pronunciation.takeContextId()?.let { put("id", it) }
        }
        // 2.0.0-beta.10: a turn sent over the keyguard is a «locked» turn — the server cuts its tools to the lock-screen allowlist.
        if (context.getSystemService(android.app.KeyguardManager::class.java)?.isKeyguardLocked == true) fields["locked"] = JsonPrimitive(true)
        return JsonObject(fields)
    }

    /** The context of a lock-screen turn (native/locked/LockedRunner.kt): always `locked: true`; [voice] asks for a speakable reply. */
    fun buildLocked(context: Context, voice: Boolean): JsonObject {
        val base = build(context)
        return JsonObject(base + buildMap {
            put("locked", JsonPrimitive(true))
            if (voice && VoiceTurn.VOICE_FIELD_ENABLED) put("voice", JsonPrimitive(true))
            if (voice && VoiceTurn.modeField()) put("voiceMode", JsonPrimitive(true))
        })
    }

    private fun iso(ms: Long, zone: ZoneId) = ZonedDateTime.ofInstant(java.time.Instant.ofEpochMilli(ms), zone).truncatedTo(ChronoUnit.SECONDS).format(DateTimeFormatter.ISO_OFFSET_DATE_TIME)

    /** Read at send time from the sticky ACTION_BATTERY_CHANGED broadcast (no receiver registered). */
    private fun battery(context: Context): JsonObject? {
        val intent = context.registerReceiver(null, android.content.IntentFilter(android.content.Intent.ACTION_BATTERY_CHANGED)) ?: return null
        val level = intent.getIntExtra(android.os.BatteryManager.EXTRA_LEVEL, -1); val scale = intent.getIntExtra(android.os.BatteryManager.EXTRA_SCALE, -1)
        if (level < 0 || scale <= 0) return null
        val status = intent.getIntExtra(android.os.BatteryManager.EXTRA_STATUS, -1)
        val charging = status == android.os.BatteryManager.BATTERY_STATUS_CHARGING || status == android.os.BatteryManager.BATTERY_STATUS_FULL
        return JsonObject(mapOf("level" to JsonPrimitive(Math.round(level * 100f / scale)), "charging" to JsonPrimitive(charging)))
    }

    private fun location(context: Context): JsonObject? {
        if (!shareLocation(context) || !granted(context)) return null
        val manager = context.getSystemService(LocationManager::class.java) ?: return null
        val fix = lastKnown(manager) ?: current(manager) ?: return null
        val lat = fix.latitude; val lon = fix.longitude
        if (!lat.isFinite() || !lon.isFinite() || lat !in -90.0..90.0 || lon !in -180.0..180.0) return null
        val fields = linkedMapOf<String, JsonElement>("lat" to JsonPrimitive(round4(lat)), "lon" to JsonPrimitive(round4(lon)))
        if (fix.hasAccuracy() && fix.accuracy > 0f && fix.accuracy < 100_000f) fields["accuracyM"] = JsonPrimitive(Math.round(fix.accuracy).toInt())
        // A last-known fix can be up to 10 minutes old: say when it was taken.
        if (TIMESTAMPED_FIELDS) fields["fixedAt"] = JsonPrimitive(iso(System.currentTimeMillis() - ageMs(fix).coerceAtLeast(0L), ZoneId.systemDefault()))
        place(context, lat, lon)?.let { p ->
            p.city?.let { fields["city"] = JsonPrimitive(it) }; p.region?.let { fields["region"] = JsonPrimitive(it) }; p.country?.let { fields["country"] = JsonPrimitive(it) }
        }
        return JsonObject(fields)
    }
    private fun round4(value: Double) = Math.round(value * 10_000.0) / 10_000.0

    private fun providers(manager: LocationManager): List<String> {
        val enabled = try { manager.getProviders(true) } catch (_: Exception) { emptyList() }
        return listOf(LocationManager.FUSED_PROVIDER.takeIf { Build.VERSION.SDK_INT >= 31 }, LocationManager.NETWORK_PROVIDER, LocationManager.GPS_PROVIDER).filterNotNull().filter { it in enabled }
    }
    private fun ageMs(fix: Location) = (SystemClock.elapsedRealtimeNanos() - fix.elapsedRealtimeNanos) / 1_000_000L
    private fun lastKnown(manager: LocationManager): Location? =
        providers(manager).mapNotNull { try { manager.getLastKnownLocation(it) } catch (_: Exception) { null } }
            .filter { ageMs(it) in -5_000L..FIX_MAX_AGE_MS }.minWithOrNull(compareBy<Location>({ ageMs(it) / 60_000L }, { if (it.hasAccuracy()) it.accuracy else Float.MAX_VALUE }))

    /** One fresh coarse fix (API 30+), bounded by [FIX_WAIT_MS]; the send never waits longer. */
    private fun current(manager: LocationManager): Location? {
        if (Build.VERSION.SDK_INT < 30) return null
        val provider = providers(manager).firstOrNull() ?: return null
        val latch = CountDownLatch(1); val result = AtomicReference<Location?>(null)
        val signal = android.os.CancellationSignal()
        try {
            manager.getCurrentLocation(provider, signal, { it.run() }) { location -> result.set(location); latch.countDown() }
            if (!latch.await(FIX_WAIT_MS, TimeUnit.MILLISECONDS)) signal.cancel()
        } catch (_: Exception) { signal.cancel() }
        return result.get()
    }

    private fun clean(value: String?) = value?.trim()?.takeIf { it.isNotEmpty() }?.take(80)
    private fun place(context: Context, lat: Double, lon: Double): Place? {
        if (!Geocoder.isPresent()) return null
        val key = "%.2f,%.2f".format(Locale.ROOT, lat, lon)
        val now = System.currentTimeMillis()
        places[key]?.let { (at, place) -> if (place != null || now - at < FAILURE_TTL_MS) return place }
        val found = try { geocode(context, lat, lon) } catch (_: Exception) { null }
        val place = found?.let { Place(clean(it.locality ?: it.subAdminArea), clean(it.adminArea), clean(it.countryName)) }?.takeIf { it.city != null || it.region != null || it.country != null }
        if (places.size > 64) places.clear()
        places[key] = now to place
        return place
    }
    private fun geocode(context: Context, lat: Double, lon: Double): Address? {
        val geocoder = Geocoder(context, Locale.getDefault())
        if (Build.VERSION.SDK_INT >= 33) {
            val latch = CountDownLatch(1); val result = AtomicReference<Address?>(null)
            geocoder.getFromLocation(lat, lon, 1, object : Geocoder.GeocodeListener {
                override fun onGeocode(addresses: MutableList<Address>) { result.set(addresses.firstOrNull()); latch.countDown() }
                override fun onError(errorMessage: String?) { latch.countDown() }
            })
            latch.await(GEOCODE_WAIT_MS, TimeUnit.MILLISECONDS)
            return result.get()
        }
        @Suppress("DEPRECATION")
        val task = io.submit<Address?> { geocoder.getFromLocation(lat, lon, 1)?.firstOrNull() }
        return try { task.get(GEOCODE_WAIT_MS, TimeUnit.MILLISECONDS) } catch (_: Exception) { task.cancel(true); null }
    }
}
