import { eq as awaitlessEq, sql } from "drizzle-orm"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
// @ts-expect-error Node 24 runtime is newer than bundled Node type definitions.
import { DatabaseSync } from "node:sqlite"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { readFileSync, mkdtempSync, copyFileSync, writeFileSync, mkdirSync, chmodSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import * as schema from "../../db/schema"
import { installRuntime } from "../../../runtime"
import { createTestRuntime } from "../../../runtime/testing"
const context=vi.hoisted(()=>({db:null as any,root:""}))
vi.mock("../../db",()=>({getDatabase:()=>context.db,getLocalDatabasePath:()=>context.root+"/test.db",unicodeLikeSql:()=>undefined}))
vi.mock("../broadcast",()=>({broadcastLifeChanged:vi.fn()}))
vi.mock("../document-chat", () => ({ isDocumentChat: (id: string) => id === "chat" }))
import { createDocumentToolHandler, createHubDocumentToolHandler } from "../document-tools"
import { createDiaryEntry, updateDiaryEntry, appendDiaryEntry, getDiaryEntry, deleteDiaryEntry, restoreDiaryEntry, createDiaryFolder, updateDiaryFolder, deleteDiaryFolder } from "../diary"
import { listDiaryHistory, saveDiaryDraft, getDiaryDraft, createDocumentSpace, listDiaryFolderHistory, restoreDiaryFolder } from "../diary-workspace"
import { legacyDiaryMarkdown } from "../../../../shared/diary-markdown"
beforeEach(()=>{
 context.root=mkdtempSync(tmpdir()+"/gora-diary-")
 installRuntime(createTestRuntime({profileRoot:context.root}))
 const sqlite=new DatabaseSync(":memory:")
 sqlite.exec(`CREATE TABLE diary_entries(id text primary key,title text not null,content text not null default '',content_html text,folder_id text,is_pinned integer default 0,is_favorite integer default 0,mood integer,mood_energy integer,mood_stress integer,attachments text default '[]',ai_can_edit integer default 1,created_at integer,updated_at integer);CREATE TABLE diary_folders(id text primary key,name text,icon text,parent_id text,position integer default 0,hidden_from_list integer default 0,created_at integer,updated_at integer);CREATE TABLE chats(id text primary key, kind text, archived_at integer, deleted_at integer);`)
 sqlite.exec(readFileSync("drizzle/0034_diary_markdown_spaces.sql","utf8"))
 sqlite.exec(readFileSync("drizzle/0036_personal_space_library.sql","utf8"))
 sqlite.exec(readFileSync("drizzle/0068_spaces_identity.sql","utf8").replaceAll("--> statement-breakpoint",""))
 for(const statement of readFileSync("drizzle/0041_assets.sql","utf8").split("--> statement-breakpoint")) if(!statement.includes("`projects`")) sqlite.exec(statement)
 const adapter={prepare:(sql:string)=>{const stmt=sqlite.prepare(sql);return {run:(...args:any[])=>stmt.run(...args),get:(...args:any[])=>stmt.get(...args),all:(...args:any[])=>stmt.all(...args),raw:()=>({all:(...args:any[])=>{stmt.setReturnArrays(true);return stmt.all(...args)},get:(...args:any[])=>{stmt.setReturnArrays(true);return stmt.get(...args)}})}},transaction:(fn:any)=>{const run=(...txArgs:any[])=>{sqlite.exec("SAVEPOINT test");try{const r=fn(...txArgs);sqlite.exec("RELEASE test");return r}catch(e){sqlite.exec("ROLLBACK TO test;RELEASE test");throw e}}; return Object.assign(run,{deferred:run,immediate:run,exclusive:run})}}
 context.db=drizzle(adapter as any,{schema})
})
afterEach(() => { rmSync(context.root, { recursive: true, force: true }) })
const snapshot = { requestId: "r", spaceId: "diary-default", entryId: null, title: "Draft", path: "", revision: null, markdown: "current unsaved snapshot", selection: null }
const result = (r: any) => JSON.parse(r.content[0].text)
describe("document agent tools", () => {
 it("creates space, folder and Markdown once across retried operations", async () => {
   const run=createDocumentToolHandler("chat",snapshot)
   const space=result(await run({action:"create_space",name:"Research",operationId:"space"}))
   const folder=result(await run({action:"create_folder",name:"Notes",spaceId:space.id,operationId:"folder"}))
   const request={action:"create",title:"Document",contentMarkdown:"# Original",spaceId:space.id,folderId:folder.id,operationId:"create"}
   const a=result(await run(request)), b=result(await run(request))
   expect(a.id).toBe(b.id)
   expect(getDiaryEntry(a.id)).toMatchObject({spaceId:space.id,folderId:folder.id,contentMarkdown:"# Original"})
   expect((await run({...request,title:"Changed"})).isError).toBe(true)
 })
 it("keeps target and context stable; stale AI edits return recoverable proposals", async () => {
   const row=createDiaryEntry({title:"Original",contentMarkdown:"one"})
   const mutable={...snapshot,entryId:row.id}
   const run=createDocumentToolHandler("chat",mutable)
   mutable.markdown="different tab"
   expect(result(await run({action:"read_context"})).text).toBe(snapshot.markdown)
   const patch={action:"patch",entryId:row.id,expectedRevision:0,contentMarkdown:"two",operationId:"patch"}
   expect((await run(patch)).isError).not.toBe(true)
   expect(result(await run(patch)).revision).toBe(1)
   const stale=await run({...patch,contentMarkdown:"proposed",operationId:"stale"})
   expect(stale.isError).toBe(true)
   expect(result(stale)).toMatchObject({entryId:row.id,proposedMarkdown:"proposed"})
   expect(getDiaryEntry(row.id)?.contentMarkdown).toBe("two")
 })
 it("ranged reads never leak full legacy alternatives and clamp empty ranges",async()=>{const row=createDiaryEntry({title:"long",contentMarkdown:"0123456789"});const run=createDocumentToolHandler("chat",snapshot);const read=result(await run({action:"read",entryId:row.id,from:2,to:4}));expect(read.contentMarkdown).toBe("23");expect(read.alternativeContent).toBeUndefined();expect(read.alternativeHtml).toBeUndefined();expect(result(await run({action:"read",entryId:row.id,from:99,to:1}))).toMatchObject({from:10,to:10,contentMarkdown:""})})
 it("rejects tools outside document chats and protected entries",async()=>{
   expect((await createDocumentToolHandler("coding",snapshot)({action:"list_spaces"})).isError).toBe(true)
   const row=createDiaryEntry({title:"Protected",aiCanEdit:false})
   const r=await createDocumentToolHandler("chat",snapshot)({action:"patch",entryId:row.id,expectedRevision:0,contentMarkdown:"bad",operationId:"bad"})
   expect(result(r).error).toContain("AI_EDIT_FORBIDDEN")
 })
})

// Real provider acceptance is opt-in and always uses the isolated fixture above.
it.runIf(process.env.GORA_DOCUMENT_REAL_PROVIDER === "1")("real Codex ACP performs the synthetic workspace scenario", async () => {
 const { createACPProvider, acpTools }=await import("@mcpc-tech/acp-ai-provider")
 const { streamText, tool }=await import("ai")
 const { z }=await import("zod")
 const { documentToolShape, DOCUMENT_TOOL_DESCRIPTION }=await import("../document-tools")
 const launch=(await import("../../codex-runtime")).codexAdapterLaunch()
 const active=createDiaryEntry({title:"Acceptance original",contentMarkdown:"# Synthetic active page\nOriginal line."})
 const ctx={...snapshot,entryId:active.id,title:active.title,revision:0,markdown:active.contentMarkdown!}
 const handler=createDocumentToolHandler("chat",ctx)
 const actions:string[]=[]
 const codexHome=context.root+"/codex-profile"
 mkdirSync(codexHome,{mode:0o700})
 copyFileSync((await import("node:os")).homedir()+"/.codex/auth.json",codexHome+"/auth.json")
 chmodSync(codexHome+"/auth.json",0o600)
 writeFileSync(codexHome+"/config.toml",'model = "gpt-6.1-sol"\nmodel_reasoning_effort = "low"\n',{mode:0o600})
 const provider=createACPProvider({...launch,env:{...process.env,...launch.env,CODEX_HOME:codexHome,RUST_LOG:"off"},session:{cwd:context.root,mcpServers:[]},persistSession:false})
 try {
  const stream=streamText({model:provider.languageModel(),prompt:`This is an authorized synthetic Gora acceptance scenario. Use ONLY documents tools; never read files or run shell. Read the immutable open-page context. Create a document space named Acceptance Music, with folders Lyrics and References. Read entry ${active.id} and patch Original line. to Revised synthetic line. with current revision. Move that same entry (preserve ID) into Lyrics using latest revision. Create a second Markdown note titled Chorus ideas in Lyrics, containing # Ideas and two bullets. Use unique operationId per mutation. Report actual completed steps.`,tools:acpTools({documents:tool({description:DOCUMENT_TOOL_DESCRIPTION,inputSchema:z.object(documentToolShape),execute:async (input)=>{actions.push(input.action);console.log("Synthetic tool acknowledged:",input.action);return handler(input)}})}),abortSignal:AbortSignal.timeout(120000)})
  await stream.consumeStream({onError:()=>{}})
  await stream.text
  const spaces=context.db.select().from(schema.contentSpaces).all()
  const music=spaces.find((s:any)=>s.name==="Acceptance Music")
  expect(music).toBeTruthy()
  const folders=context.db.select().from(schema.diaryFolders).all().filter((f:any)=>f.spaceId===music.id)
  expect(folders.map((f:any)=>f.name).sort()).toEqual(["Lyrics","References"])
  const lyrics=folders.find((f:any)=>f.name==="Lyrics")
  expect(getDiaryEntry(active.id)).toMatchObject({spaceId:music.id,folderId:lyrics.id,contentMarkdown:"# Synthetic active page\nRevised synthetic line."})
  const ideas=context.db.select().from(schema.diaryEntries).all().find((e:any)=>e.title==="Chorus ideas")
  expect(ideas).toMatchObject({spaceId:music.id,folderId:lyrics.id,contentFormat:"markdown"})
  expect(actions).toContain("read_context")
  console.log("Real synthetic provider receipt:",JSON.stringify({actions,spaceCreated:true,foldersCreated:2,originalIdPreserved:true,originalRevision:getDiaryEntry(active.id)?.revision,newMarkdownEntry:true}))
 } finally {provider.cleanup();rmSync(codexHome,{recursive:true,force:true})}
},150000)

it("creates subpages idempotently and comments with acknowledged protected-page revisions",async()=>{
 const run=createDocumentToolHandler("chat",snapshot),parent=createDiaryEntry({title:"Parent",contentMarkdown:"body"})
 const request={action:"create_subpage",parentEntryId:parent.id,title:"Child",contentMarkdown:"child",expectedRevision:0,operationId:"subpage"}
 const child=result(await run(request));expect(child.id).toBeTruthy();expect(result(await run(request)).id).toBe(child.id)
 expect(result(await run({action:"list_children",entryId:parent.id}))[0].id).toBe(child.id)
 const comment=result(await run({action:"add_comment",entryId:parent.id,body:"note",expectedRevision:0,operationId:"comment"}))
 expect(comment.body).toBe("note")
 expect(result(await run({action:"resolve_comment",entryId:parent.id,commentId:comment.id,resolved:true,expectedRevision:0,operationId:"resolve"})).resolved).toBe(true)
 updateDiaryEntry({id:parent.id,aiCanEdit:false})
 expect((await run({action:"add_comment",entryId:parent.id,body:"blocked",expectedRevision:1,operationId:"blocked"})).isError).toBe(true)
 expect((await run({action:"create_subpage",parentEntryId:parent.id,title:"blocked",expectedRevision:1,operationId:"blocked-child"})).isError).toBe(true)
})
it("lists source metadata and reads references without pretending to fetch their text",async()=>{
 const library=await import("../space-library")
 const source=library.addSpaceSourceLink({spaceId:"diary-default",name:"Reference",url:"https://example.com"}),run=createDocumentToolHandler("chat",snapshot)
 const listed=result(await run({action:"list_sources",spaceId:"diary-default",limit:1}))
 expect(listed.items[0].id).toBe(source.id);expect(listed.items[0]).not.toHaveProperty("localPath")
 expect(result(await run({action:"read_source",sourceId:source.id}))).toMatchObject({text:null,extractionStatus:"reference"})
})


describe("protected entry organization", () => {
 const preserved = (id: string) => {
  const row = context.db.select().from(schema.diaryEntries).where(awaitlessEq(schema.diaryEntries.id, id)).get()
  return { title: row.title, content: row.content, contentHtml: row.contentHtml, contentMarkdown: row.contentMarkdown,
   contentFormat: row.contentFormat, attachments: row.attachments, aiCanEdit: row.aiCanEdit }
 }
 it("moves protected Markdown and legacy entries without touching content, and retries once", async () => {
  const run = createDocumentToolHandler("chat", snapshot)
  const space = createDocumentSpace({name:"Destination"})
  const folder = createDiaryFolder({name:"Sorted",spaceId:space.id})
  for (const markdown of [true, false]) {
   const row = createDiaryEntry({title:"Protected", ...(markdown ? {contentMarkdown:"# Keep\nWords"} : {content:"Legacy words",contentHtml:"<p>Legacy words</p>"}), attachments:[{type:"image",url:"diary-media://synthetic/image.png"}], aiCanEdit:false})
   const before = preserved(row.id)
   const request = {action:"move",entryId:row.id,spaceId:space.id,folderId:folder.id,expectedRevision:0,operationId:"move-"+row.id}
   const first = await run(request)
   expect(first.isError).not.toBe(true)
   expect(result(first)).toMatchObject({id:row.id,spaceId:space.id,folderId:folder.id,revision:1})
   expect(result(await run(request))).toMatchObject({id:row.id,revision:1})
   expect(getDiaryEntry(row.id)?.revision).toBe(1)
   expect(preserved(row.id)).toEqual(before)
   expect(listDiaryHistory(row.id)).toHaveLength(1)
  }
 })
 it("moves a protected entry between folders in its current space", async () => {
  const first=createDiaryFolder({name:"First"}),second=createDiaryFolder({name:"Second"})
  const row=createDiaryEntry({title:"Protected",folderId:first.id,contentMarkdown:"Keep",aiCanEdit:false})
  const before=preserved(row.id)
  const moved=await createDocumentToolHandler("chat",snapshot)({action:"move",entryId:row.id,folderId:second.id,expectedRevision:0,operationId:"same-space"})
  expect(moved.isError).not.toBe(true)
  expect(getDiaryEntry(row.id)).toMatchObject({spaceId:"diary-default",folderId:second.id,revision:1})
  expect(preserved(row.id)).toEqual(before)
 })
 it("forbids protected text mutations, deletion and mixed location/content updates", async () => {
  const row=createDiaryEntry({title:"Protected",contentMarkdown:"Keep",aiCanEdit:false})
  const before=preserved(row.id),run=createDocumentToolHandler("chat",snapshot)
  for (const request of [{action:"patch",contentMarkdown:"bad"},{action:"append",contentMarkdown:"bad"},{action:"patch",title:"renamed"}]) {
   expect(result(await run({...request,entryId:row.id,expectedRevision:0,operationId:JSON.stringify(request)})).error).toContain("AI_EDIT_FORBIDDEN")
  }
  expect(()=>deleteDiaryEntry(row.id,{actor:"ai",expectedRevision:0})).toThrow("AI_EDIT_FORBIDDEN")
  const folder=createDiaryFolder({name:"Destination"})
  expect(()=>updateDiaryEntry({id:row.id,folderId:folder.id,title:"bad",actor:"ai",expectedRevision:0})).toThrow("AI_EDIT_FORBIDDEN")
  for (const patch of [{contentMarkdown:"bad"},{content:"bad"},{contentHtml:"<p>bad</p>"},{attachments:[]},{aiCanEdit:true},{isPinned:true},{mood:3}]) {
   expect(()=>updateDiaryEntry({id:row.id,folderId:folder.id,...patch,actor:"ai",expectedRevision:0})).toThrow("AI_EDIT_FORBIDDEN")
  }
  expect(preserved(row.id)).toEqual(before)
  expect(getDiaryEntry(row.id)).toMatchObject({revision:0,folderId:null,deletedAt:null})
 })
 it("keeps stale revision and dirty draft protection on location-only moves", async () => {
  const row=createDiaryEntry({title:"Protected",contentMarkdown:"Keep",aiCanEdit:false})
  const folder=createDiaryFolder({name:"Destination"}),run=createDocumentToolHandler("chat",snapshot)
  expect(result(await run({action:"move",entryId:row.id,folderId:folder.id,expectedRevision:7,operationId:"stale-move"})).error).toContain("REVISION_CONFLICT")
  saveDiaryDraft({entryId:row.id,title:row.title,contentMarkdown:"unsaved",baseRevision:0,version:1})
  expect(result(await run({action:"move",entryId:row.id,folderId:folder.id,expectedRevision:0,operationId:"dirty-move"})).error).toContain("DIRTY_DRAFT_CONFLICT")
  expect(getDiaryEntry(row.id)).toMatchObject({revision:0,folderId:null,contentMarkdown:"Keep"})
  expect(getDiaryDraft(row.id)?.contentMarkdown).toBe("unsaved")
 })
 it("moves a protected folder subtree across spaces but forbids deleting it", async () => {
  const space=createDocumentSpace({name:"Destination"}),root=createDiaryFolder({name:"Root"}),child=createDiaryFolder({name:"Child",parentId:root.id})
  const row=createDiaryEntry({title:"Protected",folderId:child.id,contentMarkdown:"Keep",aiCanEdit:false})
  const before=preserved(row.id),run=createDocumentToolHandler("chat",snapshot)
  const request={action:"update_folder",folderId:root.id,spaceId:space.id,expectedRevision:0,operationId:"folder-move"}
  expect((await run(request)).isError).not.toBe(true)
  expect((await run(request)).isError).not.toBe(true)
  expect(getDiaryEntry(row.id)).toMatchObject({spaceId:space.id,folderId:child.id,revision:1})
  expect(preserved(row.id)).toEqual(before)
  expect(()=>updateDiaryFolder({id:root.id,parentId:null,name:"Changed",actor:"ai",expectedRevision:1})).toThrow("AI_EDIT_FORBIDDEN")
  expect(()=>deleteDiaryFolder(root.id,{actor:"ai",expectedRevision:1})).toThrow("AI_EDIT_FORBIDDEN")
  expect(context.db.select().from(schema.diaryFolders).where(awaitlessEq(schema.diaryFolders.id,root.id)).get().deletedAt).toBeNull()
  expect(preserved(row.id)).toEqual(before)
 })
})


describe("Hub document tools preserve AI safety", () => {
 const hub = () => {
  context.db.run(sql`INSERT INTO chats (id,kind) VALUES ('hub','hub')`)
  return createHubDocumentToolHandler("hub")
 }
 it("requires a real active Hub and has no fabricated open-page context", async () => {
  expect((await createHubDocumentToolHandler("missing")({action:"list_spaces"})).isError).toBe(true)
  const run=hub()
  expect(result(await run({action:"read_context"})).error).toContain("no open-page snapshot")
  context.db.run(sql`UPDATE chats SET deleted_at=1 WHERE id='hub'`)
  expect((await run({action:"list_spaces"})).isError).toBe(true)
 })
 it("requires explicit space targets and persists one mutation per retry", async () => {
  const run=hub()
  for(const action of ["create","move","create_folder","update_space","list_sources"]) expect(result(await run({action,operationId:action})).error).toContain("spaceId")
  const request={action:"create",spaceId:"diary-default",title:"Synthetic",contentMarkdown:"body",operationId:"create"}
  const first=result(await run(request)),second=result(await run(request))
  expect(first.id).toBe(second.id)
  expect((await run({...request,title:"Different"})).isError).toBe(true)
 })
 it("keeps Hub mutations idempotent when a provider rebuilds tools for the same turn", async () => {
  hub()
  const request={action:"create",spaceId:"diary-default",title:"Synthetic retry",operationId:"create"}
  const first=result(await createHubDocumentToolHandler("hub","turn-1")(request))
  const retried=result(await createHubDocumentToolHandler("hub","turn-1")(request))
  expect(retried.id).toBe(first.id)
  const next=result(await createHubDocumentToolHandler("hub","turn-2")(request))
  expect(next.id).not.toBe(first.id)
 })
 it("keeps edit protection, revisions and dirty drafts on Hub mutations", async () => {
  const run=hub(),row=createDiaryEntry({title:"Protected",contentMarkdown:"Keep",aiCanEdit:false})
  expect(result(await run({action:"patch",entryId:row.id,contentMarkdown:"bad",expectedRevision:0,operationId:"protected"})).error).toContain("AI_EDIT_FORBIDDEN")
  expect(result(await run({action:"move",spaceId:"diary-default",entryId:row.id,folderId:null,expectedRevision:99,operationId:"stale"})).error).toContain("REVISION_CONFLICT")
  saveDiaryDraft({entryId:row.id,title:row.title,contentMarkdown:"unsaved",baseRevision:0,version:1})
  expect(result(await run({action:"move",spaceId:"diary-default",entryId:row.id,folderId:null,expectedRevision:0,operationId:"dirty"})).error).toContain("DIRTY_DRAFT_CONFLICT")
  expect(getDiaryEntry(row.id)).toMatchObject({contentMarkdown:"Keep",aiCanEdit:0,revision:0})
 })
})
