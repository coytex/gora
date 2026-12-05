/**
 * Server-side scrollback of one terminal session: the raw output the PTY wrote,
 * newest last, bounded. A window that attaches (a new tab, a reopened app, a
 * restarted renderer) gets it back from `createOrAttach` and replays it into
 * a fresh xterm. This replaces serialising 10,000 lines in the renderer on
 * every unmount and uploading them over the tunnel.
 *
 * `end` is the running total of characters ever appended: the stream tags every
 * chunk with it, so a client that subscribed before the snapshot was taken can
 * drop the part of the stream the snapshot already contains.
 */
import { advanceParser } from "../../../shared/terminal-parser"

export const SCROLLBACK_MAX_CHARS = 1_000_000

/** Trim when the buffer grows this much past the maximum (amortises the join). */
const TRIM_SLACK = 1.5
/** Alternate-screen switches (1049, 1047, 47): the one terminal mode that decides which buffer later output paints into. */
const ALT_SCREEN = /\x1b\[\?(?:1049|1047|47)([hl])/g
const ALT_SCREEN_ON = "\x1b[?1049h"

/** After a cut, skip to the next line start if one is this close (avoids replaying half an escape sequence). */
const LINE_SNAP_WINDOW = 4096

export class ScrollbackBuffer {
	private chunks: string[] = []
	private size = 0
	private total = 0

	constructor(private readonly maxChars = SCROLLBACK_MAX_CHARS) {}

	/** Characters written so far (the `end` of the newest chunk). */
	get end(): number {
		return this.total
	}

	/** Append output; returns the running total (the `end` offset of this chunk). */
	append(data: string): number {
		if (data.length === 0) return this.total
		this.chunks.push(data)
		this.size += data.length
		this.total += data.length
		if (this.size > this.maxChars * TRIM_SLACK) this.trim()
		return this.total
	}

	/**
	 * What a window that attaches replays. `maxChars` asks for less than the buffer holds (the newest part, cut at a
	 * line start like `trim`); the stream offset `end` is the same either way.
	 */
	snapshot(maxChars?: number): { data: string; end: number } {
		if (this.size > this.maxChars) this.trim()
		const data = this.chunks.join("")
		if (maxChars === undefined || maxChars >= data.length) return { data, end: this.total }
		return { data: tail(data, Math.max(0, maxChars)), end: this.total }
	}

	clear(): void {
		this.chunks = []
		this.size = 0
	}

	private trim(): void {
		const text = tail(this.chunks.join(""), this.maxChars)
		this.chunks = [text]
		this.size = text.length
	}
}

/** DEC private modes that outlive a cut: application cursor keys, mouse reporting, focus events, bracketed paste. */
const STICKY_MODES = new Set([1, 9, 1000, 1002, 1003, 1004, 1005, 1006, 1015, 2004])
const DEC_MODE = /\x1b\[\?([0-9;]+)([hl])/g
/** How far back from a cut to look for the escape sequence it may have split. */
const SEQUENCE_LOOKBACK = 4096

/** The newest `max` characters of `all`, without half a surrogate pair, half an escape sequence or half a line, and with the screen modes a full-screen app set in the discarded part. */
function tail(all: string, max: number): string {
	if (max <= 0) return ""
	const cut = Math.max(0, all.length - max)
	let text = all.slice(cut)
	const first = text.charCodeAt(0)
	if (first >= 0xdc00 && first <= 0xdfff) text = text.slice(1)
	text = skipSplitSequence(all, cut, text)
	const newline = text.indexOf("\n")
	if (newline >= 0 && newline < LINE_SNAP_WINDOW) text = text.slice(newline + 1)
	const dropped = all.slice(0, all.length - text.length)
	// A full-screen app (vim, htop, top, watch) that was started in the discarded part is still on the
	// alternate screen: without its switch a replay would paint its redraws over the normal screen.
	let prefix = ""
	if (lastAltScreenSwitch(dropped) === "h" && lastAltScreenSwitch(text) === null) prefix += ALT_SCREEN_ON
	// The same for the modes such an app switched on (arrow keys, the mouse): the replay must not lose them
	const before = lastModes(dropped)
	if (before.size > 0) {
		const after = lastModes(text)
		for (const [mode, state] of before) if (state === "h" && !after.has(mode)) prefix += `\x1b[?${mode}h`
	}
	return prefix + text
}

/** When the cut fell inside an escape sequence, the rest of that sequence is not text: drop it. */
function skipSplitSequence(all: string, cut: number, text: string): string {
	if (cut === 0) return text
	const esc = all.lastIndexOf("\x1b", cut - 1)
	if (esc < 0 || cut - esc > SEQUENCE_LOOKBACK) return text
	let state = advanceParser("ground", all.slice(esc, cut))
	if (state === "ground") return text
	const limit = Math.min(text.length, SEQUENCE_LOOKBACK)
	for (let i = 0; i < limit; i += 1) {
		state = advanceParser(state, text[i]!)
		if (state === "ground") return text.slice(i + 1)
	}
	return text
}

function lastModes(text: string): Map<number, "h" | "l"> {
	const modes = new Map<number, "h" | "l">()
	for (const match of text.matchAll(DEC_MODE)) {
		for (const part of match[1]!.split(";")) {
			const mode = Number(part)
			if (STICKY_MODES.has(mode)) modes.set(mode, match[2] as "h" | "l")
		}
	}
	return modes
}

function lastAltScreenSwitch(text: string): "h" | "l" | null {
	let last: "h" | "l" | null = null
	for (const match of text.matchAll(ALT_SCREEN)) last = match[1] as "h" | "l"
	return last
}
