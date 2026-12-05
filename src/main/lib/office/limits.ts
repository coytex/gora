/** Limits of the office tools: every refusal names its limit, nothing is cut silently. */
export const OFFICE_LIMITS = {
  /** A file the tool reads (docx/xlsx/pptx), bytes. */
  readBytes: 25 * 1024 * 1024,
  /** A file the tool writes, bytes. */
  writeBytes: 25 * 1024 * 1024,
  zipEntries: 2000,
  zipEntryBytes: 50 * 1024 * 1024,
  zipTotalBytes: 200 * 1024 * 1024,
  /** Entries above `ratioFloorBytes` may not compress better than this (a zip bomb tell). */
  zipRatio: 200,
  ratioFloorBytes: 1024 * 1024,
  xmlDepth: 200,
  xmlBytes: 50 * 1024 * 1024,
  /** xlsx: cells walked per sheet on read, cells and sheets accepted on write. */
  readCellsPerSheet: 50_000,
  writeCells: 200_000,
  writeSheets: 50,
  /** read defaults. */
  defaultRows: 200,
  defaultCols: 50,
  defaultChars: 30_000,
  maxChars: 120_000,
  /** In-app preview of a sheet. */
  previewRows: 500,
  previewCols: 40,
  previewSlides: 100,
  /** The preview runs in a worker with this V8 heap cap (MB) and wall-clock limit; over either it is refused, the host process is untouched. */
  previewHeapMb: 512,
  previewTimeoutMs: 60_000,
  /** Pictures embedded by a write or an inline preview. */
  imageBytes: 5 * 1024 * 1024,
} as const

export class OfficeError extends Error {
  constructor(message: string, readonly code: string = "invalid") {
    super(message)
    this.name = "OfficeError"
  }
}

export const OFFICE_EXTENSIONS = ["docx", "xlsx", "pptx"] as const
export type OfficeKind = (typeof OFFICE_EXTENSIONS)[number]
const MACRO_EXTENSIONS = new Set(["xlsm", "docm", "pptm", "xlsb", "dotm", "xltm", "potm", "ppsm"])

/** The format by extension; macro-enabled and legacy formats are refused with a reason. */
export function officeKindOf(path: string): OfficeKind {
  const ext = (path.split(".").pop() ?? "").toLowerCase()
  if (MACRO_EXTENSIONS.has(ext)) throw new OfficeError(`.${ext} files (macros) are not supported. Use .docx, .xlsx or .pptx.`, "macro")
  if ((OFFICE_EXTENSIONS as readonly string[]).includes(ext)) return ext as OfficeKind
  if (ext === "doc" || ext === "xls" || ext === "ppt") throw new OfficeError(`Legacy .${ext} is not supported. Convert it to .${ext}x first.`, "legacy")
  throw new OfficeError("Unsupported file type: expected .docx, .xlsx or .pptx.", "type")
}
