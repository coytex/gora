import { z } from 'zod'

/**
 * `ui.preview`: what a server-side agent may do to the owner's Preview panel on the owner's Mac.
 *
 * It rides the executor channel as ONE operation, `preview.exec`, whose args are a discriminated union on
 * `action`. The agent never types a `chatId`: the server fills it from the trusted run context, and the Mac
 * checks it against the grant. There is no `eval` action on purpose (the page's own JavaScript stays closed to
 * agents in v1), and screenshots come back as bytes the server stores, never as model text.
 *
 * The wire version of the executor protocol stays 1 (a bump would invalidate every signed record and pairing).
 * Support is announced instead: a Mac that implements this reports `previewProtocol` in `executor.mode`.
 */
export const EXECUTOR_PREVIEW_PROTOCOL = 1 as const
export const PREVIEW_AGENT_PORT_MIN = 5300
export const PREVIEW_AGENT_PORT_MAX = 5399
export const PREVIEW_SNAPSHOT_MAX_NODES = 400
export const PREVIEW_ENTRIES_MAX = 100
export const PREVIEW_HIGHLIGHT_DEFAULT_MS = 5000
export const PREVIEW_HIGHLIGHT_MAX_MS = 10_000
export const PREVIEW_OPEN_TIMEOUT_MS = 10_000

export const PREVIEW_ERROR_CODES = [
  /** No Mac with Gora open is connected to this server. */
  'PREVIEW_OFFLINE',
  /** The Mac is there but the owner has no preview open for this chat (and the window did not open one in time). */
  'PREVIEW_NOT_OPEN',
  /** The Mac runs a Gora that does not know ui.preview. */
  'PREVIEW_UNSUPPORTED',
  /** The page's debugger could not be attached (the page still works for the owner). */
  'PREVIEW_NO_DEBUGGER',
  'PREVIEW_URL_REFUSED',
  'PREVIEW_STALE_REF',
  'PREVIEW_NO_TARGET',
  'PREVIEW_PASSWORD_FIELD',
  'PREVIEW_TIMEOUT',
  'PREVIEW_FAILED',
  'PREVIEW_NO_PROJECT',
  'PREVIEW_NEEDS_TRUST',
] as const
export type PreviewErrorCode = (typeof PREVIEW_ERROR_CODES)[number]

const chatId = z.string().min(1).max(256)
const ref = z.string().regex(/^ref_\d{1,5}$/)
const selector = z.string().min(1).max(500)
const fields = { chatId }
/** Either a ref from the last snapshot or a CSS selector; one of them is required where an element is needed. */
const target = { ref: ref.optional(), selector: selector.optional() }
const hasTarget = (value: { ref?: string; selector?: string }) => value.ref !== undefined || value.selector !== undefined

export const previewViewportPresetSchema = z.enum(['auto', 'phone', 'phone-small', 'tablet', 'laptop'])

const previewExecUnion = z.discriminatedUnion('action', [
  z.object({ action: z.literal('open'), ...fields, url: z.string().min(1).max(2000), wait: z.boolean().optional() }).strict(),
  z.object({ action: z.literal('snapshot'), ...fields }).strict(),
  z.object({ action: z.literal('screenshot'), ...fields, mode: z.enum(['viewport', 'full', 'element']).optional(), ...target }).strict(),
  z.object({ action: z.literal('console'), ...fields, kind: z.enum(['console', 'network']).optional(), errorsOnly: z.boolean().optional(), limit: z.number().int().min(1).max(PREVIEW_ENTRIES_MAX).optional() }).strict(),
  z.object({ action: z.literal('click'), ...fields, ...target }).strict(),
  z.object({ action: z.literal('type'), ...fields, ...target, text: z.string().max(4000), submit: z.boolean().optional() }).strict(),
  z.object({
    action: z.literal('resize'), ...fields,
    preset: previewViewportPresetSchema.optional(),
    width: z.number().int().min(200).max(4000).optional(), height: z.number().int().min(200).max(4000).optional(),
    dpr: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
    scheme: z.enum(['light', 'dark', 'system']).optional(),
  }).strict(),
  z.object({ action: z.literal('highlight'), ...fields, ...target, label: z.string().max(120).optional(), ms: z.number().int().min(500).max(PREVIEW_HIGHLIGHT_MAX_MS).optional() }).strict(),
  z.object({ action: z.literal('status'), ...fields }).strict(),
])
export const previewExecArgsSchema = previewExecUnion.superRefine((value, context) => {
  const needsTarget = value.action === 'click' || value.action === 'type' || value.action === 'highlight' || (value.action === 'screenshot' && value.mode === 'element')
  if (needsTarget && !hasTarget(value as { ref?: string; selector?: string })) context.addIssue({ code: z.ZodIssueCode.custom, path: ['ref'], message: `${value.action} needs ref or selector` })
  if (value.action === 'resize' && value.preset === undefined && value.scheme === undefined && (value.width === undefined || value.height === undefined)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['preset'], message: 'resize needs a preset, a width and height, or a scheme' })
  }
})
export type PreviewExecArgs = z.infer<typeof previewExecArgsSchema>
export type PreviewAction = PreviewExecArgs['action']
export const PREVIEW_ACTIONS = ['open', 'snapshot', 'screenshot', 'console', 'click', 'type', 'resize', 'highlight', 'status'] as const satisfies readonly PreviewAction[]

/** What the Mac answers. Failures carry a code and a short English message; successes a plain JSON value. */
export type PreviewExecOutcome = { ok: true; data: Record<string, unknown> } | { ok: false; code: PreviewErrorCode; message?: string }

export function isPreviewErrorCode(value: unknown): value is PreviewErrorCode {
  return typeof value === 'string' && (PREVIEW_ERROR_CODES as readonly string[]).includes(value)
}

/** Honest, actionable text for the codes that come from the connection rather than the page. */
export const PREVIEW_ERROR_HINTS: Record<PreviewErrorCode, string> = {
  // i18n-ignore: text read by the model
  PREVIEW_OFFLINE: "No Mac with Gora open is connected, so the owner's preview window cannot be reached. Ask the owner to open Gora on the Mac and turn on «Доступ ИИ к Mac»; until then tell them what you changed and let them look.",
  PREVIEW_NOT_OPEN: "The owner's Gora window has no preview for this chat. Call preview_open (it asks the window to show the Preview tab); if that still fails the owner is away from the window.",
  PREVIEW_UNSUPPORTED: 'The Gora on the owner\'s Mac is too old for preview control. Ask the owner to update Gora on the Mac.',
  PREVIEW_NO_DEBUGGER: 'The preview page could not be controlled (another debugger holds it). Ask the owner to close the page\'s DevTools or reload the preview.',
  PREVIEW_URL_REFUSED: 'Only http://localhost:<port>/ pages of this project can be opened: a port you started with preview_server or one the project listens on.',
  PREVIEW_STALE_REF: 'That ref is from an older page. Call preview_snapshot again and use a fresh ref.',
  PREVIEW_NO_TARGET: 'No element matches. Call preview_snapshot to see what is on the page.',
  PREVIEW_PASSWORD_FIELD: 'Typing into password fields is refused. Ask the owner to type it.',
  PREVIEW_TIMEOUT: 'The preview did not answer in time.',
  PREVIEW_FAILED: 'The preview action failed.',
  PREVIEW_NO_PROJECT: 'This chat has no project, so it has no preview. (Hub chats have none.)',
  // i18n-ignore: text read by the model
  PREVIEW_NEEDS_TRUST: 'The owner has not yet allowed this project to run its own code from the preview. Ask them to press «Запустить превью» once.',
}
