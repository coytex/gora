/**
 * What an agent does to the preview page, over CDP (`PreviewHost.control`): read the accessibility tree as
 * compact `ref_N` lines, click and type by ref or selector, crop a screenshot to an element, highlight an
 * element for the owner. No page JavaScript of the agent's own is ever run (there is no eval); the only
 * `Runtime.callFunctionOn` calls are fixed functions below that read an input's type and select its text.
 *
 * Page text (names, titles) is untrusted data: it is returned as text only, redacted like the console
 * (token-like URL values removed, proxy addresses turned back into logical ones).
 */
import { PREVIEW_SNAPSHOT_MAX_NODES, type PreviewErrorCode } from "../../../shared/executor-protocol/preview"

export type Cdp = (method: string, params?: object) => Promise<any>

export class PreviewControlError extends Error {
  constructor(
    readonly code: PreviewErrorCode,
    message: string,
  ) {
    super(message)
  }
}

export interface ElementTarget {
  ref?: string
  selector?: string
}

interface Located {
  backendNodeId?: number
  nodeId?: number
}

const INTERACTIVE = new Set([
  "link", "button", "textbox", "searchbox", "combobox", "checkbox", "radio", "switch", "slider", "spinbutton", "tab", "menuitem",
  "menuitemcheckbox", "menuitemradio", "option", "listbox", "treeitem", "textarea",
])
const LANDMARKS = new Set(["heading", "img", "navigation", "main", "banner", "contentinfo", "dialog", "alert", "status", "form", "table", "list"])
/** Their text is already the name of the parent: listing it again only costs tokens. */
const TEXT_PARENTS = new Set(["link", "button", "heading", "tab", "menuitem", "option", "treeitem", "label", "listitem", "cell", "columnheader", "rowheader"])
const NAME_LIMIT = 120
/** Roles whose `value` may hold something the owner typed (possibly a password): never read back. */
const VALUE_HIDDEN = new Set(["textbox", "searchbox", "combobox", "textarea", "spinbutton"])

const axString = (field: any): string => (field && typeof field.value === "string" ? field.value : field?.value !== undefined ? String(field.value) : "")

export interface SnapshotResult {
  /** `ref_N role "name"` lines, one per node, in page order. */
  lines: string[]
  nodes: number
  truncated: boolean
}

export class PreviewControl {
  private refs = new Map<string, number>()
  private highlightTimer: ReturnType<typeof setTimeout> | null = null

  constructor(
    private readonly cdp: Cdp,
    private readonly clean: (raw: string) => string,
  ) {}

  /** Refs belong to one page: a new document invalidates them. */
  resetRefs(): void {
    this.refs.clear()
  }

  dispose(): void {
    if (this.highlightTimer) clearTimeout(this.highlightTimer)
    this.highlightTimer = null
  }

  async snapshot(): Promise<SnapshotResult> {
    const result = await this.cdp("Accessibility.getFullAXTree")
    const nodes: any[] = Array.isArray(result?.nodes) ? result.nodes : []
    const byId = new Map<string, any>(nodes.map((node) => [String(node.nodeId), node]))
    this.refs.clear()
    const lines: string[] = []
    let truncated = false
    for (const node of nodes) {
      if (node.ignored) continue
      const role = axString(node.role)
      if (!role || !node.backendDOMNodeId) continue
      const name = this.clean(axString(node.name)).replace(/\s+/g, " ").trim().slice(0, NAME_LIMIT)
      let keep = INTERACTIVE.has(role) || (LANDMARKS.has(role) && (name !== "" || role === "main" || role === "navigation" || role === "dialog"))
      if (!keep && role === "StaticText" && name) {
        const parentRole = axString(byId.get(String(node.parentId))?.role)
        keep = !TEXT_PARENTS.has(parentRole)
      }
      if (!keep) continue
      if (lines.length >= PREVIEW_SNAPSHOT_MAX_NODES) {
        truncated = true
        break
      }
      const ref = `ref_${lines.length + 1}`
      this.refs.set(ref, Number(node.backendDOMNodeId))
      const flags: string[] = []
      for (const property of node.properties ?? []) {
        const value = property?.value?.value
        if (property.name === "disabled" && value === true) flags.push("disabled")
        else if (property.name === "checked" && (value === true || value === "true")) flags.push("checked")
        else if (property.name === "checked" && value === "mixed") flags.push("mixed")
        else if (property.name === "expanded") flags.push(value ? "expanded" : "collapsed")
        else if (property.name === "level" && role === "heading") flags.push(`level ${value}`)
        else if (property.name === "selected" && value === true) flags.push("selected")
      }
      const shown = axString(node.value)
      const value = shown && !VALUE_HIDDEN.has(role) ? ` value=${JSON.stringify(this.clean(shown).slice(0, 60))}` : ""
      lines.push(`${ref} ${role}${name ? ` ${JSON.stringify(name)}` : ""}${value}${flags.length ? ` [${flags.join(", ")}]` : ""}`)
    }
    return { lines, nodes: lines.length, truncated }
  }

