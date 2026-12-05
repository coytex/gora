import { translate } from "../../../lib/i18n"
import { usesCtrlAsPrimary } from "../../../lib/utils/platform"
import { useCallback, useEffect, useRef, useState, type ClipboardEvent, type DragEvent, type RefObject } from "react"
import { useAtomValue } from "jotai"
import { toast } from "sonner"
import { customHotkeysAtom } from "../../../lib/atoms"
import { blobToBase64, getAudioFormat, useVoiceRecording } from "../../../lib/hooks/use-voice-recording"
import { getResolvedHotkey } from "../../../lib/hotkeys"
import { useRuntimeTarget } from "../../../lib/runtime-target"
import { trpc, trpcClient } from "../../../lib/trpc"
import type { AgentMode } from "../atoms"
import type { SlashCommandOption } from "../commands"
import type { AgentsMentionsEditorHandle, FileMentionOption } from "../mentions"
import { CHAT_ATTACHMENTS_FOLDER, CHAT_ATTACHMENTS_ROOT, prepareDroppedFile, routeDroppedFile } from "../lib/dropped-files"
import { handlePasteEvent } from "../utils/paste-text"
import { useSecretCapture } from "./use-secret-capture"

/**
 * The composer behaviour both message editors share (the new-chat form and
 * the chat input area): the @-mention dropdown, the /slash dropdown, voice
 * input (push-to-talk button and hotkey, transcription), paste and
 * drag-and-drop of files. Sending, drafts and mode UI stay with each surface.
 */
export interface UseComposerOptions {
  editorRef: RefObject<AgentsMentionsEditorHandle | null>
  /** Project root: relative paths for project files, absolute for external ones. */
  projectPath?: string | null
  /** False while there is nothing to search (no project yet): @ does not open the dropdown. */
  canMention?: boolean
  onAddAttachments: (files: File[]) => void
  onAddPastedText?: (text: string) => Promise<void>
  /** Receives the content of a small dropped text file (added to the prompt on send). */
  onCacheFileContent?: (mentionId: string, content: string) => void
  /** Current mode and its setter, for the /plan and /agent commands. */
  mode: AgentMode
  onModeChange: (mode: AgentMode) => void
  /** /clear (a fresh conversation, or just an empty editor). */
  onClearCommand?: () => void
  /** /compact; when absent the command is inserted as text like any other. */
  onCompactCommand?: () => void
  /** Voice input cannot start (uploading, streaming). */
  voiceDisabled?: boolean
  /** Window-level hotkeys only for the visible composer (background tabs stay quiet). */
  hotkeysActive?: boolean
  /** The transcript was appended to the editor. */
  onTranscribed?: (text: string) => void
  /** The project the chat belongs to: scope «this project» of a pasted key (none yet in a new chat without a project). */
  projectId?: string | null
  logTag?: string
}

export type MentionTrigger = { searchText: string; rect: DOMRect }

const MODIFIER_KEYS = ["cmd", "meta", "ctrl", "opt", "alt", "shift"]

