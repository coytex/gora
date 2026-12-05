package com.gora.mobile.native.locked

import android.app.Activity
import android.app.Application
import android.app.KeyguardManager
import android.util.Log
import com.gora.mobile.NativeEvents
import com.gora.mobile.live.OkHttpGoraClient
import com.gora.mobile.native.AndroidSessionPlatform
import com.gora.mobile.native.DeviceActions
import com.gora.mobile.native.DeviceContext
import com.gora.mobile.native.SessionOwner
import com.gora.mobile.native.WakeWord
import kotlinx.serialization.json.*
import java.util.concurrent.Executors

/**
 * Process-wide lock-screen assistant (owned by OwnerRuntime): provisioning while unlocked ([LockedProvisioner]), the locked runner
 * ([LockedRunner]) and the revoke/erase paths. Logcat tag GoraLocked: plan names and error codes only.
 */
class LockedAssistant(private val app:Application,private val session:SessionOwner) {
    private val log:(String)->Unit={Log.i("GoraLocked",it)}
    private val platform=AndroidSessionPlatform(app)
    private val store=AndroidLockedStore(app)
    private val keys=AndroidLockedKeys()
    private val prefs=AndroidLockedPrefs(app)
    private val provisioner=LockedProvisioner(platform,keys,store,prefs,log,qaSubChat={
        if(!com.gora.mobile.BuildConfig.QA_HOOKS) null
        else try {java.io.File(app.getExternalFilesDir("qa"),"locked.txt").readText().trim().takeIf {it.isNotEmpty()}} catch(_:Exception) {null} ?: throw com.gora.mobile.live.ProtocolFailure("QA_LOCKED_MISSING")
    })
    private val io=Executors.newSingleThreadExecutor {r->Thread(r,"gora-locked-provision").apply {isDaemon=true}}
    /** Set by GoraNativeModule: the activity hosting React (AssistantActivity over the keyguard), for ⚠ confirmations and phone.call. */
    @Volatile var activity:()->Activity?={null}
    private val keyguard get()=app.getSystemService(KeyguardManager::class.java)
    private val runner=LockedRunner(store,keys,provisioner,
        tunnels={config,signer->platform.connectTunnel(config,signer)},
        clients={endpoint,credential,subChatId->OkHttpGoraClient(endpoint,credential,callerKind="agent",lockedSubChatId=subChatId)},
        deviceContext={voice->DeviceContext.buildLocked(app,voice)},
        deviceAction={json->DeviceActions.run(app,activity(),json)},
        keyguardLocked={keyguard?.isKeyguardLocked==true},
        emit={json->NativeEvents.emit("lockedRun",json.toString())},
        log=log)
    private fun enabled()=!WakeWord.settings(app).onlyUnlocked

    init {
        // «Отключить этот телефон»: revoke the lock-screen token with the still-valid device token (revokeDevice kills it too), then erase.
        session.onBeforeRevoke {client->runner.close();provisioner.revokeRemote(client);provisioner.eraseLocal()}
        // Unpair / removed connection: no server call is possible any more; erase both the second key and the token locally.
        session.onForget {runner.close();io.execute {provisioner.eraseLocal()}}
    }

    /** After every unlocked connect (SessionOwner.onConnect, worker thread): re-check status, provision / re-issue / rotate. */
    fun onConnected() {
        val client=session.client ?: return;val config=session.activeConfig
        io.execute {
            // The hook may race a quick lock: only act with the client that is still current.
            if(session.client!==client) return@execute
            provisioner.sync(client,config,enabled())
        }
    }
    /** «Работать на заблокированном экране» toggled. Off: revoke (or remember to) + erase now. On: provision when connected. */
    fun settingChanged(on:Boolean) {
        if(!on) runner.close()
        io.execute {
            val client=session.client
            if(on) {if(client!=null) provisioner.sync(client,session.activeConfig,true)}
            else {provisioner.revokeRemote(client);provisioner.eraseLocal()}
        }
    }
    fun onDeviceUnlocked() {runner.close()}
    fun closeRunner() {runner.close()}
    /** 2.0.0-beta.13 lock-screen voice (server recognizer and neural voice) through the locked token; see LockedRunner.voiceClient. */
    fun voiceClient()=if(enabled()) runner.voiceClient() else null
    fun voiceReady()=enabled() && runner.voiceReady()
    fun ask(text:String,voice:Boolean):String {
        if(!enabled()) throw com.gora.mobile.live.ProtocolFailure("LOCKED_DISABLED")
        return runner.ask(text,voice)
    }
    /** Never the token: whether the sheet may use the locked runner. */
    fun statusJson():String {
        val record=store.load();val on=enabled()
        return buildJsonObject {
            put("supported",provisioner.supported?.let {JsonPrimitive(it)} ?: JsonNull)
            put("enabled",on);put("provisioned",record!=null);put("stale",record?.stale==true)
            put("available",on && record!=null && !record.stale)
        }.toString()
    }
}
