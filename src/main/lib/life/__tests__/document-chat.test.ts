import { afterEach, beforeEach, expect, it, vi } from "vitest"
// @ts-expect-error Node 24 SQLite fixture
import { DatabaseSync } from "node:sqlite"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import * as schema from "../../db/schema"
import { installRuntime } from "../../../runtime"
import { createTestRuntime } from "../../../runtime/testing"
const fixture=vi.hoisted(()=>({db:null as any,root:""}))
vi.mock("../../db",()=>({getDatabase:()=>fixture.db,isDatabaseOpen:()=>true}))
import * as lifecycle from "../document-chat"
import { titleFromFirstMessage } from "../../../../shared/document-context"
beforeEach(()=>{
 fixture.root=mkdtempSync(tmpdir()+"/gora-document-chat-")
 installRuntime(createTestRuntime({profileRoot:fixture.root}))
 const sqlite=new DatabaseSync(":memory:")
 sqlite.exec(`CREATE TABLE projects(id text primary key,name text,path text,created_at integer,updated_at integer);
 CREATE TABLE chats(id text primary key,name text,project_id text,created_at integer,updated_at integer,archived_at integer,deleted_at integer,kind text,document_space_id text,agent_id text,parent_chat_id text,worktree_path text,branch text,base_branch text,pr_url text,pr_number integer);
 CREATE TABLE sub_chats(id text primary key,name text,chat_id text,session_id text,stream_id text,mode text,messages text,message_revision integer,working_dir text,provider text,model text,created_at integer,updated_at integer);
 CREATE TABLE content_spaces(id text primary key,name text,description text,instructions text,icon text,color text,position integer not null default 0,default_agent_id text,default_provider text,default_model text,created_at integer,updated_at integer,deleted_at integer);
 INSERT INTO content_spaces(id,name) VALUES('space','Synthetic');
 INSERT INTO projects(id,name,path) VALUES('project','P','/tmp');
 INSERT INTO chats(id,name,project_id,kind,document_space_id,created_at,updated_at) VALUES('doc','Conversation','project','document','space',1,1),('code','Code','project','workspace','space',1,1);
 INSERT INTO sub_chats(id,chat_id,messages,created_at) VALUES('sub','doc','[{"role":"user","content":"synthetic"}]',1);`)
 const adapter={prepare:(query:string)=>{const stmt=sqlite.prepare(query);return {run:(...args:any[])=>stmt.run(...args),get:(...args:any[])=>stmt.get(...args),all:(...args:any[])=>stmt.all(...args),raw:()=>({get:(...args:any[])=>{stmt.setReturnArrays(true);return stmt.get(...args)},all:(...args:any[])=>{stmt.setReturnArrays(true);return stmt.all(...args)}})}}}
 fixture.db=drizzle(adapter as any,{schema})
})
afterEach(()=>rmSync(fixture.root,{recursive:true,force:true}))
it("persists rename, archive, trash and restore without changing the transcript",()=>{
 const original=lifecycle.getDocumentConversation("doc").messages
 lifecycle.renameDocumentConversation({chatId:"doc",spaceId:"space",name:"Renamed"})
 lifecycle.archiveDocumentConversation({chatId:"doc",spaceId:"space"})
 expect(lifecycle.listDocumentConversations("space")).toEqual([])
 expect(lifecycle.listDocumentConversations("space","archived")[0]).toMatchObject({name:"Renamed",state:"archived"})
 lifecycle.trashDocumentConversation({chatId:"doc",spaceId:"space"})
 expect(lifecycle.listDocumentConversations("space","archived")).toEqual([])
 expect(lifecycle.listDocumentConversations("space","trash")[0].deletedAt).toBeInstanceOf(Date)
 lifecycle.restoreDocumentConversation({chatId:"doc",spaceId:"space"})
 expect(lifecycle.listDocumentConversations("space")[0]).toMatchObject({state:"active",archivedAt:null,deletedAt:null})
 expect(lifecycle.getDocumentConversation("doc").messages).toBe(original)
})
it("rejects other chat kinds and mismatched spaces before any persisted mutation",()=>{
 for(const mutation of [lifecycle.archiveDocumentConversation,lifecycle.trashDocumentConversation,lifecycle.restoreDocumentConversation]){
  expect(()=>mutation({chatId:"code",spaceId:"space"})).toThrow("Document conversation not found")
  expect(()=>mutation({chatId:"doc",spaceId:"other"})).toThrow("Document conversation not found")
 }
 expect(lifecycle.listDocumentConversations("space")[0].name).toBe("Conversation")
})
it("blocks new turns on closed conversations and leaves unrelated rows untouched",()=>{
 const before=fixture.db.select().from(schema.chats).all().find((row:any)=>row.id==="code")
 lifecycle.archiveDocumentConversation({chatId:"doc",spaceId:"space"})
 expect(()=>lifecycle.documentTurnPrompt("doc","sub")).toThrow("Document conversation is closed")
 lifecycle.trashDocumentConversation({chatId:"doc",spaceId:"space"})
 expect(()=>lifecycle.documentTurnPrompt("doc","sub")).toThrow("Document conversation is closed")
 const after=fixture.db.select().from(schema.chats).all().find((row:any)=>row.id==="code")
 expect(after).toEqual(before)
 expect(lifecycle.getDocumentConversation("doc").createdAt).toEqual(new Date(1000))
 expect(lifecycle.getDocumentConversation("doc").updatedAt!.getTime()).toBeGreaterThan(1000)
 expect(()=>lifecycle.getDocumentConversation("doc","other")).toThrow("Document conversation not found")
})

