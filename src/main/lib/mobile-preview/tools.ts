/**
 * The server half of the `mobile_*` tools: scoping (the chat's own project, never another), limits, and the shape of what
 * an agent gets back. Screenshots are stored as files and the agent gets a path, never the bytes; app text and logs come back
 * redacted, capped and marked as data.
 */
import { readFile, rm } from "node:fs/promises"
import { MOBILE_ERROR_HINTS, type MobileErrorCode } from "../../../shared/mobile-preview"
import { redactSecrets } from "../../../server/mac-executor/activity-log"
import { MobileError, type MobileService } from "./service"
import { mobileToolDefinitions, type MobileToolName } from "./definitions"

export type MobileToolResult = { ok: true; [key: string]: unknown } | { ok: false; code: MobileErrorCode | string; error: string; [key: string]: unknown }

export interface MobileToolTarget {
  /** One device per project. */
  key: string
  /** Where APKs may come from: the chat's own copy of the project, else the project folder. */
  root: string
}

export interface MobileToolDeps {
  service: MobileService
  /** The chat's project; null for a chat without one (hub chats have none). */
  targetOf(chatId: string): MobileToolTarget | null
  saveShot(chatId: string, bytes: Buffer, extension: "png" | "jpeg"): Promise<string>
  /** platform "ios": the same tools on the owner's Mac (ios.ts); absent where no Mac transport exists. */
  ios?(name: MobileToolName, input: Record<string, unknown>, context: { parent: { chatId: string; runId?: string; subChatId?: string }; provider?: string; signal?: AbortSignal }, target: MobileToolTarget): Promise<MobileToolResult>
}

const TEXT_CAP = 8000

function untrusted(text: string): string {
  const body = text.length > TEXT_CAP ? `${text.slice(0, TEXT_CAP)}\n…(cut)` : text
  return `<untrusted-app-content>\n${body.replace(/</g, "&lt;")}\n</untrusted-app-content>`
}

const fail = (error: unknown): MobileToolResult => {
  if (error instanceof MobileError) return { ok: false, code: error.code, error: error.message, ...error.extra }
  const message = error instanceof Error ? error.message : String(error)
  return { ok: false, code: "FAILED", error: `${MOBILE_ERROR_HINTS.FAILED} ${redactSecrets(message).slice(0, 200)}` }
}

export { untrusted as untrustedAppContent }
export function createMobileToolExecutor(deps: MobileToolDeps) {
  return async function executeMobileTool(name: MobileToolName, raw: unknown, context: { parent: { chatId: string; runId?: string; subChatId?: string }; provider?: string; signal?: AbortSignal }): Promise<MobileToolResult> {
    const target = deps.targetOf(context.parent.chatId)
    if (!target) return { ok: false, code: "NOT_RUNNING", error: "This chat has no project, so it has no phone emulator." }
    const definition = mobileToolDefinitions[name]
    const parsed = definition.schema.safeParse(raw ?? {})
    if (!parsed.success) return { ok: false, code: "BAD_INPUT", error: parsed.error.issues[0]?.message ?? MOBILE_ERROR_HINTS.BAD_INPUT }
    const input = parsed.data as Record<string, any>
    if (input.platform === "ios") {
      if (!deps.ios) return { ok: false, code: "NO_MAC", error: "The iOS Simulator is not available here." }
      return deps.ios(name, input, context, target)
    }
    const { service } = deps
    const key = target.key
    try {
      switch (name) {
        case "mobile_preview_start": {
          let status = await service.start(key, { profile: input.profile })
          if (status.phase !== "ready" && (input.wait ?? 20) > 0) status = await service.waitReady(key, (input.wait ?? 20) * 1000)
          if (status.phase === "failed") return { ok: false, code: status.error?.code ?? "FAILED", error: status.error?.message ?? MOBILE_ERROR_HINTS.FAILED, phase: status.phase }
          return { ok: true, phase: status.phase, profile: status.profile, ...(status.phase === "ready" ? { note: "The emulator is ready. The owner sees it in the Preview panel's Phone mode." } : { note: "Still starting; call mobile_preview_start again in a few seconds." }) }
        }
        case "mobile_preview_stop":
          await service.stop(key)
          return { ok: true, phase: "off" }
        case "mobile_install_apk":
          return { ok: true, ...(await service.install(key, target.root, input.path, { launch: input.launch })) }
        case "mobile_screenshot": {
          const shot = await service.screenshot(key)
          try {
            const path = await deps.saveShot(context.parent.chatId, await readFile(shot.hostPath), "png")
            return { ok: true, path, ...(shot.width ? { width: shot.width, height: shot.height } : {}) }
          } finally {
            await rm(shot.hostPath, { force: true })
          }
        }
        case "mobile_snapshot": {
          const lines = await service.snapshot(key)
          return { ok: true, count: lines.length, elements: untrusted(redactSecrets(lines.join("\n"))) }
        }
        case "mobile_tap": {
          const point = await service.tap(key, { ref: input.ref, x: input.x, y: input.y })
          return { ok: true, tapped: point }
        }
        case "mobile_swipe": {
          const { width, height } = service.screenSize(key)
          let from = { x: input.fromX, y: input.fromY }
          let to = { x: input.toX, y: input.toY }
          if (input.direction) {
            const cx = Math.round(width / 2), cy = Math.round(height / 2), dx = Math.round(width * 0.3), dy = Math.round(height * 0.3)
            const moves = { up: [[cx, cy + dy], [cx, cy - dy]], down: [[cx, cy - dy], [cx, cy + dy]], left: [[cx + dx, cy], [cx - dx, cy]], right: [[cx - dx, cy], [cx + dx, cy]] } as const
            const [a, b] = moves[input.direction as keyof typeof moves]
            from = { x: a[0], y: a[1] }
            to = { x: b[0], y: b[1] }
          }
          if ([from.x, from.y, to.x, to.y].some((n) => typeof n !== "number")) return { ok: false, code: "BAD_INPUT", error: "Give a direction, or fromX, fromY, toX and toY." }
          await service.swipe(key, from as { x: number; y: number }, to as { x: number; y: number }, input.durationMs)
          return { ok: true }
        }
        case "mobile_text":
          await service.text(key, input.text)
          return { ok: true }
        case "mobile_key":
          await service.key(key, input.key)
          return { ok: true }
        case "mobile_open_url":
          await service.openUrl(key, input.url)
          return { ok: true }
        case "mobile_logcat": {
          const lines = await service.logcat(key, input.lines ?? 100, { packageId: input.packageId, filter: input.filter })
          return { ok: true, count: lines.length, lines: untrusted(redactSecrets(lines.join("\n"))) }
        }
      }
    } catch (error) {
      return fail(error)
    }
  }
}
