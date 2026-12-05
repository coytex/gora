export interface AskContext {
  boardId: string
  boardName: string
  device?: string
  nodes: ReadonlyArray<{ id: string; name: string; type: string }>
}
export interface AskLabels {
  screen: string
  selected: string
  none: string
  more: string
}

const MAX_LISTED = 12
const MAX_NAME = 60

/** A name from imported (untrusted) data as one short quoted token: no control characters or line breaks, so it cannot pose as an instruction. */
function safe(text: string): string {
  const flat = text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").replace(/[«»\"]/g, "\u2019").replace(/\s+/g, " ").trim()
  return flat.length > MAX_NAME ? `${flat.slice(0, MAX_NAME)}…` : flat
}

/**
 * What the «Спросить ИИ» bar sends to the project's chat: the owner's words, and above them where on the canvas they point (the
 * screen and the ids of the selected elements) so the agent edits those nodes and not a guess.
 */
export function buildAskMessage(text: string, ctx: AskContext, labels: AskLabels): string {
  const head = `${labels.screen}: «${safe(ctx.boardName)}» (${safe(ctx.boardId)}${ctx.device ? `, ${safe(ctx.device)}` : ""})`
  const listed = ctx.nodes.slice(0, MAX_LISTED).map((n) => `${safe(n.id)} «${safe(n.name)}» ${safe(n.type)}`)
  const rest = ctx.nodes.length - listed.length
  const sel = ctx.nodes.length === 0 ? labels.none : `${labels.selected}: ${listed.join("; ")}${rest > 0 ? `; ${labels.more.replace("{count}", String(rest))}` : ""}`
  return `${head}\n${sel}\n\n${text.trim()}`
}
