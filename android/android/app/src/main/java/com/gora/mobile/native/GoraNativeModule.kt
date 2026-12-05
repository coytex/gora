package com.gora.mobile.native

import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.os.Build
import android.provider.Settings
import android.view.HapticFeedbackConstants
import com.facebook.react.ReactApplication
import com.facebook.react.bridge.*
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.facebook.react.modules.core.PermissionAwareActivity
import com.gora.mobile.AppTheme
import com.gora.mobile.NativeEvents
import com.gora.mobile.live.ProtocolFailure
import com.gora.mobile.live.ContractV1
import com.gora.mobile.live.arrayValue
import com.gora.mobile.live.number
import com.gora.mobile.live.objectValue
import com.gora.mobile.live.obj
import com.gora.mobile.live.optionalString
import com.gora.mobile.live.string
import com.gora.mobile.transport.OwnerServerConfig
import kotlinx.serialization.json.*
import java.util.concurrent.Executors

/**
 * NativeModules.GoraNative. Object results are JSON strings (parsed by src/native/GoraNative.ts); booleans/void resolve natively.
 * Rejections carry only a stable error code (08 §4.3) and an empty message: secrets and server text never travel in error strings.
 * Events (sessionChanged, chatChanged, transferProgress, subscriptionEvent/Closed, nativeError) go through RCTDeviceEventEmitter via NativeEvents.
 */
class GoraNativeModule(private val context:ReactApplicationContext):ReactContextBaseJavaModule(context) {
    private val runtime=OwnerRuntime.get(context)
    private val session=runtime.session
    private val chat=runtime.chat
    private val router=ActivityResultRouter(context,runtime)
    private val unlock=UnlockBridge(context,router)
    private val assets=AssetBridge(session,chat,AndroidContentAccess(context,router),unlock,runtime.imageBounds,runtime.imageShrinker)
    private val files=FilesBridge(context,session,router)
    private val forms=FormDraftBridge(session)
    private val preview=PreviewBridge(session) {kind->NativeEvents.emit("previewBlocked",obj("kind" to JsonPrimitive(kind)).toString())}
    private val assistant=AssistantBridge(context.applicationContext,session,chat)
    private var locationRequest:Promise?=null
    private var wakeRequest:Promise?=null
    private var waitingRequest:Promise?=null
    private val io=Executors.newCachedThreadPool {r->Thread(r,"gora-bridge-io").apply {isDaemon=true}}

    init {NativeEvents.react=context;DeviceActions.router=router;runtime.locked.activity={context.currentActivity}}
    override fun initialize() {super.initialize();runtime.syncResumed(context.lifecycleState==com.facebook.react.common.LifecycleState.RESUMED);com.gora.mobile.native.calendarsync.CalendarSync.attach(context);com.gora.mobile.update.Updates.attach(context)}
    override fun getName()="GoraNative"
    override fun getConstants():MutableMap<String,Any> {
        val info=context.packageManager.getPackageInfo(context.packageName,0)
        return mutableMapOf(
            "themePreference" to AppTheme.preference(context),"versionName" to (info.versionName ?: ""),
            "versionCode" to (if(Build.VERSION.SDK_INT>=28) info.longVersionCode.toInt() else @Suppress("DEPRECATION") info.versionCode),
            "debug" to ((context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE)!=0),"deviceSecure" to session.platform.deviceSecure,
            "methods" to exportedMethods(),
            "insets" to SystemInsets.read(context,context.currentActivity).map(),
        )
    }
    override fun invalidate() {
        router.close()
        if(NativeEvents.react===context) NativeEvents.react=null
        super.invalidate()
    }

    // ---- helpers ----------------------------------------------------------------------------------------------------------
    private fun codeOf(failure:Throwable)=when(failure) {
        is ProtocolFailure->failure.code
        is IllegalArgumentException->"INVALID_INPUT"
        else->FailureCodes.codeOf(failure)
    }
    private fun reject(promise:Promise,failure:Throwable) {promise.reject(codeOf(failure),(failure as? ProtocolFailure)?.detail ?: "")}
    /** Runs [block] off the JS/native-module thread without the owner queue (domain RPC, drafts, previews). */
    private fun direct(promise:Promise,block:()->Any?) {io.execute {try {promise.resolve(block())} catch(failure:Throwable) {reject(promise,failure)}}}
    /** Runs [action] on the serialised owner worker and resolves with [result] afterwards. */
    private fun queued(promise:Promise,name:String,connecting:Boolean=false,result:()->Any?,action:(Long)->Unit) {
        session.task(name,connecting,{code->if(code==null) try {promise.resolve(result())} catch(failure:Throwable) {reject(promise,failure)} else promise.reject(code,"")},action)
    }
    /** An open of a conversation: the same target joins the one already opening, a different one replaces it ([SessionOwner.openTask]); never BUSY between two opens. */
    private fun queuedOpen(promise:Promise,key:String,name:String,action:(Long,()->Boolean)->Unit) {
        session.openTask(key,name,{code->if(code==null) try {promise.resolve(chatJson())} catch(failure:Throwable) {reject(promise,failure)} else promise.reject(code,"")},action)
    }
    private fun sessionJson()=session.sessionView().toString()
    private fun chatJson()=session.chatView().toString()
    private fun draftJson()=com.gora.mobile.native.Views.draft(chat.draft()).toString()
    private fun parseContext(json:String?):DraftContext? {
        if(json.isNullOrBlank() || json=="null") return null
        val d=ContractV1.parse(json).objectValue()
        return DraftContext(d.string("id"),d.string("spaceId"))
    }

