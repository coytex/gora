import { homedir } from "node:os"
import { getRuntime } from "../../runtime"
import { getAssetStore } from "../assets/service"
import { createChatFiles, type ChatFiles } from "./service"
import { chatRoots } from "./roots"

export * from "./service"
export { chatRoots } from "./roots"

let instance: ChatFiles | null = null

/** The delivery module wired to the running process (asset store, chat folders, profile). */
export function getChatFiles(): ChatFiles {
  instance ??= createChatFiles({
    store: getAssetStore,
    chatRoots,
    profileRoot: () => getRuntime().host.paths.profileRoot,
    homes: () => [...new Set([getRuntime().host.paths.home, homedir()].filter(Boolean))],
  })
  return instance
}
