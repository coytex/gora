import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { expect, it, vi } from "vitest"
vi.mock("sonner",()=>({toast:{success:vi.fn()}}))
vi.mock("./use-models-config",()=>({
 choiceFromSelection:(provider:string,model:string|null)=>({provider,model,effort:"normal"}),
 sameChoice:(a:any,b:any)=>Boolean(a&&b&&a.provider===b.provider&&a.model===b.model),
 useChatModelChoice:()=>({override:null,remember:vi.fn()}),
 useModelsConfig:()=>({config:{default:{provider:"kimi",model:null,effort:"fast"},purposes:{},revision:3,updatedAt:0},save:vi.fn(),saving:false}),
}))
import { ModelDefaultFooter } from "./model-default-footer"
it("offers «Сделать по умолчанию» for a built-in provider but never for an OpenAI-compatible connection",()=>{
 const footer=(provider:string)=>renderToStaticMarkup(<ModelDefaultFooter provider={provider} modelId="opus" reasoning={null} onOpenSettings={()=>{}}/>)
 expect(footer("claude-code")).toContain("Сделать по умолчанию")
 expect(footer("openai:local")).not.toContain("Сделать по умолчанию")
 expect(footer("openai:local")).toContain("Выбор действует только в этом чате")
})
