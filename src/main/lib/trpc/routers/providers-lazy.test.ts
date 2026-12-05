import { describe, expect, it, vi } from "vitest"

vi.mock("electron", () => ({
  BrowserWindow: class {},
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(value),
    decryptString: (value: Buffer) => value.toString(),
  },
}))

import { getRuntime } from "../../../runtime"

describe("providers router", () => {
  it("does not resolve the credential file path at import time", async () => {
    // main/index.ts installs the runtime and applies GORA_USER_DATA_DIR after
    // imports are evaluated; reading the profile during import would pin the
    // default profile. No runtime is installed here, so any import-time path
    // lookup would throw "Runtime not installed".
    expect(() => getRuntime()).toThrow("Runtime not installed")
    await expect(import("./providers")).resolves.toBeDefined()
  })
})
