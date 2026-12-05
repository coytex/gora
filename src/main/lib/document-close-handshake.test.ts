import { expect, it, vi, afterEach } from "vitest"
import { DocumentCloseHandshake } from "./document-close-handshake"
afterEach(()=>vi.useRealTimers())
const target=(id:number)=>({id,send:vi.fn()})
it("waits for every window and ignores foreign, stale and duplicate ACKs",async()=>{
  const a=target(1),b=target(2),h=new DocumentCloseHandshake();const p=h.prepare([a,b],1000)
  const id=a.send.mock.calls[0][1];let ready=false;p.then(()=>{ready=true})
  h.acknowledge(3,{requestId:id,ready:true});h.acknowledge(1,{requestId:"stale",ready:true});await Promise.resolve();expect(ready).toBe(false)
  h.acknowledge(1,{requestId:id,ready:true});h.acknowledge(1,{requestId:id,ready:true});await Promise.resolve();expect(ready).toBe(false)
  h.acknowledge(2,{requestId:id,ready:true});await p;expect(ready).toBe(true)
})
it("timeout cancels every frozen renderer and rejects without cleanup permission",async()=>{
  vi.useFakeTimers();const a=target(1),h=new DocumentCloseHandshake();const p=h.prepare([a],1000)
  const rejected=expect(p).rejects.toThrow("timed out");await vi.advanceTimersByTimeAsync(1000);await rejected
  expect(a.send.mock.calls.map(x=>x[0])).toEqual(["documents:prepare-close","documents:cancel-close"])
})
it("a failed recovery cancels the whole preparation including ready windows",async()=>{
  const a=target(1),b=target(2),h=new DocumentCloseHandshake();const p=h.prepare([a,b],1000)
  const id=a.send.mock.calls[0][1];h.acknowledge(1,{requestId:id,ready:true});h.acknowledge(2,{requestId:id,ready:false,error:"disk full"})
  await expect(p).rejects.toThrow("disk full");expect(a.send).toHaveBeenLastCalledWith("documents:cancel-close",id)
})