    // ---- session ----------------------------------------------------------------------------------------------------------
    /** Live system-bar insets: the constants are captured before the activity lays out and `insetsChanged` may fire before JS listens. */
    @ReactMethod(isBlockingSynchronousMethod=true) fun insetsNow():String {
        val live=SystemInsets.read(context,context.currentActivity)
        return (if(live.bottom>0 || live.top>0) live else runtime.insets).json()
    }
    @ReactMethod fun getSession(promise:Promise) {promise.resolve(sessionJson())}
    @ReactMethod fun restore(promise:Promise) {queued(promise,"restore",true,::sessionJson) {owner->session.restoreConnection(owner)}}
    @ReactMethod fun lock(promise:Promise) {session.lock(stayForeground=runtime.resumed);promise.resolve(null)}
    @ReactMethod fun onForeground(promise:Promise) {session.onForeground();promise.resolve(null)}
    @ReactMethod fun requestUnlock(reason:String,promise:Promise) {
        unlock.request(reason) {result->result.fold({promise.resolve(it)},{reject(promise,it)})}
    }
    @ReactMethod fun openSecuritySettings(promise:Promise) {
        UiThreadUtil.runOnUiThread {
            try {
                val intent=Intent(Settings.ACTION_SECURITY_SETTINGS)
                val activity=context.currentActivity
                if(activity!=null) activity.startActivity(intent) else context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                promise.resolve(null)
            } catch(_:ActivityNotFoundException) {promise.reject("PICKER_UNAVAILABLE","")}
        }
    }
    @ReactMethod fun listEnrollments(promise:Promise) {
        var infos=emptyList<com.gora.mobile.live.EnrollmentInfo>()
        queued(promise,"listEnrollments",false,{Views.enrollments(infos).toString()}) {owner->infos=session.showEnrollments(owner)}
    }
    @ReactMethod fun switchEnrollment(id:String,promise:Promise) {queued(promise,"switchEnrollment",true,::sessionJson) {owner->session.switchEnrollment(owner,id)}}
    @ReactMethod fun removeEnrollment(id:String,promise:Promise) {
        var infos=emptyList<com.gora.mobile.live.EnrollmentInfo>()
        queued(promise,"removeEnrollment",false,{Views.enrollments(infos).toString()}) {owner->infos=session.removeLocalEnrollment(owner,id)}
    }
    @ReactMethod fun generatePhoneKey(wizardId:String,promise:Promise) {
        queued(promise,"generatePhoneKey",false,{Views.pendingKey(session.current.pendingEnrollmentKey ?: throw ProtocolFailure("ENROLLMENT_KEY_CHANGED")).toString()}) {owner->session.generatePhoneKey(owner,wizardId)}
    }
    @ReactMethod fun enroll(configJson:String,code:String,wizardId:String,keyId:String,promise:Promise) {
        val config=try {
            val d=ContractV1.parse(configJson).objectValue()
            OwnerServerConfig(d.string("host"),d.number("port").toInt(),d.string("user"),d.string("fingerprint"),d.string("serverId"),d.string("profileId"))
        } catch(failure:Throwable) {return promise.reject("INVALID_INPUT","")}
        queued(promise,"enroll",true,::sessionJson) {owner->session.enroll(owner,config,code,wizardId,keyId)}
    }
    /** One-scan pairing: [payloadJson] is the decoded `gora-pair:` payload (validated again here); never logged or stored. */
    @ReactMethod fun pair(payloadJson:String,wizardId:String,keyId:String,promise:Promise) {
        val pairing=try {
            val d=ContractV1.parse(payloadJson).objectValue()
            if(d.number("v")!=2L) throw IllegalArgumentException()
            com.gora.mobile.transport.PhonePairing(d.string("host"),d.number("sshPort").toInt(),d.string("serverId"),d.string("profileId"),
                d.string("hostFingerprint"),d.string("bootstrapCode"),d.string("pairCode"))
        } catch(failure:Throwable) {return promise.reject("INVALID_INPUT","")}
        queued(promise,"pair",true,::sessionJson) {owner->session.pair(owner,pairing,wizardId,keyId)}
    }
    /** Camera QR scanner (zxing-android-embedded, asks for CAMERA itself). Resolves the scanned text, or null when cancelled. */
    @ReactMethod fun scanPairingQr(promise:Promise) {
        UiThreadUtil.runOnUiThread {
            try {
                // No camera (or emulator without one): fail fast so JS suggests «Вставить ключ» instead of the library's error dialog.
                if(!context.packageManager.hasSystemFeature(android.content.pm.PackageManager.FEATURE_CAMERA_ANY)) return@runOnUiThread promise.reject("PICKER_UNAVAILABLE","")
                val options=com.journeyapps.barcodescanner.ScanOptions()
                    .setDesiredBarcodeFormats(com.journeyapps.barcodescanner.ScanOptions.QR_CODE)
                    .setPrompt(context.getString(com.gora.mobile.R.string.pairing_scan_prompt))
                    .setBeepEnabled(false).setOrientationLocked(true)
                val contract=com.journeyapps.barcodescanner.ScanContract()
                router.launch(contract.createIntent(context,options),REQUEST_SCAN_QR) {resultCode,data->
                    val result=contract.parseResult(resultCode,data)
                    // Camera permission refused: same fallback as no camera.
                    if(result.contents==null && result.originalIntent?.hasExtra(com.google.zxing.client.android.Intents.Scan.MISSING_CAMERA_PERMISSION)==true) promise.reject("PICKER_UNAVAILABLE","")
                    else promise.resolve(result.contents?.takeIf {it.length<=4096})
                }
            } catch(_:ActivityNotFoundException) {promise.reject("PICKER_UNAVAILABLE","")} catch(failure:Exception) {promise.reject("PICKER_UNAVAILABLE","")}
        }
    }
    @ReactMethod fun revokeDevice(promise:Promise) {queued(promise,"revokeDevice",false,::sessionJson) {owner->session.revoke(owner)}}

    // ---- rpc and subscriptions ----------------------------------------------------------------------------------------------
    @ReactMethod fun rpc(path:String,inputJson:String,mutation:Boolean,promise:Promise) {direct(promise) {session.rpc(path,inputJson,mutation)}}
    @ReactMethod fun subscribe(path:String,inputJson:String,promise:Promise) {direct(promise) {session.subscribe(path,inputJson)}}
    /** 2.0.0-beta.2: an older page of the open conversation ({messages,start,hasMore,revision}); JS checks the revision. */
    @ReactMethod fun olderMessages(subChatId:String,before:Double,limit:Double,promise:Promise) {direct(promise) {
        val page=session.live().olderMessages(subChatId,before.toInt(),limit.toInt())
        obj("messages" to JsonArray(page.messages.map(Views::message)),"start" to JsonPrimitive(page.page.start),"hasMore" to JsonPrimitive(page.page.hasMore),"revision" to JsonPrimitive(page.page.revision)).toString()
    }}
    /** 2.0.0-beta.40: the full text of one tool part of the open conversation ({detail,truncated}); redacted like every detail. */
    @ReactMethod fun toolPart(subChatId:String,messageIndex:Double,partIndex:Double,promise:Promise) {direct(promise) {
        val result=session.live().toolPart(subChatId,messageIndex.toInt(),partIndex.toInt())
        obj("detail" to Views.detail(result.detail),"truncated" to JsonPrimitive(result.truncated)).toString()
    }}
    @ReactMethod fun unsubscribe(id:String,promise:Promise) {direct(promise) {session.unsubscribe(id);null}}

