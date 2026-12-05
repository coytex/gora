"use client"

import { useState } from "react"
import type { PassportQuestionView } from "../../../shared/passport"
import { Button } from "../../components/ui/button"
import { useT } from "../../lib/i18n"

/**
 * «Нужен телефон для подвала»: an agent needs a real-world fact the passport lacks and went on with a placeholder.
 * The answer goes to the passport and to that chat's agent; «Пока оставить заглушку» only closes the question.
 */
export function QuestionCard({ question, onAnswer, onStub }: { question: PassportQuestionView; onAnswer: (value: string) => void; onStub: () => void }) {
  const t = useT()
  const [text, setText] = useState("")
  const send = () => {
    const value = text.trim()
    if (!value) return
    onAnswer(value)
    setText("")
  }
  return (
    <div className="flex min-w-0 flex-col gap-1.5 rounded-md border border-primary/40 bg-background p-3" data-testid="passport-question">
      <p className="min-w-0 break-words text-body font-medium text-foreground">{t("chat.preview.results.questionTitle", { what: question.what })}</p>
      <div className="flex min-w-0 flex-col text-meta text-muted-foreground">
        <span className="truncate">{question.chatName || t("chat.preview.results.chatFallback")}</span>
        {question.placeholder ? <span className="break-words">{t("chat.preview.results.questionPlaceholderLine", { placeholder: question.placeholder })}</span> : null}
        {question.where ? <span className="break-words">{t("chat.preview.results.questionWhere", { where: question.where })}</span> : null}
      </div>
      <div className="flex items-center gap-1">
        <input
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              event.preventDefault()
              send()
            }
          }}
          placeholder={t("chat.preview.results.questionInput")}
          className="h-7 min-w-0 flex-1 rounded-md border border-input bg-background px-2 text-body outline-none focus:border-primary"
          data-testid="passport-question-input"
        />
        <Button size="sm" className="h-7 px-2 text-meta" disabled={text.trim() === ""} onClick={send} data-testid="passport-question-send">
          {t("chat.preview.results.questionSend")}
        </Button>
      </div>
      <div>
        <Button variant="ghost" size="sm" className="h-6 px-2 text-meta" onClick={onStub} data-testid="passport-question-stub">
          {t("chat.preview.results.questionStub")}
        </Button>
      </div>
    </div>
  )
}
