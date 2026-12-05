/** Where a terminal is inside an escape sequence, followed across output chunks (shared by the renderer and the server). */
export type ParserState = "ground" | "esc" | "escInt" | "csi" | "osc" | "oscEsc" | "str" | "strEsc" | "surrogate"

/**
 * Follow the escape-sequence state of the server's output across chunks (the server cuts them anywhere).
 * Anything but "ground" at the end of a chunk means the terminal is waiting for the rest of a sequence
 * (or of a surrogate pair): a write of ours would land inside it.
 */
export function advanceParser(start: ParserState, data: string): ParserState {
  let state = start
  for (let i = 0; i < data.length; i += 1) {
    const c = data.charCodeAt(i)
    switch (state) {
      case "surrogate":
        state = "ground"
        break
      case "ground":
        if (c === 0x1b) state = "esc"
        else if (c >= 0xd800 && c <= 0xdbff) state = "surrogate"
        else if (c === 0x9b) state = "csi"
        else if (c === 0x9d) state = "osc"
        else if (c === 0x90 || c === 0x98 || c === 0x9e || c === 0x9f) state = "str"
        break
      case "esc":
        if (c === 0x5b) state = "csi"
        else if (c === 0x5d) state = "osc"
        else if (c === 0x50 || c === 0x58 || c === 0x5e || c === 0x5f) state = "str"
        else if (c >= 0x20 && c <= 0x2f) state = "escInt"
        else if (c !== 0x1b) state = "ground"
        break
      case "escInt":
        if (c === 0x1b) state = "esc"
        else if (c < 0x20 || c > 0x2f) state = "ground"
        break
      case "csi":
        if (c === 0x1b) state = "esc"
        else if ((c >= 0x40 && c <= 0x7e) || c === 0x18 || c === 0x1a) state = "ground"
        break
      case "osc":
        if (c === 0x07 || c === 0x9c || c === 0x18 || c === 0x1a) state = "ground"
        else if (c === 0x1b) state = "oscEsc"
        break
      case "str":
        if (c === 0x9c || c === 0x18 || c === 0x1a) state = "ground"
        else if (c === 0x1b) state = "strEsc"
        break
      case "oscEsc":
      case "strEsc":
        if (c === 0x5c) state = "ground"
        else {
          state = "esc"
          i -= 1
        }
        break
    }
  }
  return state
}
