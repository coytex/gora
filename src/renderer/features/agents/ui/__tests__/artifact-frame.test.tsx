/** The iframe of an html artifact carries the sandbox, the CSP and no way out. */
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

vi.mock("next-themes", () => ({ useTheme: () => ({ resolvedTheme: "dark" }) }))
vi.mock("../../../../components/chat-markdown-renderer", () => ({ ChatMarkdownRenderer: () => null }))
vi.mock("../../../../components/mermaid-block", () => ({ MermaidBlock: () => null }))
vi.mock("../../../../lib/trpc", () => ({ trpc: {} }))

import { ArtifactFrame } from "../artifact-card"

describe("ArtifactFrame", () => {
  const html = renderToStaticMarkup(<ArtifactFrame kind="html" source="<h1>x</h1>" dark title="t" />)
  it("is sandboxed with scripts only", () => {
    expect(html).toContain('sandbox="allow-scripts"')
    expect(html).not.toContain("allow-same-origin")
    expect(html).not.toContain("allow-top-navigation")
  })
  it("has the csp attribute, no referrer and no device permissions", () => {
    expect(html).toContain("csp=")
    expect(html).toContain("connect-src &#x27;none&#x27;")
    expect(html).toMatch(/referrerpolicy="no-referrer"/i)
    expect(html).toContain('allow=""')
  })
  it("renders the page through srcdoc, never a src URL", () => {
    expect(html).toMatch(/srcdoc=/i)
    expect(html).not.toMatch(/\ssrc=/)
  })
})
