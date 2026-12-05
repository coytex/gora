package com.gora.mobile.native.locked

import com.gora.mobile.live.BoundIdentity
import com.gora.mobile.live.ContractV1
import com.gora.mobile.live.ProtocolFailure
import com.gora.mobile.live.StreamProjection
import com.gora.mobile.live.ViewerFrame
import com.gora.mobile.live.optionalStringOrNull
import kotlinx.serialization.json.*
import java.time.Instant
import java.time.ZoneId

/** Pure parts of the lock-screen assistant (JVM-tested): provisioning decisions, stream → signals, today's calendar window. */

/** `runtime.lockedAssistant.status()` as parsed; null means the server has no such route (older image). */
data class LockedStatus(val active:Boolean,val tokenId:String?=null,val subChatId:String?=null) {
    companion object {
        fun parse(value:JsonElement):LockedStatus {
            val d=value as? JsonObject ?: throw ProtocolFailure("EXPECTED_OBJECT")
            val active=(d["active"] as? JsonPrimitive)?.booleanOrNull ?: throw ProtocolFailure("INVALID_active")
            return LockedStatus(active,d.optionalStringOrNull("tokenId"),d.optionalStringOrNull("subChatId"))
        }
    }
}

sealed interface LockedPlan {
    /** Credential is current: nothing to do. */
    data object Keep:LockedPlan
    /** Setting off (or nothing to keep): revoke on the server (when [revoke]) and erase locally. */
    data class Disable(val revoke:Boolean):LockedPlan
    /** (Re-)issue the token; [rotateKey] also creates and authorizes a fresh second tunnel key. */
    data class Issue(val rotateKey:Boolean):LockedPlan
}

object LockedPolicy {
    /** Host entries expire 90 days after authorization; rotate a little earlier, while the phone is unlocked and connected. */
    const val KEY_ROTATE_MS=80L*24*3600_000L
    const val MAX_TUNNEL_FAILURES=2
    /** Server codes meaning "this image has no lock-screen tokens" (procedure missing / registry disabled). */
    val UNSUPPORTED=setOf("NOT_FOUND","NOT_IMPLEMENTED","HTTP_404","HTTP_501")

    /**
     * [identity] is the connected device; [status] is null when the route does not exist (caller treats that as unsupported before asking).
     * A record of another server/profile/device (re-pair, switched connection) is rotated: new key + new token.
     */
    fun plan(enabled:Boolean,record:LockedRecord?,identity:BoundIdentity,status:LockedStatus,now:Long,pendingRevoke:Boolean=false):LockedPlan {
        if(!enabled) return if(record!=null || pendingRevoke || status.active) LockedPlan.Disable(revoke=true) else LockedPlan.Keep
        if(record==null || record.identity!=identity) return LockedPlan.Issue(rotateKey=true)
        if(record.keyCreatedAt<=0 || now-record.keyCreatedAt>=KEY_ROTATE_MS || record.tunnelFailures>=MAX_TUNNEL_FAILURES) return LockedPlan.Issue(rotateKey=true)
        if(record.stale || !status.active || status.tokenId!=record.tokenId || status.subChatId!=record.subChatId) return LockedPlan.Issue(rotateKey=false)
        return LockedPlan.Keep
    }

    /** The spoken/written unlock answer of a locked turn (server LOCKED_UNLOCK_REPLY). */
    const val UNLOCK_REPLY="Разблокируйте телефон, чтобы продолжить"
    private val DEVICE_ACTION=Regex("(^|__)device_action$")
    private val REQUEST_UNLOCK=Regex("(^|__)request_unlock$")
    /**
     * The only `device_action` names a locked turn may run on the phone (server LOCKED_DEVICE_ACTIONS, same list): everything else
     * (notifications.recent, camera.capture, sms.send, open_app, ...) needs an unlock. The phone enforces this itself BEFORE it runs
     * anything: the server's own refusal arrives after the tool input, i.e. too late.
     */
    val LOCKED_DEVICE_ACTIONS=setOf(
        "phone.call","contacts.search","alarms.list","alarms.set","alarms.dismiss","alarms.delete","timers.set","timers.cancel",
        "flashlight","dnd","media.control","volume.set","navigation.start","maps.search","device.status","calendar.device.list")
    private val ACTION_ALIASES=mapOf("set_alarm" to "alarms.set","set_timer" to "timers.set","dismiss_alarm" to "alarms.dismiss")
    fun canonicalAction(raw:String?):String=raw.orEmpty().let {ACTION_ALIASES[it] ?: it}
    /** A missing or unknown action is not allowed. */
    fun lockedActionAllowed(raw:String?):Boolean=canonicalAction(raw) in LOCKED_DEVICE_ACTIONS
    fun isDeviceAction(toolName:String?)=toolName!=null && DEVICE_ACTION.containsMatchIn(toolName)
    fun isRequestUnlock(toolName:String?)=toolName!=null && REQUEST_UNLOCK.containsMatchIn(toolName)

