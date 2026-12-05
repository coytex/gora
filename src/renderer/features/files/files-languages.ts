/**
 * Syntax modes of the «Файлы» text editor, chosen by file name. JavaScript,
 * TypeScript, JSON, CSS, HTML and Markdown use the real CodeMirror parsers
 * (they come with @codemirror/lang-markdown); other languages get a small
 * stream tokenizer (comments, strings, numbers, keywords), which is enough to
 * read and edit configs and scripts comfortably.
 */
import { StreamLanguage, type StreamParser } from "@codemirror/language"
import type { Extension } from "@codemirror/state"
import { translate } from "../../lib/i18n"
import { extensionOf } from "./files-format"

export interface LanguageInfo { id: string; label: string }

const BY_EXT: Record<string, LanguageInfo> = {}
const define = (id: string, label: string, exts: string[]) => { for (const ext of exts) BY_EXT[ext] = { id, label } }
define("javascript", "JavaScript", ["js", "mjs", "cjs", "jsx"])
define("typescript", "TypeScript", ["ts", "mts", "cts", "tsx"])
define("json", "JSON", ["json", "jsonc", "json5", "lock"])
define("css", "CSS", ["css", "scss", "sass", "less"])
define("html", "HTML", ["html", "htm", "xhtml", "vue", "svelte", "astro", "xml", "plist", "svg"])
define("markdown", "Markdown", ["md", "markdown", "mdx"])
define("python", "Python", ["py", "pyi"])
define("shell", "Shell", ["sh", "bash", "zsh", "fish", "env", "command"])
define("yaml", "YAML", ["yml", "yaml"])
define("toml", "TOML / INI", ["toml", "ini", "cfg", "conf", "properties", "editorconfig", "npmrc"])
define("sql", "SQL", ["sql"])
define("go", "Go", ["go"])
define("rust", "Rust", ["rs"])
define("clike", "C / C++", ["c", "h", "cc", "cpp", "cxx", "hpp", "hh", "m", "mm"])
define("java", "Java / Kotlin", ["java", "kt", "kts", "scala", "gradle", "groovy"])
define("csharp", "C#", ["cs", "fs"])
define("swift", "Swift", ["swift"])
define("ruby", "Ruby", ["rb", "rake", "gemspec"])
define("php", "PHP", ["php"])
define("lua", "Lua", ["lua"])
define("dockerfile", "Dockerfile", ["dockerfile"])
define("diff", "Diff", ["diff", "patch"])

/** The language of a file (plain text when unknown). */
export function languageOf(name: string): LanguageInfo {
  if (/^(Dockerfile|Containerfile)(\..+)?$/i.test(name)) return { id: "dockerfile", label: "Dockerfile" }
  if (/^(Makefile|GNUmakefile)$/i.test(name) || /\.mk$/i.test(name)) return { id: "shell", label: "Makefile" }
  if (/^\.(bashrc|zshrc|profile|bash_profile|zprofile|env(\..+)?)$/i.test(name)) return { id: "shell", label: "Shell" }
  if (/^\.(gitignore|dockerignore|gitattributes)$/i.test(name)) return { id: "shell", label: translate("files.languages.ignoreList") }
  if (/^(Gemfile|Rakefile|Brewfile|Vagrantfile)$/i.test(name)) return { id: "ruby", label: "Ruby" }
  return BY_EXT[extensionOf(name)] ?? { id: "text", label: translate("files.languages.text") }
}

interface SimpleSpec {
  line?: string[]
  block?: [string, string]
  keywords: string
  atoms?: string
  /** Python-style """triple""" strings. */
  triple?: boolean
  backtick?: boolean
  /** `$var` (shell, PHP). */
  dollar?: boolean
}

interface SimpleState { inBlock: boolean; inTriple: string | null }