  private async locate(target: ElementTarget): Promise<Located> {
    if (target.ref !== undefined) {
      const backendNodeId = this.refs.get(target.ref)
      if (backendNodeId === undefined) throw new PreviewControlError("PREVIEW_STALE_REF", `Unknown ref ${target.ref}`)
      return { backendNodeId }
    }
    if (target.selector === undefined) throw new PreviewControlError("PREVIEW_NO_TARGET", "Give a ref or a selector")
    let nodeId = 0
    try {
      const root = await this.cdp("DOM.getDocument", { depth: 0 })
      nodeId = Number((await this.cdp("DOM.querySelector", { nodeId: root.root.nodeId, selector: target.selector }))?.nodeId ?? 0)
    } catch {
      throw new PreviewControlError("PREVIEW_NO_TARGET", "Invalid selector or no document")
    }
    if (!nodeId) throw new PreviewControlError("PREVIEW_NO_TARGET", `No element matches ${target.selector}`)
    return { nodeId }
  }

  private async centre(located: Located): Promise<{ x: number; y: number; clip: { x: number; y: number; width: number; height: number } }> {
    try {
      await this.cdp("DOM.scrollIntoViewIfNeeded", located)
    } catch {
      /* hidden or detached: the quads below say so */
    }
    let quads: number[][] = []
    try {
      quads = (await this.cdp("DOM.getContentQuads", located))?.quads ?? []
    } catch {
      throw new PreviewControlError("PREVIEW_STALE_REF", "The element is gone from the page")
    }
    const quad = quads[0]
    if (!quad || quad.length < 8) throw new PreviewControlError("PREVIEW_NO_TARGET", "The element has no visible box")
    const xs = [quad[0], quad[2], quad[4], quad[6]]
    const ys = [quad[1], quad[3], quad[5], quad[7]]
    const x = Math.min(...xs)
    const y = Math.min(...ys)
    const width = Math.max(...xs) - x
    const height = Math.max(...ys) - y
    if (width < 1 || height < 1) throw new PreviewControlError("PREVIEW_NO_TARGET", "The element has no visible box")
    return { x: x + width / 2, y: y + height / 2, clip: { x, y, width, height } }
  }

  /** The element's box in page CSS px, for a cropped screenshot. */
  async box(target: ElementTarget): Promise<{ x: number; y: number; width: number; height: number }> {
    return (await this.centre(await this.locate(target))).clip
  }

  async click(target: ElementTarget): Promise<void> {
    const { x, y } = await this.centre(await this.locate(target))
    await this.cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x, y })
    await this.cdp("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 })
    await this.cdp("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 })
  }

  /** Replaces the field's text. Password fields are refused; so is anything that cannot take text. */
  async type(target: ElementTarget, text: string, submit: boolean): Promise<void> {
    const located = await this.locate(target)
    const resolved = await this.cdp("DOM.resolveNode", located)
    const objectId = resolved?.object?.objectId
    if (!objectId) throw new PreviewControlError("PREVIEW_STALE_REF", "The element is gone from the page")
    // Fixed functions, no agent-supplied code.
    const kind = await this.cdp("Runtime.callFunctionOn", {
      objectId,
      returnByValue: true,
      functionDeclaration: `function () {
        if (this instanceof HTMLInputElement) return this.type === "password" ? "password" : ["button", "submit", "reset", "checkbox", "radio", "file", "image", "range", "color"].includes(this.type) ? "" : "input"
        if (this instanceof HTMLTextAreaElement) return "input"
        return this.isContentEditable ? "editable" : ""
      }`,
    })
    const type = kind?.result?.value
    if (type === "password") throw new PreviewControlError("PREVIEW_PASSWORD_FIELD", "Password field")
    if (type !== "input" && type !== "editable") throw new PreviewControlError("PREVIEW_NO_TARGET", "The element does not take text")
    await this.cdp("DOM.focus", located)
    await this.cdp("Runtime.callFunctionOn", {
      objectId,
      functionDeclaration: `function () { if (typeof this.select === "function") this.select() }`,
    })
    await this.cdp("Input.insertText", { text })
    if (submit) {
      for (const phase of ["keyDown", "keyUp"]) {
        await this.cdp("Input.dispatchKeyEvent", { type: phase, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, ...(phase === "keyDown" ? { text: "\r" } : {}) })
      }
    }
  }

  /** A blue frame around the element for the owner, removed after `ms`. */
  async highlight(target: ElementTarget, ms: number): Promise<void> {
    const located = await this.locate(target)
    await this.centre(located)
    await this.cdp("DOM.enable")
    await this.cdp("Overlay.enable")
    await this.cdp("Overlay.highlightNode", {
      ...located,
      highlightConfig: {
        showInfo: true,
        contentColor: { r: 59, g: 130, b: 246, a: 0.18 },
        paddingColor: { r: 59, g: 130, b: 246, a: 0.1 },
        borderColor: { r: 59, g: 130, b: 246, a: 1 },
        marginColor: { r: 0, g: 0, b: 0, a: 0 },
      },
    })
    if (this.highlightTimer) clearTimeout(this.highlightTimer)
    this.highlightTimer = setTimeout(() => {
      this.highlightTimer = null
      void this.cdp("Overlay.hideHighlight").catch(() => {})
    }, ms)
    this.highlightTimer.unref?.()
  }

  /** Current address (as the page sees it, to be mapped by the caller), title and load state. */
  async pageInfo(): Promise<{ href: string; title: string; readyState: string }> {
    const result = await this.cdp("Runtime.evaluate", {
      expression: "JSON.stringify({ href: location.href, title: document.title, readyState: document.readyState })",
      returnByValue: true,
    })
    try {
      const parsed = JSON.parse(String(result?.result?.value ?? "{}"))
      return { href: String(parsed.href ?? ""), title: String(parsed.title ?? ""), readyState: String(parsed.readyState ?? "") }
    } catch {
      return { href: "", title: "", readyState: "" }
    }
  }
}
