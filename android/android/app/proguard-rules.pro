# Add project specific ProGuard rules here.
# By default, the flags in this file are appended to flags specified
# in /usr/local/Cellar/android-sdk/24.3.3/tools/proguard/proguard-android.txt
# You can edit the include path and order by changing the proguardFiles
# directive in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# Add any project specific keep options here:

# ---- 2.0.0-beta.26: R8 on. Reflection-heavy code is kept whole; everything else may be shrunk. ----
# The app itself (React Native modules, JSON-by-name contracts, services named in the manifest).
-keep class com.gora.mobile.** { *; }
# SSH tunnel: JSch loads ciphers/KEX/signatures by class name from its config; BouncyCastle backs Ed25519.
-keep class com.jcraft.jsch.** { *; }
-dontwarn com.jcraft.jsch.**
-keep class org.bouncycastle.** { *; }
-dontwarn org.bouncycastle.**
# Offline speech: Vosk over JNA (native callbacks by name), WebRTC VAD JNI.
-keep class org.vosk.** { *; }
-keep class com.sun.jna.** { *; }
-keepclassmembers class * extends com.sun.jna.** { public *; }
-dontwarn com.sun.jna.**
-dontwarn java.awt.**
-keep class com.konovalov.vad.** { *; }
# QR scanner.
-keep class com.journeyapps.barcodescanner.** { *; }
-keep class com.google.zxing.** { *; }
# kotlinx.serialization (JsonElement API).
-keepattributes *Annotation*, InnerClasses, Signature
-dontnote kotlinx.serialization.**
-keepclassmembers class kotlinx.serialization.json.** { *** Companion; }
# OkHttp / Okio optional platforms.
-dontwarn okhttp3.internal.platform.**
-dontwarn org.conscrypt.**
-dontwarn org.openjsse.**
# Media3 ships its own consumer rules; keep the session service API stable for MediaController binding.
-keep class androidx.media3.session.** { *; }
-dontwarn javax.annotation.**
-dontwarn org.checkerframework.**
-dontwarn com.google.errorprone.annotations.**
# 2.0.0-beta.50 «Превью»: react-native-webview (its page bridge `ReactNativeWebView` is a @JavascriptInterface) and the Android WebView classes it calls by name.
-keep class com.reactnativecommunity.webview.** { *; }
-keepclassmembers class * { @android.webkit.JavascriptInterface <methods>; }
