package com.gora.mobile.native

import org.junit.Assert.*
import org.junit.Test

/** 2.0.0-beta.38 folder upload: names the server refuses (finder/shared-files.ts isOrdinarySharedPath) are skipped before uploading. */
class ReservedNameTest {
    @Test fun serverReservedNamesAreCaught() {
        for(name in listOf("data","Backups","backup","Secret","secrets","vault","vault-staging","profile","runtime",".env",".env.local",".ssh",".gora",".gora-x","app.db","notes.sqlite3","id.pem","cert.p12","x.db-wal"))
            assertTrue(name,PickedFiles.reservedName(name))
    }
    @Test fun ordinaryNamesPass() {
        for(name in listOf("Фото","data.txt","Backups 2024","my-data","report.pdf","database","keys","vaulted",".envrc.txt.bak"))
            assertFalse(name,PickedFiles.reservedName(name))
    }
}
