package com.gora.mobile.assistant

import com.facebook.react.BaseReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.module.model.ReactModuleInfo
import com.facebook.react.module.model.ReactModuleInfoProvider

/** Registers NativeModules.GoraVoice (MainApplication adds this package). */
class GoraVoicePackage : BaseReactPackage() {
  override fun getModule(name: String, context: ReactApplicationContext): NativeModule? =
    if (name == "GoraVoice") GoraVoiceModule(context) else null

  override fun getReactModuleInfoProvider() = ReactModuleInfoProvider {
    mapOf("GoraVoice" to ReactModuleInfo("GoraVoice", GoraVoiceModule::class.java.name, false, false, false, false))
  }
}
