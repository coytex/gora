import type * as T from "typescript"
import type { CodeItem, LogicSnapshot } from "../../../../shared/structure"

export type TS = typeof T

export interface ExtractorFs {
  /** Every file under `root` (absolute paths, or relative to `root`); source files plus package.json / tsconfig*.json. */
  /** `skipDirs` (root-relative folders) are not entered: they would only eat the listing budget. */
  /** `onlyDirs` (root-relative folders): only these are entered (and the root's own files), a folder on the way to one is passed through. */
  listFiles(root: string, skipDirs?: string[], onlyDirs?: string[]): Promise<string[]>
  readFile(abs: string): Promise<string>
  exists?(abs: string): Promise<boolean>
}

export interface ExtractOptions {
  root: string
  fs?: ExtractorFs
  ts?: TS
  /** Loads TypeScript when `ts` is not injected (tests inject a rejecting loader). Default: dynamic import("typescript"). */
  loadTypescript?: () => Promise<TS>
  maxFiles?: number
  budgetMs?: number
  now?: () => number
  /** Root-relative folders the walk is limited to (plus the files directly in the root); default: everything. */
  scopeDirs?: string[]
  /** Root-relative folders the walk skips. */
  excludeDirs?: string[]
  /** Root-relative folder whose files are scanned first when the file budget cuts the list. */
  primaryDir?: string
  /** Read only the client apps and their calls (no endpoints, tables, flows). */
  clientsOnly?: boolean
}

export interface ExtractResult {
  items: CodeItem[]
  stacks: string[]
  filesScanned: number
  truncated: boolean
  warnings: string[]
  durationMs: number
  /** Stage 2: flows, client apps and the aggregated map (source and extractedAt are filled by the caller). */
  logic: LogicSnapshot
  /** The project's own services when there are two or more (items are then scoped and tagged by unit); absent otherwise. */
  units?: import("../../../../shared/structure").Unit[]
  /** Folders that only copy one of the units (same package, near-identical tree): listed for the owner, never read or counted. */
  copies?: import("../../../../shared/structure").UnitCopy[]
  /** Frameworks seen in the manifests (package.json, requirements.txt, pyproject...), recognised by the extractor or not. */
  seenStacks?: string[]
}

export class StructureExtractorUnavailable extends Error {
  readonly code = "EXTRACTOR_UNAVAILABLE"
  constructor(message = "TypeScript is not available, the code cannot be analysed") {
    super(message)
    this.name = "StructureExtractorUnavailable"
  }
}

export type FnLike = T.FunctionDeclaration | T.ArrowFunction | T.FunctionExpression | T.MethodDeclaration

/** A top-level (or scope-local) declaration found by name. */
export interface Decl {
  file: string
  name: string
  node: T.Node
  init?: T.Expression
  fn?: FnLike
}

export interface HandlerRef {
  fn: FnLike
  file: string
  /** A branch of a hand-written dispatcher that has no function of its own: only this code belongs to the route (`fn` is the dispatcher). */
  body?: T.Node
}

export interface ExtractCtx {
  ts: TS
  root: string
  warn(message: string): void
  /** The helpers (set by createCtx). */
  ast: import("./ast").Ast
  project: import("./resolve").Project
  /** endpoint key -> its handler functions; filled by the Hono extractor, read by the links extractor. */
  handlers: Map<string, HandlerRef[]>
  /** Tables found by the Drizzle extractor (read by the links extractor). */
  tables: import("./drizzle").TableInfo[]
  /** Prisma models found by the Prisma extractor (read by the links extractor for `prisma.user.findMany(...)`). */
  prismaModels?: import("./prisma").PrismaModel[]
  /** True when the time or file budget ran out. */
  expired(): boolean
  /** The parsed package.json files of the listing (workspace packages), for client app detection. */
  packageJsons: { dir: string; json: Record<string, unknown> }[]
}

export type { CodeItem }