    // ---- chat -------------------------------------------------------------------------------------------------------------
    @ReactMethod fun openHub(promise:Promise) {queuedOpen(promise,"hub","openHub") {owner,cancelled->chat.openHub(owner,cancelled)}}
    @ReactMethod fun openChat(chatId:String,subChatId:String?,documentContextJson:String?,promise:Promise) {
        val context=try {parseContext(documentContextJson)} catch(failure:Throwable) {return promise.reject("INVALID_INPUT","")}
        val sub=subChatId?.takeIf {it.isNotBlank()}
        queuedOpen(promise,"chat:$chatId:${sub ?: ""}:${context?.id ?: ""}","openChat") {owner,cancelled->chat.openChat(owner,chatId,sub,context,cancelled)}
    }
    @ReactMethod fun getChat(promise:Promise) {promise.resolve(chatJson())}
    @ReactMethod fun selectModel(provider:String,model:String,level:String,ultra:Boolean,promise:Promise) {queued(promise,"selectModel",false,::chatJson) {owner->chat.selectModel(owner,provider,model,level.ifEmpty {null},ultra)}}
    @ReactMethod fun send(promise:Promise) {queued(promise,"send",false,::chatJson) {owner->chat.send(owner)}}
    @ReactMethod fun reconnect(promise:Promise) {queued(promise,"reconnect",false,::chatJson) {owner->chat.reconnect(owner)}}
    /** 2.0.0-beta.60: history-only catch-up of the open conversation (no run attach); see ChatSessionOwner.refreshHistory. */
    @ReactMethod fun refreshHistory(promise:Promise) {queued(promise,"refreshHistory",false,::chatJson) {owner->chat.refreshHistory(owner)}}
    @ReactMethod fun pause(promise:Promise) {queued(promise,"pause",false,::chatJson) {owner->chat.pause(owner)}}
    @ReactMethod fun cancelRun(promise:Promise) {queued(promise,"cancelRun",false,::chatJson) {owner->chat.cancel(owner)}}
    @ReactMethod fun editDraft(text:String,promise:Promise) {direct(promise) {chat.editDraft(text);draftJson()}}
    @ReactMethod fun setDraftContext(pageJson:String?,promise:Promise) {direct(promise) {chat.setDraftContext(parseContext(pageJson));draftJson()}}
    @ReactMethod fun deleteDraft(promise:Promise) {direct(promise) {chat.deleteDraft();draftJson()}}
    @ReactMethod fun removeImage(sha256:String,promise:Promise) {direct(promise) {chat.removeImage(sha256);draftJson()}}
    @ReactMethod fun pickChatImage(promise:Promise) {assets.pickChatImage {result->result.fold({promise.resolve(it)},{reject(promise,it)})}}
    // ---- assistant overlay (2.0.0-beta.2) --------------------------------------------------------------------------------------
    @ReactMethod fun assistListen(locale:String,promise:Promise) {assistant.listen(locale);promise.resolve(null)}
    @ReactMethod fun assistStopListening(promise:Promise) {assistant.stop();promise.resolve(null)}
    @ReactMethod fun assistListenWith(options:String,promise:Promise) {assistant.listenWith(options);promise.resolve(null)}
    @ReactMethod fun assistFinishListening(promise:Promise) {assistant.finish();promise.resolve(null)}
    @ReactMethod fun assistScreenContext(promise:Promise) {promise.resolve(assistant.screenContext())}
    @ReactMethod fun assistAttachScreen(promise:Promise) {assistant.attachScreen {code,screenText->if(code==null) promise.resolve(screenText ?: "") else promise.reject(code,"")}}
    @ReactMethod fun assistDiscardScreen(promise:Promise) {assistant.discardScreen();promise.resolve(null)}
    @ReactMethod fun assistOpenGora(target:String,promise:Promise) {UiThreadUtil.runOnUiThread {assistant.openGora(context.currentActivity,target);promise.resolve(null)}}
    @ReactMethod fun openAssistant(promise:Promise) {UiThreadUtil.runOnUiThread {assistant.openAssistant();promise.resolve(null)}}
    @ReactMethod fun assistClose(promise:Promise) {UiThreadUtil.runOnUiThread {assistant.close(context.currentActivity);promise.resolve(null)}}
    @ReactMethod fun takeOpenRequest(promise:Promise) {promise.resolve(assistant.takeOpenRequest())}
    @ReactMethod fun keyguardLocked(promise:Promise) {promise.resolve(assistant.keyguardLocked())}
    @ReactMethod fun dismissKeyguard(promise:Promise) {assistant.dismissKeyguard(context.currentActivity) {promise.resolve(it)}}
    @ReactMethod fun assistSetVoiceTurn(on:Boolean,promise:Promise) {VoiceTurn.set(on);promise.resolve(null)}
    // 2.0.0-beta.16: voice mode also switches the phone to communication audio (echo cancellation with a reference, speaker route).
    @ReactMethod fun assistSetVoiceMode(on:Boolean,promise:Promise) {
        VoiceTurn.setMode(on);com.gora.mobile.native.voice.VoiceAudio.voiceMode(context,on)
        // D44: the screen stays on while voice mode is open.
        UiThreadUtil.runOnUiThread {context.currentActivity?.window?.let {if(on) it.addFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) else it.clearFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)}}
        promise.resolve(null)
    }
    /** D44: `speaker` | `earpiece` | `headset`; the switch «Динамик» / «Телефон» on voice mode's dock. */
    @ReactMethod fun voiceAudioRoute(promise:Promise) {promise.resolve(com.gora.mobile.native.voice.VoiceAudio.route(context))}
    @ReactMethod fun voiceAudioSetRoute(route:String,promise:Promise) {promise.resolve(com.gora.mobile.native.voice.VoiceAudio.setRoute(context,route))}
    // ---- lock-screen assistant (add-locked-assistant-token; native/locked, src/gora/locked.ts) ------------------------------------
    /** {supported, enabled, provisioned, stale, available} — never the token. */
    @ReactMethod fun lockedStatus(promise:Promise) {direct(promise) {runtime.locked.statusJson()}}
    /** Starts a locked turn over the second tunnel; resolves the request key, events arrive as `lockedRun`. */
    @ReactMethod fun lockedAsk(text:String,voice:Boolean,promise:Promise) {direct(promise) {runtime.locked.ask(text,voice)}}
    /** The sheet closed: detach the stream and close the lock-screen tunnel. */
    @ReactMethod fun lockedClose(promise:Promise) {runtime.locked.closeRunner();promise.resolve(null)}
    /** How the overlay was opened: "wake" | "assist" | null; read once. */
    @ReactMethod fun assistTakeLaunch(promise:Promise) {promise.resolve(AssistLaunch.take())}
    @ReactMethod fun appIcon(packageName:String,size:Double,promise:Promise) {direct(promise) {AppIcons.icon(context,packageName,size.toInt())}}

    // ---- spoken answers (2.0.0-beta.8; src/gora/voice.ts) ---------------------------------------------------------------------
    @ReactMethod fun ttsVoices(promise:Promise) {direct(promise) {runtime.speech.voicesJson()}}
    @ReactMethod fun ttsSettings(promise:Promise) {direct(promise) {runtime.speech.settingsJson()}}
    @ReactMethod fun ttsSetSettings(json:String,promise:Promise) {direct(promise) {
        val patch=try {ContractV1.parse(json).objectValue()} catch(_:Exception) {throw IllegalArgumentException()}
        runtime.speech.setSettings(patch);runtime.speech.settingsJson()
    }}
    @ReactMethod fun ttsSpeak(text:String,utteranceId:String,flush:Boolean,promise:Promise) {direct(promise) {runtime.speech.speak(text,utteranceId,flush);null}}
    @ReactMethod fun ttsStop(promise:Promise) {direct(promise) {runtime.speech.stop();null}}
    @ReactMethod fun ttsPreview(voiceId:String,promise:Promise) {direct(promise) {runtime.speech.preview(voiceId);null}}

    // ---- wake word (2.0.0-beta.8) --------------------------------------------------------------------------------------------------
    @ReactMethod fun wakeStatus(promise:Promise) {direct(promise) {WakeWord.statusJson(context)}}
    /** Merges the patch. Turning it on asks for the microphone (and notifications on Android 13+) first; the service starts only with the app visible. */
    @ReactMethod fun wakeSetSettings(json:String,promise:Promise) {
        val patch=try {ContractV1.parse(json).objectValue()} catch(_:Exception) {return promise.reject("INVALID_INPUT","")}
        val enabling=(patch["enabled"] as? JsonPrimitive)?.booleanOrNull==true
        if(!enabling || WakeWord.permissionGranted(context)) return direct(promise) {WakeWord.apply(context,patch)}
        UiThreadUtil.runOnUiThread {
            val activity=context.currentActivity as? PermissionAwareActivity
            if(activity==null || wakeRequest!=null) {direct(promise) {WakeWord.apply(context,patch)};return@runOnUiThread}
            wakeRequest=promise
            val wanted=if(Build.VERSION.SDK_INT>=33) arrayOf(android.Manifest.permission.RECORD_AUDIO,android.Manifest.permission.POST_NOTIFICATIONS) else arrayOf(android.Manifest.permission.RECORD_AUDIO)
            activity.requestPermissions(wanted,REQUEST_WAKE) {code,_,_->
                if(code!=REQUEST_WAKE) return@requestPermissions false
                val pending=wakeRequest;wakeRequest=null
                if(pending!=null) direct(pending) {WakeWord.apply(context,if(WakeWord.permissionGranted(context)) patch else JsonObject(patch+("enabled" to JsonPrimitive(false))))}
                true
            }
        }
    }
    /** Downloads the Vosk model through the tunnel (needs the unlocked session); progress arrives as `wakeStatus`. */
    @ReactMethod fun wakeDownloadModel(promise:Promise) {direct(promise) {WakeWord.startDownload(context);null}}
    /** «Проверить фразу»: TTS-synthesized wake phrase + a negative phrase through the same Vosk grammar/matcher (no microphone needed). */
    @ReactMethod fun wakeSelfTest(promise:Promise) {Thread {try {promise.resolve(WakeSelfTest.run(context))} catch(failure:Throwable) {promise.resolve("""{"ok":false,"error":"${failure.javaClass.simpleName}"}""")}}.start()}

    /** 2.0.0-beta.9: which recognizer the assistant overlay uses ('system' = the phone's, earcons muted; 'gora' = offline Vosk, silent). */
    @ReactMethod fun voiceInputSettings(promise:Promise) {direct(promise) {voiceInputJson()}}
    @ReactMethod fun voiceInputSet(engine:String,promise:Promise) {direct(promise) {VoiceInput.setEngine(context,engine);voiceInputJson()}}
    @ReactMethod fun voiceInputUpdate(json:String,promise:Promise) {direct(promise) {VoiceInput.update(context,kotlinx.serialization.json.Json.parseToJsonElement(json).jsonObject);voiceInputJson()}}
    private fun voiceInputJson():String {
        val system=(android.os.Build.VERSION.SDK_INT>=31&&android.speech.SpeechRecognizer.isOnDeviceRecognitionAvailable(context))||com.gora.mobile.assistant.SpeechServices.delegate(context)!=null
        val server=com.gora.mobile.native.voice.ServerAsr.usable() && (try {session.live();true} catch(_:Exception) {false})
        return """{"engine":"${VoiceInput.engine(context)}","system":$system,"gora":${VoskDictation.ready(context)},"server":$server,"pauseMs":${VoiceInput.pauseMs(context)},"confirm":${VoiceInput.confirm(context)},"bargeIn":"${com.gora.mobile.native.voice.VoiceAudio.bargeSetting(context)}","headset":${com.gora.mobile.native.voice.VoiceAudio.headset(context)}}"""
    }

    @ReactMethod fun attachPickedImage(promise:Promise) {assets.attachPickedImage {code->if(code==null) promise.resolve(chatJson()) else promise.reject(code,"")}}

    // ---- real-life assistant (add-assistant-device-actions) ----------------------------------------------------------------------
    @ReactMethod fun deviceLocationStatus(promise:Promise) {promise.resolve(DeviceContext.statusJson(context))}
    /** Asks for coarse/fine location (system dialog) and resolves the new status; resolves the current one when no activity or a request is open. */
    @ReactMethod fun deviceRequestLocation(promise:Promise) {
        UiThreadUtil.runOnUiThread {
            val activity=context.currentActivity as? PermissionAwareActivity
            if(DeviceContext.permission(context)=="granted" || activity==null || locationRequest!=null) {promise.resolve(DeviceContext.statusJson(context));return@runOnUiThread}
            locationRequest=promise;DeviceContext.markAsked(context)
            activity.requestPermissions(arrayOf(android.Manifest.permission.ACCESS_COARSE_LOCATION,android.Manifest.permission.ACCESS_FINE_LOCATION),REQUEST_LOCATION) {code,_,_->
                if(code!=REQUEST_LOCATION) return@requestPermissions false
                val pending=locationRequest;locationRequest=null
                pending?.resolve(DeviceContext.statusJson(context))
                true
            }
        }
    }
    @ReactMethod fun deviceSetShareLocation(on:Boolean,promise:Promise) {DeviceContext.setShareLocation(context,on);promise.resolve(DeviceContext.statusJson(context))}
    @ReactMethod fun deviceContextPreview(promise:Promise) {direct(promise) {DeviceContext.build(context).toString()}}
    /** Executes one `device_action` tool input ({action,...}); resolves {ok,detail,chip}. */
    @ReactMethod fun deviceAction(json:String,promise:Promise) {direct(promise) {DeviceActions.run(context,context.currentActivity,json).toString()}}
    /** «enabled» | «disabled»: whether the owner enabled Gora's notification access (needed by notifications.recent). */
    @ReactMethod fun notificationAccessStatus(promise:Promise) {promise.resolve(if(GoraNotificationListener.enabled(context)) "enabled" else "disabled")}
    /** Opens Gora's page in Android settings (to grant a permission refused with «don't ask again»); resolves false when nothing handled it. */
    @ReactMethod fun deviceOpenAppSettings(promise:Promise) {
        UiThreadUtil.runOnUiThread {
            try {
                val intent=Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS,android.net.Uri.fromParts("package",context.packageName,null))
                val activity=context.currentActivity
                if(activity!=null) activity.startActivity(intent) else context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                promise.resolve(true)
            } catch(_:ActivityNotFoundException) {promise.resolve(false)}
        }
    }
    @ReactMethod fun notificationsSchedule(feedJson:String,promise:Promise) {direct(promise) {ReminderNotifications.schedule(context,feedJson);null}}
    @ReactMethod fun notificationsStatus(promise:Promise) {direct(promise) {ReminderNotifications.statusJson(context)}}
    @ReactMethod fun notificationsOpenExactSettings(promise:Promise) {
        UiThreadUtil.runOnUiThread {
            try {
                if(Build.VERSION.SDK_INT<31) return@runOnUiThread promise.resolve(false)
                val intent=ReminderNotifications.exactSettingsIntent(context)
                val activity=context.currentActivity
                if(activity!=null) activity.startActivity(intent) else context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                promise.resolve(true)
            } catch(_:ActivityNotFoundException) {promise.resolve(false)}
        }
    }
    /** N6: the system page of Gora's notification categories and sound (Android decides them). Resolves whether the page opened. */
    @ReactMethod fun notificationsOpenChannelSettings(promise:Promise) {
        UiThreadUtil.runOnUiThread {
            try {
                val intent=Intent(android.provider.Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(android.provider.Settings.EXTRA_APP_PACKAGE,context.packageName)
                val activity=context.currentActivity
                if(activity!=null) activity.startActivity(intent) else context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                promise.resolve(true)
            } catch(_:ActivityNotFoundException) {promise.resolve(false)}
        }
    }
    // 2.0.0-beta.41 «Что ждёт вас»: quiet hours (native, default 23:00-08:00), the notification permission, and «a decision notification was tapped».
    @ReactMethod fun waitingQuietGet(promise:Promise) {direct(promise) {com.gora.mobile.native.waiting.WaitingStore.quietJson(context)}}
    @ReactMethod fun waitingQuietSet(enabled:Boolean,startMinute:Double,endMinute:Double,promise:Promise) {
        direct(promise) {
            com.gora.mobile.native.waiting.WaitingStore.setQuiet(context,com.gora.mobile.native.waiting.QuietHours(enabled,startMinute.toInt(),endMinute.toInt()))
            com.gora.mobile.native.waiting.WaitingWatcher.poke()
            com.gora.mobile.native.waiting.WaitingStore.quietJson(context)
        }
    }
    /** Android 13+: asks for POST_NOTIFICATIONS (once per call, no-op when granted); resolves whether notifications are allowed afterwards. */
    @ReactMethod fun waitingRequestNotifications(promise:Promise) {
        val allowed={com.gora.mobile.native.waiting.WaitingNotifications.enabled(context)}
        if(Build.VERSION.SDK_INT<33 || allowed()) return promise.resolve(allowed())
        UiThreadUtil.runOnUiThread {
            val activity=context.currentActivity as? PermissionAwareActivity
            if(activity==null || waitingRequest!=null) {promise.resolve(false);return@runOnUiThread}
            waitingRequest=promise
            activity.requestPermissions(arrayOf(android.Manifest.permission.POST_NOTIFICATIONS),REQUEST_WAITING) {code,_,_->
                if(code!=REQUEST_WAITING) return@requestPermissions false
                val pending=waitingRequest;waitingRequest=null
                pending?.resolve(allowed())
                true
            }
        }
    }
    @ReactMethod fun waitingTakeOpen(promise:Promise) {promise.resolve(com.gora.mobile.native.waiting.WaitingNotifications.takeOpen())}
    // 2.0.0-beta.42 UnifiedPush: «Уведомления, когда Gora закрыта» (state, choosing a distributor app, switching off).
    @ReactMethod fun pushState(promise:Promise) {direct(promise) {com.gora.mobile.native.push.PushRegistration.stateJson(context)}}
    @ReactMethod fun pushChoose(promise:Promise) {
        UiThreadUtil.runOnUiThread {
            val activity=context.currentActivity
            if(activity==null) {promise.resolve(false);return@runOnUiThread}
            try {com.gora.mobile.native.push.PushRegistration.choose(activity) {ok->promise.resolve(ok)}} catch(_:Exception) {promise.resolve(false)}
        }
    }
    @ReactMethod fun pushDisable(promise:Promise) {direct(promise) {com.gora.mobile.native.push.PushRegistration.disable(context.applicationContext as android.app.Application);com.gora.mobile.native.push.PushRegistration.stateJson(context)}}
    @ReactMethod fun notificationsTest(seconds:Double,promise:Promise) {direct(promise) {ReminderNotifications.test(context,seconds.toInt());null}}
    @ReactMethod fun notificationsFlushQueue(promise:Promise) {direct(promise) {ReminderNotifications.flushQueue(context).toDouble()}}
    @ReactMethod fun notificationsAddLocal(itemJson:String,promise:Promise) {direct(promise) {ReminderNotifications.addLocal(context,itemJson)}}
    @ReactMethod fun notificationsRemoveLocal(id:String,promise:Promise) {direct(promise) {ReminderNotifications.removeLocal(context,id);null}}
    /** «reminders» | «calendar» the user opened via a notification tap (read once). */
    @ReactMethod fun takeNotificationOpen(promise:Promise) {promise.resolve(ReminderNotifications.takeOpen())}
    // «Синхронизировать напоминания с телефоном» (calendarsync/CalendarSync.kt); object results are JSON strings.
    @ReactMethod fun calendarSyncStatus(promise:Promise) {direct(promise) {com.gora.mobile.native.calendarsync.CalendarSync.statusJson(context)}}
    @ReactMethod fun calendarSyncCalendars(promise:Promise) {direct(promise) {com.gora.mobile.native.calendarsync.CalendarSync.calendarsJson(context)}}
    @ReactMethod fun calendarSyncCreateCalendar(promise:Promise) {direct(promise) {com.gora.mobile.native.calendarsync.CalendarSync.createOwnCalendar(context).toDouble()}}
    @ReactMethod fun calendarSyncEnable(calendarId:Double,promise:Promise) {direct(promise) {com.gora.mobile.native.calendarsync.CalendarSync.enable(context,calendarId.toLong())}}
    @ReactMethod fun calendarSyncDisable(removeEvents:Boolean,promise:Promise) {direct(promise) {com.gora.mobile.native.calendarsync.CalendarSync.disable(context,removeEvents)}}
    /** reason: "gora" (after a reminders resync) | "manual"; waits for the pass and resolves the status JSON. */
    @ReactMethod fun calendarSyncRun(reason:String,promise:Promise) {direct(promise) {com.gora.mobile.native.calendarsync.CalendarSync.runAndWait(context,com.gora.mobile.native.calendarsync.CalendarSync.SCOPE_FULL,reason.take(40))}}

    // ---- auto-update (update/*, src/gora/update.ts); object results are JSON strings, state changes arrive as `updateState` events ------
    private fun updates() = com.gora.mobile.update.Updates.get(context)
    private fun updateJson() = updates().statusJson(com.gora.mobile.update.Updates.canInstall(context))
    @ReactMethod fun updateStatus(promise:Promise) {direct(promise) {updateJson()}}
    @ReactMethod fun updateCheck(promise:Promise) {updates().check("manual") {code->if(code==null) promise.resolve(updateJson()) else promise.reject(code,"")}}
    @ReactMethod fun updateDownload(promise:Promise) {updates().download {code->if(code==null) promise.resolve(updateJson()) else promise.reject(code,"")}}
    @ReactMethod fun updateCancel(promise:Promise) {updates().cancel();promise.resolve(null)}
    @ReactMethod fun updateInstall(promise:Promise) {direct(promise) {updates().install()?.let {throw ProtocolFailure(it)};updateJson()}}
    @ReactMethod fun updateCanInstall(promise:Promise) {promise.resolve(com.gora.mobile.update.Updates.canInstall(context))}
    /** Android's «Установка неизвестных приложений» page for Gora; resolves false when nothing handled it. */
    @ReactMethod fun updateOpenInstallSettings(promise:Promise) {
        UiThreadUtil.runOnUiThread {
            try {
                val intent=com.gora.mobile.update.Updates.installSettingsIntent(context)
                val activity=context.currentActivity
                if(activity!=null) activity.startActivity(intent) else context.startActivity(intent)
                promise.resolve(true)
            } catch(_:ActivityNotFoundException) {promise.resolve(false)}
        }
    }
    /** {auto?:boolean, wifiOnly?:boolean, channel?:"stable"|"beta"} */
    @ReactMethod fun updateSetPrefs(json:String,promise:Promise) {direct(promise) {
        val d=ContractV1.parse(json).objectValue()
        fun flag(name:String)=(d[name] as? JsonPrimitive)?.booleanOrNull
        updates().setPrefs(flag("auto"),flag("wifiOnly"),d.optionalString("channel"));updateJson()
    }}
    @ReactMethod fun updateSkip(build:Double,promise:Promise) {direct(promise) {updates().skip(build.toLong());updateJson()}}
    @ReactMethod fun updateAck(promise:Promise) {direct(promise) {updates().ackUpdated();null}}

    // ---- home-screen widgets (widgets/GoraWidgets.kt, src/gora/widgets.ts); object results are JSON strings -----------------------
    @ReactMethod fun widgetsPublish(json:String,promise:Promise) {direct(promise) {com.gora.mobile.widgets.WidgetsBridge.publish(context,json);null}}
    @ReactMethod fun widgetsClear(promise:Promise) {direct(promise) {com.gora.mobile.widgets.WidgetsBridge.clear(context);null}}
    @ReactMethod fun widgetsTakePending(promise:Promise) {direct(promise) {com.gora.mobile.widgets.WidgetsBridge.takePending(context)}}
    @ReactMethod fun widgetsRestorePending(json:String,promise:Promise) {direct(promise) {com.gora.mobile.widgets.WidgetsBridge.restorePending(context,json);null}}
    @ReactMethod fun widgetsStatus(promise:Promise) {direct(promise) {com.gora.mobile.widgets.WidgetsBridge.status(context)}}
    @ReactMethod fun widgetsSetShowContent(on:Boolean,promise:Promise) {direct(promise) {com.gora.mobile.widgets.WidgetsBridge.setShowContent(context,on)}}
    @ReactMethod fun widgetsNotify(json:String,promise:Promise) {direct(promise) {com.gora.mobile.widgets.AgentNotifications.post(context,json).toDouble()}}
    /** What a widget tap asked Gora to open ({target,task?,chat?,board?} JSON), read once; also emitted as `widgetOpen`. */
    @ReactMethod fun widgetsTakeOpen(promise:Promise) {promise.resolve(com.gora.mobile.widgets.WidgetsBridge.takeOpen())}
    /** Prompt prefix a widget chip opened the overlay with («Напомни », «Добавь задачу: », «Позвони », «Заметка: »), read once (60 s TTL). */
    @ReactMethod fun assistTakePrefill(promise:Promise) {promise.resolve(com.gora.mobile.widgets.WidgetsBridge.takePrefill())}

    // ---- files ------------------------------------------------------------------------------------------------------------
    @ReactMethod fun pickUpload(spaceId:String,entryId:String?,promise:Promise) {
        assets.pickUpload(spaceId,entryId?.takeIf {it.isNotBlank()}) {result->result.fold({promise.resolve(it)},{reject(promise,it)})}
    }
    @ReactMethod fun uploadPicked(promise:Promise) {
        assets.uploadPicked {assetId,code->if(code==null) promise.resolve(JsonObject(mapOf("assetId" to JsonPrimitive(assetId))).toString()) else promise.reject(code,"")}
    }
    @ReactMethod fun cancelTransfer(promise:Promise) {assets.cancelTransfer();promise.resolve(null)}
    @ReactMethod fun downloadAsset(assetJson:String,promise:Promise) {assets.downloadAsset(assetJson) {ok,code->if(code==null) promise.resolve(ok) else promise.reject(code,"")}}
    @ReactMethod fun fetchAssetImage(id:String,maxBytes:Double,promise:Promise) {direct(promise) {assets.fetchAssetImage(id,maxBytes.toLong())}}
    @ReactMethod fun getAssetInfo(id:String,promise:Promise) {direct(promise) {assets.getAssetInfo(id)}}
    @ReactMethod fun readAssetText(id:String,promise:Promise) {direct(promise) {assets.readAssetText(id)}}
    @ReactMethod fun readArtifactText(id:String,promise:Promise) {direct(promise) {assets.readArtifactText(id)}}

    // ---- «Файлы» (src/gora/files.ts) ----------------------------------------------------------------------------------------
    @ReactMethod fun filesThumb(path:String,size:Double,promise:Promise) {direct(promise) {files.thumb(path,size.toInt())}}
    @ReactMethod fun filesImage(path:String,maxSide:Double,promise:Promise) {direct(promise) {files.image(path,maxSide.toInt())}}
    @ReactMethod fun filesDownload(path:String,promise:Promise) {direct(promise) {files.download(path)}}
    @ReactMethod fun filesOpen(path:String,promise:Promise) {direct(promise) {files.open(path)}}
    // 2.0.0-beta.23 in-app player (native/media): queue items {id,title,artist?,path?|assetId?,mime?}; state arrives as `playerState` events.
    private val player by lazy {com.gora.mobile.native.media.PlayerBridge(context.applicationContext)}
    @ReactMethod fun playerPlay(queueJson:String,startIndex:Double,promise:Promise) {direct(promise) {player.play(queueJson,startIndex.toInt());null}}
    @ReactMethod fun playerCommand(name:String,value:Double,promise:Promise) {direct(promise) {
        when(name) {"toggle"->player.toggle();"pause"->player.pause();"resume"->player.resume();"seek"->player.seekTo(value);"skip"->player.skip(value)
            "next"->player.next();"previous"->player.previous();"jump"->player.jump(value.toInt());"rate"->player.setRate(value);"shuffle"->player.setShuffle(value>0)
            "stop"->player.stop();"voice"->player.voice(value>0);"offline"->player.setOffline(value>0)}
        null}}
    @ReactMethod fun playerRepeat(mode:String,promise:Promise) {direct(promise) {player.setRepeat(mode);null}}
    @ReactMethod fun playerState(promise:Promise) {direct(promise) {player.stateJson()}}
    @ReactMethod fun playerOffline(path:String?,assetId:String?,on:Boolean,promise:Promise) {direct(promise) {player.offlineFor(path,assetId,on);null}}
    @ReactMethod fun pronunciationSet(enabled:Boolean,target:String?,accent:String?,promise:Promise) {com.gora.mobile.native.voice.Pronunciation.set(enabled,target,accent);promise.resolve(null)}
    @ReactMethod fun pronunciationLesson(subChatId:String?,language:String?,promise:Promise) {com.gora.mobile.native.voice.Pronunciation.setLesson(subChatId,language);promise.resolve(null)}
    /**
     * QA builds only (BuildConfig.QA_HOOKS): sends `<app external files>/qa/pronunciation.wav` (pushed by adb) through the same practice
     * request as a spoken utterance and emits the real `pronunciation` result. Published APKs refuse with QA_DISABLED.
     */
    @ReactMethod fun pronunciationQaFile(promise:Promise) {direct(promise) {
        if(!com.gora.mobile.BuildConfig.QA_HOOKS) throw com.gora.mobile.live.ProtocolFailure("QA_DISABLED")
        val file=java.io.File(context.getExternalFilesDir("qa"),"pronunciation.wav")
        if(!file.exists()) throw com.gora.mobile.live.ProtocolFailure("QA_FILE_MISSING")
        val c=runtime.voiceClient() ?: throw com.gora.mobile.live.ProtocolFailure("NOT_CONNECTED")
        val qaTarget=java.io.File(context.getExternalFilesDir("qa"),"target.txt").takeIf {it.exists()}?.readText()?.trim()?.takeIf {it.isNotEmpty()}
        val query=com.gora.mobile.native.voice.Pronunciation.query().ifEmpty {throw com.gora.mobile.live.ProtocolFailure("PRACTICE_OFF")} + ("log" to "0") + (qaTarget?.let {mapOf("target" to it)} ?: emptyMap())
        c.voicePost("voice/transcribe","audio/wav",file.readBytes(),query) {response->
            val body=response.body?.string().orEmpty()
            val json=kotlinx.serialization.json.Json.parseToJsonElement(body).let {it as kotlinx.serialization.json.JsonObject}
            com.gora.mobile.native.voice.Pronunciation.remember((json["pronunciationId"] as? kotlinx.serialization.json.JsonPrimitive)?.content)
            android.util.Log.i("GoraQa","pronunciation ${body.take(3500)}")
            com.gora.mobile.NativeEvents.emit("pronunciation",body)
            body
        }
    }}
    // ---- «Свой голос» (2.0.0-beta.27) ---------------------------------------------------------------------------------------------
    private val clones by lazy {com.gora.mobile.native.voice.VoiceClones(context.applicationContext) {runtime.voiceClient()}}
    @ReactMethod fun cloneRecordStart(promise:Promise) {direct(promise) {clones.start()?.let {throw com.gora.mobile.live.ProtocolFailure(it)};null}}
    @ReactMethod fun cloneRecordStop(promise:Promise) {direct(promise) {clones.stop()}}
    @ReactMethod fun clonePick(promise:Promise) {files.pickAudio {result->result.fold({promise.resolve(it)},{reject(promise,it)})}}
    @ReactMethod fun cloneUpload(path:String,create:Boolean,name:String?,promise:Promise) {direct(promise) {clones.upload(path,create,name)}}
    /** A phrase at a chosen speed (lessons: ▶ медленно). */
    @ReactMethod fun ttsSpeakRate(text:String,utteranceId:String,voice:String,rate:Double,flush:Boolean,promise:Promise) {direct(promise) {runtime.speech.speak(text,utteranceId,flush,voice,rate.toFloat().coerceIn(.5f,1.5f));null}}
    /** QA builds only: the QA hub sub-chat for lessons (`<extFiles>/qa/lesson.txt`), so emulator QA never touches the owner's «English». */
    @ReactMethod fun qaLessonSubChat(promise:Promise) {direct(promise) {
        // QA builds fail closed: no readable QA sub-chat → no lesson at all (never the owner's «English»).
        if(!com.gora.mobile.BuildConfig.QA_HOOKS) null
        else try {java.io.File(context.getExternalFilesDir("qa"),"lesson.txt").readText().trim().takeIf {it.isNotEmpty()}} catch(_:Exception) {null} ?: throw com.gora.mobile.live.ProtocolFailure("QA_LESSON_MISSING")
    }}
    /** GoraVoiceTiming steps that happen in JS (the lesson's late score); a short step name only. */
    @ReactMethod fun voiceTimingMark(step:String,promise:Promise) {com.gora.mobile.live.VoiceTiming.mark(step.take(40).replace(Regex("[^a-z0-9 _-]"),""));promise.resolve(null)}
    @ReactMethod fun ttsSpeakVoice(text:String,utteranceId:String,flush:Boolean,voice:String,promise:Promise) {direct(promise) {runtime.speech.speak(text,utteranceId,flush,voice);null}}
    @ReactMethod fun videoOpen(path:String?,assetId:String?,title:String?,promise:Promise) {direct(promise) {player.openVideo(path,assetId,title);null}}
    @ReactMethod fun filesShare(pathsJson:String,promise:Promise) {direct(promise) {files.share(pathsJson)}}
    @ReactMethod fun filesSaveToDevice(path:String,promise:Promise) {direct(promise) {files.saveToDevice(path)}}
    @ReactMethod fun filesSaveToGallery(path:String,promise:Promise) {direct(promise) {files.saveToGallery(path)}}
    @ReactMethod fun filesPick(source:String,promise:Promise) {files.pick(source) {result->result.fold({promise.resolve(it)},{reject(promise,it)})}}
    @ReactMethod fun filesUpload(dir:String,idsJson:String,promise:Promise) {direct(promise) {files.upload(dir,idsJson);null}}
    @ReactMethod fun filesUploads(promise:Promise) {direct(promise) {files.uploadsJson()}}
    @ReactMethod fun filesUploadRetry(id:String,promise:Promise) {direct(promise) {files.retry(id);null}}
    @ReactMethod fun filesUploadCancel(id:String,promise:Promise) {direct(promise) {files.cancel(id);null}}
    // 2.0.0-beta.38: forget finished rows (persistent queue), folder picker, zip, in-app PDF.
    @ReactMethod fun filesUploadForget(idsJson:String,promise:Promise) {direct(promise) {files.forget(idsJson);null}}
    @ReactMethod fun filesPickFolder(promise:Promise) {files.pickFolder {result->result.fold({promise.resolve(it)},{reject(promise,it)})}}
    @ReactMethod fun filesReleasePicks(idsJson:String,promise:Promise) {direct(promise) {files.releasePicks(idsJson);null}}
    @ReactMethod fun filesZip(pathsJson:String,name:String,action:String,promise:Promise) {direct(promise) {files.zip(pathsJson,name,action)}}
    @ReactMethod fun filesPdfOpen(path:String,promise:Promise) {direct(promise) {files.pdfOpen(path)}}
    @ReactMethod fun filesPdfPage(path:String,index:Double,width:Double,promise:Promise) {direct(promise) {files.pdfPage(path,index.toInt(),width.toInt())}}
    @ReactMethod fun filesPdfClose(path:String,promise:Promise) {direct(promise) {files.pdfClose(path);null}}
    @ReactMethod fun filesSharedIn(promise:Promise) {direct(promise) {files.sharedIn()}}
    @ReactMethod fun filesCloseShare(promise:Promise) {files.closeShare();promise.resolve(null)}
    @ReactMethod fun filesCloseShareKeep(promise:Promise) {files.closeShareKeep();promise.resolve(null)}
    @ReactMethod fun filesSharedText(promise:Promise) {promise.resolve(files.sharedText())}
    @ReactMethod fun noteImage(source:String,promise:Promise) {files.noteImage(source) {result->result.fold({promise.resolve(it)},{reject(promise,it)})}}
    @ReactMethod fun personPhoto(source:String,promise:Promise) {files.personPhoto(source) {result->result.fold({promise.resolve(it)},{reject(promise,it)})}}

    // ---- form drafts --------------------------------------------------------------------------------------------------------
    @ReactMethod fun readFormDraft(key:String,promise:Promise) {direct(promise) {forms.read(key)}}
    @ReactMethod fun writeFormDraft(key:String,draftJson:String,promise:Promise) {direct(promise) {forms.write(key,draftJson);null}}
    @ReactMethod fun eraseFormDraft(key:String,promise:Promise) {direct(promise) {forms.erase(key);null}}

    // ---- misc ---------------------------------------------------------------------------------------------------------------
    @ReactMethod fun copyText(text:String,promise:Promise) {
        UiThreadUtil.runOnUiThread {
            try {
                require(text.length<=500000)    // «Копировать вывод» of the terminal takes up to 10 000 lines; the clipboard itself holds about 1 MB
                context.getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText("Gora",text))
                promise.resolve(true)
            } catch(failure:Exception) {reject(promise,failure)}
        }
    }
    /** B23 «Вставить»: the text on the clipboard (empty when there is none), at most 100 000 characters; Android lets only the app in front read it. */
    @ReactMethod fun readClipboardText(promise:Promise) {
        UiThreadUtil.runOnUiThread {
            try {
                val clip=context.getSystemService(ClipboardManager::class.java).primaryClip
                val text=if(clip!=null && clip.itemCount>0) clip.getItemAt(0).coerceToText(context).toString() else ""
                promise.resolve(text.take(100000))
            } catch(failure:Exception) {reject(promise,failure)}
        }
    }
    @ReactMethod fun share(text:String,promise:Promise) {
        UiThreadUtil.runOnUiThread {
            try {
                require(text.length<=20000)
                val chooser=Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT,text),null)
                val activity=context.currentActivity
                if(activity!=null) activity.startActivity(chooser) else context.startActivity(chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                promise.resolve(true)
            } catch(_:ActivityNotFoundException) {promise.resolve(false)} catch(failure:Exception) {reject(promise,failure)}
        }
    }
    /** Saves the theme and restarts the JS UI so every StyleSheet is rebuilt with the new palette (the owner lives in the Application scope and survives). */
    @ReactMethod fun setThemePreference(value:String,promise:Promise) {
        UiThreadUtil.runOnUiThread {
            try {AppTheme.setPreference(context,value);context.currentActivity?.let {AppTheme.apply(it)};promise.resolve(null);reloadUi()} catch(failure:Exception) {reject(promise,failure)}
        }
    }
    /** The JS palette `bg` for the scheme it resolved: the window behind the status and navigation bars takes it (main window only, never the transparent overlays). */
    @ReactMethod fun setCanvasColor(color:String,dark:Boolean) {
        val parsed=try {android.graphics.Color.parseColor(color)} catch(_:Exception) {return}
        AppTheme.setCanvas(context,dark,parsed)
        UiThreadUtil.runOnUiThread {
            val activity=context.currentActivity as? com.gora.mobile.MainActivity ?: return@runOnUiThread
            if (AppTheme.isDark(activity)==dark) AppTheme.apply(activity)
        }
    }
    @ReactMethod fun reloadUi() {
        UiThreadUtil.runOnUiThread {
            context.currentActivity?.let {AppTheme.apply(it)}
            (context.applicationContext as? ReactApplication)?.reactHost?.reload("theme")
        }
    }
    @ReactMethod fun haptic(kind:String) {
        UiThreadUtil.runOnUiThread {
            val view=context.currentActivity?.window?.decorView ?: return@runOnUiThread
            val sdk=Build.VERSION.SDK_INT
            val constant=when(kind) {
                "confirm"->if(sdk>=30) HapticFeedbackConstants.CONFIRM else HapticFeedbackConstants.KEYBOARD_TAP
                "toggle"->if(sdk>=34) HapticFeedbackConstants.TOGGLE_ON else HapticFeedbackConstants.CLOCK_TICK
                "reject"->if(sdk>=30) HapticFeedbackConstants.REJECT else HapticFeedbackConstants.LONG_PRESS
                "longPress"->HapticFeedbackConstants.LONG_PRESS
                else->return@runOnUiThread
            }
            view.performHapticFeedback(constant)
        }
    }
    /** N4: `FLAG_SECURE` on while a screen shows a secret; JS counts the screens and calls this only on 0↔1. */
    @ReactMethod fun setSecureScreen(enabled:Boolean,promise:Promise) {
        UiThreadUtil.runOnUiThread {
            try {
                context.currentActivity?.window?.let {SecureScreen.request(it,enabled)}
                promise.resolve(null)
            } catch(failure:Exception) {reject(promise,failure)}
        }
    }
    // ---- «Превью»: the loopback proxy and the full-screen mode (area B, B05/B10) -------------------------------------------------
    @ReactMethod fun previewProxyOpen(promise:Promise) {direct(promise) {preview.open()}}
    @ReactMethod fun previewProxyClose(promise:Promise) {preview.close();promise.resolve(null)}
    /** B08 «Очистить данные сайта»: cookies and web storage of the WebViews of the app (only the preview has one). */
    @ReactMethod fun previewClearData(promise:Promise) {
        UiThreadUtil.runOnUiThread {
            try {preview.clearSiteData(promise);} catch(failure:Exception) {reject(promise,failure)}
        }
    }
    /** B08 «Снимок»: the preview window as a PNG pick (JSON of Picked) for the chat composer. */
    @ReactMethod fun previewSnapshot(promise:Promise) {
        UiThreadUtil.runOnUiThread {
            try {
                val bitmap=preview.snapshot(context.currentActivity)
                io.execute {try {promise.resolve(files.pickSnapshot(bitmap))} catch(failure:Exception) {reject(promise,failure)}}
            } catch(failure:Exception) {reject(promise,failure)}
        }
    }
    @ReactMethod fun setOrientationMode(mode:String,promise:Promise) {
        UiThreadUtil.runOnUiThread {
            try {preview.orientation(context.currentActivity,mode);promise.resolve(null)} catch(failure:Exception) {reject(promise,failure)}
        }
    }
    @ReactMethod fun setImmersive(enabled:Boolean,promise:Promise) {
        UiThreadUtil.runOnUiThread {
            try {preview.immersive(context.currentActivity,enabled);promise.resolve(null)} catch(failure:Exception) {reject(promise,failure)}
        }
    }
    /** N2: the loopback receiver of the MCP sign-in (127.0.0.1:21321). Rejects PORT_BUSY when another app holds the port. */
    @Volatile private var oauthLoopback:OAuthLoopback?=null
    @ReactMethod fun oauthLoopbackStart(promise:Promise) {
        io.execute {
            val fresh=OAuthLoopback()
            try {
                oauthLoopback?.stop()
                fresh.start(); oauthLoopback=fresh
                promise.resolve(true)
            } catch(failure:java.net.BindException) {promise.reject("PORT_BUSY","")}
            catch(failure:Throwable) {promise.reject("RPC_ERROR","")}
        }
    }
    /** Waits for the browser's return: `{code,state,error}` as JSON, or null on timeout or [oauthLoopbackStop]. */
    @ReactMethod fun oauthLoopbackWait(timeoutMs:Double,promise:Promise) {
        val loopback=oauthLoopback
        if(loopback==null) {promise.resolve(null); return}
        io.execute {
            try {
                val callback=loopback.await(timeoutMs.toLong().coerceIn(1000L,600_000L))
                promise.resolve(callback?.let {org.json.JSONObject().put("code",it.code ?: org.json.JSONObject.NULL).put("state",it.state ?: org.json.JSONObject.NULL).put("error",it.error ?: org.json.JSONObject.NULL).toString()})
            } catch(failure:Throwable) {promise.resolve(null)}
        }
    }
    @ReactMethod fun oauthLoopbackStop(promise:Promise) {
        oauthLoopback?.stop(); oauthLoopback=null
        promise.resolve(null)
    }
    // NativeEventEmitter on Android requires these two; events are emitted through RCTDeviceEventEmitter directly.
    @ReactMethod fun addListener(eventName:String) {}
    @ReactMethod fun removeListeners(count:Int) {}

    companion object {
        private const val REQUEST_SCAN_QR=0x6a51
        private const val REQUEST_LOCATION=0x6a52
        private const val REQUEST_WAKE=0x6a53
        private const val REQUEST_WAITING=0x6a54
        /** Names of all JS-callable methods except the NativeEventEmitter plumbing; compared with GORA_NATIVE_METHODS by a JVM test. */
        fun exportedMethods():List<String> = GoraNativeModule::class.java.declaredMethods.filter {it.isAnnotationPresent(ReactMethod::class.java)}.map {it.name}
            .filter {it !in setOf("addListener","removeListeners")}.distinct().sorted()
    }
}
