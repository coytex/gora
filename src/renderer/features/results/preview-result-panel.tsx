"use client"

import { useState } from "react"
import { Popover, PopoverContent, PopoverTrigger } from "../../components/ui/popover"
import { Button } from "../../components/ui/button"
import { useT } from "../../lib/i18n"
import { trpc } from "../../lib/trpc"
import type { ResultCardView } from "../../../shared/preview-results"
import { ResultCard } from "./result-card"
import { isOpenResult } from "./results-lib"
import { useResultActions } from "./use-result-actions"

/** The card of this chat that waits for the owner's decision, or null. */
export function useOpenResultCard(chatId: string): ResultCardView | null {
  const query = trpc.results.forChat.useQuery({ chatId }, { retry: false, refetchInterval: 4_000 })
  const card = query.data ?? null
  return card && isOpenResult(card.state) ? card : null
}

/**
 * Does the card say more than the decision row already does («+7 −1», «Принять», «Отклонить»)? Only then the row offers
 * «Что изменилось»: the agent's words, the pictures, the things it made up, the cards that overlap.
 */
export function resultHasMore(card: Pick<ResultCardView, "summary" | "madeUp" | "overlaps" | "sizes">): boolean {
  return card.summary.trim().length > 0 || card.madeUp.length > 0 || card.overlaps.length > 0 || card.sizes.length > 0
}

/**
 * «Что изменилось»: the result card over the page, as a popover under the decision row (it never pushes the page down).
 * With «Было / Стало» pictures, the agent's words and the decisions the card asks for.
 */
export function PreviewResultPopover({ card, autoApply = false }: { card: ResultCardView; autoApply?: boolean }) {
  const t = useT()
  const actions = useResultActions()
  const [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="sm" data-testid="preview-result-open" className="h-6 flex-shrink-0 px-1.5 text-meta" aria-expanded={open}>
          {t("chat.preview.results.whatChanged")}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" forceDark={false} className="w-[min(440px,calc(100vw-32px))] overflow-y-auto p-2" style={{ maxHeight: "min(60vh, var(--radix-popover-content-available-height))" }} data-testid="preview-result-panel">
        <ResultCard
          card={card}
          showChat={false}
          busy={actions.busyId === card.id}
          conflict={!!actions.conflicts[card.id]}
          onAccept={() => void actions.accept(card)}
          onReject={() => void actions.reject(card)}
          onUndo={() => void actions.undo(card)}
          autoApply={autoApply}
          onRework={(text) => void actions.rework(card, text)}
          onAskResolve={() => void actions.askResolve(card)}
          onOpenChat={() => actions.openChat(card)}
          compact
          onResolve={(item, action, replacement) => void actions.resolve(card, item, action, replacement)}
          onOpenPassport={() => actions.openPassport(card.projectId)}
        />
      </PopoverContent>
    </Popover>
  )
}
