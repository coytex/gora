/** Shared shapes of the code scan (src/main/lib/design/scan): the context every extractor reads and the budgets that cap it. */
import type * as T from "typescript"
import type { Ast } from "../../structure/extract/ast"
import type { Project } from "../../structure/extract/resolve"
import type { ScanStack } from "../../../../shared/design-scan"

export type TS = typeof T

export type ScanFileKind = "source" | "style" | "config" | "package" | "tsconfig" | "page"

export interface ScanFile {
  /** Root-relative, posix separators. */
  path: string
  abs: string
  size: number
  mtimeMs: number
  /**
   * source: ts/tsx/js/jsx/mjs/cjs (read and parsed); style: css/pcss/scss/sass/less (read); config: tailwind.config.* (read);
   * package: package.json (read); tsconfig: tsconfig*.json (read); page: .md/.mdx (listed only, a Next page may be one).
   */
  kind: ScanFileKind
}

export interface ScanBudget {
  /** Source and style files read (package/tsconfig/config files do not count against it). */
  maxFiles: number
  /** A file larger than this is listed but not read. */
  maxFileBytes: number
  /** Total bytes read. */
  maxTotalBytes: number
  /** Wall time of the whole scan. */
  budgetMs: number
}

export const SCAN_DEFAULT_BUDGET: ScanBudget = { maxFiles: 6000, maxFileBytes: 400_000, maxTotalBytes: 48_000_000, budgetMs: 20_000 }

/** One front-end app of the repository: a package (or the root) that holds Next, react-router or Vite+React code. */
export interface AppRoot {
  /** The design app id (a slug): the manifest's app with this dir, else a slug of the package name or folder. */
  id: string
  name: string
  /** Root-relative posix dir; "" is the repository root. */
  dir: string
  packageName?: string
  stacks: ScanStack[]
  /** dependencies + devDependencies of the package.json. */
  deps: Record<string, string>
  /** Next.js route roots found in this app, root-relative: `app` / `src/app`, `pages` / `src/pages`. */
  next: { appDirs: string[]; pagesDirs: string[] }
}

export interface ScanCoverageNotes {
  filesScanned: number
  filesSkipped: number
  truncated: boolean
  reasons: string[]
}

export interface ScanContext {
  /** Absolute project folder the scan reads (read-only). */
  root: string
  /** TypeScript, or null when it cannot be loaded (route files and CSS still work; AST based extractors skip). */
  ts: TS | null
  ast: Ast | null
  /** The structure extractor's module resolver over every parsed source file; null without TypeScript. */
  project: Project | null
  budget: ScanBudget
  /** Every listed file, sorted by path. */
  files: readonly ScanFile[]
  apps: readonly AppRoot[]
  /** Content of a file that was read (source, style, config, package, tsconfig); undefined when skipped or unknown. */
  text(rel: string): string | undefined
  /** The parsed source file (TS/JS/JSX/TSX); undefined when not parsed. */
  sourceFile(rel: string): T.SourceFile | undefined
  /** The deepest app whose dir contains the file. */
  appOf(rel: string): AppRoot | undefined
  /** `spec` imported from the root-relative `fromRel`, resolved by relative path, tsconfig paths and workspace packages; null otherwise. */
  resolveImport(fromRel: string, spec: string): string | null
  /** True once the wall-time budget is spent. */
  expired(): boolean
  warn(message: string): void
  coverage: ScanCoverageNotes
  /** Hash of path + size + mtime of every listed file: the same value means the files did not change. */
  fingerprint: string
}

export interface ScanOptions {
  budget?: Partial<ScanBudget>
  /** Apps of design.json: an app whose `dir` matches a scanned app gives its id. */
  manifestApps?: readonly { id: string; dir?: string }[]
  now?: () => number
  /** Injected TypeScript (tests); default: dynamic import. */
  ts?: TS
  /** Root-relative dirs the scan does not enter (besides the built-in ignore list). */
  excludeDirs?: readonly string[]
}
