import { expect, it, vi } from "vitest"
vi.mock("../chat-modes",()=>({DEFAULT_CHAT_MODE_ID:"hub-default"}))
import { buildHubSystemPrompt } from "../hub-prompt"
import { withHubRuntimeIdentity } from "../hub-role"
it("states application-wide authority and corrects historical Home project identity",()=>{
 const prompt=buildHubSystemPrompt({})
 expect(prompt).toContain("all Gora")
 expect(prompt).toContain("Home is an internal")
 expect(prompt).toContain("cross-project")
})
it("injects the live identity on every resumed model turn without modifying the original text",()=>{
 const original="Continue our conversation"
 const result=withHubRuntimeIdentity(original)
 expect(result).toContain("earlier project-orchestrator identity")
 expect(result).toContain(original)
 expect(original).toBe("Continue our conversation")
})
it("preserves multimodal Claude blocks while adding runtime identity",async()=>{
 const message={type:"user",message:{role:"user",content:[{type:"image",source:{type:"base64",data:"synthetic"}},{type:"text",text:"hello"}]}}
 async function* source(){yield message}
 const result=withHubRuntimeIdentity(source())
 const rows=[];for await(const row of result as AsyncIterable<any>)rows.push(row)
 expect(rows[0].message.content[0].text).toContain("all Gora")
 expect(rows[0].message.content.slice(1)).toEqual(message.message.content)
 expect(message.message.content).toHaveLength(2)
})
vi.mock("../../workspace-intelligence/turn-events",()=>({}))
vi.mock("../../workspace-intelligence/runtime-events",()=>({}))
it("excludes project orchestrator context from Hub even with a registered contributor",async()=>{
 const runtime=await import("../../workspace-intelligence/engine-runtime")
 const contributor=vi.fn(()=>"You are the project orchestrator Home")
 const unregister=runtime.registerWorkspaceEngineContextContributor(contributor)
 try {
  expect(await runtime.resolveWorkspaceEngineContext({workspaceId:"hub",isHub:true})).toBe("")
  expect(contributor).not.toHaveBeenCalled()
 } finally {unregister()}
})
