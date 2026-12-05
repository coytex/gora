import { describe, expect, it } from "vitest"
import { renderToStaticMarkup } from "react-dom/server"
import { ChatOpenError, ChatOpenSkeleton, RefreshDot } from "../chat-open-skeleton"

describe("chat open skeleton", () => {
  it("draws message bubbles, and with a header also the title row (the shared SkeletonRows chat variant)", () => {
    const body = renderToStaticMarkup(<ChatOpenSkeleton />)
    expect(body).toContain("data-chat-open-skeleton")
    expect(body).toContain("gora-skeleton")
    expect(body).not.toContain('data-skeleton-list="chat"')
    const withHeader = renderToStaticMarkup(<ChatOpenSkeleton withHeader />)
    expect(withHeader).toContain('data-skeleton-list="chat"')
    expect(withHeader).toContain("Открываю чат")
  })

  it("has no bare text placeholder", () => {
    expect(renderToStaticMarkup(<ChatOpenSkeleton />)).not.toContain("Открываю чат…")
  })

  it("the refresh indicator is one announced line with no text and no layout of its own", () => {
    const html = renderToStaticMarkup(<RefreshDot />)
    expect(html).toContain("data-chat-refresh")
    expect(html).toContain("absolute")
    expect(html).toContain("pointer-events-none")
    expect(html).toContain('aria-label="Обновляю чат"')
  })

  it("the error offers a retry", () => {
    const html = renderToStaticMarkup(<ChatOpenError onRetry={() => {}} />)
    expect(html).toContain("Не удалось загрузить чат")
    expect(html).toContain("Повторить")
  })
})
