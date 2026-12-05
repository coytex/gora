import { describe, expect, it } from "vitest"
import { renderToStaticMarkup } from "react-dom/server"
import { createElement } from "react"
import { ContentErrorBoundary } from "./content-error-boundary"

describe("ContentErrorBoundary", () => {
  it("shows the crash page with a reload button instead of the broken chat", () => {
    const boundary = new ContentErrorBoundary({ resetKey: "c1", children: createElement("main", null, "chat") })
    expect(renderToStaticMarkup(boundary.render())).toContain("chat")
    boundary.state = { ...boundary.state, ...ContentErrorBoundary.getDerivedStateFromError() }
    const view = renderToStaticMarkup(boundary.render())
    expect(view).toContain('role="alert"')
    expect(view).toContain("Что-то пошло не так")
    expect(view).toContain("Перезагрузить")
    expect(view).not.toContain(">chat<")
  })

  it("clears the crash when another chat is opened", () => {
    const failed = { failed: true, key: "c1" as string | null | undefined }
    expect(ContentErrorBoundary.getDerivedStateFromProps({ resetKey: "c1" }, failed)).toBeNull()
    expect(ContentErrorBoundary.getDerivedStateFromProps({ resetKey: "c2" }, failed)).toEqual({ failed: false, key: "c2" })
  })
})
