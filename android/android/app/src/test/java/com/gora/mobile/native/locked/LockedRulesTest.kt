package com.gora.mobile.native.locked

import com.gora.mobile.live.BoundIdentity
import com.gora.mobile.live.ViewerFrame
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import java.time.ZoneId
import java.time.ZonedDateTime

private fun chunk(json:String)=Json.parseToJsonElement(json).jsonObject
fun lockedRecord(deviceId:String="device-a",keyCreatedAt:Long=1_000L,stale:Boolean=false,tunnelFailures:Int=0,tokenId:String="t1",subChatId:String="lock")=LockedRecord(
    "gla_"+"x".repeat(43),tokenId,"hub",subChatId,"2026-10-24T00:00:00Z","0123456789abcdef0123456789abcdef","gora.phone.locked.v1.k1",keyCreatedAt,
    "server-a","profile-a",deviceId,"host.invalid",22,"gora-tunnel","SHA256:"+"A".repeat(43),"/srv/hub",null,"agent",stale,tunnelFailures)

class LockedStreamTest {
    private var seq=0L
    private fun LockedStream.feed(json:String)=apply(ViewerFrame.Event(++seq,chunk(json)))

    @Test fun textStreamsThroughTheProjection() {
        val stream=LockedStream("run-1")
        assertEquals(emptyList<LockedSignal>(),stream.feed("""{"type":"text-start","id":"p1"}"""))
        assertEquals(listOf(LockedSignal.Text("Напомню")),stream.feed("""{"type":"text-delta","id":"p1","delta":"Напомню"}"""))
        assertEquals(listOf(LockedSignal.Text("Напомню в 18:00")),stream.feed("""{"type":"text-delta","id":"p1","delta":" в 18:00"}"""))
        assertEquals(listOf<LockedSignal>(LockedSignal.Finished),stream.feed("""{"type":"finish"}"""))
        assertTrue(stream.finished);assertFalse(stream.answerIsUnlock())
    }
    @Test fun deviceActionRunsOncePerToolCallEvenAfterAReplay() {
        val executed=mutableSetOf<String>()
        val stream=LockedStream("run-1",executed)
        assertEquals(emptyList<LockedSignal>(),stream.feed("""{"type":"tool-input-start","toolCallId":"c1","toolName":"mcp__gora-life__device_action"}"""))
        val signals=stream.feed("""{"type":"tool-input-available","toolCallId":"c1","toolName":"mcp__gora-life__device_action","input":{"action":"alarms.list"}}""")
        assertEquals(1,signals.size)
        val action=signals.single() as LockedSignal.DeviceAction
        assertEquals("c1",action.toolCallId);assertEquals("alarms.list",action.input["action"]!!.jsonPrimitive.content)
        seq=0
        val replay=LockedStream("run-1",executed)
        replay.feed("""{"type":"tool-input-start","toolCallId":"c1","toolName":"mcp__gora-life__device_action"}""")
        assertEquals(emptyList<LockedSignal>(),replay.feed("""{"type":"tool-input-available","toolCallId":"c1","toolName":"mcp__gora-life__device_action","input":{"action":"alarms.list"}}"""))
    }
    @Test fun forbiddenActionsNeverReachTheExecutorAndUnlockBeforeAnyServerAnswer() {
        for(action in listOf("notifications.recent","camera.capture","sms.send","open_app","open_url","messengers.open","calendar.device.create","share","email.compose","settings.open","no.such.action")) {
            val stream=LockedStream("run-$action");seq=0
            val signals=stream.feed("""{"type":"tool-input-available","toolCallId":"c1","toolName":"mcp__gora-life__device_action","input":{"action":"$action"}}""")
            assertEquals(action,listOf<LockedSignal>(LockedSignal.Unlock("action_locked")),signals)
            assertTrue(stream.unlocked)
        }
        val noAction=LockedStream("run-x");seq=0
        assertEquals(listOf<LockedSignal>(LockedSignal.Unlock("action_locked")),noAction.feed("""{"type":"tool-input-available","toolCallId":"c1","toolName":"device_action","input":{}}"""))
    }
    @Test fun allowedAndLegacyAliasActionsStillRun() {
        for(action in LockedPolicy.LOCKED_DEVICE_ACTIONS+listOf("set_alarm","set_timer","dismiss_alarm")) {
            val stream=LockedStream("run-$action");seq=0
            val signals=stream.feed("""{"type":"tool-input-available","toolCallId":"c1","toolName":"device_action","input":{"action":"$action"}}""")
            assertEquals(action,1,signals.size);assertTrue(signals.single() is LockedSignal.DeviceAction)
        }
        assertFalse(LockedPolicy.lockedActionAllowed(null))
        assertFalse(LockedPolicy.lockedActionAllowed("Notifications.recent"))
    }
    @Test fun otherToolsAreNotDeviceActions() {
        val stream=LockedStream("run-1")
        assertEquals(emptyList<LockedSignal>(),stream.feed("""{"type":"tool-input-available","toolCallId":"c2","toolName":"mcp__gora-life__reminders","input":{"action":"create"}}"""))
        assertEquals(emptyList<LockedSignal>(),stream.feed("""{"type":"tool-input-available","toolCallId":"c3","toolName":"mcp__x__device_action_extra","input":{"action":"x"}}"""))
    }
    @Test fun requestUnlockIsTheMarkerOnce() {
        val stream=LockedStream("run-1")
        assertEquals(listOf(LockedSignal.Unlock("request_unlock")),stream.feed("""{"type":"tool-input-start","toolCallId":"u1","toolName":"mcp__gora-life__request_unlock"}"""))
        assertEquals(emptyList<LockedSignal>(),stream.feed("""{"type":"tool-input-available","toolCallId":"u1","toolName":"mcp__gora-life__request_unlock","input":{}}"""))
        assertTrue(stream.unlocked)
    }
    @Test fun needsUnlockToolResultIsTheMarkerAlsoInsideMcpText() {
        val stream=LockedStream("run-1")
        stream.feed("""{"type":"tool-input-available","toolCallId":"d1","toolName":"device_action","input":{"action":"alarms.set"}}""")
        val output="""{"type":"tool-output-available","toolCallId":"d1","output":{"content":[{"type":"text","text":"{\"status\":\"needs_unlock\",\"needsUnlock\":true}"}]}}"""
        assertEquals(listOf(LockedSignal.Unlock("needs_unlock")),stream.feed(output))
        assertFalse(LockedPolicy.needsUnlock(chunk("""{"output":{"needsUnlock":false,"ok":true}}""")))
    }
    @Test fun lockedUnsupportedErrorIsTheMarkerOtherErrorsFail() {
        val stream=LockedStream("run-1")
        assertEquals(listOf(LockedSignal.Unlock("locked_unsupported")),stream.feed("""{"type":"error","errorText":"Error: LOCKED_UNSUPPORTED: Разблокируйте телефон, чтобы продолжить"}"""))
        val other=LockedStream("run-2");seq=0
        assertEquals(listOf(LockedSignal.Failed("RUN_FAILED")),other.feed("""{"type":"error","errorText":"boom"}"""))
    }
    @Test fun theUnlockReplyItselfIsRecognised() {
        val stream=LockedStream("run-1")
        stream.feed("""{"type":"text-start","id":"p1"}""");stream.feed("""{"type":"text-delta","id":"p1","delta":"Разблокируйте телефон, чтобы продолжить."}""")
        assertTrue(stream.answerIsUnlock())
    }
    @Test fun duplicateEventsAreIgnored() {
        val stream=LockedStream("run-1")
        stream.apply(ViewerFrame.Event(1,chunk("""{"type":"text-start","id":"p1"}""")))
        stream.apply(ViewerFrame.Event(2,chunk("""{"type":"text-delta","id":"p1","delta":"a"}""")))
        assertEquals(emptyList<LockedSignal>(),stream.apply(ViewerFrame.Event(2,chunk("""{"type":"text-delta","id":"p1","delta":"a"}"""))))
        assertEquals("a",stream.text)
    }
}

