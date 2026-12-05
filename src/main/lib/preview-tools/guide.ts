import { isOpenAICompatibleProviderId } from "../../../shared/openai-compatible"
import { secretsGuideForChat } from "../secrets/guide"
import { previewGuide } from "../../../shared/preview-guide"
import { getPreviewBridge } from "../../../server/preview-bridge"
import { passportSectionForChat } from "../passport"
import { mobileGuide } from "../mobile-preview/guide"
import { mobilePreviewAvailable, mobileToolsOfferedForChat } from "../mobile-preview"

/**
 * The Preview section of an agent's prompt for this chat, or "" when the tools cannot work now (no Mac with
 * preview support connected, the chat has no project: hub chats never do). `GORA_PREVIEW_GUIDE=0` switches it
 * off, `GORA_PREVIEW_AUTOCHECK=0` drops the "check after UI changes" paragraph.
 */
export function previewGuideForChat(chatId: string | undefined, provider: string): string {
  return [previewOnlyGuide(chatId, provider), mobileOnlyGuide(chatId, provider), passportSectionForChat(chatId, provider), secretsGuideForChat(chatId)].filter(Boolean).join("\n\n")
}

/** The phone-emulator paragraph: only where the agent Docker exists and the chat's project looks like a mobile app (or a phone runs for it). `GORA_PREVIEW_GUIDE=0` switches it off too. */
function mobileOnlyGuide(chatId: string | undefined, provider: string): string {
  if (!chatId || process.env.GORA_PREVIEW_GUIDE === "0" || !mobilePreviewAvailable() || !mobileToolsOfferedForChat(chatId)) return ""
  return mobileGuide({ compact: isOpenAICompatibleProviderId(provider) })
}

function previewOnlyGuide(chatId: string | undefined, provider: string): string {
  if (!chatId || process.env.GORA_PREVIEW_GUIDE === "0") return ""
  const bridge = getPreviewBridge()
  if (!bridge?.available(chatId)) return ""
  return previewGuide({ compact: isOpenAICompatibleProviderId(provider), autoCheck: process.env.GORA_PREVIEW_AUTOCHECK !== "0" })
}
