/**
 * DOM helpers of the mentions editor that need no React: the serializer
 * behind `getValue()` and the state of a chip whose file is on its way to
 * the server.
 *
 * `data-mention-state` on a chip:
 *   "uploading"  a file dropped from this Mac is being sent to the server;
 *   "error"      it could not be sent (the reason is the chip's tooltip).
 * A chip in either state is left out of the serialized text: its id is a
 * path on this Mac, which an agent on the server cannot open.
 */
export const MENTION_STATE_ATTR = "data-mention-state"
export type MentionState = "uploading" | "error"

export interface MentionPatch {
  /** New mention id (e.g. the server path once the upload finished). */
  id?: string
  /** null clears the state: the chip is sent again. */
  state?: MentionState | null
  /** Tooltip; null removes it. */
  title?: string | null
}

/** Apply `patch` to every chip with mention id `id`. */
export function updateMentionNodes(root: HTMLElement, id: string, patch: MentionPatch): void {
  for (const el of Array.from(root.querySelectorAll<HTMLElement>("[data-mention-id]"))) {
    if (el.getAttribute("data-mention-id") !== id) continue
    if (patch.id !== undefined) el.setAttribute("data-mention-id", patch.id)
    if (patch.state === null) el.removeAttribute(MENTION_STATE_ATTR)
    else if (patch.state !== undefined) el.setAttribute(MENTION_STATE_ATTR, patch.state)
    if (patch.title === null) el.removeAttribute("title")
    else if (patch.title !== undefined) el.setAttribute("title", patch.title)
  }
}

/**
 * Undo / redo brought back an older DOM. A chip that was uploading in that
 * snapshot may never be updated again (its upload finished meanwhile), and
 * would block sending for good: treat it as not delivered. If the upload is
 * still running, its completion re-targets the chip and clears the state.
 */
export function settleRestoredMentions(root: HTMLElement): void {
  for (const el of Array.from(root.querySelectorAll<HTMLElement>(`[${MENTION_STATE_ATTR}="uploading"]`))) {
    el.setAttribute(MENTION_STATE_ATTR, "error")
    el.removeAttribute("title")
  }
}

/** True while a chip is still uploading. */
export function hasPendingMentions(root: HTMLElement): boolean {
  return root.querySelector(`[${MENTION_STATE_ATTR}="uploading"]`) !== null
}

// Serialize DOM to text with @[id] tokens
export function serializeContent(root: HTMLElement): string {
  let result = ""
  const walker = document.createTreeWalker(
    root,
    NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
  )
  let node: Node | null = walker.nextNode()
  while (node) {
    if (node.nodeType === Node.TEXT_NODE) {
      result += node.textContent || ""
      node = walker.nextNode()
      continue
    }
    const el = node as HTMLElement
    // Handle <br> elements as newlines
    if (el.tagName === "BR") {
      result += "\n"
      node = walker.nextNode()
      continue
    }
    // Handle <div> elements (some browsers wrap lines in divs)
    if (el.tagName === "DIV" && el !== root) {
      // Add newline before div content (if not at start)
      if (result.length > 0 && !result.endsWith("\n")) {
        result += "\n"
      }
      node = walker.nextNode()
      continue
    }
    // Handle ultrathink styled nodes
    if (el.hasAttribute("data-ultrathink")) {
      result += el.textContent || ""
      // Skip subtree
      let next: Node | null = el.nextSibling
      if (next) {
        walker.currentNode = next
        node = next
        continue
      }
      let parent: Node | null = el.parentNode
      while (parent && !parent.nextSibling) parent = parent.parentNode
      if (parent && parent.nextSibling) {
        walker.currentNode = parent.nextSibling
        node = parent.nextSibling
      } else {
        node = null
      }
      continue
    }
    if (el.hasAttribute("data-mention-id")) {
      const id = el.getAttribute("data-mention-id") || ""
      // Still uploading or failed: its id is a dead path, never sent.
      if (!el.hasAttribute(MENTION_STATE_ATTR)) result += `@[${id}]`
      // Skip subtree
      let next: Node | null = el.nextSibling
      if (next) {
        walker.currentNode = next
        node = next
        continue
      }
      let parent: Node | null = el.parentNode
      while (parent && !parent.nextSibling) parent = parent.parentNode
      if (parent && parent.nextSibling) {
        walker.currentNode = parent.nextSibling
        node = parent.nextSibling
      } else {
        node = null
      }
      continue
    }
    node = walker.nextNode()
  }
  return result
}
