import { useT } from "../../../lib/i18n"
import { ArchivePopover } from "../../agents/ui/archive-popover"
import type { AutoArchiveNote } from "../lib/auto-archive-note"

/** The quiet line on top of «Готово»: what the auto-archive did or is about to do, and a way to the archive. */
export function AutoArchiveLine({ note }: { note: AutoArchiveNote }) {
  const t = useT()
  const text =
    note.kind === "archived"
      ? t("shell.board.note.archived", { count: note.count })
      : note.kind === "total"
      ? t("shell.board.note.total", { count: note.count })
      : t("shell.board.note.upcoming", {
          count: note.count,
          when: note.when.unit === "soon" ? t("shell.board.note.soon") : note.when.unit === "hours" ? t("shell.board.note.inHours", { n: note.when.n }) : t("shell.board.note.inDays", { n: note.when.n }),
        })
  return (
    <span>
      {text}
      {" · "}
      <ArchivePopover trigger={<button type="button" className="text-foreground underline-offset-2 hover:underline">{t("shell.board.note.archive")}</button>} />
    </span>
  )
}
