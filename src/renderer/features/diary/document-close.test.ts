import { expect, it, vi } from "vitest"
import { DocumentController } from "./document-controller"

function setup() {
  const io = { save: vi.fn(async (x: {title:string;contentMarkdown:string;expectedRevision:number}) => ({...x,revision:x.expectedRevision+1})), recover: vi.fn(async()=>null), persistDraft:vi.fn(async()=>{}),clearDraft:vi.fn(async()=>{}) }
  return {io,c:new DocumentController({id:"a",title:"A",contentMarkdown:"old",revision:0},io,60000)}
}
it("prepares close by saving and rejects edits until cancellation", async()=>{
  const {c,io}=setup();c.edit({markdown:"latest"});await c.prepareClose()
  c.edit({markdown:"after ack"});expect(c.getSnapshot().markdown).toBe("latest")
  expect(io.save).toHaveBeenCalledOnce();expect(c.getSnapshot().dirty).toBe(false)
  c.cancelClose();c.edit({markdown:"resumed"});expect(c.getSnapshot().markdown).toBe("resumed");c.dispose()
})
it("acknowledges failed save only after recovery persistence resolves",async()=>{
  const {c,io}=setup();io.save.mockRejectedValue(new Error("offline"));c.edit({markdown:"latest"})
  await Promise.resolve();await Promise.resolve()
  let release!:()=>void;io.persistDraft.mockImplementation(()=>new Promise<void>(r=>{release=r}))
  let ready=false;const pending=c.prepareClose().then(()=>{ready=true})
  await vi.waitFor(()=>expect(release).toBeTypeOf("function"));expect(ready).toBe(false)
  release();await pending;expect(c.getSnapshot().dirty).toBe(true);c.dispose()
})
it("does not acknowledge a dirty document if save and recovery both fail",async()=>{
  const {c,io}=setup();io.save.mockRejectedValue(new Error("offline"));io.persistDraft.mockRejectedValue(new Error("disk full"));c.edit({markdown:"latest"})
  await expect(c.prepareClose()).rejects.toThrow("disk full")
  expect(c.getSnapshot().dirty).toBe(true);c.cancelClose();c.edit({title:"retry"});expect(c.getSnapshot().title).toBe("retry");c.dispose()
})
it("persists a conflict draft without replacing the external database version",async()=>{
  const {c,io}=setup();c.edit({markdown:"mine"});c.receive({id:"a",title:"A",contentMarkdown:"theirs",revision:1})
  await c.prepareClose();expect(io.save).not.toHaveBeenCalled();expect(io.persistDraft).toHaveBeenLastCalledWith({title:"A",contentMarkdown:"mine",baseRevision:0});c.dispose()
})
