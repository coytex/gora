/**
 * Matchers of plugin hooks, as a regular-expression subset run by a linear-time NFA simulation (Thompson): no
 * backtracking, so a hostile pattern against a long tool name cannot freeze the server. The subset is what real
 * plugins write: literals, `.`, classes `[a-z]`, `\w \d \s` and escaped punctuation, groups `( )` and `(?: )`,
 * alternation `|`, quantifiers `* + ?`, and the anchors `^ $`. Anything else (counted repeats, lookaround,
 * back-references, `\b`) is not supported: `compileMatcher` returns null and the hook is listed as unsupported.
 *
 * Like Claude Code, a matcher made only of letters, digits, `_` and `|` is a list of exact names; any other matcher
 * is a regex that is searched for in the tool name (unanchored unless it has `^` and `$`).
 */
export const MAX_MATCHER = 256
const MAX_STATES = 3000
const MAX_DEPTH = 20
/** Longest text the simulation reads. Tool names are short; the cap only bounds the work. */
const MAX_TEXT = 4096

type Test = (char: string) => boolean
type State =
  | { kind: "set"; test: Test; out: number }
  | { kind: "split"; a: number; b: number }
  | { kind: "eps"; out: number }
  | { kind: "bol"; out: number }
  | { kind: "eol"; out: number }
  | { kind: "match" }

interface Hole { state: number; field: "out" | "a" | "b" }
interface Frag { start: number; holes: Hole[] }

class Unsupported extends Error {}

const WORD = (c: string) => /[A-Za-z0-9_]/.test(c)
const DIGIT = (c: string) => c >= "0" && c <= "9"
const SPACE = (c: string) => /\s/.test(c)
const ESCAPED_CLASS: Record<string, Test> = { w: WORD, d: DIGIT, s: SPACE, W: (c) => !WORD(c), D: (c) => !DIGIT(c), S: (c) => !SPACE(c) }
const ESCAPED_LITERAL = new Set(["\\", "/", ".", "|", "(", ")", "[", "]", "*", "+", "?", "^", "$", "-", ":", "_", "{", "}", "#", "@", "!", "%", "&", "=", "<", ">", "~", ",", "'", '"', " "])

function compile(pattern: string): { states: State[]; start: number } {
  if (pattern.length > MAX_MATCHER) throw new Unsupported()
  const states: State[] = []
  let pos = 0
  const add = (state: State): number => {
    if (states.length >= MAX_STATES) throw new Unsupported()
    states.push(state)
    return states.length - 1
  }
  const patch = (holes: Hole[], target: number) => {
    for (const hole of holes) (states[hole.state] as unknown as Record<string, number>)[hole.field] = target
  }
  /** An escape after the backslash: a class test, or the one character it stands for. */
  const escapeItem = (): { test?: Test; char?: string } => {
    const c = pattern[pos++]
    if (c === undefined) throw new Unsupported()
    if (ESCAPED_CLASS[c]) return { test: ESCAPED_CLASS[c]! }
    if (c === "n") return { char: "\n" }
    if (c === "t") return { char: "\t" }
    if (ESCAPED_LITERAL.has(c)) return { char: c }
    throw new Unsupported()
  }
  const escape = (): Test => {
    const item = escapeItem()
    return item.test ?? ((x: string) => x === item.char)
  }
  const charClass = (): Test => {
    let negate = false
    if (pattern[pos] === "^") { negate = true; pos++ }
    const tests: Test[] = []
    let first = true
    const item = (): { test?: Test; char?: string } => {
      const c = pattern[pos++]
      if (c === undefined) throw new Unsupported()
      return c === "\\" ? escapeItem() : { char: c }
    }
    while (pos < pattern.length && (pattern[pos] !== "]" || first)) {
      first = false
      const lo = item()
      if (lo.test) { tests.push(lo.test); continue }
      if (pattern[pos] === "-" && pattern[pos + 1] !== undefined && pattern[pos + 1] !== "]") {
        pos++
        const hi = item()
        if (hi.test || hi.char! < lo.char!) throw new Unsupported()
        const from = lo.char!, to = hi.char!
        tests.push((x) => x >= from && x <= to)
      } else {
        const one = lo.char!
        tests.push((x) => x === one)
      }
    }
    if (pattern[pos] !== "]") throw new Unsupported()
    pos++
    return (x) => tests.some((t) => t(x)) !== negate
  }
  const atom = (depth: number): Frag => {
    const c = pattern[pos]!
    if (c === "(") {
      pos++
      if (pattern[pos] === "?") { if (pattern[pos + 1] === ":") pos += 2; else throw new Unsupported() }
      if (depth >= MAX_DEPTH) throw new Unsupported()
      const inner = alt(depth + 1)
      if (pattern[pos] !== ")") throw new Unsupported()
      pos++
      return inner
    }
    pos++
    if (c === ".") { const s = add({ kind: "set", test: (x) => x !== "\n", out: -1 }); return { start: s, holes: [{ state: s, field: "out" }] } }
    if (c === "[") { const test = charClass(); const s = add({ kind: "set", test, out: -1 }); return { start: s, holes: [{ state: s, field: "out" }] } }
    if (c === "\\") { const test = escape(); const s = add({ kind: "set", test, out: -1 }); return { start: s, holes: [{ state: s, field: "out" }] } }
    if (c === "^") { const s = add({ kind: "bol", out: -1 }); return { start: s, holes: [{ state: s, field: "out" }] } }
    if (c === "$") { const s = add({ kind: "eol", out: -1 }); return { start: s, holes: [{ state: s, field: "out" }] } }
    if (c === "*" || c === "+" || c === "?" || c === "{" || c === "}" || c === ")" || c === "|" || c === "]") throw new Unsupported()
    const s = add({ kind: "set", test: (x) => x === c, out: -1 })
    return { start: s, holes: [{ state: s, field: "out" }] }
  }
  const seq = (depth: number): Frag => {
    let result: Frag | null = null
    while (pos < pattern.length && pattern[pos] !== "|" && pattern[pos] !== ")") {
      let frag = atom(depth)
      const q = pattern[pos]
      if (q === "*") {
        pos++
        const split = add({ kind: "split", a: frag.start, b: -1 })
        patch(frag.holes, split)
        frag = { start: split, holes: [{ state: split, field: "b" }] }
      } else if (q === "+") {
        pos++
        const split = add({ kind: "split", a: frag.start, b: -1 })
        patch(frag.holes, split)
        frag = { start: frag.start, holes: [{ state: split, field: "b" }] }
      } else if (q === "?") {
        pos++
        const split = add({ kind: "split", a: frag.start, b: -1 })
        frag = { start: split, holes: [...frag.holes, { state: split, field: "b" }] }
      }
      // A lazy marker changes nothing for a yes/no match.
      if (pattern[pos] === "?" && (q === "*" || q === "+" || q === "?")) pos++
      if (pattern[pos] === "*" || pattern[pos] === "+" || pattern[pos] === "{") throw new Unsupported()
      if (result) { patch(result.holes, frag.start); result = { start: result.start, holes: frag.holes } } else result = frag
    }
    if (!result) { const s = add({ kind: "eps", out: -1 }); return { start: s, holes: [{ state: s, field: "out" }] } }
    return result
  }
  const alt = (depth: number): Frag => {
    let left = seq(depth)
    while (pattern[pos] === "|") {
      pos++
      const right = seq(depth)
      const split = add({ kind: "split", a: left.start, b: right.start })
      left = { start: split, holes: [...left.holes, ...right.holes] }
    }
    return left
  }
  const whole = alt(0)
  if (pos !== pattern.length) throw new Unsupported()
  const match = add({ kind: "match" })
  patch(whole.holes, match)
  return { states, start: whole.start }
}

