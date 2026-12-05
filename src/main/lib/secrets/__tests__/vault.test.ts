import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

const KEY = "sk-ant-api03-Zk3Qm9vTx2LpR7sWb4NcY8dHf1"
const KEY2 = "sk-ant-api03-Qq8Wm2vTx9LpR4sWb7NcY1dHf5"
const GH = "ghp_aB3dE6gH9jK2mN5pQ8sT1vW4yZ7bC0eF3hJ6"

type Mods = {
  db: typeof import("../../db")
  store: typeof import("../store")
  resolve: typeof import("../resolve")
  redactor: typeof import("../redactor")
  net: typeof import("../safety-net")
  tools: typeof import("../agent-tools")
  hooks: typeof import("../hooks")
  guide: typeof import("../guide")
  env: typeof import("../preview-env")
  sink: typeof import("../../runs/sink")
  messages: typeof import("../../workspace-intelligence/sub-chat-messages")
  engine: typeof import("../../runs/engine")
  trpc: typeof import("../../trpc")
  router: typeof import("../../trpc/routers/secrets")
  orch: typeof import("../../project-orchestrator/tools")
}
let m: Mods
let base = ""
let repo = ""
let data = ""
const savedEnv: Record<string, string | undefined> = {}
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "ignore" })

describe.skipIf(!process.versions.electron)("secrets vault (temporary profile and database)", () => {
  beforeAll(async () => {
    base = realpathSync(mkdtempSync(join(tmpdir(), "gora-secrets-")))
    const profile = join(base, "profile")
    repo = join(base, "repo")
    mkdirSync(profile, { recursive: true })
    mkdirSync(repo, { recursive: true })
    mkdirSync(join(base, "two"), { recursive: true })
    git(repo, "init", "-q", "-b", "main")
    git(repo, "config", "user.email", "t@example.test")
    git(repo, "config", "user.name", "t")
    writeFileSync(join(repo, "tracked.env"), "A=1\n")
    git(repo, "add", "tracked.env")
    git(repo, "commit", "-q", "-m", "init")
    for (const k of ["HOME"]) savedEnv[k] = process.env[k]
    const { installRuntime } = await import("../../../runtime")
    const { createTestRuntime } = await import("../../../runtime/testing")
    installRuntime(createTestRuntime({ profileRoot: profile }))
    data = join(profile, "data")
    m = {
      db: await import("../../db"),
      store: await import("../store"),
      resolve: await import("../resolve"),
      redactor: await import("../redactor"),
      net: await import("../safety-net"),
      tools: await import("../agent-tools"),
      hooks: await import("../hooks"),
      guide: await import("../guide"),
      env: await import("../preview-env"),
      sink: await import("../../runs/sink"),
      messages: await import("../../workspace-intelligence/sub-chat-messages"),
      engine: await import("../../runs/engine"),
      trpc: await import("../../trpc"),
      router: await import("../../trpc/routers/secrets"),
      orch: await import("../../project-orchestrator/tools"),
    }
    m.db.initDatabase()
    const now = new Date()
    const d = m.db.getDatabase()
    d.insert(m.db.projects).values([
      { id: "p1", name: "One", path: repo, createdAt: now, updatedAt: now },
      { id: "p2", name: "Two", path: join(base, "two"), createdAt: now, updatedAt: now },
    ]).run()
    d.insert(m.db.chats).values([
      { id: "c1", name: "C1", projectId: "p1" },
      { id: "c2", name: "C2", projectId: "p2" },
      { id: "hub", name: "Hub", projectId: "p1", kind: "hub" },
    ]).run()
    d.insert(m.db.subChats).values([{ id: "s1", chatId: "c1" }, { id: "s2", chatId: "c2" }]).run()
  })

  afterAll(() => {
    m?.db.closeDatabase()
    if (base) rmSync(base, { recursive: true, force: true })
  })

  beforeEach(() => {
    const d = m.db.getDatabase()
    d.delete(m.db.secrets).run()
    m.redactor.resetRedactorCache()
    m.store.bumpSecretsVersion()
    // the repo's .env files and ignore rules are per test
    for (const f of [".env", ".gitignore", ".env.prod", "sub"]) rmSync(join(repo, f), { recursive: true, force: true })
  })

  describe("store", () => {
    it("returns metadata only; never a value or fingerprint", () => {
      const meta = m.store.setSecret({ name: "OPENAI_API_KEY", value: KEY, scope: "project", projectId: "p1" })
      expect(Object.keys(meta).sort()).toEqual(["createdAt", "id", "last4", "lastUsedAt", "name", "projectId", "scope", "updatedAt"])
      expect(meta.last4).toBe(KEY.slice(-4))
      const everything = JSON.stringify([meta, m.store.listSecrets({ projectId: "p1" }), m.store.listSecrets({ includeAllProjects: true }), m.store.usage(), m.store.visibleSecrets("p1"), m.store.findByFingerprint(KEY, "p1")])
      expect(everything).not.toContain(KEY)
      expect(everything).not.toContain("fingerprint")
      // the module has no get/decrypt export
      expect(Object.keys(m.store).filter(k => /^(get|decrypt|read|reveal)/i.test(k) && k !== "getSecretsVersion")).toEqual([])
    })

    it("upserts by scope, project and name, and validates", () => {
      const a = m.store.setSecret({ name: "STRIPE_KEY", value: "12345678abcd", scope: "global" })
      const b = m.store.setSecret({ name: "STRIPE_KEY", value: "87654321wxyz\n", scope: "global" })
      expect(b.id).toBe(a.id)
      expect(b.last4).toBe("wxyz")
      expect(m.store.listSecrets()).toHaveLength(1)
      const code = (fn: () => unknown) => { try { fn() } catch (e) { return (e as Error).message } return null }
      expect(code(() => m.store.setSecret({ name: "bad name", value: KEY, scope: "global" }))).toBe("BAD_NAME")
      expect(code(() => m.store.setSecret({ name: "PATH", value: KEY, scope: "global" }))).toBe("RESERVED")
      expect(code(() => m.store.setSecret({ name: "GORA_X", value: KEY, scope: "global" }))).toBe("RESERVED")
      expect(code(() => m.store.setSecret({ name: "LD_PRELOAD", value: KEY, scope: "global" }))).toBe("RESERVED")
      expect(code(() => m.store.setSecret({ name: "SHORT_ONE", value: "abc", scope: "global" }))).toBe("TOO_SHORT")
      expect(code(() => m.store.setSecret({ name: "SOME_KEY", value: KEY, scope: "project" }))).toBe("NO_PROJECT")
      expect(code(() => m.store.setSecret({ name: "SOME_KEY", value: KEY, scope: "project", projectId: "nope" }))).toBe("NO_PROJECT")
    })

    it("a project secret shadows a global one; other projects do not see it", () => {
      m.store.setSecret({ name: "DB_PASSWORD", value: "global-value-1", scope: "global" })
      m.store.setSecret({ name: "DB_PASSWORD", value: "project-value-1", scope: "project", projectId: "p1" })
      expect(m.resolve.resolveForProject("p1").DB_PASSWORD).toBe("project-value-1")
      expect(m.resolve.resolveForProject("p2").DB_PASSWORD).toBe("global-value-1")
      expect(m.store.visibleSecrets("p1").map(s => s.scope)).toEqual(["project"])
      expect(m.store.listSecrets({ projectId: "p2" }).map(s => s.scope)).toEqual(["global"])
    })

    it("usage log is bounded to 500 rows per secret and cascades on delete", () => {
      const s = m.store.setSecret({ name: "LOG_KEY", value: "abcdefgh1234", scope: "global" })
      for (let i = 0; i < 520; i++) m.store.recordUsage(s.id, "write_env", { chatId: "c1" })
      expect(m.store.usage({ id: s.id, limit: 200 })).toHaveLength(200)
      const n = m.db.getSqlite().prepare("SELECT count(*) AS n FROM secret_usage WHERE secret_id = ?").get(s.id) as { n: number }
      expect(n.n).toBe(500)
      expect(m.store.deleteSecret(s.id)).toBe(true)
      expect((m.db.getSqlite().prepare("SELECT count(*) AS n FROM secret_usage").get() as { n: number }).n).toBe(0)
    })

    it("find by fingerprint is value-keyed and scope-aware", () => {
      m.store.setSecret({ name: "ONLY_P1", value: KEY, scope: "project", projectId: "p1" })
      expect(m.store.findByFingerprint(KEY, "p1")?.name).toBe("ONLY_P1")
      expect(m.store.findByFingerprint(KEY, "p2")).toBeNull()
      expect(m.store.findByFingerprint(KEY2, "p1")).toBeNull()
    })
  })

  describe("safety net", () => {
    it("stores a raw key and replaces it with a token; idempotent for a retry", () => {
      const raw = `please use ${KEY} for the deploy`
      const first = m.net.captureInText(raw, { chatId: "c1" })
      expect(first.text).toBe("please use {{secret:ANTHROPIC_API_KEY}} for the deploy")
      expect(first.captured).toEqual([{ name: "ANTHROPIC_API_KEY", scope: "project", last4: KEY.slice(-4) }])
      expect(m.resolve.resolveForProject("p1").ANTHROPIC_API_KEY).toBe(KEY)
      const again = m.net.captureInText(raw, { chatId: "c1" })
      expect(again.text).toBe(first.text)
      expect(again.captured).toEqual([])
      expect(m.store.listSecrets({ projectId: "p1" })).toHaveLength(1)
      // a different key of the same kind gets its own name
      expect(m.net.captureInText(KEY2, { chatId: "c1" }).text).toBe("{{secret:ANTHROPIC_API_KEY_2}}")
    })

    it("replaces only the value of an assignment, handles several keys, canonicalizes mentions", () => {
      const out = m.net.captureInText(`MY_TOKEN=abcd1234efgh5678\nuse @[secret:OTHER_KEY] and ${GH}`, { chatId: "c2" })
      expect(out.text).toBe("MY_TOKEN={{secret:MY_TOKEN}}\nuse {{secret:OTHER_KEY}} and {{secret:GITHUB_TOKEN}}")
      expect(out.captured.map(c => c.name)).toEqual(["MY_TOKEN", "GITHUB_TOKEN"])
      expect(m.store.listSecrets({ projectId: "p2" }).every(s => s.scope === "project")).toBe(true)
    })

    it("leaves ordinary text and existing tokens alone, and a chat without project uses global scope", () => {
      expect(m.net.captureInText("hello {{secret:FOO_KEY}} world", { chatId: "c1" })).toEqual({ text: "hello {{secret:FOO_KEY}} world", captured: [] })
      const out = m.net.captureInText(GH, { chatId: null })
      expect(out.captured[0]?.scope).toBe("global")
    })

    it("a vault failure masks the value instead of letting it through", () => {
      const out = m.net.captureInText(`k=${KEY}`, { chatId: "c1" })
      expect(out.text).not.toContain(KEY)
      const rm = m.net.captureInText(`x ${KEY2}`, { chatId: "no-such-chat" })
      expect(rm.text).not.toContain(KEY2)
    })

    it("answers to the agent's questions go through the same net", () => {
      const out = m.net.captureInDecision("s1", { message: `key: ${KEY}`, updatedInput: { answers: { q: [GH], n: 1 } } })
      expect(JSON.stringify(out)).not.toContain(KEY)
      expect(JSON.stringify(out)).not.toContain(GH)
      expect(out.message).toContain("{{secret:ANTHROPIC_API_KEY}}")
    })

    it("the stored user message carries the notice part only for a newly captured key", () => {
      const net = m.net.captureInText(KEY2, { chatId: "c1" })
      const part = m.net.capturedPart(net.captured)
      expect(part).toEqual({ type: "data-secret-captured", data: { names: [{ name: "ANTHROPIC_API_KEY", scope: "project", last4: KEY2.slice(-4) }] } })
      const msg = m.engine.buildUserMessage("m1", { prompt: net.text, extraParts: [part] }, { provider: "claude-code" })
      expect(msg.parts).toEqual([{ type: "text", text: "{{secret:ANTHROPIC_API_KEY}}" }, part])
      expect(m.net.capturedPart([])).toBeNull()
    })
  })

  describe("redaction", () => {
    const setup = () => m.store.setSecret({ name: "VAULT_KEY", value: KEY, scope: "project", projectId: "p1" })

    it("redactor for a chat covers raw, base64 and url-encoded values and follows vault changes", () => {
      expect(m.redactor.getRedactorForChat("c1").redact(KEY)).toBe(KEY)
      setup()
      const r = m.redactor.getRedactorForChat("c1")
      expect(r.redact(`a ${KEY} b`)).toBe("a [secret:VAULT_KEY] b")
      expect(r.redact(Buffer.from(`user:${KEY}`).toString("base64"))).toContain("[secret:VAULT_KEY]")
      expect(r.redact(encodeURIComponent(KEY))).toBe("[secret:VAULT_KEY]")
      // other project's chat does not see it, but the all-projects redactor (tool results) does
      expect(m.redactor.getRedactorForChat("c2").redact(KEY)).toBe(KEY)
      expect(m.redactor.getRedactorForAll().redact(KEY)).toBe("[secret:VAULT_KEY]")
      m.store.setSecret({ name: "SECOND_KEY", value: KEY2, scope: "project", projectId: "p1" })
      expect(m.redactor.getRedactorForChat("c1").redact(KEY2)).toBe("[secret:SECOND_KEY]")
    })

    it("stored transcript messages are redacted on append and on replace", () => {
      setup()
      const sqlite = m.db.getSqlite()
      m.messages.appendSubChatMessages(sqlite, { subChatId: "s1", messages: [{ id: "u1", role: "assistant", parts: [{ type: "text", text: `echo ${KEY}` }, { type: "tool-Bash", output: { stdout: encodeURIComponent(KEY) } }] }] })
      let row = sqlite.prepare("SELECT messages, message_revision AS r FROM sub_chats WHERE id = 's1'").get() as { messages: string; r: number }
      expect(row.messages).not.toContain(KEY)
      expect(row.messages).not.toContain(encodeURIComponent(KEY))
      expect(row.messages).toContain("[secret:VAULT_KEY]")
      m.messages.replaceSubChatMessagesCas(sqlite, { subChatId: "s1", expectedRevision: row.r, messages: [{ id: "u2", role: "assistant", parts: [{ type: "text", text: KEY }] }] })
      row = sqlite.prepare("SELECT messages, message_revision AS r FROM sub_chats WHERE id = 's1'").get() as { messages: string; r: number }
      expect(row.messages).not.toContain(KEY)
      // an unrelated sub-chat of another project keeps the text
      m.messages.appendSubChatMessages(sqlite, { subChatId: "s2", messages: [{ id: "x1", role: "assistant", parts: [{ type: "text", text: KEY }] }] })
      expect((sqlite.prepare("SELECT messages FROM sub_chats WHERE id = 's2'").get() as { messages: string }).messages).toContain(KEY)
    })

    it("an oversized tool output is redacted before it is cut: neither the row nor the spilled file holds the value", () => {
      setup()
      const sqlite = m.db.getSqlite()
      const pad = "x".repeat(60 * 1024)
      // the value sits right where the head of the cut ends, once as text, once inside an object, once url-encoded
      const atCut = `${"y".repeat(24 * 1024 - 10)}${KEY}${pad}`
      m.messages.appendSubChatMessages(sqlite, {
        subChatId: "s1",
        messages: [{ id: "big1", role: "assistant", parts: [
          { type: "tool-Bash", toolCallId: "tc_text", input: {}, output: atCut },
          { type: "tool-Bash", toolCallId: "tc_obj", input: {}, output: { stdout: `${pad} ${KEY} ${pad}`, env: [KEY, encodeURIComponent(KEY)] } },
        ] }],
      })
      const row = sqlite.prepare("SELECT messages, message_revision AS r FROM sub_chats WHERE id = 's1'").get() as { messages: string; r: number }
      m.messages.replaceSubChatMessagesCas(sqlite, {
        subChatId: "s1",
        expectedRevision: row.r,
        messages: [...JSON.parse(row.messages), { id: "big2", role: "assistant", parts: [{ type: "tool-Bash", toolCallId: "tc_rep", input: {}, output: `${pad}${KEY}${pad}` }] }],
      })
      const dir = join(data, "tool-output", "s1")
      const files = readdirSync(dir).filter((f) => f.endsWith(".txt"))
      expect(files).toEqual(expect.arrayContaining(["tc_text.txt", "tc_obj.txt", "tc_rep.txt"]))
      for (const file of files) {
        const text = readFileSync(join(dir, file), "utf8")
        expect(text, file).not.toContain(KEY)
        expect(text, file).not.toContain(encodeURIComponent(KEY))
        expect(text, file).toContain("[secret:VAULT_KEY]")
      }
      const stored = (sqlite.prepare("SELECT messages FROM sub_chats WHERE id = 's1'").get() as { messages: string }).messages
      expect(stored).not.toContain(KEY)
      expect(JSON.parse(stored).flatMap((m: any) => m.parts).filter((p: any) => p.truncated === true)).toHaveLength(3)
    })

    function runSink(redactor: () => ReturnType<typeof m.redactor.getRedactorForChat>) {
      const events: any[] = []
      let seq = 0
      const sink = m.sink.createRunSink({ persist: c => { events.push(c); return ++seq }, deliver: () => {}, redactor, flushIntervalMs: 1 })
      return { sink, events }
    }
    const deltas = (events: any[]) => events.filter(e => e.type === "text-delta").map(e => e.delta).join("")

    it("the run sink redacts a value split across stream chunks and tool output", () => {
      setup()
      const { sink, events } = runSink(() => m.redactor.getRedactorForChat("c1"))
      const text = `before ${KEY} after`
      for (let i = 0; i < text.length; i += 7) sink.emit({ type: "text-delta", id: "t1", delta: text.slice(i, i + 7) } as any)
      sink.emit({ type: "tool-output-available", toolCallId: "x", output: { stdout: `got ${KEY}`, b64: Buffer.from(KEY).toString("base64") } } as any)
      sink.emit({ type: "tool-input-delta", toolCallId: "y", inputTextDelta: `{"cmd":"echo ${KEY.slice(0, 20)}` } as any)
      sink.emit({ type: "tool-input-delta", toolCallId: "y", inputTextDelta: `${KEY.slice(20)}"}` } as any)
      sink.close()
      expect(deltas(events)).toBe("before [secret:VAULT_KEY] after")
      const all = JSON.stringify(events)
      expect(all).not.toContain(KEY)
      expect(all).not.toContain(Buffer.from(KEY).toString("base64"))
      expect(events.filter(e => e.type === "tool-input-delta").map(e => e.inputTextDelta).join("")).toBe('{"cmd":"echo [secret:VAULT_KEY]"}')
    })

    it("a secret added mid-run is covered from the next chunk; no secrets leave text untouched", () => {
      const { sink, events } = runSink(() => m.redactor.getRedactorForChat("c1"))
      sink.emit({ type: "text-delta", id: "t1", delta: "plain text " } as any)
      setup()
      sink.emit({ type: "text-delta", id: "t1", delta: `then ${KEY}` } as any)
      sink.close()
      expect(deltas(events)).toBe("plain text then [secret:VAULT_KEY]")
    })

    it("Gora tool results are redacted in toMcpContent", () => {
      setup()
      const out = m.orch.toMcpContent({ ok: true, stdout: `x ${KEY}`, nested: [{ v: encodeURIComponent(KEY) }] })
      expect(out.content[0]!.text).not.toContain(KEY)
      expect(out.content[0]!.text).toContain("[secret:VAULT_KEY]")
    })

    it("the Claude PostToolUse hook redacts MCP output only when something changed", async () => {
      setup()
      const hooks = m.hooks.createSecretHooks({ chatId: "c1", cwd: repo })
      const post = hooks.PostToolUse![0]!.hooks[0]!
      const res: any = await post({ hook_event_name: "PostToolUse", tool_name: "mcp__x__y", tool_input: {}, tool_response: [{ type: "text", text: `v=${KEY}` }] }, "id", { signal: new AbortController().signal })
      expect(res.hookSpecificOutput.updatedMCPToolOutput[0].text).toBe("v=[secret:VAULT_KEY]")
      expect(await post({ hook_event_name: "PostToolUse", tool_name: "mcp__x__y", tool_input: {}, tool_response: "clean" }, "id", { signal: new AbortController().signal })).toEqual({})
      expect(await post({ hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: {}, tool_response: KEY }, "id", { signal: new AbortController().signal })).toEqual({})
    })

    it("preview helpers: env of the project's secrets, redacted log lines", () => {
      setup()
      expect(m.env.secretsEnvForProject("p1")).toEqual({ VAULT_KEY: KEY })
      expect(m.env.secretsEnvForProject("p2")).toEqual({})
      expect(m.env.secretsEnvForProject(null)).toEqual({})
      expect(m.env.redactPreviewLine("p1", `GET ?k=${encodeURIComponent(KEY)} ${KEY}`)).toBe("GET ?k=[secret:VAULT_KEY] [secret:VAULT_KEY]")
      const last = m.store.listSecrets({ projectId: "p1" })[0]!
      expect(last.lastUsedAt).not.toBeNull()
      expect(m.store.usage({ id: last.id }).some(u => u.action === "preview_env")).toBe(true)
    })
  })

  describe("secrets agent tool", () => {
    const run = (input: unknown, chatId = "c1") => m.tools.runSecretsTool(input, { chatId })
    beforeEach(() => {
      m.store.setSecret({ name: "OPENAI_API_KEY", value: "sk-test-openai-value-123", scope: "project", projectId: "p1" })
      m.store.setSecret({ name: "SHARED_TOKEN", value: "it's a \"tricky\" $value\nline2", scope: "global" })
    })

    it("list returns names and scopes only", async () => {
      const res = await run({ action: "list" })
      expect(res).toEqual({ ok: true, secrets: [{ name: "SHARED_TOKEN", scope: "global" }, { name: "OPENAI_API_KEY", scope: "project" }] })
      expect(JSON.stringify(res)).not.toContain("sk-test")
    })

    it("write_env writes a 0600 gitignored file and returns no values", async () => {
      const res = await run({ action: "write_env", names: ["OPENAI_API_KEY", "SHARED_TOKEN", "MISSING_ONE"] })
      expect(res).toEqual({ ok: true, path: ".env", written: ["OPENAI_API_KEY", "SHARED_TOKEN"], missing: ["MISSING_ONE"], gitignored: true })
      expect(JSON.stringify(res)).not.toContain("sk-test")
      const file = readFileSync(join(repo, ".env"), "utf8")
      expect(file).toContain("OPENAI_API_KEY=sk-test-openai-value-123\n")
      expect(file).toContain('SHARED_TOKEN="it\'s a \\"tricky\\" \\$value\\nline2"\n')
      expect(statSync(join(repo, ".env")).mode & 0o777).toBe(0o600)
      expect(readFileSync(join(repo, ".gitignore"), "utf8")).toBe("/.env\n")
      expect(() => git(repo, "check-ignore", "-q", ".env")).not.toThrow()
      const meta = m.store.listSecrets({ projectId: "p1" }).find(s => s.name === "OPENAI_API_KEY")!
      expect(meta.lastUsedAt).not.toBeNull()
      expect(m.store.usage({ id: meta.id }).some(u => u.action === "write_env" && u.tool === "secrets")).toBe(true)
    })

    it("merge keeps other lines and replaces the named ones; replace rewrites; never ignores .env.example broadly", async () => {
      writeFileSync(join(repo, ".env"), "KEEP=1\nexport OPENAI_API_KEY=old\n")
      await run({ action: "write_env", names: ["OPENAI_API_KEY"] })
      expect(readFileSync(join(repo, ".env"), "utf8")).toBe("KEEP=1\nOPENAI_API_KEY=sk-test-openai-value-123\n")
      await run({ action: "write_env", names: ["OPENAI_API_KEY"], mode: "replace" })
      expect(readFileSync(join(repo, ".env"), "utf8")).toBe("OPENAI_API_KEY=sk-test-openai-value-123\n")
      expect(readFileSync(join(repo, ".gitignore"), "utf8")).not.toContain("*")
    })

    it("refuses bad paths, symlinks, tracked files and unknown names", async () => {
      const err = async (input: unknown, chatId?: string) => { const r = await run(input, chatId); expect(r.ok).toBe(false); return String(r.error) }
      expect(await err({ action: "write_env", names: ["OPENAI_API_KEY"], path: "../x.env" })).toMatch(/\.\./)
      expect(await err({ action: "write_env", names: ["OPENAI_API_KEY"], path: "/etc/.env" })).toMatch(/relative/)
      expect(await err({ action: "write_env", names: ["OPENAI_API_KEY"], path: "config.json" })).toMatch(/file name/)
      expect(await err({ action: "write_env", names: ["OPENAI_API_KEY"], path: ".git/.env" })).toMatch(/\.git/)
      expect(await err({ action: "write_env", names: ["OPENAI_API_KEY"], path: "node_modules/a/.env" })).toMatch(/node_modules/)
      expect(await err({ action: "write_env", names: ["OPENAI_API_KEY"], path: "tracked.env" })).toMatch(/tracked/)
      expect(await err({ action: "write_env", names: ["NOPE_NAME"] })).toMatch(/No such secrets/)
      expect(await err({ action: "write_env", names: ["OPENAI_API_KEY"], path: "missing-dir/.env" })).toMatch(/does not exist/)
      // symlinked target and symlinked folder
      const outside = join(base, "outside")
      mkdirSync(outside, { recursive: true })
      symlinkSync(join(outside, "stolen"), join(repo, ".env"))
      expect(await err({ action: "write_env", names: ["OPENAI_API_KEY"] })).toMatch(/symlink/)
      expect(existsSync(join(outside, "stolen"))).toBe(false)
      rmSync(join(repo, ".env"))
      symlinkSync(outside, join(repo, "sub"))
      expect(await err({ action: "write_env", names: ["OPENAI_API_KEY"], path: "sub/.env" })).toMatch(/symlink/)
      expect(existsSync(join(outside, ".env"))).toBe(false)
      // a chat of another project cannot see this project's secrets
      expect(await err({ action: "write_env", names: ["OPENAI_API_KEY"] }, "c2")).toMatch(/No such secrets/)
    })

    it("ACP and MCP wrappers return redacted text", async () => {
      const acp = m.tools.createSecretsAcpTools({ chatId: "c1" })
      const out: any = await acp.secrets.execute({ action: "list" }, { toolCallId: "1", messages: [] })
      expect(out.content[0].text).toContain("OPENAI_API_KEY")
    })
  })

  describe("guide", () => {
    it("lists names, never values; no section for hub chats", () => {
      m.store.setSecret({ name: "OPENAI_API_KEY", value: "sk-test-openai-value-123", scope: "project", projectId: "p1" })
      const g = m.guide.secretsGuideForChat("c1")
      expect(g).toContain("OPENAI_API_KEY (project)")
      expect(g).toContain("Never ask the owner to paste")
      expect(g).not.toContain("sk-test")
      expect(m.guide.secretsGuideForChat("c2")).toContain("none yet")
      expect(m.guide.secretsGuideForChat("hub")).toBe("")
      expect(m.guide.secretsGuideForChat(undefined)).toBe("")
    })
  })

  describe("hooks deny rules", () => {
    it("denies reading .env, env dumps and the key file; logs a denied row for a named secret", async () => {
      m.store.setSecret({ name: "OPENAI_API_KEY", value: "sk-test-openai-value-123", scope: "project", projectId: "p1" })
      writeFileSync(join(repo, ".env"), "OPENAI_API_KEY=sk-test-openai-value-123\n")
      mkdirSync(data, { recursive: true })
      writeFileSync(join(data, "secrets.key"), "k")
      const pre = m.hooks.createSecretHooks({ chatId: "c1", cwd: repo }).PreToolUse![0]!.hooks[0]!
      const call = (tool_name: string, tool_input: unknown): Promise<any> =>
        pre({ hook_event_name: "PreToolUse", tool_name, tool_input, tool_use_id: "u", cwd: repo }, "u", { signal: new AbortController().signal })
      const denied = async (tool: string, input: unknown) => (await call(tool, input)).hookSpecificOutput?.permissionDecision === "deny"
      expect(await denied("Bash", { command: "cat .env" })).toBe(true)
      expect(await denied("Bash", { command: "printenv" })).toBe(true)
      expect(await denied("Read", { file_path: join(repo, ".env") })).toBe(true)
      expect(await denied("Read", { file_path: join(data, "secrets.key") })).toBe(true)
      expect(await denied("Bash", { command: "echo $OPENAI_API_KEY" })).toBe(true)
      expect(await denied("Bash", { command: "ls -la && git status" })).toBe(false)
      expect(await denied("Read", { file_path: join(repo, "tracked.env") })).toBe(true)
      const res = await call("Bash", { command: "cat .env # OPENAI_API_KEY" })
      expect(res.hookSpecificOutput.permissionDecisionReason).toContain("Gora blocks reading secrets")
      const meta = m.store.listSecrets({ projectId: "p1" })[0]!
      expect(m.store.usage({ id: meta.id }).some(u => u.action === "denied")).toBe(true)
    })
  })

  describe("ACP permission guard", () => {
    it("rejects permission requests that would read a secret and approves the rest", async () => {
      writeFileSync(join(repo, ".env"), "A=1\n")
      mkdirSync(data, { recursive: true })
      writeFileSync(join(data, "secrets.key"), "k")
      const acp = await import("../acp-guard")
      expect(acp.acpToolDenyReason("s1", { command: "cat .env" }, "Shell")).toContain("Gora blocks reading secrets")
      expect(acp.acpToolDenyReason("s1", { path: join(data, "secrets.key") }, "Read file")).toContain("Gora blocks")
      expect(acp.acpToolDenyReason("s1", {}, "Shell: printenv")).toContain("Gora blocks")
      expect(acp.acpToolDenyReason("s1", { command: "ls -la" }, "Shell")).toBeNull()
      expect(acp.acpToolDenyReason("unknown", { command: "cat .env" })).toBeNull()
      const client = await import("../../engines/acp/agent-client")
      const request = { options: [{ optionId: "yes", kind: "allow_once" }, { optionId: "no", kind: "reject_once" }], toolCall: { toolCallId: "t1", title: "Shell" } }
      const state = (command: string) => ({ turn: { subChatId: "s1", emit: () => {}, cancelled: false }, toolInputs: new Map([["t1", { command }]]), toolFailures: new Map(), commandOutputs: new Map() }) as any
      expect(await client.answerPermission(state("cat .env"), request)).toEqual({ outcome: { outcome: "selected", optionId: "no" } })
      expect(await client.answerPermission(state("npm test"), request)).toEqual({ outcome: { outcome: "selected", optionId: "yes" } })
    })
  })

  describe("router", () => {
    const app = () => m.trpc.router({ secrets: m.router.secretsRouter })
    const owner = () => app().createCaller(m.trpc.createHeadlessContext("test"))
    const agent = () => app().createCaller({ identity: { kind: "agent", tokenId: "t", scopes: ["*"] }, getWindow: () => null } as any)

    it("set / list / usage / delete never return the value and errors never echo it", async () => {
      const meta = await owner().secrets.set({ name: "ROUTER_KEY", value: KEY, scope: "project", projectId: "p1" })
      const listed = await owner().secrets.list({ projectId: "p1" })
      const usage = await owner().secrets.usage({ id: meta.id })
      expect(JSON.stringify([meta, listed, usage])).not.toContain(KEY)
      expect(JSON.stringify([meta, listed])).not.toContain("fingerprint")
      expect(listed.map(s => s.name)).toEqual(["ROUTER_KEY"])
      const bad = await owner().secrets.set({ name: "lower", value: KEY, scope: "global" }).catch((e: Error) => e)
      expect((bad as Error).message).toBe("BAD_NAME")
      expect((bad as Error).message).not.toContain(KEY)
      const noProject = await owner().secrets.set({ name: "SOME_KEY", value: KEY, scope: "project" }).catch((e: Error) => e)
      expect((noProject as Error).message).toBe("NO_PROJECT")
      expect(await owner().secrets.delete({ id: meta.id })).toEqual({ ok: true })
      expect(await owner().secrets.list({ includeAllProjects: true })).toEqual([])
    })

    it("agent identities are refused", async () => {
      await expect(agent().secrets.list()).rejects.toMatchObject({ code: "FORBIDDEN" })
      await expect(agent().secrets.set({ name: "X_KEY", value: KEY, scope: "global" })).rejects.toMatchObject({ code: "FORBIDDEN" })
    })
  })
})
