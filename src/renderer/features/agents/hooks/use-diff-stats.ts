import { useCallback, useEffect, useRef, type Dispatch, type SetStateAction } from "react"
import { useFileChangeListener, useGitWatcher } from "../../../lib/hooks/use-file-change-listener"
import { trpcClient } from "../../../lib/trpc"
import type { ParsedDiffFile } from "../ui/agent-diff-view-shared"

export interface DiffStats {
  isLoading: boolean
  hasChanges: boolean
  fileCount: number
  additions: number
  deletions: number
}

export interface UseDiffStatsOptions {
  worktreePath: string | null | undefined
  chatId: string
  isDiffSidebarOpen: boolean
  setDiffStats: Dispatch<SetStateAction<DiffStats>>
  setParsedFileDiffs: (files: ParsedDiffFile[] | null) => void
  setPrefetchedFileContents: (contents: Record<string, string>) => void
  setDiffContent: (content: string | null) => void
}

/**
 * Diff stats of a workspace chat (header button, diff sidebar): one fetch via
 * chats.getParsedDiff, debounced after a turn, throttled on file-system
 * changes, refreshed when the sidebar opens.
 */
export function useDiffStats({
  worktreePath,
  chatId,
  isDiffSidebarOpen,
  setDiffStats,
  setParsedFileDiffs,
  setPrefetchedFileContents,
  setDiffContent,
}: UseDiffStatsOptions) {
  // Fetch diff stats - extracted as callback for reuse in onFinish
  const fetchDiffStatsDebounceRef = useRef<NodeJS.Timeout | null>(null)
  const isFetchingDiffRef = useRef(false)
  // While the changes panel is closed only the counts travel; the diff itself comes when the panel opens
  const sidebarOpenRef = useRef(isDiffSidebarOpen)
  sidebarOpenRef.current = isDiffSidebarOpen

  const fetchDiffStats = useCallback(async () => {
    console.log("[fetchDiffStats] Called with:", { worktreePath, chatId })

    // Don't reset stats if worktreePath is temporarily undefined - just skip the fetch
    // This prevents the button from becoming disabled when component re-renders
    if (!worktreePath) {
      console.log("[fetchDiffStats] Skipping - no worktreePath")
      return
    }

    // Prevent duplicate parallel fetches
    if (isFetchingDiffRef.current) {
      console.log("[fetchDiffStats] Skipping - already fetching")
      return
    }
    isFetchingDiffRef.current = true
    console.log("[fetchDiffStats] Starting fetch...")

    try {
      // Desktop: use new getParsedDiff endpoint (all-in-one: parsing + file contents)
      if (worktreePath && chatId) {
        const full = sidebarOpenRef.current
        const result = await trpcClient.chats.getParsedDiff.query({ chatId, statsOnly: !full })

        if (result.files.length > 0) {
          if (full) {
            // Store parsed files directly (already parsed on server)
            setParsedFileDiffs(result.files)

            // Store prefetched file contents
            setPrefetchedFileContents(result.fileContents)

            // Set diff content to null since we have parsed files
            // (AgentDiffView will use parsedFileDiffs when available)
            setDiffContent(null)
          }

          setDiffStats({
            fileCount: result.files.length,
            additions: result.totalAdditions,
            deletions: result.totalDeletions,
            isLoading: false,
            hasChanges: result.files.length > 0,
          })
        } else {
          setDiffStats({
            fileCount: 0,
            additions: 0,
            deletions: 0,
            isLoading: false,
            hasChanges: false,
          })
          // Use empty array instead of null to signal "no changes" vs "still loading"
          setParsedFileDiffs([])
          setPrefetchedFileContents({})
          setDiffContent(null)
        }
        return
      }

      // Desktop without chat (viewing main repo directly)
      if (worktreePath && !chatId) {
        // TODO: Need to add endpoint that accepts worktreePath directly
        return
      }
    } catch (error) {
      console.error("[fetchDiffStats] Error:", error)
      setDiffStats((prev) => ({ ...prev, isLoading: false }))
    } finally {
      console.log("[fetchDiffStats] Done")
      isFetchingDiffRef.current = false
    }
  }, [worktreePath, chatId]) // Note: activeSubChatId removed - diff is same for whole chat

  // Debounced version for calling after stream ends
  const fetchDiffStatsDebounced = useCallback(() => {
    if (fetchDiffStatsDebounceRef.current) {
      clearTimeout(fetchDiffStatsDebounceRef.current)
    }
    fetchDiffStatsDebounceRef.current = setTimeout(() => {
      fetchDiffStats()
    }, 2000) // 2s debounce to avoid spamming if multiple streams end
  }, [fetchDiffStats])

  // Ref to hold the latest fetchDiffStatsDebounced for use in onFinish callbacks
  const fetchDiffStatsRef = useRef(fetchDiffStatsDebounced)
  useEffect(() => {
    fetchDiffStatsRef.current = fetchDiffStatsDebounced
  }, [fetchDiffStatsDebounced])

  // Fetch diff stats on mount and when worktreePath changes
  useEffect(() => {
    fetchDiffStats()
  }, [fetchDiffStats])

  // Refresh diff stats when diff sidebar opens (background refresh - don't block UI)
  // Keep existing data visible while fetching, only update if data changed
  useEffect(() => {
    if (isDiffSidebarOpen) {
      // Fetch in background - existing parsedFileDiffs will be shown immediately
      fetchDiffStats()
    }
  }, [isDiffSidebarOpen, fetchDiffStats])

  // Throttled diff refresh for filesystem events (file edits, git ops)
  // Initialize to Date.now() to prevent double-fetch on mount
  // (the "mount" effect already fetches, throttle should wait)
  const lastDiffFetchTimeRef = useRef<number>(Date.now())
  const DIFF_THROTTLE_MS = 2000 // Max 1 fetch per 2 seconds
  const diffRefreshTimerRef = useRef<NodeJS.Timeout | null>(null)

  const scheduleDiffRefresh = useCallback(() => {
    const now = Date.now()
    const timeSinceLastFetch = now - lastDiffFetchTimeRef.current

    if (timeSinceLastFetch >= DIFF_THROTTLE_MS) {
      lastDiffFetchTimeRef.current = now
      fetchDiffStats()
      return
    }

    const delay = DIFF_THROTTLE_MS - timeSinceLastFetch
    if (diffRefreshTimerRef.current) {
      clearTimeout(diffRefreshTimerRef.current)
    }
    diffRefreshTimerRef.current = setTimeout(() => {
      diffRefreshTimerRef.current = null
      lastDiffFetchTimeRef.current = Date.now()
      fetchDiffStats()
    }, delay)
  }, [fetchDiffStats])

  useEffect(() => {
    return () => {
      if (diffRefreshTimerRef.current) {
        clearTimeout(diffRefreshTimerRef.current)
        diffRefreshTimerRef.current = null
      }
    }
  }, [])

  // Listen for file changes from Claude Write/Edit tools and refresh diff
  useFileChangeListener(worktreePath, { onChange: scheduleDiffRefresh })

  // Subscribe to GitWatcher for real-time file system monitoring (chokidar on main process)
  useGitWatcher(worktreePath, { onChange: scheduleDiffRefresh, debounceMs: 200 })

  return { fetchDiffStats, fetchDiffStatsDebounced, fetchDiffStatsRef, scheduleDiffRefresh }
}
