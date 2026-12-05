import type { Messages } from "../../index"
import type { seededNames as source } from "../ru/seededNames"

export const seededNames: Messages<typeof source> = {
  hubMode: "Main",
  diarySpace: "Diary",
  notesSpace: "Notes",
  notesSpaceDescription: "Notes from the former notes vault",
  documentsProject: "Documents",
  documentChat: "Chat · {space}",
}
