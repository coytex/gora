import { expect, it } from "vitest"
import { acpErrorFinish, hasAcpAssistantOutput, isAcpOutputChunk } from "../../acp-output"
it("rejects step-start-only success but accepts actual assistant output",()=>{
 expect(hasAcpAssistantOutput({parts:[{type:"step-start"}]})).toBe(false)
 expect(hasAcpAssistantOutput({parts:[{type:"text",text:" "}]})).toBe(false)
 expect(hasAcpAssistantOutput({parts:[{type:"text",text:"Hello"}]})).toBe(true)
 expect(hasAcpAssistantOutput({parts:[{type:"tool-documents",state:"output-available",output:{ok:true}}]})).toBe(true)
 expect(hasAcpAssistantOutput({parts:[{type:"tool-documents",state:"input-streaming"}]})).toBe(false)
})
it("distinguishes stream bookkeeping from text and tool output",()=>{
 expect(isAcpOutputChunk({type:"start"})).toBe(false)
 expect(isAcpOutputChunk({type:"start-step"})).toBe(false)
 expect(isAcpOutputChunk({type:"text-delta",delta:""})).toBe(false)
 expect(isAcpOutputChunk({type:"text-delta",delta:"Hello"})).toBe(true)
 expect(isAcpOutputChunk({type:"tool-output-available"})).toBe(true)
})

it("marks an empty-response terminal receipt as error while retaining provider metadata",()=>{
 const original={type:"finish",finishReason:"stop",messageMetadata:{provider:"kimi",sessionId:"synthetic",resultSubtype:"success"}}
 expect(acpErrorFinish(original)).toEqual({type:"finish",finishReason:"error",messageMetadata:{provider:"kimi",sessionId:"synthetic",resultSubtype:"error"}})
 expect(original.finishReason).toBe("stop")
 expect(acpErrorFinish()).toMatchObject({type:"finish",finishReason:"error",messageMetadata:{resultSubtype:"error"}})
})
