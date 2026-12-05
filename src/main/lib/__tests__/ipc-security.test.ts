import { describe, expect, it } from "vitest"
import { isTrustedControlIpcUrl } from "../ipc-security"

const packagedRenderer =
  "/Applications/Gora.app/Contents/Resources/app.asar/out/renderer/index.html"
const projectRenderer = "/Users/me/gora/out/renderer/index.html"
const trustedRendererFilePaths = [packagedRenderer, projectRenderer]

describe("remote control IPC sender policy", () => {
  it("accepts only packaged files and local development renderer origins", () => {
    expect(
      isTrustedControlIpcUrl(`file://${packagedRenderer}`, {
        trustedRendererFilePaths,
      }),
    ).toBe(true)
    expect(
      isTrustedControlIpcUrl(`file://${packagedRenderer}#windowId=main`, {
        trustedRendererFilePaths,
      }),
    ).toBe(true)
    expect(
      isTrustedControlIpcUrl(`file://${projectRenderer}`, {
        trustedRendererFilePaths,
      }),
    ).toBe(true)
    const devRendererUrl = "http://localhost:5173"
    expect(
      isTrustedControlIpcUrl("http://localhost:5173/", { devRendererUrl }),
    ).toBe(true)
    expect(
      isTrustedControlIpcUrl("http://localhost:5173/#/settings", {
        devRendererUrl,
      }),
    ).toBe(true)
    // Packaged builds pass no dev origin: no localhost sender is trusted.
    expect(isTrustedControlIpcUrl("http://localhost:5173/")).toBe(false)
    // Only the exact dev server origin, not any loopback port.
    expect(
      isTrustedControlIpcUrl("http://localhost:8080/", { devRendererUrl }),
    ).toBe(false)
    expect(
      isTrustedControlIpcUrl("https://127.0.0.1:5173/", { devRendererUrl }),
    ).toBe(false)
    expect(
      isTrustedControlIpcUrl("http://evil.example:5173/", {
        devRendererUrl: "http://evil.example:5173",
      }),
    ).toBe(false)

    expect(isTrustedControlIpcUrl("https://companion.example/")).toBe(false)
    expect(isTrustedControlIpcUrl("file:///tmp/untrusted.html")).toBe(false)
    expect(isTrustedControlIpcUrl("data:text/html,hello")).toBe(false)
    expect(isTrustedControlIpcUrl("http://user@localhost:5173/")).toBe(false)
  })

  it("rejects a file URL that only shares the renderer path suffix", () => {
    expect(
      isTrustedControlIpcUrl("file:///tmp/evil/out/renderer/index.html", {
        trustedRendererFilePaths,
      }),
    ).toBe(false)
    expect(
      isTrustedControlIpcUrl(
        "file:///tmp/evil/out/renderer/index.html#windowId=main",
        { trustedRendererFilePaths },
      ),
    ).toBe(false)
    expect(
      isTrustedControlIpcUrl("file:///tmp/evil/out/renderer/index.html"),
    ).toBe(false)
  })
})