class LockedPolicyTest {
    private val identity=BoundIdentity("server-a","profile-a","device-a")
    private val active=LockedStatus(true,"t1","lock")
    private val day=24*3600_000L

    @Test fun nothingYetProvisionsWithAFreshKey() {
        assertEquals(LockedPlan.Issue(rotateKey=true),LockedPolicy.plan(true,null,identity,LockedStatus(false),now=5*day))
    }
    @Test fun currentCredentialIsKept() {
        assertEquals(LockedPlan.Keep,LockedPolicy.plan(true,lockedRecord(keyCreatedAt=day),identity,active,now=2*day))
    }
    @Test fun inactiveOrForeignTokenIsReissuedWithTheSameKey() {
        val record=lockedRecord(keyCreatedAt=day)
        assertEquals(LockedPlan.Issue(false),LockedPolicy.plan(true,record,identity,LockedStatus(false),2*day))
        assertEquals(LockedPlan.Issue(false),LockedPolicy.plan(true,record,identity,LockedStatus(true,"t2","lock"),2*day))
        assertEquals(LockedPlan.Issue(false),LockedPolicy.plan(true,record,identity,LockedStatus(true,"t1","other"),2*day))
        assertEquals(LockedPlan.Issue(false),LockedPolicy.plan(true,lockedRecord(keyCreatedAt=day,stale=true),identity,active,2*day))
    }
    @Test fun rePairOldKeyOrFailingTunnelRotatesBoth() {
        assertEquals(LockedPlan.Issue(true),LockedPolicy.plan(true,lockedRecord(deviceId="device-old",keyCreatedAt=day),identity,active,2*day))
        assertEquals(LockedPlan.Issue(true),LockedPolicy.plan(true,lockedRecord(keyCreatedAt=day),identity,active,day+LockedPolicy.KEY_ROTATE_MS))
        assertEquals(LockedPlan.Issue(true),LockedPolicy.plan(true,lockedRecord(keyCreatedAt=day,tunnelFailures=2),identity,active,2*day))
    }
    @Test fun settingOffRevokesWhateverIsLeft() {
        assertEquals(LockedPlan.Disable(true),LockedPolicy.plan(false,lockedRecord(),identity,LockedStatus(false),day))
        assertEquals(LockedPlan.Disable(true),LockedPolicy.plan(false,null,identity,active,day))
        assertEquals(LockedPlan.Disable(true),LockedPolicy.plan(false,null,identity,LockedStatus(false),day,pendingRevoke=true))
        assertEquals(LockedPlan.Keep,LockedPolicy.plan(false,null,identity,LockedStatus(false),day))
    }
    @Test fun todayWindowIsLocalMidnightToMidnight() {
        val zone=ZoneId.of("Europe/Moscow")
        val now=ZonedDateTime.of(2026,10,24,23,30,0,0,zone).toInstant().toEpochMilli()
        val (from,until)=LockedPolicy.todayWindow(now,zone)
        assertEquals(ZonedDateTime.of(2026,10,24,0,0,0,0,zone).toInstant().toEpochMilli(),from)
        assertEquals(ZonedDateTime.of(2026,10,25,0,0,0,0,zone).toInstant().toEpochMilli(),until)
    }
}

