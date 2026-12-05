import { afterEach, beforeEach, expect, it, vi } from "vitest"
// @ts-expect-error Node 24 SQLite fixture
import { DatabaseSync } from "node:sqlite"
import { drizzle } from "drizzle-orm/better-sqlite3"
import * as schema from "../db/schema"

const fixture = vi.hoisted(() => ({ db: null as any }))
vi.mock("../db", async () => ({ ...await import("../db/schema"), getDatabase: () => fixture.db }))
vi.mock("../workspace-creation", () => ({ createWorkspaceChat: vi.fn(), broadcastWorkspaceChanged: vi.fn() }))
import { ensureProjectChat } from "../project-orchestrator/repository"
import { internalServiceProjectIds } from "../project-visibility"
import { runWorkspaceAgentTool } from "../workspace-agent-tool"
import { installRuntime } from "../../runtime"
import { createTestRuntime } from "../../runtime/testing"

installRuntime(createTestRuntime({
  profileRoot: "/fixture/support/gora-desktop",
  paths: { legacyProfileRoots: ["Gora", "Gora Dev", "gora-desktop"].map(name => `/fixture/support/${name}`) },
}))

let sqlite: DatabaseSync
beforeEach(() => {
  sqlite = new DatabaseSync(":memory:")
  sqlite.exec(`
    CREATE TABLE projects(id text primary key,name text,path text,created_at integer,updated_at integer,git_remote_url text,git_provider text,git_owner text,git_repo text,icon_path text,icon_asset_id text,visibility text not null default 'normal',access text not null default 'owner');
    CREATE TABLE chats(id text primary key,name text,project_id text,created_at integer,updated_at integer,archived_at integer,deleted_at integer,kind text,document_space_id text,agent_id text,parent_chat_id text,worktree_path text,branch text,base_branch text,pr_url text,pr_number integer);
    CREATE TABLE sub_chats(id text primary key,name text,chat_id text,session_id text,stream_id text,mode text,messages text,message_revision integer,working_dir text,provider text,model text,created_at integer,updated_at integer);
    CREATE TABLE project_tasks(id text primary key,project_id text);
    INSERT INTO projects(id,name,path) VALUES
      ('home','Home','/fixture/support/gora-desktop/home'),
      ('dev','Home','/fixture/support/Gora Dev/home'),
      ('docs','Документы','/fixture/support/gora-desktop/documents-agent'),
      ('normal','Home','/fixture/work/Home');
  `)
  const adapter = { prepare: (query: string) => {
    const statement = sqlite.prepare(query)
    return { run: (...args: any[]) => statement.run(...args), get: (...args: any[]) => statement.get(...args), all: (...args: any[]) => statement.all(...args),
      raw: () => ({ get: (...args: any[]) => { statement.setReturnArrays(true); return statement.get(...args) }, all: (...args: any[]) => { statement.setReturnArrays(true); return statement.all(...args) } }) }
  }, transaction: (callback: (...args: unknown[]) => unknown) => {
    const run = (...args: unknown[]) => {
      sqlite.exec("BEGIN")
      try { const result = callback(...args); sqlite.exec("COMMIT"); return result }
      catch (error) { sqlite.exec("ROLLBACK"); throw error }
    }
    return { deferred: run, immediate: run, exclusive: run }
  } }
  fixture.db = drizzle(adapter as any, { schema })
})
afterEach(() => sqlite.close())

it("does not create or update an orchestrator for a service backing project", () => {
  expect(() => ensureProjectChat("home", { provider: "codex" })).toThrow(/internal|service/i)
  sqlite.exec(`INSERT INTO chats(id,project_id,kind) VALUES('auto','dev','project');
    INSERT INTO sub_chats(id,chat_id,messages,mode) VALUES('auto-sub','auto','[]','agent');`)
  expect(() => ensureProjectChat("dev", { provider: "kimi" })).toThrow(/internal|service/i)
  expect(sqlite.prepare("SELECT count(*) AS count FROM chats").get()).toEqual({ count: 1 })
  expect(sqlite.prepare("SELECT provider,messages FROM sub_chats").get()).toEqual({ provider: null, messages: "[]" })
})

