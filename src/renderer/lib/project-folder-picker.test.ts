import { beforeEach, describe, expect, it, vi } from "vitest"
const f = vi.hoisted(() => ({ target: { kind: "server", serverId: "s", profileId: "p", status: "connected" } as any }))
vi.mock("./runtime-target", () => ({ getRuntimeTarget: () => f.target, isProfileFenced: (target:any) => target?.kind === "local" && Boolean(target.fence) }))
import { openRuntimeProjectFolder, getServerDirectoryRequest, settleServerDirectoryRequest } from "./project-folder-picker"
beforeEach(() => { const pending=getServerDirectoryRequest();if(pending)settleServerDirectoryRequest(pending.id,null);f.target={kind:"server",serverId:"s",profileId:"p",status:"connected"} })
describe("project folder runtime selection", () => {
  it("sends only the chosen server path after explicit confirmation", async () => {
    const open=vi.fn(async(input?:{path:string})=>({id:"project",...input}));const result=openRuntimeProjectFolder(open)
    expect(open).not.toHaveBeenCalled();const request=getServerDirectoryRequest()!;expect(request.profileKey).toBe("s/p")
    settleServerDirectoryRequest(request.id,"/srv/gora/files/workspaces/android");await expect(result).resolves.toMatchObject({path:"/srv/gora/files/workspaces/android"})
    expect(open).toHaveBeenCalledOnce()
  })
  it("cancels without registering a project",async()=>{const open=vi.fn();const result=openRuntimeProjectFolder(open);settleServerDirectoryRequest(getServerDirectoryRequest()!.id,null);await expect(result).resolves.toBeNull();expect(open).not.toHaveBeenCalled()})
  it("rejects a delayed selection after profile change without sending the path",async()=>{const open=vi.fn();const result=openRuntimeProjectFolder(open);f.target.profileId="other";settleServerDirectoryRequest(getServerDirectoryRequest()!.id,"/srv/gora/files/a");await expect(result).rejects.toThrow(/профиль/);expect(open).not.toHaveBeenCalled()})
  it("never starts local fallback when offline or fenced",async()=>{const open=vi.fn();f.target.status="offline";await expect(openRuntimeProjectFolder(open)).rejects.toThrow(/подключения/);f.target={kind:"local",fence:{}};await expect(openRuntimeProjectFolder(open)).rejects.toThrow(/перенесён/);expect(open).not.toHaveBeenCalled()})
  it("preserves the native picker for an unfenced local profile",async()=>{f.target={kind:"local"};const open=vi.fn(async()=>"local");await expect(openRuntimeProjectFolder(open)).resolves.toBe("local");expect(getServerDirectoryRequest()).toBeNull();expect(open).toHaveBeenCalledWith()})
  it("does not allow stale dialog decisions or concurrent pending dialogs",async()=>{const open=vi.fn();const first=openRuntimeProjectFolder(open);const pending=getServerDirectoryRequest()!;await expect(openRuntimeProjectFolder(open)).rejects.toThrow(/уже открыт/);expect(settleServerDirectoryRequest("wrong",'/srv/gora/files/a')).toBe(false);settleServerDirectoryRequest(pending.id,null);await first;expect(open).not.toHaveBeenCalled()})
})