class LockedRecordTest {
    @Test fun roundTripsAndNeverPrintsTheToken() {
        val record=lockedRecord(stale=true,tunnelFailures=1)
        val back=LockedRecord.decode(record.encode())
        assertEquals(record.encode(),back.encode())
        assertEquals("gora-tunnel",back.tunnelConfig.user)
        assertEquals(BoundIdentity("server-a","profile-a","device-a"),back.identity)
        assertFalse(record.toString().contains("gla_"))
        assertEquals("/srv/hub",back.context()!!.cwd)
    }
    @Test fun rejectsAnythingButAGlaToken() {
        val failure=assertThrows(com.gora.mobile.live.ProtocolFailure::class.java) {LockedRecord.decode(lockedRecord().encode().replace("gla_","dev_"))}
        assertEquals("LOCKED_RECORD_INVALID",failure.code)
    }
    @Test fun compactedReplayWithSkippedSeqStreamsTheTextWithoutAGap() {
        val stream=LockedStream("run-1")
        val signals=stream.apply(ViewerFrame.Event(1,chunk("""{"type":"text-start","id":"p1"}"""))) +
            stream.apply(ViewerFrame.Event(9,chunk("""{"type":"text-delta","id":"p1","delta":"Напомню в 18:00"}"""))) +
            stream.apply(ViewerFrame.Event(12,chunk("""{"type":"finish"}""")))
        assertEquals(listOf(LockedSignal.Text("Напомню в 18:00"),LockedSignal.Finished),signals)
        assertEquals(12L,stream.projection.cursor)
    }
}
