const mockCall = jest.fn();
jest.mock("../../native", () => ({...jest.requireActual("../../native"), call: (...args: unknown[]) => mockCall(...args)}));
import {hubChatId, __resetHubChat} from "../hub-chat";
import {resetCapabilities} from "../capabilities";

const missing = () => Promise.reject({code: "PROCEDURE_MISSING"});
const tooLarge = () => Promise.reject({code: "FRAME_TOO_LARGE"});

describe("hubChatId", () => {
  beforeEach(() => {mockCall.mockReset(); __resetHubChat(); resetCapabilities();});
  it("asks the light chats.hubId (a query) and caches it per account: the heavy ensureMain is never asked", async () => {
    mockCall.mockResolvedValue({id: "hub1", kind: "hub", canonicalSubChatId: "s1"});
    await expect(hubChatId("a")).resolves.toBe("hub1");
    await expect(hubChatId("a")).resolves.toBe("hub1");
    expect(mockCall).toHaveBeenCalledTimes(1);
    expect(mockCall).toHaveBeenCalledWith("chats.hubId", {}, false);
    expect(mockCall).not.toHaveBeenCalledWith("chats.ensureMain", expect.anything(), expect.anything());
  });
  it("another account asks again (the id belongs to a server)", async () => {
    mockCall.mockResolvedValueOnce({id: "x"}).mockResolvedValueOnce({id: "y"});
    await expect(hubChatId("a")).resolves.toBe("x");
    await expect(hubChatId("b")).resolves.toBe("y");
  });
  it("an older server without the light route is served by ensureMain, and the missing route is not asked again", async () => {
    mockCall.mockImplementation((path: string) => path === "chats.hubId" ? missing() : Promise.resolve({id: "hub-old"}));
    await expect(hubChatId("a")).resolves.toBe("hub-old");
    __resetHubChat();
    await expect(hubChatId("a")).resolves.toBe("hub-old");
    expect(mockCall.mock.calls.filter(([path]) => path === "chats.hubId")).toHaveLength(1);
    expect(mockCall).toHaveBeenCalledWith("chats.ensureMain", {includeMessages: false}, true);
  });
  it("a server that rejects the includeMessages field gets the plain ensureMain", async () => {
    mockCall.mockImplementation((path: string, input: {includeMessages?: boolean}) => path === "chats.hubId" ? missing()
      : path === "chats.ensureMain" && input.includeMessages === false ? Promise.reject({code: "HTTP_400"}) : Promise.resolve({id: "hub-plain"}));
    await expect(hubChatId("a")).resolves.toBe("hub-plain");
    expect(mockCall).toHaveBeenCalledWith("chats.ensureMain", {}, true);
  });
  it("a hub that outgrew one frame is found in the chat list (kind hub)", async () => {
    mockCall.mockImplementation((path: string) => path === "chats.hubId" ? missing() : path === "chats.ensureMain" ? tooLarge() : Promise.resolve([{id: "w", kind: "workspace"}, {id: "hub-big", kind: "hub"}]));
    await expect(hubChatId("a")).resolves.toBe("hub-big");
  });
  it("no hub in the list either: the real FRAME_TOO_LARGE is the failure, and it is not cached", async () => {
    mockCall.mockImplementation((path: string) => path === "chats.hubId" ? missing() : path === "chats.ensureMain" ? tooLarge() : Promise.resolve([]));
    await expect(hubChatId("a")).rejects.toMatchObject({code: "FRAME_TOO_LARGE"});
    mockCall.mockImplementation(() => Promise.resolve({id: "later"}));
    await expect(hubChatId("a")).resolves.toBe("later");
  });
  it("a refusal of the light route is not mistaken for an old server (nothing heavy is asked)", async () => {
    mockCall.mockRejectedValue({code: "FORBIDDEN"});
    await expect(hubChatId("a")).rejects.toMatchObject({code: "FORBIDDEN"});
    expect(mockCall).toHaveBeenCalledTimes(1);
  });
  it("a failure is not cached and says NO_HUB when the server returns nothing", async () => {
    mockCall.mockResolvedValueOnce(null).mockResolvedValueOnce({id: "hub2"});
    await expect(hubChatId("b")).rejects.toThrow("NO_HUB");
    await expect(hubChatId("b")).resolves.toBe("hub2");
  });
});
