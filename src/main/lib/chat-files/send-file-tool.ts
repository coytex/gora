/**
 * Agent tool `send_file` (CONTRACT C2; `show_image` stays as an alias): puts
 * files of this chat into the asset store and returns the markdown that shows
 * them to the owner. One definition for the Claude MCP server, the ACP and
 * openai-compatible tool maps and the Hub.
 */
import { z } from "zod"
import { getChatFiles } from "./index"
import { MAX_CHAT_FILE_BYTES, type ChatFileInfo, type ChatFiles } from "./service"

export const SEND_FILE_TOOL_NAME = "send_file"
export const SHOW_IMAGE_TOOL_NAME = "show_image"

export const sendFileToolShape = {
  paths: z.array(z.string().min(1).max(4096)).max(12).optional()
    .describe("Absolute paths of files on this machine: inside this chat's project or working folder, or in the chat scratch folder"),
  content: z.object({
    name: z.string().min(1).max(200).describe("File name, e.g. report.md"),
    text: z.string().optional().describe("Text content"),
    base64: z.string().optional().describe("Binary content, base64"),
  }).optional().describe("Send content you have in hand without writing a file first (saved in the scratch folder)"),
  caption: z.string().optional().describe("Optional alt text for a single image"),
}
const sendFileInput = z.object(sendFileToolShape)
export type SendFileInput = z.infer<typeof sendFileInput>

export function sendFileDescription(scratchDir: string | null): string {
  return `Send files to the user in this chat: documents, reports, PDFs, archives, APKs, spreadsheets, screenshots, images. Pass absolute paths (paths) or the content itself (content); returns markdown, one line per file, which you MUST paste into your reply where the user should see it: images show inline, other files become a downloadable file card. Never just write a file path in your reply: the user cannot open server paths. Files must lie in this chat's project or working folder${scratchDir ? ` or in this chat's scratch folder ${scratchDir} (save generated files and screenshots there)` : ""}; limit ${MAX_CHAT_FILE_BYTES / 1048576} MB; private files (.env, keys, databases, the Gora profile) are refused.`
}

export const SHOW_IMAGE_DESCRIPTION =
  "Alias of send_file for pictures: show image files (screenshots, mockups, charts) to the user inline. Pass absolute paths; returns markdown image links to paste into your reply."

export interface SendFileResult extends Record<string, unknown> {
  ok: boolean
  files: Array<Pick<ChatFileInfo, "assetId" | "name" | "mime" | "size" | "url" | "markdown">>
  markdown: string
  errors?: string[]
  instruction?: string
}

/** Import the requested files; never throws. */
export async function runSendFileTool(rawArgs: unknown, context: { chatId: string }, files: ChatFiles = getChatFiles()): Promise<SendFileResult> {
  const parsed = sendFileInput.safeParse(rawArgs ?? {})
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`).join("; ")
    return { ok: false, files: [], markdown: "", errors: [issues] }
  }
  const args = parsed.data
  const paths = [...(args.paths ?? [])]
  const errors: string[] = []
  if (args.content) {
    if (args.content.text === undefined && args.content.base64 === undefined) errors.push(`${args.content.name}: content needs text or base64`)
    else {
      const written = files.writeScratchFile(context.chatId, args.content)
      if (written.ok) paths.push(written.path)
      else errors.push(`${args.content.name}: ${written.message}`)
    }
  }
  if (paths.length === 0 && errors.length === 0) errors.push("Pass paths or content.")
  const caption = args.caption?.slice(0, 1000)
  const sent: SendFileResult["files"] = []
  for (const path of paths) {
    const result = await files.importFile(context.chatId, path, { alt: paths.length === 1 ? caption : undefined })
    if (!result.ok) { errors.push(`${path}: ${result.message}`); continue }
    const { assetId, name, mime, size, url, markdown } = result.file
    sent.push({ assetId, name, mime, size, url, markdown })
  }
  return {
    ok: sent.length > 0,
    files: sent,
    markdown: sent.map((file) => file.markdown).join("\n"),
    ...(errors.length ? { errors } : {}),
    ...(sent.length ? { instruction: "Include the markdown above in your reply, one file per line, exactly where the user should see the files." } : {}),
  }
}
