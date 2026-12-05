package com.gora.mobile.live

import org.junit.Assert.*
import org.junit.Test

/** 2.0.0-beta.38: the server's Russian tRPC message travels with the code, so the phone shows «Папка «…» уже есть», not a generic text. */
class ServerMessageTest {
    @Test fun ownerMessageKeepsRussianTextOnly() {
        assertEquals("Папка «site» уже есть", ContractV1.ownerMessage("  Папка «site» уже есть "))
        assertNull(ContractV1.ownerMessage("No procedure found on path \"projects.createNew\""))
        assertNull(ContractV1.ownerMessage(""))
        assertNull(ContractV1.ownerMessage("я".repeat(401)))
    }
    @Test fun failedBatchBodyGivesTheMessage() {
        val body="""[{"error":{"json":{"message":"Адрес репозитория не похож на git","code":-32600,"data":{"code":"BAD_REQUEST","httpStatus":400}}}}]"""
        assertEquals("Адрес репозитория не похож на git",ContractV1.errorBodyMessage(body))
        assertNull(ContractV1.errorBodyMessage("<html>502</html>"))
    }
    @Test fun batchErrorsCarryCodeAndDetail() {
        val failure=try {ContractV1.batchResults("""[{"error":{"json":{"message":"Файл изменён в другом месте","code":-32600,"data":{"code":"CONFLICT"}}}}]""",1);null} catch(e:ProtocolFailure) {e}
        assertEquals("CONFLICT",failure!!.code)
        assertEquals("Файл изменён в другом месте",failure.detail)
    }
    @Test fun zipRefusalsMapToWhatHappened() {
        assertEquals("ZIP_UNAVAILABLE",ContractV1.zipFailure(405,"""{"error":"method_not_allowed"}""").code)
        assertEquals("ZIP_UNAVAILABLE",ContractV1.zipFailure(404,"""{"error":"not_found"}""").code)
        val gone=ContractV1.zipFailure(404,"""{"error":"not_found","message":"Не найдено: Документы/old"}""")
        assertEquals("ITEM_NOT_FOUND",gone.code); assertEquals("Не найдено: Документы/old",gone.detail)
        assertEquals("ZIP_INVALID",ContractV1.zipFailure(400,"""{"error":"invalid_request"}""").code)
        assertEquals("Это имя зарезервировано",ContractV1.zipFailure(400,"""{"error":"invalid_name","message":"Это имя зарезервировано"}""").detail)
        assertEquals("HTTP_502",ContractV1.zipFailure(502,"<html>").code)
        assertEquals("UNAUTHORIZED",ContractV1.zipFailure(401,null).code)
    }
    @Test fun aMissingProcedureIsToldApartFromAMissingItem() {
        val missing=try {ContractV1.batchResults("""[{"error":{"json":{"message":"No procedure found on path \"waiting.unhideResults\"","code":-32004,"data":{"code":"NOT_FOUND","httpStatus":404}}}}]""",1);null} catch(e:ProtocolFailure) {e}
        assertEquals(ContractV1.PROCEDURE_MISSING,missing!!.code)
        val gone=try {ContractV1.batchResults("""[{"error":{"json":{"message":"Задача не найдена","code":-32004,"data":{"code":"NOT_FOUND","httpStatus":404}}}}]""",1);null} catch(e:ProtocolFailure) {e}
        assertEquals("NOT_FOUND",gone!!.code)
        assertTrue(ContractV1.procedureMissingText("No procedure found on path a.b"))
        assertFalse(ContractV1.procedureMissingText("Chat not found"))
        assertFalse(ContractV1.procedureMissingText(null))
    }
}
