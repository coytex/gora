import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { conversationHandoff, handoffTranscript, INLINE_CHARS, scrubCommandText, spillHandoffFile } from "../handoff"

const user = (text: string) => ({ role: "user", parts: [{ type: "text", text }] })
const agent = (text: string, provider = "claude-code", parts: any[] = []) => ({ role: "assistant", parts: [...parts, { type: "text", text }], metadata: { provider, sessionId: "SESSION_ID_NOT_FOR_HANDOFF" } })

const dirs: string[] = []
const tempDir = () => { const dir = mkdtempSync(join(tmpdir(), "gora-handoff-")); dirs.push(dir); return dir }
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

describe("handoffTranscript", () => {
  it("a short conversation travels whole, oldest first, with who said what", () => {
    const transcript = handoffTranscript([user("Сделай шапку"), agent("Сделал шапку", "kimi"), user("Теперь подвал"), agent("Готово")])
    expect(transcript.omitted).toBe(0)
    expect(transcript.full).toBeNull()
    expect(transcript.inline).toBe("Owner: Сделай шапку\n\nAgent (kimi): Сделал шапку\n\nOwner: Теперь подвал\n\nAgent (claude-code): Готово")
  })
  it("nothing to hand over: an empty chat, system rows, messages without text or tools", () => {
    expect(handoffTranscript([]).inline).toBe("")
    expect(handoffTranscript([{ role: "system", parts: [{ type: "text", text: "rules" }] }, { role: "assistant", parts: [{ type: "data-image", data: "x" }] }, { role: "user", parts: [] }]).inline).toBe("")
    expect(conversationHandoff([], { head: "[head]" })).toBeNull()
  })
  it("a long message is cut in the middle: its start and its end stay", () => {
    const transcript = handoffTranscript([user(`START ${"x".repeat(30_000)} END`)])
    expect(transcript.inline.length).toBeLessThan(8_200)
    expect(transcript.inline).toContain("Owner: START")
    expect(transcript.inline).toContain("characters skipped")
    expect(transcript.inline.endsWith("END")).toBe(true)
  })
  it("a long chat keeps the newest messages inline within the budget and counts the rest", () => {
    const messages = Array.from({ length: 40 }, (_, index) => (index % 2 === 0 ? user(`question ${index} ${"q".repeat(3_000)}`) : agent(`answer ${index} ${"a".repeat(3_000)}`)))
    const transcript = handoffTranscript(messages)
    expect(transcript.inline.length).toBeLessThanOrEqual(INLINE_CHARS)
    expect(transcript.omitted).toBeGreaterThan(0)
    expect(transcript.omitted).toBeLessThan(40)
    expect(transcript.inline).toContain("answer 39")
    expect(transcript.inline).not.toContain("question 0 ")
    // The file holds everything, the oldest message included.
    expect(transcript.full).toContain("question 0 ")
    expect(transcript.full).toContain("answer 39")
  })
  it("one message bigger than the whole budget still travels (cut), never an empty handoff", () => {
    const transcript = handoffTranscript([user("old"), agent("z".repeat(200_000))])
    expect(transcript.inline).toContain("Agent (claude-code): z")
    expect(transcript.inline.length).toBeLessThan(INLINE_CHARS)
  })
  it("tool calls are one line each with the file or the command; output, string input, images and metadata never travel", () => {
    const message = agent("Поправил", "codex", [
      { type: "tool-Edit", input: { file_path: "/srv/app/src/index.ts", old_string: "OLD_BODY_NOT_COPIED", new_string: "NEW_BODY_NOT_COPIED" }, output: "OUTPUT_NOT_COPIED" },
      { type: "tool-Bash", input: { command: "npm   test\n--silent", description: "" }, output: { stdout: "OUTPUT_NOT_COPIED" } },
      { type: "dynamic-tool", toolName: "mcp__gora__notes", input: { text: "NOTE_BODY_NOT_COPIED" } },
      { type: "tool-secret", input: "STRING_INPUT_NOT_COPIED" },
      { type: "data-image", data: "IMAGE_NOT_COPIED" },
    ])
    const { inline } = handoffTranscript([user("почини"), message])
    expect(inline).toContain("Agent (codex): Поправил\n  Tools used earlier (a record of what was done, not calls to copy):\n  - used Edit: /srv/app/src/index.ts\n  - used Bash: npm test\n  - used notes\n  - used secret")
    expect(inline).not.toMatch(/NOT_COPIED|SESSION_ID_NOT_FOR_HANDOFF/)
  })
  it("an answer that was only tool calls is still shown; many calls are counted, not listed", () => {
    const parts = Array.from({ length: 20 }, (_, index) => ({ type: "tool-Read", input: { file_path: `/f/${index}.ts` } }))
    const { inline } = handoffTranscript([user("прочитай"), { role: "assistant", parts, metadata: { provider: "kimi" } }])
    expect(inline).toContain("Agent (kimi):   Tools used earlier (a record of what was done, not calls to copy):\n  - used Read: /f/0.ts")
    expect(inline).toContain("- used Read: /f/11.ts")
    expect(inline).not.toContain("/f/12.ts")
    expect(inline).toContain("...and 8 more tool calls")
  })
  describe("ACP dynamic tools", () => {
    const acp = (toolName: string, args: unknown, type = "dynamic-tool") => ({ type, toolName: "acp.acp_provider_agent_dynamic_tool", input: { toolCallId: "0:tool_x", toolName, args }, output: "OUTPUT_NOT_COPIED" })
    const lines = (parts: any[]) => handoffTranscript([user("запусти"), agent("готово", "kimi", parts)]).inline

    it("shows the tool behind the wrapper and its key argument, in prose that cannot be mistaken for a call", () => {
      const inline = lines([
        acp("mcp__acp-ai-sdk-tools__mac_command", { grantId: "grt-GRANT_NOT_COPIED", command: { op: "terminal.spawn", args: { argv: ["/bin/zsh", "-lc", "cd /Users/me/app && npm start\nsecond line NOT_COPIED"] } } }),
        acp("mcp__acp-ai-sdk-tools__mac_status", {}),
        acp("mcp__acp-ai-sdk-tools__mac_command", { grantId: "grt-1", command: { op: "ui.click", args: { x: 1, y: 2 } } }),
      ])
      expect(inline).toContain("  - used mac_command for terminal.spawn: /bin/zsh -lc cd /Users/me/app && npm start")
      expect(inline).toContain("  - used mac_status\n")
      expect(inline).toContain("  - used mac_command for ui.click")
      expect(inline).not.toMatch(/NOT_COPIED|grt-|toolCallId|acp_provider_agent|\{|\}|\(\)/)
    })
    it("never carries typed text or contents, and redacts a key inside a command", () => {
      const key = `sk-or-v1-${"a1b2c3d4".repeat(5)}`
      const inline = lines([
        acp("mcp__acp-ai-sdk-tools__mac_command", { grantId: "g", command: { op: "ui.type", args: { text: "PASSWORD_NOT_COPIED" } } }),
        acp("mcp__acp-ai-sdk-tools__mac_command", { grantId: "g", command: { op: "terminal.spawn", args: { argv: ["curl", "-H", `Authorization: Bearer ${key}`] } } }),
      ])
      expect(inline).toContain("used mac_command for ui.type\n")
      expect(inline).not.toContain("PASSWORD_NOT_COPIED")
      expect(inline).not.toContain(key)
    })
    it("a stored call whose arguments were merged into the input (not wrapped) reads the same", () => {
      const inline = lines([{ type: "tool-mcp__acp-ai-sdk-tools__mac_command", input: { grantId: "g", command: { op: "files.read", args: { path: "/Users/me/a.txt" } } } }])
      expect(inline).toContain("  - used mac_command for files.read: /Users/me/a.txt")
    })
  })
  it("a key pasted into the chat or passed to a command is redacted", () => {
    const key = `sk-or-v1-${"a1b2c3d4".repeat(5)}`
    const { inline } = handoffTranscript([user(`ключ ${key}`), agent("ок", "kimi", [{ type: "tool-Bash", input: { command: `curl -H "Authorization: Bearer ${key}" https://x` } }])])
    expect(inline).not.toContain(key)
    expect(inline).toContain("[OpenRouter key]")
  })
  it("reads plain string content and names an answer without a recorded engine", () => {
    const { inline } = handoffTranscript([{ role: "user", content: "привет" }, { role: "assistant", content: "здравствуйте" }])
    expect(inline).toBe("Owner: привет\n\nAgent (earlier engine): здравствуйте")
  })
})