    /** `needsUnlock: true` anywhere in a tool output, including MCP text content that carries JSON. */
    fun needsUnlock(value:JsonElement?,depth:Int=0):Boolean {
        if(value==null || depth>6) return false
        return when(value) {
            is JsonObject->(value["needsUnlock"] as? JsonPrimitive)?.booleanOrNull==true || value.values.any {needsUnlock(it,depth+1)}
            is JsonArray->value.any {needsUnlock(it,depth+1)}
            is JsonPrimitive->value.isString && value.content.contains("needsUnlock") && value.content.length<=65_536 &&
                (try {needsUnlock(Json.parseToJsonElement(value.content),depth+1)} catch(_:Exception) {Regex("\"needsUnlock\"\\s*:\\s*true").containsMatchIn(value.content)})
        }
    }

    /** Today in [zone] as [start, start of tomorrow) epoch ms: what `calendar.device.list` may read over the keyguard. */
    fun todayWindow(now:Long,zone:ZoneId):Pair<Long,Long> {
        val day=Instant.ofEpochMilli(now).atZone(zone).toLocalDate()
        return day.atStartOfDay(zone).toInstant().toEpochMilli() to day.plusDays(1).atStartOfDay(zone).toInstant().toEpochMilli()
    }
}

/** What the runner does with one stream event. */
sealed interface LockedSignal {
    data class Text(val text:String):LockedSignal
    /** Execute once: the raw tool input ({action,...}). */
    data class DeviceAction(val toolCallId:String,val input:JsonObject):LockedSignal
    data class Unlock(val reason:String):LockedSignal
    data class Failed(val code:String):LockedSignal
    data object Finished:LockedSignal
}

/**
 * runs.attach events of one locked run → [LockedSignal]s. Text goes through the existing [StreamProjection] (same ordering rules
 * as the chat); tool chunks are AI SDK UIMessageChunks (`tool-input-available` {toolCallId, toolName, input}, `tool-output-available`
 * {toolCallId, output}, `tool-output-error`, `error` {errorText}). [executed] is shared across a re-attach so a replayed device_action
 * never runs twice. The unlock marker is reported once.
 */
class LockedStream(val runId:String,private val executed:MutableSet<String> = mutableSetOf()) {
    var projection=StreamProjection(runId);private set
    private val toolNames=HashMap<String,String>()
    var unlocked=false;private set
    var finished=false;private set
    val text get()=projection.text

    /** Throws ProtocolFailure PART_REPLAY_REQUIRED like [StreamProjection.apply]; the caller re-attaches from 0 with a new stream sharing [executed]. */
    fun apply(event:ViewerFrame.Event):List<LockedSignal> {
        val before=projection
        projection=projection.apply(event)
        if(projection===before) return emptyList() // duplicate (seq <= cursor)
        val chunk=event.chunk;val type=chunk.optionalStringOrNull("type") ?: return emptyList()
        val out=mutableListOf<LockedSignal>()
        if(projection.text!=before.text) out+=LockedSignal.Text(projection.text)
        val callId=chunk.optionalStringOrNull("toolCallId")
        chunk.optionalStringOrNull("toolName")?.let {name->if(callId!=null) toolNames[callId]=name}
        val name=callId?.let {toolNames[it]}
        when(type) {
            "tool-input-start","tool-input-available"->{
                if(LockedPolicy.isRequestUnlock(name)) unlock("request_unlock",out)
                else if(type=="tool-input-available" && callId!=null && LockedPolicy.isDeviceAction(name) && executed.add(callId)) {
                    val input=chunk["input"] as? JsonObject
                    if(input!=null) {
                        // Gate before anything runs: a forbidden action is never executed and never reported; the turn continues unlocked.
                        if(LockedPolicy.lockedActionAllowed((input["action"] as? JsonPrimitive)?.contentOrNull)) out+=LockedSignal.DeviceAction(callId,input)
                        else unlock("action_locked",out)
                    }
                }
            }
            "tool-output-available"->if(LockedPolicy.needsUnlock(chunk["output"])) unlock("needs_unlock",out)
            "tool-output-error"->if(ContractV1.lockedUnsupported(chunk.optionalStringOrNull("errorText"))) unlock("locked_unsupported",out)
            "error","auth-error"->{
                if(ContractV1.lockedUnsupported(chunk.optionalStringOrNull("errorText"))) unlock("locked_unsupported",out)
                else out+=LockedSignal.Failed(if(type=="auth-error") "RUN_AUTH_FAILED" else "RUN_FAILED")
            }
            "finish"->{finished=true;out+=LockedSignal.Finished}
        }
        return out
    }
    /** The final answer is the unlock reply itself (the model followed the rule without calling request_unlock). */
    fun answerIsUnlock()=text.trim().trimEnd('.','!').trim()==LockedPolicy.UNLOCK_REPLY
    private fun unlock(reason:String,out:MutableList<LockedSignal>) {if(!unlocked) {unlocked=true;out+=LockedSignal.Unlock(reason)}}
}
