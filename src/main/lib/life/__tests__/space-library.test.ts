import { eq as awaitlessEq, sql } from "drizzle-orm"
import { beforeEach, describe, expect, it, vi } from "vitest"
// @ts-expect-error Node 24 runtime is newer than bundled Node type definitions.
import { DatabaseSync } from "node:sqlite"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import * as schema from "../../db/schema"
import { installRuntime } from "../../../runtime"
import { createTestNativeOps, createTestRuntime } from "../../../runtime/testing"
const context=vi.hoisted(()=>({db:null as any,root:"",pickFiles:null as any}))
vi.mock("../../db",()=>({getDatabase:()=>context.db,getLocalDatabasePath:()=>context.root+"/test.db",unicodeLikeSql:(column:any,pattern:string)=>sql`lower(${column}) LIKE ${pattern.toLowerCase()}`}))
vi.mock("electron",()=>({}))
vi.mock("../broadcast",()=>({broadcastLifeChanged:vi.fn()}))
import { createDiaryEntry, updateDiaryEntry, appendDiaryEntry, ensureDailyEntry, getDiaryEntry, deleteDiaryEntry, restoreDiaryEntry, listDiaryEntries, createDiaryFolder, updateDiaryFolder, deleteDiaryFolder, listDiaryFolders } from "../diary"
import { listDiaryHistory, saveDiaryDraft, getDiaryDraft, createDocumentSpace, listDiaryFolderHistory, restoreDiaryFolder } from "../diary-workspace"
import { rewriteDiaryLinks, rewriteWikiTitle } from "../diary-links"
import { confinedAsset, exportMarkdownFile, importMarkdownFile } from "../diary-portable"
import { legacyDiaryMarkdown } from "../../../../shared/diary-markdown"
beforeEach(()=>{
 context.root=mkdtempSync(tmpdir()+"/gora-diary-")
 context.pickFiles=vi.fn()
 installRuntime(createTestRuntime({profileRoot:context.root,native:createTestNativeOps({pickFiles:(opts)=>context.pickFiles(opts),openExternal:async()=>{},openPath:async()=>{}})}))
 const sqlite=new DatabaseSync(":memory:")
 sqlite.exec(`CREATE TABLE diary_entries(id text primary key,title text not null,content text not null default '',content_html text,folder_id text,is_pinned integer default 0,is_favorite integer default 0,mood integer,mood_energy integer,mood_stress integer,attachments text default '[]',ai_can_edit integer default 1,created_at integer,updated_at integer);CREATE TABLE diary_folders(id text primary key,name text,icon text,parent_id text,position integer default 0,hidden_from_list integer default 0,created_at integer,updated_at integer);CREATE TABLE chats(id text primary key);`)
 sqlite.exec("INSERT INTO diary_folders(id,name) VALUES ('legacy-folder','old');INSERT INTO diary_entries(id,title,content,folder_id) VALUES ('legacy-entry','old','preserved','legacy-folder');")
 sqlite.exec(readFileSync("drizzle/0034_diary_markdown_spaces.sql","utf8"))
 sqlite.exec(readFileSync("drizzle/0036_personal_space_library.sql","utf8"))
 sqlite.exec(readFileSync("drizzle/0068_spaces_identity.sql","utf8").replaceAll("--> statement-breakpoint",""))
 for(const statement of readFileSync("drizzle/0041_assets.sql","utf8").split("--> statement-breakpoint")) if(!statement.includes("`projects`")) sqlite.exec(statement)
 const adapter={prepare:(sql:string)=>{const stmt=sqlite.prepare(sql);return {run:(...args:any[])=>stmt.run(...args),get:(...args:any[])=>stmt.get(...args),all:(...args:any[])=>stmt.all(...args),raw:()=>({all:(...args:any[])=>{stmt.setReturnArrays(true);return stmt.all(...args)},get:(...args:any[])=>{stmt.setReturnArrays(true);return stmt.get(...args)}})}},transaction:(fn:any)=>{const run=(...txArgs:any[])=>{sqlite.exec("SAVEPOINT test");try{const r=fn(...txArgs);sqlite.exec("RELEASE test");return r}catch(e){sqlite.exec("ROLLBACK TO test;RELEASE test");throw e}}; return Object.assign(run,{deferred:run,immediate:run,exclusive:run})}}
 context.db=drizzle(adapter as any,{schema})
})
import * as library from "../space-library"
it("keeps recent and favorite views paginated and metadata only",()=>{
 const a=createDiaryEntry({title:"a",contentMarkdown:"private body"});const b=createDiaryEntry({title:"b"})
 updateDiaryEntry({id:a.id,isFavorite:true});library.visitEntry(a.id);library.visitEntry(b.id)
 expect(library.libraryOverview({view:"recent",limit:1}).items[0].id).toBe(b.id)
 expect(library.libraryOverview({view:"favorites"}).items.map(e=>e.id)).toEqual([a.id])
 expect(library.libraryOverview({view:"all"}).items[0]).not.toHaveProperty("contentMarkdown")
})
it("validates parent cycles, same space and CAS without changing page source",()=>{
 const a=createDiaryEntry({title:"a",contentMarkdown:"original"});const b=library.createChildPage({parentEntryId:a.id,title:"b"})
 expect(library.listChildPages(a.id)[0].id).toBe(b.id)
 expect(()=>library.setPageParent({entryId:a.id,parentEntryId:b.id})).toThrow("PAGE_CYCLE")
 expect(()=>library.setPageParent({entryId:b.id,parentEntryId:null,expectedRevision:99})).toThrow("REVISION_CONFLICT")
 const space=createDocumentSpace({name:"other"});const c=createDiaryEntry({title:"c",spaceId:space.id})
 expect(()=>library.setPageParent({entryId:b.id,parentEntryId:c.id})).toThrow("PAGE_SPACE_MISMATCH")
 expect(getDiaryEntry(a.id)?.contentMarkdown).toBe("original")
})
it("anchors comments to an acknowledged revision and soft deletes",()=>{
 const entry=createDiaryEntry({title:"entry",contentMarkdown:"hello world"})
 expect(()=>library.addPageComment({entryId:entry.id,body:"comment",revision:1})).toThrow("REVISION_CONFLICT")
 const c=library.addPageComment({entryId:entry.id,body:"comment",revision:0,from:0,to:5,quote:"hello"})
 expect(library.listPageComments(entry.id)[0]).toMatchObject({quote:"hello",from:0,to:5,resolved:false})
 library.resolvePageComment({id:c.id,resolved:true});expect(library.listPageComments(entry.id)[0].resolved).toBe(true)
 library.deletePageComment(c.id);expect(library.listPageComments(entry.id)).toEqual([])
 expect(context.db.select().from(schema.spaceComments).all()[0].deletedAt).toBeTruthy()
})
it("persists managed text and binary sources, keeps references unfetched and rejects deleted destinations",()=>{
 const path=context.root+"/original.txt";writeFileSync(path,"exact text")
 const file=library.importSpaceSource({spaceId:"diary-default",path})
 writeFileSync(path,"external changed")
 expect(library.readSpaceSource({id:file.id}).text).toBe("exact text")
 const bin=context.root+"/binary.pdf";writeFileSync(bin,"binary")
 expect(library.importSpaceSource({spaceId:"diary-default",path:bin}).extractionStatus).toBe("unsupported")
 const link=library.addSpaceSourceLink({spaceId:"diary-default",name:"link",url:"https://example.com"})
 expect(library.readSpaceSource({id:link.id})).toMatchObject({text:null,extractionStatus:"reference"})
 expect(()=>library.addSpaceSourceLink({spaceId:"diary-default",name:"bad",url:"file:///etc/passwd"})).toThrow("HTTP")
 library.deleteSpaceSource(file.id);expect(()=>library.readSpaceSource({id:file.id})).toThrow("Source not found")
})
it("guards relation scope through single and bulk moves and reparents before deletion",()=>{
 const root=createDiaryEntry({title:"root"});const parent=library.createChildPage({parentEntryId:root.id,title:"parent"});const child=library.createChildPage({parentEntryId:parent.id,title:"child"});const space=createDocumentSpace({name:"destination"})
 expect(()=>library.validatePageSpaceMove([parent.id],space.id)).toThrow("PAGE_SPACE_MISMATCH")
 expect(()=>library.validatePageSpaceMove([root.id,parent.id,child.id],space.id)).not.toThrow()
 library.reparentDeletedPageChildren(parent.id)
 expect(library.listChildPages(root.id).map(e=>e.id)).toContain(child.id)
})
it("rejects deleted pages/spaces and malformed quote anchors without inserting rows",()=>{
 const entry=createDiaryEntry({title:"page",contentMarkdown:"original"})
 expect(()=>library.addPageComment({entryId:entry.id,body:"bad",revision:0,from:0,to:3,quote:"wrong"})).toThrow("Invalid comment anchor")
 deleteDiaryEntry(entry.id)
 expect(()=>library.visitEntry(entry.id)).toThrow("Page not found")
 const space=createDocumentSpace({name:"gone"});context.db.update(schema.contentSpaces).set({deletedAt:new Date()}).where(awaitlessEq(schema.contentSpaces.id,space.id)).run()
 expect(()=>library.addSpaceSourceLink({spaceId:space.id,name:"no",url:"https://example.com"})).toThrow("Space not found")
 expect(()=>library.libraryOverview({spaceId:space.id})).toThrow("Space not found")
})
it("keeps source bytes private on disk, rejects traversal and restores soft trash",async()=>{
 const path=context.root+"/source.md";writeFileSync(path,"managed bytes")
 const source=library.importSpaceSource({spaceId:"diary-default",path})
 const persisted=context.db.select().from(schema.spaceSources).where(awaitlessEq(schema.spaceSources.id,source.id)).get()
 expect(readFileSync(persisted.localPath,"utf8")).toBe("managed bytes")
 expect(source).not.toHaveProperty("localPath")
 context.db.update(schema.spaceSources).set({localPath:path}).where(awaitlessEq(schema.spaceSources.id,source.id)).run()
 await expect(library.openSpaceSource(source.id)).rejects.toThrow("outside managed storage")
 library.deleteSpaceSource(source.id);expect(library.listSpaceSources({spaceId:"diary-default"}).items).toEqual([])
 library.restoreSpaceSource(source.id);expect(library.readSpaceSource({id:source.id}).text).toBe("managed bytes")
})
it("enforces linked-page invariants in real diary moves and keeps connected folder moves atomic",()=>{
 const folder=createDiaryFolder({name:"connected"});const parent=createDiaryEntry({title:"parent",folderId:folder.id});const child=library.createChildPage({parentEntryId:parent.id,title:"child"});const destination=createDocumentSpace({name:"destination"})
 expect(()=>updateDiaryEntry({id:child.id,spaceId:destination.id,folderId:null,expectedRevision:0})).toThrow("PAGE_SPACE_MISMATCH")
 expect(getDiaryEntry(child.id)?.revision).toBe(0)
 updateDiaryFolder({id:folder.id,spaceId:destination.id,expectedRevision:0})
 expect(getDiaryEntry(parent.id)?.spaceId).toBe(destination.id)
 expect(getDiaryEntry(child.id)?.spaceId).toBe(destination.id)
 expect(library.pageLocation(child.id).parent?.id).toBe(parent.id)
 deleteDiaryEntry(parent.id,{expectedRevision:1})
 expect(library.pageLocation(child.id).parent).toBeNull()
 expect(getDiaryEntry(child.id)?.contentMarkdown).toBe("")
})
it("lists recoverable comments and source trash with correct pagination",()=>{
 const page=createDiaryEntry({title:"comments"});const comment=library.addPageComment({entryId:page.id,body:"restore me",revision:0})
 library.deletePageComment(comment.id)
 expect(library.listPageComments(page.id)).toEqual([])
 expect(library.listPageComments(page.id,true)).toHaveLength(1)
 library.restorePageComment(comment.id);expect(library.listPageComments(page.id)).toHaveLength(1)
 const a=library.addSpaceSourceLink({spaceId:"diary-default",name:"trash",url:"https://example.com/a"})
 library.addSpaceSourceLink({spaceId:"diary-default",name:"live",url:"https://example.com/b"})
 library.deleteSpaceSource(a.id)
 expect(library.listSpaceSources({spaceId:"diary-default",deletedOnly:true,limit:1})).toMatchObject({total:1,nextOffset:null})
 expect(library.listSpaceSources({spaceId:"diary-default",deletedOnly:true}).items[0].id).toBe(a.id)
})