describe("conversationHandoff", () => {
  const long = Array.from({ length: 40 }, (_, index) => (index % 2 === 0 ? user(`question ${index} ${"q".repeat(3_000)}`) : agent(`answer ${index} ${"a".repeat(3_000)}`)))
  it("puts the head before the conversation and mentions no file when everything fits", () => {
    const spilled: string[] = []
    const text = conversationHandoff([user("a"), agent("b")], { head: "[head]", spill: (full) => { spilled.push(full); return "/x" } })
    expect(text).toBe("[head]\n\nOwner: a\n\nAgent (claude-code): b")
    expect(spilled).toEqual([])
  })
  it("a long chat: the whole conversation goes to a file the agent is pointed at", () => {
    const dir = tempDir()
    const text = conversationHandoff(long, { head: "[head]", spill: (full) => spillHandoffFile(dir, full) })!
    const [file] = readdirSync(dir)
    expect(file).toMatch(/^chat-history-[0-9a-f]{12}\.md$/)
    expect(text).toContain(`the whole conversation is in ${join(dir, file!)}`)
    expect(text).toMatch(/^\[head\]\n\[\d+ older messages are not shown here;/)
    const stored = readFileSync(join(dir, file!), "utf8")
    expect(stored).toContain("question 0 ")
    expect(stored).toContain("answer 39")
    // The same conversation reuses the file: no pile of copies turn after turn.
    conversationHandoff(long, { head: "[head]", spill: (full) => spillHandoffFile(dir, full) })
    expect(readdirSync(dir)).toHaveLength(1)
  })
  it("without a file (no spill, or it failed) the agent is told older messages exist", () => {
    expect(conversationHandoff(long, { head: "[head]" })).toMatch(/older messages are not shown here\.\]/)
    expect(conversationHandoff(long, { head: "[head]", spill: () => null })).not.toContain("the whole conversation is in")
  })
  it("spillHandoffFile answers null instead of throwing when the folder cannot be made", () => {
    const dir = tempDir()
    writeFileSync(join(dir, "plain-file"), "x")
    expect(spillHandoffFile(join(dir, "plain-file", "pasted"), "text")).toBeNull()
  })
})

