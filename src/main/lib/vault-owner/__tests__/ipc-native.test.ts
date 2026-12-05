import { describe, expect, it } from "vitest"
import { assertVaultOwnerSender } from "../ipc"
import { createVaultPreloadApi } from "../../../../preload/vault"
import { createVaultOwnerNative, recoverySheetPdf } from "../native"

describe("vault owner IPC and native-only secrets", () => {
  it("accepts only the trusted owner main frame", () => {
    const frame = { url: "file:///app/out/renderer/index.html" },
      sender = { id: 12, mainFrame: frame },
      win = { isDestroyed: () => false, webContents: sender } as any
    const opts = { appPath: "/app", packaged: true }
    expect(() =>
      assertVaultOwnerSender({ sender, senderFrame: frame } as any, win, opts),
    ).not.toThrow()
    expect(() =>
      assertVaultOwnerSender(
        { sender, senderFrame: { ...frame } } as any,
        win,
        opts,
      ),
    ).toThrow()
    expect(() =>
      assertVaultOwnerSender(
        { sender: { ...sender, id: 99 }, senderFrame: frame } as any,
        win,
        opts,
      ),
    ).toThrow()
    frame.url = "https://untrusted.example"
    expect(() =>
      assertVaultOwnerSender({ sender, senderFrame: frame } as any, win, opts),
    ).toThrow()
    frame.url = "http://localhost:5173"
    expect(() =>
      assertVaultOwnerSender({ sender, senderFrame: frame } as any, win, {
        ...opts,
        devRendererUrl: frame.url,
      }),
    ).toThrow()
  })
  it("exposes a narrow preload without keys, file paths, raw ipc, or secret entry", async () => {
    const calls: unknown[] = [],
      api = createVaultPreloadApi({
        on: () => {},
        removeListener: () => {},
        invoke: async (...args: unknown[]) => {
          calls.push(args)
          return {}
        },
      } as any)
    expect(Object.keys(api).sort()).toEqual([
      "command",
      "disclose",
      "disclosureRequest",
      "getState",
      "onPurge",
      "preview",
      "search",
    ])
    await api.command({ action: "unlock" })
    expect(calls).toEqual([["vault-owner:command", { action: "unlock" }]])
  })
  it("collects and confirms a password only through the native runner", async () => {
    const scripts: string[] = []
    const native = createVaultOwnerNative({
      platform: "darwin",
      run: async (script) => {
        scripts.push(script)
        return "owner-only-password"
      },
      dialogs: {} as any,
    })
    expect(await native.secret("create")).toBe("owner-only-password")
    expect(scripts).toHaveLength(2)
    expect(scripts.every((s) => s.includes("hidden answer true"))).toBe(true)
    expect(scripts.join("\n")).not.toContain("owner-only-password")
  })
  it("fails closed without a native secure entry adapter on other platforms", async () => {
    const native = createVaultOwnerNative({
      platform: "linux",
      run: async () => {
        throw new Error("must not run")
      },
      dialogs: {} as any,
    })
    await expect(native.secret("unlock")).rejects.toThrow(/Защищённый ввод/i)
  })
  it("generates a main-only recovery sheet with the exact key and PDF structure", () => {
    const bytes = recoverySheetPdf("GVR1-TEST-RECOVERY-KEY")
    expect(bytes.toString("ascii")).toContain("%PDF-1.4")
    expect(bytes.toString("ascii")).toContain("GVR1-TEST-RECOVERY-KEY")
    expect(bytes.toString("ascii")).toContain("startxref")
  })
})
