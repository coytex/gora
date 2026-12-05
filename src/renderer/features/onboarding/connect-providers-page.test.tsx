import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, expect, it, vi } from "vitest"
const state=vi.hoisted(()=>({snapshot:{} as any,button:{} as any,setDefault:vi.fn(),setSelected:vi.fn()}))
vi.mock("jotai",()=>({useAtom:()=>['cursor',state.setDefault],useSetAtom:()=>state.setSelected}))
vi.mock("../../lib/atoms",()=>({defaultWorkspaceProviderAtom:{}}))
vi.mock("../agents/atoms",()=>({lastSelectedAgentIdAtom:{}}))
vi.mock("../agents/hooks/use-provider-availability",()=>({useProviderAvailability:()=>({data:state.snapshot})}))
vi.mock("../providers/providers-panel",()=>({ProvidersPanel:()=>null}))
vi.mock("../../components/ui/logo",()=>({Logo:()=>null}))
vi.mock("../../icons/gora",()=>({ArrowRight:()=>null,X:()=>null}))
vi.mock("../providers/secret-storage-notice",()=>({SecretStorageNotice:()=>null}))
vi.mock("../../components/dialogs/settings-tabs/agents-server-runtime-tab",()=>({AgentsServerRuntimeTab:()=>null}))
vi.mock("../../lib/i18n",async()=>{const {createTranslator}=await import("../../../shared/i18n");const {catalogs}=await import("../../../shared/i18n/catalogs");const tr=createTranslator(catalogs);return {useT:()=>(key:string,params?:any)=>tr("en",key,params)}})
vi.mock("../../components/ui/button",()=>({Button:(props:any)=>{if(String(props.className??"").includes("h-9"))state.button=props;return <button disabled={props.disabled}>{props.children}</button>}}))
import { ConnectProvidersPage } from "./connect-providers-page"
beforeEach(()=>{vi.clearAllMocks();state.snapshot={availableProviderIds:[],providers:{},openaiCompatible:[{id:'openai:local',name:'Local server',enabled:true,models:['model'],defaultModel:'model',baseUrl:'http://localhost/v1',hasApiKey:false}]}})
it("allows a custom-only installation to continue and selects its endpoint without changing builtin default",()=>{
 const onContinue=vi.fn();const html=renderToStaticMarkup(<ConnectProvidersPage onContinue={onContinue}/>)
 expect(html).toContain('Continue with Local server');expect(state.button.disabled).toBe(false)
 state.button.onClick();expect(state.setSelected).toHaveBeenCalledWith('openai:local');expect(state.setDefault).not.toHaveBeenCalled();expect(onContinue).toHaveBeenCalledOnce()
})
it("does not enable Continue for a disabled custom-only connection",()=>{
 state.snapshot.openaiCompatible[0].enabled=false
 const html=renderToStaticMarkup(<ConnectProvidersPage onContinue={()=>{}}/>)
 expect(state.button.disabled).toBe(true);expect(html).toContain('Connect a provider to continue')
})
it("never leaves the person stuck: it offers the server and a skip",()=>{
 const onSkip=vi.fn()
 const html=renderToStaticMarkup(<ConnectProvidersPage onContinue={()=>{}} onSkip={onSkip}/>)
 expect(html).toContain('Connect to a server');expect(html).toContain('Skip for now')
})
