package com.gora.mobile.native

import android.app.Activity
import android.content.Context
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

/** System bar insets in dp for the edge-to-edge window (targetSdk 36); consumed by src/app/insets.ts. */
data class InsetsDp(val top:Double,val bottom:Double) {
    fun json()="""{"top":$top,"bottom":$bottom}"""
    fun map():Map<String,Any> = mapOf("top" to top,"bottom" to bottom)
}
object SystemInsets {
    fun toDp(px:Int,density:Float):Double = Math.round(px/density.coerceAtLeast(0.1f)*10.0)/10.0
    /** Live insets from the decor view when attached; otherwise the platform bar sizes from resources; 0/0 without an Activity. */
    fun read(context:Context,activity:Activity?):InsetsDp {
        activity ?: return InsetsDp(0.0,0.0)
        val density=activity.resources.displayMetrics.density
        val root=activity.window?.decorView?.let {ViewCompat.getRootWindowInsets(it)}
        if(root!=null) {
            val bars=root.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            return InsetsDp(toDp(bars.top,density),toDp(bars.bottom,density))
        }
        return InsetsDp(toDp(resource(context,"status_bar_height"),density),toDp(resource(context,"navigation_bar_height"),density))
    }
    private fun resource(context:Context,name:String):Int {
        val id=context.resources.getIdentifier(name,"dimen","android")
        return if(id>0) context.resources.getDimensionPixelSize(id) else 0
    }
}