it("still creates a project chat for an ordinary project named Home", () => {
  const result = ensureProjectChat("normal", { provider: "kimi" })
  expect(result.created).toBe(true)
  expect(result.chat.projectId).toBe("normal")
  expect(result.subChat.provider).toBe("kimi")
})

const internalIds = () => [...internalServiceProjectIds(fixture.db, fixture.db.select().from(schema.projects).all())].sort()

it("hides exact current and legacy backing paths including generated empty project chats without mutating history", () => {
  sqlite.exec(`INSERT INTO chats(id,project_id,kind,document_space_id) VALUES
    ('hub','home','hub',NULL),('document','docs','document','space'),
    ('home-project','home','project',NULL),('dev-project','dev','project',NULL),('docs-project','docs','project',NULL);
    INSERT INTO sub_chats(id,chat_id,messages) VALUES
    ('h','hub','[{"role":"user","content":"Hub history"}]'),
    ('d','document','[{"role":"assistant","content":"Document history"}]'),
    ('p','home-project','[]'),('p2','dev-project',' [ ] '),('p3','docs-project','[]');`)
  const before = sqlite.prepare("SELECT * FROM sub_chats ORDER BY id").all()
  expect(internalIds()).toEqual(["dev", "docs", "home"])
  expect(sqlite.prepare("SELECT * FROM sub_chats ORDER BY id").all()).toEqual(before)
})

it("never classifies a normal Home, similarly named app or child directory by its name or Hub affiliation alone", () => {
  sqlite.exec(`INSERT INTO projects(id,name,path) VALUES
    ('other','Home','/fixture/support/OtherApp/home'),
    ('child','Home','/fixture/support/Gora/home/my-project'),
    ('similar','Home','/fixture/support/Gora copy/home');
    INSERT INTO chats(id,project_id,kind) VALUES('external-hub','normal','hub');`)
  expect(internalIds()).toEqual(["dev", "docs", "home"])
})

it("preserves real workspace chats and unknown affiliations even on a backing path", () => {
  sqlite.exec(`INSERT INTO chats(id,project_id,kind,document_space_id,archived_at) VALUES
    ('work','home','workspace',NULL,1),('unknown','dev','future-kind',NULL,NULL),
    ('unproven','docs','document',NULL,NULL);`)
  expect(internalIds()).toEqual([])
})

it.each(['[{"role":"user","content":"Real project work"}]', '{recoverable', 'null'])(
  "preserves a project orchestrator's recoverable transcript %s", (messages) => {
    sqlite.exec("INSERT INTO chats(id,project_id,kind) VALUES('real','home','project');")
    sqlite.prepare("INSERT INTO sub_chats(id,chat_id,messages) VALUES('history','real',?)").run(messages)
    sqlite.exec("INSERT INTO sub_chats(id,chat_id,messages) VALUES('empty-newer','real','[]');")
    expect(internalIds()).toEqual(["dev", "docs"])
    expect(ensureProjectChat("home").chat.id).toBe("real")
  },
)

it("preserves a backing project with a real task even when its orchestrator has no messages", () => {
  sqlite.exec("INSERT INTO project_tasks(id,project_id) VALUES('task','dev');")
  expect(internalIds()).toEqual(["docs", "home"])
  expect(ensureProjectChat("dev").created).toBe(true)
})

it("keeps service backings out of workspace agent discovery and rejects direct creation by id or path", async () => {
  const context = { sourceChatId: "hub", engine: "acp" as const }
  const list = await runWorkspaceAgentTool({ action: "list" }, context, { database: fixture.db })
  expect(list.status).toBe("ok")
  if (list.status === "ok") expect(list.projects.map(project => project.id)).toEqual(["normal"])
  for (const selection of [{ projectId: "home" }, { projectPath: "/fixture/support/gora-desktop/documents-agent" }]) {
    const result = await runWorkspaceAgentTool({ action: "create", name: "Unwanted workspace", ...selection }, context, { database: fixture.db })
    expect(result).toMatchObject({ status: "blocked", code: "project_not_found", created: false })
  }
  expect(sqlite.prepare("SELECT count(*) AS count FROM chats").get()).toEqual({ count: 0 })
})
