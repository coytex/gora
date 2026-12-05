import { getAssetStore } from "../assets/service"
import { getChatFiles } from "../chat-files"
import { createDecks, type Decks } from "./store"

export * from "./store"

let instance: Decks | null = null

/** The deck store wired to the running process (asset store, chat folders). */
export function getDecks(): Decks {
  instance ??= createDecks({ store: getAssetStore, files: getChatFiles() })
  return instance
}
