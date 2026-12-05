// @vitest-environment jsdom
/**
 * The result of an agent's Студия job (a note of Gora with `metadata.studio`) shows its media in the message flow:
 * the video player or the pictures, one muted line with the model and the sum, the saved path as a chip. It is never
 * the folded «Фоновая задача» row, and a failed one is a short reason instead of media.
 */
import { Provider, createStore } from "jotai"
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, expect, it, vi } from "vitest"

const ASSETS: Record<string, { id: string; name: string; mime: string; size: number }> = {
  mwz10vw335229afb70195730: { id: "mwz10vw335229afb70195730", name: "mist-1.mp4", mime: "video/mp4", size: 2_400_000 },
}

vi.mock("../../mentions", () => ({ useFileOpen: () => vi.fn() }))
vi.mock("../../ui/git-activity-badges", () => ({ GitActivityBadges: () => null }))
vi.mock("../../../dock/use-dock", () => ({ useDock: () => ({ isShown: () => false, openPanel: vi.fn() }) }))
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }))
vi.mock("../../../../lib/trpc", () => ({
  trpcUntypedClient: { mutation: vi.fn(), query: vi.fn() },
  trpc: {
    subagents: { backgroundRuns: { useQuery: () => ({ data: [] }) } },
    assets: { get: { useQuery: (input: { id: string }) => ({ data: ASSETS[input.id], isLoading: false }) } },
  },
}))

import { TooltipProvider } from "../../../../components/ui/tooltip"
import { AssistantMessageItem } from "../assistant-message-item"
import { HubChatContext } from "../hub-chat-context"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
})

const VIDEO_PATH = "/srv/gora/files/workspaces/demo-services/generated/studio/mist-1.mp4"
const videoFile = { path: VIDEO_PATH, name: "mist-1.mp4", mime: "video/mp4", markdown: "[mist-1.mp4](gora-asset://mwz10vw335229afb70195730)" }
const imageFile = (n: number) => ({ path: `/srv/gora/files/workspaces/demo/out/fox-${n}.png`, name: `fox-${n}.png`, mime: "image/png", markdown: `![fox-${n}.png](gora-asset://img0000000${n})` })

/** The message as the server stores it (studio/agent.ts `postNoteFor`). */
const studioNote = (studio: Record<string, unknown>, job: Record<string, unknown> = {}) => ({
  id: "studio-mwz108cfdikkvkzx",
  role: "assistant",
  parts: [{ type: "text", text: "[mist-1.mp4](gora-asset://mwz10vw335229afb70195730)\n\nStudio · Veo 3.1 · $1.60" }],
  metadata: {
    gora: "service-job",
    serviceJob: { runId: "mwz108cfdikkvkzx", kind: "studio.video", title: "Veo 3.1 · Камера пролетает над утренним туманом", status: "done", summary: "1 video, $1.60", ...job },
    studio: { generationId: "mwz108cfdikkvkzx", kind: "video", status: "done", modelLabel: "Veo 3.1", costUsd: 1.6, costEstimated: false, files: [videoFile], markdown: videoFile.markdown, requestId: "cb3ac8b6", ...studio },
    origin: { kind: "agent", from: "Gora", status: "info" },
    createdAt: 1795786682053,
  },
})

async function render(message: unknown, host = document.body.appendChild(document.createElement("div")), hub = false) {
  root ??= createRoot(host)
  await act(async () => {
    root!.render(
      <Provider store={createStore()}>
        <TooltipProvider>
          <HubChatContext.Provider value={hub}>
            <AssistantMessageItem message={message as never} isLastMessage={false} isStreaming={false} status="ready" subChatId="sc" chatId="c1" />
          </HubChatContext.Provider>
        </TooltipProvider>
      </Provider>,
    )
  })
  return host
}

