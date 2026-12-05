import { expect, it } from "vitest"
import { readHubSelection, rememberHubSelection } from "./hub-selection-storage"
it("restores exact Hub selection without persisting workspace navigation or leaking profiles", () => {
 const values=new Map<string,string>(), storage={getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>{values.set(key,value)}}
 rememberHubSelection(storage,"profile-a","hub",{chatId:"hub",activeSubChatId:"history-86"})
 rememberHubSelection(storage,"profile-a","hub",{chatId:"code",activeSubChatId:"empty"})
 expect(readHubSelection(storage,"profile-a")).toEqual({chatId:"hub",subChatId:"history-86"})
 expect(readHubSelection(storage,"profile-b")).toBeNull()
 rememberHubSelection(storage,"profile-b","hub",{chatId:"hub",activeSubChatId:"different"})
 expect(readHubSelection(storage,"profile-a")?.subChatId).toBe("history-86")
})
it("ignores malformed persisted selection", () => {
 expect(readHubSelection({getItem:()=>'{',setItem:()=>{}},"a")).toBeNull()
})
