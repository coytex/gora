import { toast } from "sonner"
import { Button } from "../../../components/ui/button"
import { Copy } from "../../../icons/gora"
import { useT } from "../../../lib/i18n"

/** A command to copy into the owner's own Terminal. */
export function CopyLine({ text, label }: { text: string; label: string }) {
  const t = useT()
  return <div className="pe-copy" data-testid="pe-copy">
    <code>{text}</code>
    <Button variant="ghost" size="icon" className="h-6 w-6" aria-label={label} title={label} onClick={() => { void navigator.clipboard?.writeText(text).then(() => toast.success(t("mobileEmulator.copied")), () => undefined) }}><Copy className="h-3.5 w-3.5" /></Button>
  </div>
}
