/**
 * A run on its way to Telegram, shown the way a person types. While the agent works the chat shows "typing" (kept alive
 * every few seconds). The answer streams as it is written: in a private chat as a native draft (`sendMessageDraft`,
 * the text grows under the bot's name and nothing is sent yet), elsewhere as a real message that is created at the
 * first words and then edited (at most once per interval, never with the same text twice, never empty). The tool
 * steps are one small block above the text, one icon and a short label per step. When the run ends the final answer
 * replaces all of it; what does not fit one message follows as replies; a one-line «N steps» stays under it.
 */
import { markdownToTelegramHtml, escapeHtml, splitMarkdown } from "./render"
import { TelegramApiError } from "./api"
import type { Place, Sender } from "./sender"

export interface StepLabel { icon: string; label: string }

export interface StreamOptions {
  sender: Sender
  /** Where the answer goes; `messageId` is a message that already exists (a queued notice) and is edited into the answer. */
  place: Place & { messageId?: number | null }
  /** Called when the view creates its message (the bot keeps it for restarts and for replies to it). */
  onMessage?: (messageId: number) => void
  /** Show the answer as a native draft (private chats). It falls back to a real message if Telegram refuses drafts. */
  draft?: boolean
  /** The icon and short label of a tool step; null for a tool that is not worth a line. */
  describeStep: (toolName: string) => StepLabel | null
  /** First line of the steps block when older steps are hidden, e.g. «and 3 earlier». */
  earlier?: (hidden: number) => string
  /** The one-line summary under a finished answer, e.g. «5 steps»; null for none. */
  summary?: (steps: number) => string | null
  /** Sends the "typing" chat action; called every `typingEveryMs` while the run lasts. */
  typing?: () => Promise<unknown>
  /** Telegram refused a draft (the error is passed): the view goes on with a real message. */
  onDraftFailed?: (error: unknown) => void
  /** A draft went through (the bot counts failures in a row). */
  onDraftOk?: () => void
  /** How long finish() waits for a live edit still in flight before it sends the answer (default 4 s). */
  finishWaitMs?: number
  typingEveryMs?: number
  intervalMs?: number
  draftIntervalMs?: number
  now?: () => number
  /** The last characters of a long block shown while it streams (the final answer is shown whole). */
  liveTail?: number
  /** How many of the latest steps the progress block lists (default 4). */
  visibleSteps?: number
  /** Secrets out of every text shown. */
  redact?: (text: string) => string
}

/** The last `length` UTF-16 units of `text`, never starting inside a surrogate pair. */
function tailOf(text: string, length: number): string {
  let tail = text.slice(text.length - length)
  const first = tail.charCodeAt(0)
  if (first >= 0xdc00 && first <= 0xdfff) tail = tail.slice(1)
  return tail
}

export class StreamView {
  private steps: StepLabel[] = []
  private blocks: string[] = [""]
  private lastRendered = ""
  private lastEditAt = Number.NEGATIVE_INFINITY
  private timer: ReturnType<typeof setTimeout> | null = null
  private typingTimer: ReturnType<typeof setInterval> | null = null
  private typingBusy = false
  /** The edit in flight (or already done). */
  private pending: Promise<void> = Promise.resolve()
  /** The newest text not sent yet: edits that a newer one replaces are never sent (a slow chat or a 429 must not build a backlog). */
  private waiting: string | null = null
  private sending = false
  private closed = false
  private messageId: number | null
  private drafting: boolean
  private readonly draftId = 1 + Math.floor(Math.random() * 2_000_000_000)
  private readonly interval: number
  private readonly draftInterval: number
  private readonly now: () => number

  constructor(private readonly options: StreamOptions) {
    this.interval = options.intervalMs ?? 1500
    this.draftInterval = Math.min(options.draftIntervalMs ?? 600, this.interval)
    this.now = options.now ?? Date.now
    this.messageId = options.place.messageId ?? null
    // A message that already exists (the queue notice) is edited; drafts are for a run that has no message yet.
    this.drafting = options.draft === true && this.messageId === null
    if (options.typing) this.startTyping()
    // An empty draft shows Telegram's own «thinking» placeholder until the first words arrive.
    if (this.drafting) { this.waiting = ""; this.pending = this.drain() }
  }

  /** Every text block so far (the bot sends files named in any of them). */
  get allText(): string { return this.blocks.filter((block) => block.trim()).join("\n\n") }
  /** The answer: the last block with text. */
  get finalText(): string { return this.red([...this.blocks].reverse().find((block) => block.trim())?.trim() ?? "") }
  get stepCount(): number { return this.steps.length }
  /** The message the answer lives in, once there is one. */
  get currentMessageId(): number | null { return this.messageId }

  private red(text: string): string { return this.options.redact ? this.options.redact(text) : text }

  text(delta: string): void { this.blocks[this.blocks.length - 1] += delta; this.touch() }
  breakBlock(): void { if (this.blocks[this.blocks.length - 1]!.trim()) this.blocks.push(""); }
  tool(name: string): void {
    const step = this.options.describeStep(name)
    if (!step) return
    this.steps.push(step)
    this.touch()
  }

  private startTyping(): void {
    const ping = () => {
      if (this.typingBusy || this.closed) return
      this.typingBusy = true
      void Promise.resolve(this.options.typing!()).catch(() => undefined).finally(() => { this.typingBusy = false })
    }
    ping()
    this.typingTimer = setInterval(ping, this.options.typingEveryMs ?? 4000)
    this.typingTimer.unref?.()
  }

