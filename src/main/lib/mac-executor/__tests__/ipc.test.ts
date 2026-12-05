import { describe, expect, it } from "vitest"
import { assertExecutorOwnerSender } from "../ipc"

describe("executor local owner sender", () => {
  const frame = { url: "file:///Applications/Gora.app/Contents/Resources/app.asar/out/renderer/index.html" }
  const wc = { id: 1, mainFrame: frame }, window = { isDestroyed: () => false, webContents: wc } as any
  const options = { appPath: "/Applications/Gora.app/Contents/Resources/app.asar", packaged: true }
  it("accepts only the exact owner main frame, never a webview or isolated browser", () => {
    expect(() => assertExecutorOwnerSender({ sender: wc, senderFrame: frame } as any, window, options)).not.toThrow()
    expect(() => assertExecutorOwnerSender({ sender: { ...wc, id: 2 }, senderFrame: frame } as any, window, options)).toThrow()
    expect(() => assertExecutorOwnerSender({ sender: wc, senderFrame: { ...frame } } as any, window, options)).toThrow()
    expect(() => assertExecutorOwnerSender({ sender: wc, senderFrame: frame } as any, null, options)).toThrow()
  })
  it("does not trust a packaged dev origin or arbitrary file", () => {
    const foreign = { url: "https://example.com" }, sender = { id: 1, mainFrame: foreign }
    expect(() => assertExecutorOwnerSender({ sender, senderFrame: foreign } as any, window, options)).toThrow()
    const dev = { url: "http://localhost:5173" }, devSender = { id: 1, mainFrame: dev }
    expect(() => assertExecutorOwnerSender({ sender: devSender, senderFrame: dev } as any, window, { ...options, devRendererUrl: dev.url })).toThrow()
  })
})
