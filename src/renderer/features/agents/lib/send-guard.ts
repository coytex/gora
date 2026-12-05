/**
 * What a composer checks before a message leaves it:
 *
 *   - a file dropped from this Mac is still uploading to the server: wait
 *     (sending now would drop it from the message);
 *   - the text contains a string shaped like an API key: a chat keeps it in
 *     plain text and replays it to the model provider on every turn, so ask
 *     first (send anyway / cancel). Nothing is stored or changed here.
 */
import { toast } from "sonner"
import { findSecrets } from "../../../../shared/secret-patterns"
import { confirmDialog } from "../../../components/ui/confirm-dialog"
import { translate } from "../../../lib/i18n"

/** The text the owner typed: mention tokens (`@[file:…]`, quotes carried as base64) are not scanned. */
const typedText = (serialized: string): string => serialized.replace(/@\[[^\]]*\]/g, " ")

/** Product names of the key shapes found in `serialized`, each once. */
export function secretKindsIn(serialized: string): string[] {
  return [...new Set(findSecrets(typedText(serialized)).map((match) => match.kind))]
}

/** Resolves true when the message may be sent. */
export async function confirmSend(
  editor: { hasPendingMentions(): boolean } | null | undefined,
  serialized: string,
): Promise<boolean> {
  if (editor?.hasPendingMentions()) {
    toast.info(translate("chat.input.attachStillUploading"))
    return false
  }
  const kinds = secretKindsIn(serialized)
  if (kinds.length === 0) return true
  return confirmDialog({
    title: translate("chat.secretGuard.title"),
    description: translate("chat.secretGuard.body", { kinds: kinds.join(", ") }),
    confirmText: translate("chat.secretGuard.sendAnyway"),
    destructive: true,
  })
}