  private stopTyping(): void {
    if (this.typingTimer) clearInterval(this.typingTimer)
    this.typingTimer = null
  }

  /** The steps as one compact block: the latest few, repeats folded («Reading a file ×3»), older ones counted. */
  private stepsHtml(): string {
    if (!this.steps.length) return ""
    const limit = this.options.visibleSteps ?? 4
    const folded: Array<{ step: StepLabel; count: number }> = []
    for (const step of this.steps) {
      const last = folded[folded.length - 1]
      if (last && last.step.icon === step.icon && last.step.label === step.label) last.count += 1
      else folded.push({ step, count: 1 })
    }
    const shown = folded.slice(-limit)
    const hidden = folded.slice(0, folded.length - shown.length).reduce((sum, entry) => sum + entry.count, 0)
    const lines = shown.map(({ step, count }) => `${step.icon} ${escapeHtml(step.label)}${count > 1 ? ` ×${count}` : ""}`)
    if (hidden) lines.unshift(`<i>${escapeHtml(this.options.earlier ? this.options.earlier(hidden) : `+${hidden}`)}</i>`)
    return `<blockquote>${lines.join("\n")}</blockquote>`
  }

  /** The live text: the tail of the block, shrunk until the rendered HTML (entities and the steps block included) fits one message. */
  private live(): string {
    let tail = this.options.liveTail ?? 3200
    const body = this.red(this.blocks[this.blocks.length - 1]!.trim())
    const steps = this.stepsHtml()
    for (;;) {
      const shown = body.length > tail ? `…${tailOf(body, tail)}` : body
      const html = [steps, shown ? markdownToTelegramHtml(shown) : ""].filter(Boolean).join("\n")
      if (html.length <= 4096 || tail <= 64) return html.length <= 4096 ? html : steps
      tail = Math.floor(tail / 2)
    }
  }

  private touch(): void {
    if (this.closed || this.timer) return
    const gap = this.drafting ? this.draftInterval : this.interval
    const wait = this.lastEditAt + gap - this.now()
    if (wait <= 0) this.push()
    else this.timer = setTimeout(() => { this.timer = null; this.push() }, wait)
  }

  private push(): void {
    const html = this.live()
    if (!html || html === this.lastRendered || html.length > 4096) return
    this.lastRendered = html
    this.lastEditAt = this.now()
    this.waiting = html
    if (!this.sending) this.pending = this.drain()
  }

  /** Send the newest waiting text, then whatever newer text arrived meanwhile; stale ones in between are dropped. */
  private async drain(): Promise<void> {
    this.sending = true
    try {
      while (this.waiting !== null && !this.closed) {
        const html = this.waiting
        this.waiting = null
        await this.deliver(html).catch(() => undefined)
      }
    } finally { this.sending = false }
  }

  private async deliver(html: string): Promise<void> {
    const { sender, place } = this.options
    if (this.drafting) {
      try { await sender.draft({ chatId: place.chatId, threadId: place.threadId }, this.draftId, html); this.options.onDraftOk?.(); return }
      catch (error) {
        // A rate limit or a network error only costs this tick: the live text is disposable, the next one replaces it.
        if (!(error instanceof TelegramApiError) || (error.code !== 400 && error.code !== 404)) return
        // The empty «thinking» draft is a guess about the Bot API: only «not found» (no such method) from it says anything about drafts in general.
        if (html || error.code === 404) this.options.onDraftFailed?.(error)
        // This chat or this Bot API does not do drafts: the same text goes out as a message from here on.
        this.drafting = false
        if (!html) return
      }
    }
    if (!html) return
    if (this.messageId === null) {
      const sent = await sender.sendHtml({ chatId: place.chatId, replyTo: place.replyTo, threadId: place.threadId }, html)
      this.messageId = sent.message_id
      this.options.onMessage?.(sent.message_id)
    } else await sender.edit(place.chatId, this.messageId, html, { live: true })
  }

  /** Stop without a final edit (the bot is going away; another one may take the message over). */
  abort(): void {
    this.closed = true
    this.waiting = null
    this.stopTyping()
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  /** Stop streaming and deliver the final answer (empty: `fallback` is shown). */
  async finish(markdown: string, fallback: string): Promise<void> {
    this.closed = true
    this.stopTyping()
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.waiting = null
    // A live edit stuck in flight must not hold the final answer back.
    await Promise.race([this.pending, new Promise<void>((resolve) => { const timer = setTimeout(resolve, this.options.finishWaitMs ?? 4000); timer.unref?.() })])
    const { sender, place } = this.options
    const answer = markdown.trim()
    const note = this.steps.length >= 2 ? this.options.summary?.(this.steps.length) : null
    const text = answer ? (note ? `${answer}\n\n_${note}_` : answer) : fallback
    const elsewhere = { chatId: place.chatId, replyTo: place.replyTo, threadId: place.threadId }
    if (this.messageId === null) { await sender.sendMarkdown(elsewhere, text); return }
    let rest: string[]
    try { rest = await sender.editMarkdown(place.chatId, this.messageId, text) }
    catch {
      // The message cannot be edited (deleted, or Telegram keeps refusing): the answer still goes out, as a new message.
      await sender.sendMarkdown(elsewhere, text)
      return
    }
    for (const part of rest) await sender.sendMarkdown(elsewhere, part)
  }

  /** The whole final text as the message chunks it will become (tests, the `/status` of long answers). */
  static chunks(markdown: string): string[] { return splitMarkdown(markdown) }
}
