export type VaultErrorCode =
  `VAULT_E_${"AUTH_FAIL" | "LENGTH_MISMATCH" | "OBJECT_ID_MISMATCH" | "INCOMPLETE" | "BAD_HEADER" | "WRONG_KEY" | "KDF_BELOW_FLOOR" | "ROLLBACK" | "FORK" | "CHAIN_BROKEN" | "CATALOG_INVALID" | "CAS_CONFLICT" | "STAGING_INCOMPLETE" | "STAGING_EXPIRED" | "RESUME_STATE_INVALID" | "TOO_LARGE" | "LOCKED" | "GRANT_EXPIRED" | "GRANT_MISMATCH" | "QUOTA" | "UNVERIFIED_HEAD" | "UNAVAILABLE"}`
/** Deliberately fixed error text: no filenames, passwords, provider payloads or key bytes. */
export class VaultError extends Error {
  constructor(readonly code: VaultErrorCode) {
    super(code)
    this.name = "VaultError"
  }
}
export function fail(code: VaultErrorCode): never {
  throw new VaultError(code)
}
