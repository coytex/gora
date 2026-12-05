package com.gora.mobile.native

import org.junit.Assert.*
import org.junit.Test
import java.io.File

/** The Kotlin module must export exactly GORA_NATIVE_METHODS from src/gora/contracts/native.ts (the JS wrapper test checks the other side). */
class GoraNativeModuleContractTest {
    private fun contractMethods():Set<String> {
        val file=generateSequence(File("").absoluteFile) {it.parentFile}.map {File(it,"src/gora/contracts/native.ts")}.first {it.exists()}
        val block=Regex("GORA_NATIVE_METHODS = \\[(.*?)] as const",RegexOption.DOT_MATCHES_ALL).find(file.readText())!!.groupValues[1]
        return Regex("'([A-Za-z]+)'").findAll(block).map {it.groupValues[1]}.toSet()
    }
    @Test fun moduleExportsEveryContractMethodAndNothingElse() {
        val exported=GoraNativeModule.exportedMethods().toSet()
        val contract=contractMethods()
        assertTrue(contract.size>=40)
        assertEquals("missing in Kotlin: ${contract-exported}; extra: ${exported-contract}",contract,exported)
    }
}