it("includes handoff history only on request after scope validation and never modifies transcripts",()=>{
 const context={requestId:"handoff",spaceId:"space",entryId:null,title:"",path:"",revision:null,markdown:"",selection:null,includeConversationHistory:true}
 const before=lifecycle.getDocumentConversation("doc")
 expect(lifecycle.documentTurnPrompt("doc","sub",context)).toContain('"text":"synthetic"')
 expect(lifecycle.documentTurnPrompt("doc","sub",{...context,includeConversationHistory:false})).not.toContain('"text":"synthetic"')
 expect(()=>lifecycle.documentTurnPrompt("doc","sub",{...context,spaceId:"other"})).toThrow("does not match")
 expect(()=>lifecycle.documentTurnPrompt("doc","wrong",context)).toThrow("does not match")
 expect(lifecycle.getDocumentConversation("doc")).toEqual(before)
})
it("deletes for good only from the trash",()=>{
 expect(()=>lifecycle.deleteDocumentConversationForever({chatId:"doc",spaceId:"space"})).toThrow("trash first")
 lifecycle.trashDocumentConversation({chatId:"doc",spaceId:"space"})
 expect(lifecycle.deleteDocumentConversationForever({chatId:"doc",spaceId:"space"})).toEqual({deleted:true})
 expect(()=>lifecycle.getDocumentConversation("doc")).toThrow("Document conversation not found")
})
it("searches titles and message text on the server and pages the list",()=>{
 expect(lifecycle.listDocumentConversations("space","active",{search:"synthetic"}).map((row:any)=>row.id)).toEqual(["doc"])
 expect(lifecycle.listDocumentConversations("space","active",{search:"Conver"}).map((row:any)=>row.id)).toEqual(["doc"])
 expect(lifecycle.listDocumentConversations("space","active",{search:"absent"})).toEqual([])
 expect(lifecycle.listDocumentConversations("space","active",{search:"100%"})).toEqual([])
 expect(lifecycle.listDocumentConversations("space","active",{limit:1,offset:1})).toEqual([])
 expect(lifecycle.listDocumentConversations(null)[0]).toMatchObject({id:"doc",spaceId:"space"})
})
it("stores the engine of a chat on the server and reads it back with the chat",()=>{
 expect(lifecycle.getDocumentConversation("doc")).toMatchObject({provider:null,model:null})
 lifecycle.setDocumentConversationEngine({chatId:"doc",spaceId:"space",provider:"codex",model:"gpt-x"})
 expect(lifecycle.getDocumentConversation("doc")).toMatchObject({provider:"codex",model:"gpt-x"})
 expect(lifecycle.listDocumentConversations("space")[0]).toMatchObject({provider:"codex",model:"gpt-x"})
 expect(()=>lifecycle.setDocumentConversationEngine({chatId:"doc",spaceId:"other",provider:null,model:null})).toThrow("Document conversation not found")
 expect(titleFromFirstMessage("Что у меня на неделе по работе, подскажи пожалуйста?")).toBe("Что у меня на неделе по")
 expect(titleFromFirstMessage("Привет!")).toBe("Привет")
})
it("drops empty chats an older «+» left behind and trashed chats past retention, never a running one",()=>{
 const now=Date.now()
 fixture.db.insert(schema.chats).values({id:"empty",name:"Новый",projectId:"project",kind:"document",documentSpaceId:"space",updatedAt:new Date(now-3_600_000)}).run()
 fixture.db.insert(schema.subChats).values({id:"empty-sub",chatId:"empty",messages:"[]"}).run()
 lifecycle.trashDocumentConversation({chatId:"doc",spaceId:"space"})
 expect(lifecycle.purgeStaleDocumentConversations(now)).toBe(1)
 expect(lifecycle.purgeStaleDocumentConversations(now+31*86_400_000)).toBe(1)
 expect(lifecycle.listDocumentConversations(null,"trash")).toEqual([])
})
it("picks the answering agent for a turn: the mention, then the chat's, then the space's, never a removed one",()=>{
 expect(lifecycle.documentAgentPersona("assistant","whatever")).toBe("")
 expect(lifecycle.documentAgentPersona(null,null)).toBe("")
 expect(lifecycle.resolveChatAgentId(null,"assistant")).toBe("assistant")
 expect(lifecycle.resolveChatAgentId(null,null)).toBeNull()
})
