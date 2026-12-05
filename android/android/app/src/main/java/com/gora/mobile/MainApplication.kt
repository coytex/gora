package com.gora.mobile

import android.app.Application
import com.facebook.react.PackageList
import com.facebook.react.ReactApplication
import com.facebook.react.ReactHost
import com.facebook.react.ReactNativeApplicationEntryPoint.loadReactNative
import com.facebook.react.defaults.DefaultReactHost.getDefaultReactHost
import com.gora.mobile.assistant.GoraVoicePackage
import com.gora.mobile.native.GoraNativePackage

class MainApplication : Application(), ReactApplication {

  override val reactHost: ReactHost by lazy {
    getDefaultReactHost(
      context = applicationContext,
      packageList =
        PackageList(this).packages.apply {
          add(GoraNativePackage())
          add(GoraVoicePackage())
        },
    )
  }

  override fun onCreate() {
    super.onCreate()
    com.gora.mobile.native.EarconGuard.recover(this)
    loadReactNative(this)
  }
}
