// @vitest-environment jsdom
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const { queries, release, startMutate } = vi.hoisted(() => ({
  queries: [] as Array<{ input: Record<string, unknown>; enabled: boolean | undefined }>,
  release: vi.fn(() => Promise.resolve({ ok: true })),
  startMutate: vi.fn(),
}))

vi.mock("../../../lib/trpc", () => {
  const mutation = (mutate: unknown = vi.fn()) => ({ useMutation: () => ({ mutate, isPending: false }) })
  return {
    trpc: {
      useUtils: () => ({ preview: { runnerStatus: { setData: vi.fn() } } }),
      preview: {
        runnerStatus: {
          useQuery: (input: Record<string, unknown>, options: { enabled?: boolean }) => {
            queries.push({ input, enabled: options.enabled })
            return { data: undefined }
          },
        },
        runnerLogs: { useQuery: () => ({ data: undefined }) },
        runnerStart: mutation(startMutate),
        runnerStop: mutation(),
        runnerRestart: mutation(),
        runnerAskAi: mutation(),
      },
    },
    trpcClient: { preview: { runnerRelease: { mutate: release } } },
  }
})
vi.mock("../../../lib/i18n", () => ({ useLocale: () => "en" }))
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }))

import { usePreviewRunner } from "../use-preview-runner"

function Probe({ chatId, enabled, main }: { chatId: string; enabled: boolean; main?: boolean }) {
  usePreviewRunner(chatId, enabled, main)
  return null
}

describe("usePreviewRunner as a viewer of the preview", () => {
  let root: Root | null = null
  beforeEach(() => {
    queries.length = 0
    release.mockClear()
    startMutate.mockClear()
  })
  afterEach(async () => {
    await act(async () => root?.unmount())
    root = null
  })
  const render = async (node: React.ReactNode) => {
    root ??= createRoot(document.body.appendChild(document.createElement("div")))
    await act(async () => root!.render(node))
  }

  it("never starts anything by itself, and does not even ask while its pane is not on screen", async () => {
    await render(<Probe chatId="c1" enabled={false} />)
    expect(startMutate).not.toHaveBeenCalled()
    expect(queries.every((query) => query.enabled === false)).toBe(true)
    await act(async () => root?.unmount())
    root = null
    expect(release).not.toHaveBeenCalled()
  })

  it("pings as a viewer with its own id while on screen, and lets go on unmount", async () => {
    await render(<Probe chatId="c1" enabled />)
    const viewerId = queries.at(-1)!.input.viewerId as string
    expect(viewerId).toMatch(/^v-/)
    expect(queries.at(-1)!.input).toMatchObject({ chatId: "c1", viewing: true })
    await act(async () => root?.unmount())
    root = null
    expect(release).toHaveBeenCalledWith({ chatId: "c1", viewerId })
  })

  it("switching to another chat releases the previous chat's viewer", async () => {
    await render(<Probe chatId="c1" enabled />)
    const first = queries.at(-1)!.input.viewerId as string
    await render(<Probe chatId="c2" enabled />)
    expect(release).toHaveBeenCalledWith({ chatId: "c1", viewerId: first })
    expect(queries.at(-1)!.input).toMatchObject({ chatId: "c2", viewing: true, viewerId: first })
  })

  it("the pane going hidden releases the viewer", async () => {
    await render(<Probe chatId="c1" enabled />)
    await render(<Probe chatId="c1" enabled={false} />)
    expect(release).toHaveBeenCalledTimes(1)
    expect(queries.at(-1)!.enabled).toBe(false)
  })

  it("the main-site pane releases the main scope", async () => {
    await render(<Probe chatId="c1" enabled main />)
    await act(async () => root?.unmount())
    root = null
    expect(release).toHaveBeenCalledWith(expect.objectContaining({ chatId: "c1", main: true }))
  })
})
