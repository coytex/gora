import { expect, it } from "vitest"
import { openAICompatibleSaveSchema, isOpenAICompatibleProviderId } from "./openai-compatible"
import { AGENT_PROVIDER_IDS, getSelectableChatProviderIds, resolveChatProviderForNewWork, type ProviderAvailabilitySnapshot, type ProviderPublicStatus } from "./provider-policy"
it("validates explicit API roots without embedded credentials or non-HTTP transport",()=>{
 for(const baseUrl of ["file:///tmp/server","https://user:secret@example.com/v1","https://example.com/v1?key=secret","https://example.com/#fragment"]){
  expect(openAICompatibleSaveSchema.safeParse({name:"A",baseUrl}).success).toBe(false)
 }
 expect(openAICompatibleSaveSchema.parse({name:" Local ",baseUrl:"http://localhost:1234/v1/",models:["m","m"]})).toMatchObject({name:"Local",baseUrl:"http://localhost:1234/v1",models:["m"]})
 expect(isOpenAICompatibleProviderId("openai:local")).toBe(true)
 expect(isOpenAICompatibleProviderId("openai:../secret")).toBe(false)
})
it("selects enabled direct providers without adding them to built-in CLI provider IDs",()=>{
 const snapshot:ProviderAvailabilitySnapshot={revision:0,canonicalDefault:"cursor",customModel:null,availableProviderIds:[],
  providers:Object.fromEntries(AGENT_PROVIDER_IDS.map(id=>[id,{id,label:id,available:false,configured:false,credentialSource:null,reason:"not-configured",detail:null}])) as Record<(typeof AGENT_PROVIDER_IDS)[number],ProviderPublicStatus>,
  openaiCompatible:[{id:"openai:local",name:"Local",baseUrl:"http://localhost/v1",hasApiKey:false,models:["m"],defaultModel:"m",enabled:true},
   {id:"openai:disabled",name:"Disabled",baseUrl:"https://example.com/v1",hasApiKey:true,models:["m"],defaultModel:"m",enabled:false}]}
 expect(getSelectableChatProviderIds(snapshot)).toEqual(["openai:local"])
 expect(resolveChatProviderForNewWork("openai:local",snapshot)).toBe("openai:local")
 expect(resolveChatProviderForNewWork("openai:disabled",snapshot)).toBe("openai:local")
 expect(AGENT_PROVIDER_IDS).not.toContain("openai:local")
})
import { applyModelFilter, openAICompatibleTestSchema } from "./openai-compatible"
it("accepts the model filter and preset, and old rows without them stay valid", () => {
 const old = openAICompatibleSaveSchema.parse({name:"A",baseUrl:"http://localhost:1/v1"})
 expect(old.modelFilter).toBeUndefined()
 expect(old.presetId).toBeUndefined()
 const next = openAICompatibleSaveSchema.parse({name:"A",baseUrl:"https://api.outrun.to/v1/",presetId:"outrun",modelFilter:{mode:"only",ids:["x","x","y"]}})
 expect(next.baseUrl).toBe("https://api.outrun.to/v1")
 expect(next.modelFilter).toEqual({mode:"only",ids:["x","y"]})
 expect(openAICompatibleSaveSchema.parse({name:"A",baseUrl:"http://localhost:1/v1",modelFilter:null}).modelFilter).toBeNull()
 expect(openAICompatibleSaveSchema.safeParse({name:"A",baseUrl:"http://localhost:1/v1",presetId:"bad id!"}).success).toBe(false)
 expect(openAICompatibleSaveSchema.safeParse({name:"A",baseUrl:"http://localhost:1/v1",modelFilter:{mode:"some",ids:[]}}).success).toBe(false)
})
it("applies the model filter to the listed models", () => {
 const listed = ["a","b","c"]
 expect(applyModelFilter(listed, undefined)).toEqual(["a","b","c"])
 expect(applyModelFilter(listed, {mode:"all",ids:["a"]})).toEqual(["a","b","c"])
 expect(applyModelFilter(listed, {mode:"only",ids:["c","a"]})).toEqual(["a","c"])
 // Nothing left (every chosen model was renamed upstream): offer everything rather than an empty list.
 expect(applyModelFilter(listed, {mode:"only",ids:["gone"]})).toEqual(["a","b","c"])
 expect(applyModelFilter([{id:"a"},{id:"b"}], {mode:"only",ids:["b"]})).toEqual([{id:"b"}])
})
it("validates the «Проверить» input like a save: an API root, no credentials in the URL", () => {
 expect(openAICompatibleTestSchema.parse({baseUrl:"https://api.outrun.to/v1/",apiKey:" k "})).toEqual({baseUrl:"https://api.outrun.to/v1",apiKey:"k"})
 expect(openAICompatibleTestSchema.safeParse({baseUrl:"https://u:p@x.test/v1"}).success).toBe(false)
 expect(openAICompatibleTestSchema.safeParse({baseUrl:"ftp://x.test/v1"}).success).toBe(false)
})
