package com.gora.mobile
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.modules.core.DeviceEventManagerModule
object NativeEvents {
    var react: ReactApplicationContext? = null
    fun emit(name: String, data: String) { react?.takeIf { it.hasActiveReactInstance() }?.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)?.emit(name, data) }
}