it("a finished video is a player in the flow with one muted line, not the folded background-job row", async () => {
  const host = await render(studioNote({}))
  expect(host.querySelector("[data-service-job-note]")).toBeNull()
  expect(host.textContent).not.toContain("Фоновая задача")
  const note = host.querySelector("[data-studio-note]")!
  expect(note.getAttribute("data-note-status")).toBe("done")
  const video = note.querySelector("video")!
  expect(video.getAttribute("src")).toBe("gora-asset://mwz10vw335229afb70195730#t=0.1")
  expect(video.getAttribute("preload")).toBe("metadata")
  expect(video.hasAttribute("controls")).toBe(true)
  expect(video.muted).toBe(true)
  expect(note.querySelector("[data-studio-note-facts]")!.textContent).toBe("Студия · Veo 3.1 · $1.60")
  // Where it was saved: a chip with the file name, the whole path on hover.
  const chip = note.querySelector("[data-path-chip]")!
  expect(chip.getAttribute("title")).toBe(VIDEO_PATH)
  expect(chip.textContent).toContain("mist-1.mp4")
  // Gora's line, not an assistant turn: no raw transcript text, no copy or fork actions.
  expect(host.textContent).not.toContain("Studio ·")
  expect(host.querySelector("[data-message-actions]")).toBeNull()
})

it("the main chat (the Hub) draws the same note as a project chat", async () => {
  const host = await render(studioNote({}))
  const project = host.innerHTML
  await render(studioNote({}), host, true)
  expect(host.querySelector("[data-studio-note] video")).not.toBeNull()
  expect(host.innerHTML).toBe(project)
})

it("pictures are shown as the chat gallery; an estimated sum is marked", async () => {
  const files = [imageFile(1), imageFile(2)]
  const host = await render(studioNote({ kind: "image", modelLabel: "Flux 2", costUsd: 0.08, costEstimated: true, files, markdown: files.map((f) => f.markdown).join("\n") }, { kind: "studio.image" }))
  const note = host.querySelector("[data-studio-note]")!
  expect(note.querySelector("[data-chat-gallery]")!.getAttribute("data-count")).toBe("2")
  expect(Array.from(note.querySelectorAll("img")).map((img) => img.getAttribute("src"))).toEqual(["gora-asset://img00000001", "gora-asset://img00000002"])
  expect(note.querySelector("video")).toBeNull()
  expect(note.querySelector("[data-studio-note-facts]")!.textContent).toBe("Студия · Flux 2 · ≈ $0.08")
  expect(note.querySelectorAll("[data-path-chip]")).toHaveLength(2)
})

it("a job with no price on record states no sum", async () => {
  const host = await render(studioNote({ costUsd: null }))
  expect(host.querySelector("[data-studio-note-facts]")!.textContent).toBe("Студия · Veo 3.1")
})

it("a failed job is one short reason in the owner's language, with what was charged, and no media", async () => {
  const host = await render(studioNote({ status: "failed", code: "moderation", files: [], markdown: "", costUsd: 0.4 }, { status: "failed", reason: "moderation" }))
  const note = host.querySelector("[data-studio-note]")!
  expect(note.getAttribute("data-note-status")).toBe("failed")
  expect(note.querySelector("[role=alert]")!.textContent).toBe("Не получилось. Сервис отклонил запрос по своим правилам")
  expect(note.querySelector("video")).toBeNull()
  expect(note.querySelector("img")).toBeNull()
  expect(note.querySelector("[data-path-chip]")).toBeNull()
  expect(note.querySelector("[data-studio-note-facts]")!.textContent).toBe("Студия · Veo 3.1 · Списано $0.40")
  expect(host.textContent).not.toContain("moderation")
})

it("an unknown failure code falls back to the general line; the agents' limit has its own", async () => {
  const host = await render(studioNote({ status: "failed", code: "weird-new-code", files: [], costUsd: null }))
  expect(host.querySelector("[role=alert]")!.textContent).toBe("Не получилось. Что-то пошло не так")
  await render(studioNote({ status: "failed", code: "cap", files: [], costUsd: null }), host)
  expect(host.querySelector("[role=alert]")!.textContent).toBe("Не получилось. Месячный лимит агентов исчерпан")
})

it("follows the stored note when it changes, and an ordinary background-job note stays the compact row", async () => {
  const host = await render(studioNote({}))
  await render(studioNote({ modelLabel: "Veo 3.1 Fast", costUsd: 0.8 }), host)
  expect(host.querySelector("[data-studio-note-facts]")!.textContent).toBe("Студия · Veo 3.1 Fast · $0.80")
  const plain = studioNote({})
  delete (plain.metadata as { studio?: unknown }).studio
  await render(plain, host)
  expect(host.querySelector("[data-studio-note]")).toBeNull()
  expect(host.querySelector("[data-service-job-note]")).not.toBeNull()
  expect(host.textContent).toContain("Фоновая задача:")
})
