import { useT } from "../../../lib/i18n"
import { Skeleton } from "../../../components/ui/skeleton"
import { cn } from "../../../lib/utils"

const ASSISTANT_LINES = [
  ["w-[92%]", "w-[78%]", "w-[55%]"],
  ["w-[88%]", "w-[62%]"],
  ["w-[95%]", "w-[84%]", "w-[40%]"],
]

// User bubbles sit on the left at full width, like the real feed
export function ChatMessagesSkeleton({ className }: { className?: string }) {
  const t = useT()
  return (
    <div
      role="status"
      aria-label={t("chat.skeleton.loading")}
      className={cn("h-full w-full overflow-hidden", className)}
    >
      <div className="mx-auto flex max-w-2xl flex-col gap-6 px-4 pt-6">
        <Skeleton className="h-9 w-full rounded-lg" />
        <div className="flex flex-col gap-2">
          {ASSISTANT_LINES[0].map((w, i) => (
            <Skeleton key={i} className={cn("h-4", w)} />
          ))}
        </div>
        <Skeleton className="h-9 w-full rounded-lg" />
        <div className="flex flex-col gap-2">
          {ASSISTANT_LINES[1].map((w, i) => (
            <Skeleton key={i} className={cn("h-4", w)} />
          ))}
        </div>
        <Skeleton className="h-14 w-full rounded-lg" />
        <div className="flex flex-col gap-2">
          {ASSISTANT_LINES[2].map((w, i) => (
            <Skeleton key={i} className={cn("h-4", w)} />
          ))}
        </div>
      </div>
    </div>
  )
}

export function ListRowsSkeleton({
  rows = 6,
  className,
}: {
  rows?: number
  className?: string
}) {
  const t = useT()
  const widths = ["w-[70%]", "w-[55%]", "w-[80%]", "w-[60%]", "w-[75%]", "w-[50%]"]
  return (
    <div
      role="status"
      aria-label={t("chat.skeleton.loading")}
      className={cn("flex flex-col gap-1 px-2 py-2", className)}
    >
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="flex h-8 items-center gap-2 px-2">
          <Skeleton className="size-4 shrink-0 rounded-sm" />
          <Skeleton className={cn("h-3", widths[i % widths.length])} />
        </div>
      ))}
    </div>
  )
}
