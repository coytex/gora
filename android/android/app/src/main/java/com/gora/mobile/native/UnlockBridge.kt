package com.gora.mobile.native

import android.app.Activity
import android.app.KeyguardManager
import android.content.ActivityNotFoundException
import android.content.Context
import com.facebook.react.bridge.UiThreadUtil
import com.gora.mobile.live.ProtocolFailure

/** Device-credential confirmation (screen lock / biometrics) via KeyguardManager. Result(false) = user cancelled. */
class UnlockBridge(private val context:Context,private val router:ActivityResultRouter):DeviceUnlock {
    override fun request(reason:String,result:(Result<Boolean>)->Unit) {
        UiThreadUtil.runOnUiThread {
            val keyguard=context.getSystemService(KeyguardManager::class.java)
            val intent=if(keyguard?.isDeviceSecure==true) keyguard.createConfirmDeviceCredentialIntent("Gora",reason.take(120).ifBlank {"Подтвердите действие"}) else null
            if(intent==null) {result(Result.failure(ProtocolFailure("SECURITY_SETUP_REQUIRED")));return@runOnUiThread}
            try {
                router.launch(intent,REQUEST) {code,_->result(Result.success(code==Activity.RESULT_OK))}
            } catch(_:ActivityNotFoundException) {result(Result.failure(ProtocolFailure("SECURITY_SETUP_REQUIRED")))}
            catch(_:IllegalStateException) {result(Result.failure(ProtocolFailure("BUSY")))}
        }
    }
    companion object {const val REQUEST=7410}
}
