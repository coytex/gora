import { expect, it, vi } from "vitest"
import { DocumentLifecycle } from "./document-lifecycle"
import type { DocumentController } from "./document-controller"

function controller(prepare:()=>Promise<void>) {return {prepareClose:vi.fn(prepare),cancelClose:vi.fn()} as unknown as DocumentController}
function setup(c:DocumentController) {
  const api={onPrepare:vi.fn(),onCancel:vi.fn(),acknowledge:vi.fn()},frozen=vi.fn()
  const l=new DocumentLifecycle(new Map([["a",c]]),api,frozen)
  return {l,api,frozen}
}
it("does not grant unload or emit stale ACK after main cancels a slow recovery",async()=>{
  let resolve!:()=>void;const c=controller(()=>new Promise<void>(r=>{resolve=r}));const {l,api,frozen}=setup(c)
  const p=l.prepare("one");expect(frozen).toHaveBeenLastCalledWith(true);l.cancel("one");resolve();await p
  expect(api.acknowledge).not.toHaveBeenCalled();expect(l.allowUnload).toBe(false);expect(c.cancelClose).toHaveBeenCalled();expect(frozen).toHaveBeenLastCalledWith(false)
})
it("grants unload only after durability and ignores unrelated cancellation",async()=>{
  let resolve!:()=>void;const c=controller(()=>new Promise<void>(r=>{resolve=r}));const {l,api}=setup(c)
  const p=l.prepare("one");expect(l.allowUnload).toBe(false);l.cancel("stale");resolve();await p
  expect(l.allowUnload).toBe(true);expect(api.acknowledge).toHaveBeenCalledWith({requestId:"one",ready:true})
  l.cancel("one");expect(l.allowUnload).toBe(false)
})
it("failed persistence reports failure and unfreezes the live editor",async()=>{
  const c=controller(async()=>{throw new Error("disk full")});const {l,api,frozen}=setup(c);await l.prepare("one")
  expect(api.acknowledge).toHaveBeenCalledWith({requestId:"one",ready:false,error:"disk full"});expect(l.allowUnload).toBe(false);expect(frozen).toHaveBeenLastCalledWith(false)
})