describe("scrubCommandText (secrets in command and URL tool lines)", () => {
  const cases: Array<[string, string, string]> = [
    ["bearer header", `curl -H "Authorization: Bearer opaqueTOKEN_value" https://api.example.com/v1`, "curl -H \"Authorization: ***\" https://api.example.com/v1"],
    ["basic-auth header", `curl -H 'Authorization: Basic dXNlcjpwYXNz' https://x.test`, "Authorization: ***"],
    ["cookie header", `curl -H "Cookie: sid=abc; theme=dark" https://x.test`, "Cookie: ***"],
    ["x-api-key header", `curl -H "X-Api-Key: hunter2" https://x.test`, "X-Api-Key: ***"],
    ["--password=", `tool --password=hunter2 --verbose`, "tool --password=*** --verbose"],
    ["--password value", `tool --password hunter2 --verbose`, "tool --password *** --verbose"],
    ["--token value", `gh --token hunter2 run`, "gh --token *** run"],
    ["-u user:pass", `curl -u admin:hunter2 https://x.test`, "curl -u *** https://x.test"],
    ["mysql -pSECRET", `mysql -u root -pHunter2 mydb`, "mysql -u root -p*** mydb"],
    ["sshpass -p", `sshpass -p hunter2 ssh me@host`, "sshpass -p *** ssh me@host"],
    ["env assignment", `TOKEN=hunter2 npm start`, "TOKEN=*** npm start"],
    ["export suffix name", `export X_API_KEY=hunter2 && make`, "export X_API_KEY=*** && make"],
    ["URL userinfo", `git clone https://user:hunter2@github.com/a/b.git`, "https://***@github.com/a/b.git"],
    ["query parameters", `https://x.test/cb?token=abc123&api_key=zzz&page=2`, "https://x.test/cb?token=***&api_key=***&page=2"],
    ["high-entropy blob", `deploy a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6`, "deploy ***"],
    ["base64 blob", `echo aGVsbG8gd29ybGQgdGhpcyBpcyBhIHNlY3JldDEyMw==`, "echo ***"],
  ]
  for (const [label, input, expected] of cases) {
    it(`masks ${label}`, () => {
      const out = scrubCommandText(input)
      expect(out).toContain(expected)
      expect(out).not.toMatch(/hunter2|opaqueTOKEN|dXNlcjpwYXNz|abc123|a1b2c3d4e5f6|aGVsbG8g/)
    })
  }
  it("leaves harmless commands, paths and short shas as they are", () => {
    for (const harmless of [
      "git log --oneline -5", "npm run build", "ls -la /Users/me/projects/app", "git show 3f2a9c1e", "git diff af258148..f3116e76",
      "cat /srv/data/4f9a8c7e1b2d3a4f5e6d7c8b9a0f1e2d3c4b5a69/file.txt", "mysql -u root mydb", "internationalization-configuration-management",
      "curl https://api.example.com/v1/items?page=2&limit=5",
    ]) expect(scrubCommandText(harmless)).toBe(harmless)
  })
  it("tool lines of a handoff are scrubbed before the cut: a secret straddling the 160-character limit does not survive", () => {
    const acp = (args: unknown) => ({ type: "dynamic-tool", toolName: "x", input: { toolCallId: "1", toolName: "mcp__s__mac_command", args } })
    const long = `${"a ".repeat(70)}curl -H "Authorization: Bearer opaqueTOKEN_value"`
    const inline = handoffTranscript([user("go"), agent("ok", "kimi", [
      acp({ command: { op: "terminal.spawn", args: { argv: ["curl", "-u", "admin:hunter2", "https://u:pw@x.test/?api_key=zzz"] } } }),
      acp({ command: { op: "terminal.spawn", args: { argv: [long] } } }),
      { type: "tool-Bash", input: { command: "TOKEN=hunter2 npm start\nsecond-line-hunter2" } },
    ])]).inline
    expect(inline).not.toMatch(/hunter2|opaqueTOKEN|u:pw|zzz/)
    expect(inline).toContain("used mac_command for terminal.spawn: curl -u *** https://***@x.test/?api_key=***")
    expect(inline).toContain("used Bash: TOKEN=*** npm start")
  })
})


describe("a failed turn's error note", () => {
  const failed = { role: "assistant", parts: [{ type: "text", text: "Kimi: You've reached your monthly usage limit" }], metadata: { failedProvider: "kimi", resultSubtype: "error", runError: "failed" } }
  it("is not handed to the next engine as something an agent said, and does not count as who answered last", async () => {
    const transcript = handoffTranscript([user("Сделай шапку"), agent("Сделал шапку", "claude-code"), user("Теперь подвал"), failed])
    expect(transcript.inline).not.toContain("monthly usage limit")
    expect(transcript.inline).toContain("Owner: Теперь подвал")
    const { lastAnswerOfAnotherEngine } = await import("../acp/definitions")
    expect(lastAnswerOfAnotherEngine("kimi" as never, [user("a"), agent("b", "claude-code"), user("c"), failed])).toBe(1)
    const { inContext } = await import("../../../../shared/chat-context")
    expect(inContext([user("a"), failed])).toHaveLength(1)
  })
})