export function useComposer(options: UseComposerOptions) {
  const {
    editorRef,
    projectPath,
    canMention = true,
    onAddAttachments,
    onAddPastedText,
    onCacheFileContent,
    mode,
    onModeChange,
    onClearCommand,
    onCompactCommand,
    voiceDisabled = false,
    hotkeysActive = true,
    onTranscribed,
    projectId,
    logTag = "Composer",
  } = options

  // ── @ mentions ──────────────────────────────────────────────────────────
  const [showMentionDropdown, setShowMentionDropdown] = useState(false)
  const [mentionSearchText, setMentionSearchText] = useState("")
  const [mentionPosition, setMentionPosition] = useState({ top: 0, left: 0 })
  // Subpage navigation inside the dropdown
  const [showingFilesList, setShowingFilesList] = useState(false)
  const [showingSkillsList, setShowingSkillsList] = useState(false)
  const [showingAgentsList, setShowingAgentsList] = useState(false)
  const [showingToolsList, setShowingToolsList] = useState(false)

  const resetMentionSubpages = useCallback(() => {
    setShowingFilesList(false)
    setShowingSkillsList(false)
    setShowingAgentsList(false)
    setShowingToolsList(false)
  }, [])

  const handleMentionTrigger = useCallback(
    ({ searchText, rect }: MentionTrigger) => {
      if (!canMention) return
      setMentionSearchText(searchText)
      setMentionPosition({ top: rect.top, left: rect.left })
      resetMentionSubpages()
      setShowMentionDropdown(true)
    },
    [canMention, resetMentionSubpages],
  )

  const closeMentionDropdown = useCallback(() => {
    setShowMentionDropdown(false)
    resetMentionSubpages()
  }, [resetMentionSubpages])

  const handleMentionSelect = useCallback(
    (mention: FileMentionOption) => {
      // Category navigation - enter subpage instead of inserting mention
      if (mention.type === "category") {
        if (mention.id === "files") return setShowingFilesList(true)
        if (mention.id === "skills") return setShowingSkillsList(true)
        if (mention.id === "agents") return setShowingAgentsList(true)
        if (mention.id === "tools") return setShowingToolsList(true)
      }
      editorRef.current?.insertMention(mention)
      closeMentionDropdown()
    },
    [editorRef, closeMentionDropdown],
  )

  // ── / commands ──────────────────────────────────────────────────────────
  const [showSlashDropdown, setShowSlashDropdown] = useState(false)
  const [slashSearchText, setSlashSearchText] = useState("")
  const [slashPosition, setSlashPosition] = useState({ top: 0, left: 0 })

  const handleSlashTrigger = useCallback(({ searchText, rect }: MentionTrigger) => {
    setSlashSearchText(searchText)
    setSlashPosition({ top: rect.top, left: rect.left })
    setShowSlashDropdown(true)
  }, [])

  const handleCloseSlashTrigger = useCallback(() => {
    setShowSlashDropdown(false)
  }, [])

  const handleSlashSelect = useCallback(
    (command: SlashCommandOption) => {
      // Clear the slash command text from editor
      editorRef.current?.clearSlashCommand()
      setShowSlashDropdown(false)

      // Builtin commands that change app state (no text input needed)
      if (command.category === "builtin") {
        switch (command.name) {
          case "clear":
            onClearCommand?.()
            return
          case "plan":
            if (mode !== "plan") onModeChange("plan")
            return
          case "agent":
            if (mode === "plan") onModeChange("agent")
            return
          case "compact":
            if (onCompactCommand) {
              onCompactCommand()
              return
            }
            break
        }
      }

      // All other commands (builtin prompts and custom): insert the command
      // and let the user add arguments or press Enter to send
      editorRef.current?.setValue(`/${command.name} `)
    },
    [editorRef, mode, onModeChange, onClearCommand, onCompactCommand],
  )

  // ── voice input ─────────────────────────────────────────────────────────
  const {
    isRecording: isVoiceRecording,
    audioLevel: voiceAudioLevel,
    startRecording,
    stopRecording,
    cancelRecording,
  } = useVoiceRecording()
  const [isTranscribing, setIsTranscribing] = useState(false)
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])
  const transcribeMutation = trpc.voice.transcribe.useMutation()
  // Voice input is available when authenticated OR an OPENAI_API_KEY is set
  const { data: voiceAvailability } = trpc.voice.isAvailable.useQuery()
  const isVoiceAvailable = voiceAvailability?.available ?? false
  const customHotkeys = useAtomValue(customHotkeysAtom)
  const voiceInputHotkey = getResolvedHotkey("voice-input", customHotkeys)

  const handleVoiceMouseDown = useCallback(async () => {
    if (voiceDisabled || isTranscribing || isVoiceRecording) return
    try {
      await startRecording()
    } catch (err) {
      console.error(`[${logTag}] Failed to start recording:`, err)
      toast.error(err instanceof Error ? err.message : translate("chat.composer.recordFailed"))
    }
  }, [voiceDisabled, isTranscribing, isVoiceRecording, startRecording, logTag])

  const handleVoiceMouseUp = useCallback(async () => {
    if (!isVoiceRecording) return
    // Set transcribing immediately to avoid a visual flash between recording and transcribing
    setIsTranscribing(true)
    try {
      const blob = await stopRecording()
      // Don't transcribe very short recordings (likely accidental clicks)
      if (blob.size < 1000) {
        console.log(`[${logTag}] Recording too short, ignoring`)
        if (mountedRef.current) setIsTranscribing(false)
        return
      }
      if (!mountedRef.current) return
      const base64 = await blobToBase64(blob)
      const format = getAudioFormat(blob.type)
      const result = await transcribeMutation.mutateAsync({ audio: base64, format })
      if (!mountedRef.current) return
      if (result.text && result.text.trim()) {
        const current = editorRef.current?.getValue() || ""
        // Clean transcribed text - collapse line breaks and runs of spaces
        const transcribed = result.text.replace(/[\r\n\t]+/g, " ").replace(/ +/g, " ").trim()
        // Add a space separator only if current text exists and doesn't end with whitespace
        const needsSpace = current.length > 0 && !/\s$/.test(current)
        editorRef.current?.setValue(current + (needsSpace ? " " : "") + transcribed)
        editorRef.current?.focus()
        onTranscribed?.(transcribed)
      } else {
        toast.info(translate("chat.composer.noSpeech"))
      }
    } catch (err) {
      console.error(`[${logTag}] Transcription failed:`, err)
      toast.error(translate("chat.composer.transcribeFailed"))
    } finally {
      if (mountedRef.current) setIsTranscribing(false)
    }
  }, [isVoiceRecording, stopRecording, transcribeMutation, editorRef, onTranscribed, logTag])

  const handleVoiceMouseLeave = useCallback(() => {
    // Cancel instead of transcribing when leaving the button area
    if (isVoiceRecording) cancelRecording()
  }, [isVoiceRecording, cancelRecording])

  // Auto-cancel recording when the window loses focus (prevents a stuck recording if keyup never fires)
  useEffect(() => {
    if (!isVoiceRecording) return
    const handleFocusLoss = () => cancelRecording()
    const handleVisibilityChange = () => {
      if (document.hidden) cancelRecording()
    }
    window.addEventListener("blur", handleFocusLoss)
    document.addEventListener("visibilitychange", handleVisibilityChange)
    return () => {
      window.removeEventListener("blur", handleFocusLoss)
      document.removeEventListener("visibilitychange", handleVisibilityChange)
    }
  }, [isVoiceRecording, cancelRecording])

  // Voice input hotkey (push-to-talk: hold to record, release to transcribe)
  useEffect(() => {
    if (!voiceInputHotkey || !hotkeysActive) return

    // Parse hotkey once
    const parts = voiceInputHotkey.split("+").map((p) => p.toLowerCase())
    const modifiers = parts.filter((p) => MODIFIER_KEYS.includes(p))
    const mainKey = parts.find((p) => !MODIFIER_KEYS.includes(p))

    // Written for the Mac: off the Mac "cmd" is Ctrl
    const cmdChord = modifiers.includes("cmd") || modifiers.includes("meta")
    const needsCmd = cmdChord && !usesCtrlAsPrimary()
    const needsShift = modifiers.includes("shift")
    const needsCtrl = modifiers.includes("ctrl") || (cmdChord && usesCtrlAsPrimary())
    const needsAlt = modifiers.includes("alt") || modifiers.includes("opt")

    // For modifier-only hotkeys (like ctrl+opt), track when all modifiers are pressed
    const isModifierOnlyHotkey = !mainKey

    const modifiersMatch = (e: KeyboardEvent) =>
      e.metaKey === needsCmd && e.shiftKey === needsShift && e.ctrlKey === needsCtrl && e.altKey === needsAlt

    const keyMatches = (e: KeyboardEvent) =>
      e.key.toLowerCase() === mainKey ||
      e.code.toLowerCase() === mainKey ||
      e.code.toLowerCase() === `key${mainKey}` ||
      (mainKey === "space" && e.code === "Space")

    const matchesHotkey = (e: KeyboardEvent) => (isModifierOnlyHotkey ? modifiersMatch(e) : keyMatches(e) && modifiersMatch(e))

    const isModifierRelease = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase()
      return key === "control" || key === "alt" || key === "meta" || key === "shift"
    }

    // The released key is the main key (or any modifier for modifier-only hotkeys)
    const isMainKeyRelease = (e: KeyboardEvent) => (isModifierOnlyHotkey ? isModifierRelease(e) : keyMatches(e))

    const handleKeyDown = (e: KeyboardEvent) => {
      if (!matchesHotkey(e)) return
      if (e.repeat) return // Ignore key repeat
      e.preventDefault()
      e.stopPropagation()
      // Start recording on keydown
      if (!isVoiceRecording && !isTranscribing && !voiceDisabled) {
        void handleVoiceMouseDown()
      }
    }

    const handleKeyUp = (e: KeyboardEvent) => {
      if (!isMainKeyRelease(e)) return
      // Only stop if we're currently recording
      if (isVoiceRecording) {
        e.preventDefault()
        e.stopPropagation()
        void handleVoiceMouseUp()
      }
    }

    window.addEventListener("keydown", handleKeyDown, true)
    window.addEventListener("keyup", handleKeyUp, true)
    return () => {
      window.removeEventListener("keydown", handleKeyDown, true)
      window.removeEventListener("keyup", handleKeyUp, true)
    }
  }, [voiceInputHotkey, hotkeysActive, isVoiceRecording, isTranscribing, voiceDisabled, handleVoiceMouseDown, handleVoiceMouseUp])

  // ── paste ───────────────────────────────────────────────────────────────
  // Images, plain text, and large text (saved as files). A pasted API key becomes a secret offer, not text.
  const secretCapture = useSecretCapture({ editorRef, projectId })
  const handlePaste = useCallback(
    (e: ClipboardEvent) => handlePasteEvent(e, onAddAttachments, onAddPastedText, secretCapture.onSecretPaste),
    [onAddAttachments, onAddPastedText, secretCapture.onSecretPaste],
  )

  // ── drag and drop, file picker ──────────────────────────────────────────
  const [isDragOver, setIsDragOver] = useState(false)
  // The agent runs on a server: a path on this Mac means nothing to it (lib/dropped-files.ts).
  const serverTarget = useRuntimeTarget().target?.kind === "server"

  const handleDragOver = useCallback((e: DragEvent) => {
    e.preventDefault()
    setIsDragOver(true)
  }, [])

  const handleDragLeave = useCallback((e: DragEvent) => {
    e.preventDefault()
    setIsDragOver(false)
  }, [])

  /**
   * Files from this Mac (dropped or picked). Images become attachments;
   * every other file becomes a chip in the editor: a small text file with
   * its content, anything else by a path the agent can open (uploaded first
   * when the agent is on a server). A file that could not be delivered
   * keeps a crossed-out chip with the reason and is left out of the message.
   */
  const addFiles = useCallback(
    async (incoming: File[], directories: ReadonlySet<File> = new Set()) => {
      // Images and server-side documents go through the attachment system
      const imageFiles: File[] = []
      const documentFiles: File[] = []
      const otherFiles: File[] = []
      for (const file of incoming) {
        const route = routeDroppedFile(file, { serverTarget, isDirectory: directories.has(file) })
        if (route === "image") imageFiles.push(file)
        else if (route === "document") documentFiles.push(file)
        else otherFiles.push(file)
      }

      // Images go through the attachment system (base64)
      if (imageFiles.length + documentFiles.length > 0) onAddAttachments([...imageFiles, ...documentFiles])

      const upload = async (localPath: string): Promise<string> => {
        const dir = `${CHAT_ATTACHMENTS_ROOT}/${CHAT_ATTACHMENTS_FOLDER}`
        await trpcClient.fileManager.mkdirp.mutate({ parent: CHAT_ATTACHMENTS_ROOT, path: CHAT_ATTACHMENTS_FOLDER })
        const entry = await trpcClient.fileManager.upload.mutate({ dir, localPath, key: crypto.randomUUID() })
        const uploaded = (entry as { path?: string } | null)?.path
        if (!uploaded) throw new Error("upload returned no path")
        return (await trpcClient.fileManager.absolutePath.query({ path: uploaded })).path
      }

      await Promise.all(otherFiles.map(async (file) => {
        // Electron's webUtils API is more reliable than file.path
        const filePath: string | undefined =
          (window as Window & { webUtils?: { getPathForFile?: (file: File) => string } }).webUtils?.getPathForFile?.(file) ||
          (file as File & { path?: string }).path ||
          undefined
        const fileName = file.name

        if (!serverTarget && projectPath && filePath && filePath.startsWith(projectPath)) {
          // Project file (local runtime): relative path with file:local: prefix
          const relativePath = filePath.slice(projectPath.length).replace(/^\//, "")
          const mentionId = `file:local:${relativePath}`
          editorRef.current?.insertMention({ id: mentionId, label: fileName, path: relativePath, repository: "local", type: "file" })
          const prepared = await prepareDroppedFile({ file, localPath: filePath, isDirectory: directories.has(file) }, { serverTarget: false, upload })
          if (prepared.ok && prepared.content !== undefined) onCacheFileContent?.(mentionId, prepared.content)
          return
        }

        // External file. The chip appears at once under a provisional id; on a
        // server target it stays flagged (and out of the message) until the
        // content was read or the upload finished.
        const provisionalId = `file:external:${filePath ?? fileName}`
        editorRef.current?.insertMention({ id: provisionalId, label: fileName, path: filePath ?? fileName, repository: "local", type: "file" })
        if (serverTarget) editorRef.current?.updateMention(provisionalId, { state: "uploading", title: translate("chat.input.attachUploading") })

        const prepared = await prepareDroppedFile({ file, localPath: filePath, isDirectory: directories.has(file) }, { serverTarget, upload })
        if (!prepared.ok) {
          const reason =
            prepared.reason === "folder" ? translate("chat.input.attachFolder")
            : prepared.reason === "no-path" ? translate("chat.input.attachNoPath", { name: fileName })
            : translate("chat.input.attachUploadFailed", { name: fileName, error: prepared.detail ?? "" })
          console.error(`[${logTag}] dropped file was not delivered (${prepared.reason})`)
          editorRef.current?.updateMention(provisionalId, { state: "error", title: reason })
          toast.error(reason)
          return
        }
        const mentionId = `file:external:${prepared.path}`
        editorRef.current?.updateMention(provisionalId, { id: mentionId, state: null, title: null })
        if (prepared.content !== undefined) onCacheFileContent?.(mentionId, prepared.content)
      }))
    },
    [editorRef, projectPath, serverTarget, onAddAttachments, onCacheFileContent, logTag],
  )

  const handleDrop = useCallback(
    async (e: DragEvent) => {
      e.preventDefault()
      setIsDragOver(false)
      // Folders arrive as File objects too; only the drag item knows which they are
      // (and only now: the items are gone after the first await).
      const directoryNames = new Set<string>()
      for (const item of Array.from(e.dataTransfer.items ?? [])) {
        const entry = item.kind === "file" ? item.webkitGetAsEntry?.() : null
        if (entry?.isDirectory) directoryNames.add(entry.name)
      }
      const droppedFiles = Array.from(e.dataTransfer.files)
      // The chips are in the editor when this returns; uploads go on behind them.
      const added = addFiles(droppedFiles, new Set(droppedFiles.filter((file) => directoryNames.has(file.name))))

      // Focus after state update - double rAF to wait for the React render
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          editorRef.current?.focus()
        })
      })
      await added
    },
    [editorRef, addFiles],
  )

  return {
    // @ mentions
    showMentionDropdown,
    mentionSearchText,
    mentionPosition,
    showingFilesList,
    showingSkillsList,
    showingAgentsList,
    showingToolsList,
    handleMentionTrigger,
    handleCloseTrigger: closeMentionDropdown,
    closeMentionDropdown,
    handleMentionSelect,
    // / commands
    showSlashDropdown,
    slashSearchText,
    slashPosition,
    handleSlashTrigger,
    handleCloseSlashTrigger,
    handleSlashSelect,
    // voice
    isVoiceRecording,
    voiceAudioLevel,
    isTranscribing,
    isVoiceAvailable,
    handleVoiceMouseDown,
    handleVoiceMouseUp,
    handleVoiceMouseLeave,
    // paste / drop / file picker
    handlePaste,
    secretCapture,
    addFiles,
    isDragOver,
    handleDragOver,
    handleDragLeave,
    handleDrop,
  }
}

export type Composer = ReturnType<typeof useComposer>
