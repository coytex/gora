import { describe, expect, it } from "vitest"
import {
  appendBounded,
  extractClaudeOAuthToken,
  extractDeviceCode,
  extractUrls,
  redactSecrets,
  stripAnsi,
} from "../terminal-text"

const AUTH_URL =
  "https://claude.com/cai/oauth/authorize?code=true&client_id=abc&response_type=code&scope=user%3Ainference&state=xyz"

describe("terminal text", () => {
  it("strips ANSI and keeps Ink cursor-forward spaces", () => {
    const raw = "\x1b[1mPaste\x1b[1Ccode\x1b[22m\x1b[1Chere\r\n\x1b]0;title\x07done"
    expect(stripAnsi(raw)).toBe("Paste code here\ndone")
  })

  it("reads OSC 8 hyperlinks once even when the label repeats the URL", () => {
    const raw = `Use the url below\n\x1b]8;id=1;${AUTH_URL}\x1b\\${AUTH_URL}\x1b]8;;\x1b\\\n`
    expect(extractUrls(raw)).toEqual([AUTH_URL])
  })

  it("finds plain URLs and trims trailing punctuation", () => {
    expect(extractUrls("Open https://www.kimi.com/device. Then wait")).toEqual([
      "https://www.kimi.com/device",
    ])
  })

  it("extracts device codes only next to a code label", () => {
    expect(extractDeviceCode("Your user code: WDJB-MJHT\n")).toBe("WDJB-MJHT")
    expect(extractDeviceCode("Enter code ABC123 at the page")).toBe("ABC123")
    expect(extractDeviceCode("Paste code here if prompted >")).toBeNull()
    expect(extractDeviceCode("STATUS: WAITING")).toBeNull()
  })

  it("reads Codex's device-auth one-time code, letters only, on the next line", () => {
    const codex = "1. Open this link in your browser and sign in to your account\n   https://auth.openai.com/codex/device\n\n2. Enter this one-time code \n   ABCD-EFGHI\n\n"
    expect(extractDeviceCode(codex)).toBe("ABCD-EFGHI")
    expect(extractDeviceCode("2. Enter this one-time code (expires in 15 minutes)\n   QWERTYUI\n")).toBe("QWERTYUI")
    expect(extractDeviceCode("device code login is not enabled for this Codex server")).toBeNull()
    expect(extractUrls(codex)).toEqual(["https://auth.openai.com/codex/device"])
  })

  it("redacts tokens and API keys a CLI echoes", () => {
    const token = `sk-ant-oat01-${"a1B2_c3-".repeat(12)}`
    const text = `Your OAuth token (valid for 1 year):\n\n${token}\n\nStore it. Key sk-proj-ABCDEFGHIJKLMNOPQRSTUVWXYZ012345 too; sk-short stays.`
    const redacted = redactSecrets(text)
    expect(redacted).not.toContain(token)
    expect(redacted).toContain("Your OAuth token (valid for 1 year):\n\nsk-ant-…[redacted]\n\nStore it.")
    expect(redacted).toContain("Key sk-proj…[redacted] too; sk-short stays.")
    expect(redactSecrets("no secrets here")).toBe("no secrets here")
  })

  it("extracts the long-lived Claude token without trailing text", () => {
    const token = `sk-ant-oat01-${"a1B2_c3-".repeat(12)}`
    const text = `Your OAuth token (valid for 1 year):\n\n${token}\n\nStore this token securely.`
    expect(extractClaudeOAuthToken(text)).toBe(token)
    expect(extractClaudeOAuthToken("no token here")).toBeNull()
  })

  it("bounds the log to its tail", () => {
    expect(appendBounded("abc", "def", 4)).toBe("cdef")
  })
})