/** A small tokenizer: comments, strings, numbers, keywords, atoms. */
export function simpleParser(spec: SimpleSpec): StreamParser<SimpleState> {
  const keywords = new Set(spec.keywords.split(" ").filter(Boolean))
  const atoms = new Set((spec.atoms ?? "true false null").split(" ").filter(Boolean))
  return {
    name: "simple",
    startState: () => ({ inBlock: false, inTriple: null }),
    token(stream, state) {
      if (state.inBlock && spec.block) {
        while (!stream.eol()) { if (stream.match(spec.block[1])) { state.inBlock = false; return "comment" } stream.next() }
        return "comment"
      }
      if (state.inTriple) {
        while (!stream.eol()) { if (stream.match(state.inTriple)) { state.inTriple = null; return "string" } stream.next() }
        return "string"
      }
      if (stream.eatSpace()) return null
      if (spec.block && stream.match(spec.block[0])) { state.inBlock = true; return "comment" }
      for (const marker of spec.line ?? []) if (stream.match(marker)) { stream.skipToEnd(); return "comment" }
      if (spec.triple && (stream.match('"""') || stream.match("'''"))) {
        const quote = stream.current()
        while (!stream.eol()) { if (stream.match(quote)) return "string"; stream.next() }
        state.inTriple = quote
        return "string"
      }
      const ch = stream.peek()!
      if (ch === '"' || ch === "'" || (spec.backtick && ch === "`")) {
        stream.next()
        let escaped = false
        while (!stream.eol()) { const next = stream.next(); if (!escaped && next === ch) break; escaped = !escaped && next === "\\" }
        return "string"
      }
      if (spec.dollar && ch === "$") { stream.next(); stream.match(/^\{[^}]*\}|^[\w@#?*!-]+/); return "variableName.special" }
      if (stream.match(/^0x[\da-f_]+|^\d[\d_]*(\.\d+)?(e[+-]?\d+)?/i)) return "number"
      if (stream.match(/^[A-Za-z_][\w-]*/)) {
        const word = stream.current()
        if (keywords.has(word)) return "keyword"
        if (atoms.has(word)) return "atom"
        if (/^[A-Z][a-z0-9]+[A-Z]?\w*$/.test(word)) return "typeName"
        return stream.peek() === "(" ? "variableName.function" : "variableName"
      }
      stream.next()
      return /[=<>!+\-*/%&|^~?:]/.test(ch) ? "operator" : null
    },
    languageData: { commentTokens: { line: spec.line?.[0], block: spec.block ? { open: spec.block[0], close: spec.block[1] } : undefined } },
  }
}

/** YAML: keys, comments, strings, scalars. */
const yamlParser: StreamParser<{ key: boolean }> = {
  name: "yaml",
  startState: () => ({ key: true }),
  token(stream, state) {
    if (stream.sol()) state.key = true
    if (stream.eatSpace()) return null
    if (stream.match("#")) { stream.skipToEnd(); return "comment" }
    if (stream.sol() && stream.match(/^(---|\.\.\.)$/)) return "meta"
    if (stream.match(/^-(?=\s)/)) return "operator"
    if (state.key && stream.match(/^[^:#'"\s][^:#]*?(?=:(\s|$))/)) { state.key = false; return "propertyName" }
    const ch = stream.peek()!
    if (ch === ":") { stream.next(); state.key = false; return "operator" }
    if (ch === '"' || ch === "'") { stream.next(); let esc = false; while (!stream.eol()) { const n = stream.next(); if (!esc && n === ch) break; esc = !esc && n === "\\" } return "string" }
    if (stream.match(/^(true|false|yes|no|null|~)(?=\s|$)/i)) return "atom"
    if (stream.match(/^-?\d[\d_.]*(?=\s|$)/)) return "number"
    if (stream.match(/^[&*][\w-]+/)) return "variableName.special"
    stream.skipTo("#") || stream.skipToEnd()
    return "string"
  },
  languageData: { commentTokens: { line: "#" } },
}

/** TOML and INI: [sections], keys, values. */
const tomlParser: StreamParser<null> = {
  name: "toml",
  startState: () => null,
  token(stream) {
    if (stream.eatSpace()) return null
    if (stream.match("#") || (stream.sol() && stream.match(";"))) { stream.skipToEnd(); return "comment" }
    if (stream.sol() && stream.match(/^\[\[?[^\]]*\]\]?/)) return "heading"
    if (stream.sol() && stream.match(/^[\w.\- "]+?(?=\s*[=:])/)) return "propertyName"
    const ch = stream.peek()!
    if (ch === '"' || ch === "'") { stream.next(); let esc = false; while (!stream.eol()) { const n = stream.next(); if (!esc && n === ch) break; esc = !esc && n === "\\" } return "string" }
    if (stream.match(/^(true|false)\b/)) return "atom"
    if (stream.match(/^[+-]?\d[\d_:.\-TZ]*/)) return "number"
    stream.next()
    return ch === "=" || ch === ":" ? "operator" : null
  },
  languageData: { commentTokens: { line: "#" } },
}

const diffParser: StreamParser<null> = {
  name: "diff",
  startState: () => null,
  token(stream) {
    const ch = stream.sol() ? stream.peek() : null
    stream.skipToEnd()
    return ch === "+" ? "inserted" : ch === "-" ? "deleted" : ch === "@" ? "meta" : null
  },
}

const C_LIKE = "if else for while do switch case default break continue return goto struct union enum typedef sizeof static const volatile extern inline void char short int long float double signed unsigned bool auto register class public private protected virtual template typename namespace using new delete this throw try catch operator friend nullptr constexpr override final include define ifdef ifndef endif pragma import interface implementation"
const SIMPLE: Record<string, SimpleSpec> = {
  python: { line: ["#"], triple: true, keywords: "def class return if elif else for while in not and or is import from as with try except finally raise pass break continue lambda yield global nonlocal assert del async await match case print self", atoms: "True False None" },
  shell: { line: ["#"], backtick: true, dollar: true, keywords: "if then else elif fi for while until do done case esac in function return local export readonly declare set unset shift exit source alias echo cd sudo exec eval trap" },
  sql: { line: ["--"], block: ["/*", "*/"], keywords: "select from where and or not insert into values update set delete create table index view drop alter add column primary key foreign references join left right inner outer full on as group by order having limit offset distinct union all case when then else end is null like in exists between returning with begin commit rollback transaction default unique check constraint integer text real blob varchar boolean timestamp SELECT FROM WHERE AND OR NOT INSERT INTO VALUES UPDATE SET DELETE CREATE TABLE INDEX VIEW DROP ALTER ADD COLUMN PRIMARY KEY FOREIGN REFERENCES JOIN LEFT RIGHT INNER OUTER ON AS GROUP BY ORDER HAVING LIMIT OFFSET DISTINCT UNION ALL CASE WHEN THEN ELSE END IS NULL LIKE IN EXISTS BETWEEN RETURNING WITH BEGIN COMMIT ROLLBACK DEFAULT UNIQUE", atoms: "true false null TRUE FALSE NULL" },
  go: { line: ["//"], block: ["/*", "*/"], backtick: true, keywords: "break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var", atoms: "true false nil iota" },
  rust: { line: ["//"], block: ["/*", "*/"], keywords: "as async await break const continue crate dyn else enum extern fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait type unsafe use where while", atoms: "true false None Some Ok Err" },
  clike: { line: ["//"], block: ["/*", "*/"], keywords: C_LIKE, atoms: "true false NULL nullptr YES NO nil" },
  java: { line: ["//"], block: ["/*", "*/"], keywords: "abstract assert break case catch class const continue default do else enum extends final finally for if implements import instanceof interface native new package private protected public return static super switch synchronized this throw throws transient try void volatile while fun val var when object companion data sealed override open internal lateinit by is in out suspend def trait", atoms: "true false null" },
  csharp: { line: ["//"], block: ["/*", "*/"], keywords: "abstract as base break case catch class const continue default delegate do else enum event explicit extern finally fixed for foreach goto if implicit in interface internal is lock namespace new operator out override params private protected public readonly ref return sealed sizeof stackalloc static struct switch this throw try typeof unchecked unsafe using virtual void volatile while async await var get set let", atoms: "true false null" },
  swift: { line: ["//"], block: ["/*", "*/"], keywords: "class deinit enum extension func import init let protocol static struct subscript typealias var break case continue default do else fallthrough for guard if in repeat return switch where while as catch is rethrows throw throws try async await self Self super private public internal fileprivate open mutating override weak lazy", atoms: "true false nil" },
  ruby: { line: ["#"], keywords: "alias and begin break case class def defined do else elsif end ensure for if in module next not or redo rescue retry return self super then undef unless until when while yield require attr_accessor puts", atoms: "true false nil" },
  php: { line: ["//", "#"], block: ["/*", "*/"], dollar: true, keywords: "abstract and array as break case catch class clone const continue declare default do echo else elseif empty enddeclare endfor endforeach endif endswitch endwhile extends final finally fn for foreach function global goto if implements include instanceof interface isset list match namespace new or print private protected public require return static switch throw trait try unset use var while yield", atoms: "true false null TRUE FALSE NULL" },
  lua: { line: ["--"], keywords: "and break do else elseif end for function goto if in local not or repeat return then until while", atoms: "true false nil" },
  dockerfile: { line: ["#"], dollar: true, keywords: "FROM RUN CMD LABEL MAINTAINER EXPOSE ENV ADD COPY ENTRYPOINT VOLUME USER WORKDIR ARG ONBUILD STOPSIGNAL HEALTHCHECK SHELL AS" },
}

/** The CodeMirror extension for a language id (loaded on demand). */
export async function languageExtension(id: string): Promise<Extension | null> {
  switch (id) {
    case "javascript": return (await import("@codemirror/lang-javascript")).javascript({ jsx: true })
    case "typescript": return (await import("@codemirror/lang-javascript")).javascript({ jsx: true, typescript: true })
    case "json": return (await import("@codemirror/lang-javascript")).javascript()
    case "css": return (await import("@codemirror/lang-css")).css()
    case "html": return (await import("@codemirror/lang-html")).html()
    case "markdown": return (await import("@codemirror/lang-markdown")).markdown()
    case "yaml": return StreamLanguage.define(yamlParser)
    case "toml": return StreamLanguage.define(tomlParser)
    case "diff": return StreamLanguage.define(diffParser)
    default: {
      const spec = SIMPLE[id]
      return spec ? StreamLanguage.define(simpleParser(spec)) : null
    }
  }
}