export interface CompiledMatcher { test(text: string): boolean }

function simulate(nfa: { states: State[]; start: number }, input: string): boolean {
  const { states } = nfa
  const cut = input.length > MAX_TEXT
  const text = cut ? input.slice(0, MAX_TEXT) : input
  const mark = new Int32Array(states.length).fill(-1)
  let current: number[] = []
  let matched = false
  const follow = (seed: number, list: number[], at: number, generation: number) => {
    const stack = [seed]
    while (stack.length) {
      const index = stack.pop()!
      if (mark[index] === generation) continue
      mark[index] = generation
      const state = states[index]!
      if (state.kind === "split") { stack.push(state.b, state.a) }
      else if (state.kind === "eps") stack.push(state.out)
      else if (state.kind === "bol") { if (at === 0) stack.push(state.out) }
      // A text cut for the cap has no known end: `$` never holds at the cut.
      else if (state.kind === "eol") { if (at === text.length && !cut) stack.push(state.out) }
      else if (state.kind === "match") matched = true
      else list.push(index)
    }
  }
  // Unanchored search: a new thread starts at every position.
  for (let at = 0; at <= text.length; at++) {
    follow(nfa.start, current, at, at * 2)
    if (matched || at === text.length) break
    const next: number[] = []
    const char = text[at]!
    for (const index of current) {
      const state = states[index] as Extract<State, { kind: "set" }>
      if (state.test(char)) follow(state.out, next, at + 1, at * 2 + 1)
    }
    current = next
    if (matched) break
  }
  return matched
}

const cache = new Map<string, CompiledMatcher | null>()

/** A linear-time matcher for the regex subset, or null when the pattern is outside it. */
export function compileMatcher(pattern: string): CompiledMatcher | null {
  if (cache.has(pattern)) return cache.get(pattern)!
  let result: CompiledMatcher | null
  try {
    const nfa = compile(pattern)
    result = { test: (text) => simulate(nfa, text) }
  } catch (error) {
    if (!(error instanceof Unsupported)) throw error
    result = null
  }
  if (cache.size > 500) cache.clear()
  cache.set(pattern, result)
  return result
}

const EXACT_NAMES = /^[A-Za-z0-9_|]+$/

/** False when the matcher is outside what Gora can run (the hook is then listed as unsupported, never silently dead). */
export function isSupportedMatcher(matcher: string): boolean {
  if (matcher.length > MAX_MATCHER) return false
  if (!matcher || matcher === "*" || EXACT_NAMES.test(matcher)) return true
  return compileMatcher(matcher) !== null
}

/** Whether a tool name (or start source) is selected by a hook's matcher. Empty and `*` select everything. */
export function matches(matcher: string, subject: string | undefined): boolean {
  if (!matcher || matcher === "*") return true
  if (subject === undefined) return true
  if (matcher.length > MAX_MATCHER) return false
  if (EXACT_NAMES.test(matcher)) return matcher.split("|").includes(subject)
  return compileMatcher(matcher)?.test(subject) ?? false
}
