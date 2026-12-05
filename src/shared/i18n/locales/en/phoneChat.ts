/** English strings of the phone area «chat». */
import type { Messages } from "../../index"
import type { phoneChat as ru } from "../ru/phoneChat"

export const phoneChat: Messages<typeof ru> = {
  plus: { title: "Add", attach: "Attach a file", mode: "Mode", agent: "Agent", plan: "Plan" },
  mic: { start: "Voice input", stop: "Stop recording", busy: "Transcribing" },
  model: {
    title: "Model",
    pick: "Pick a model",
    providers: "Provider",
    depth: "Reasoning depth",
    all: "All models and settings",
    locked: "This chat already has a provider. Another one opens in a new chat.",
    ultra: "Ultra",
  },
  title: { close: "Close chat", more: "Chat menu", persona: "Change personality" },
  msg: { sheet: "Message", copy: "Copy", select: "Select text", fork: "Branch from here", selectTitle: "Message text" },
}
