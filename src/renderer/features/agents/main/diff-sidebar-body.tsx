"use client"

import { useT, useIntlLocale } from "../../../lib/i18n"
import { memo } from "react"
import { toast } from "sonner"
import { trpc } from "../../../lib/trpc"
import { getStatusIndicator } from "../../changes/utils/status"
import type { FileStatus } from "../../../../shared/changes-types"
import type { SelectedCommit } from "../atoms"
import type { AgentDiffViewRef } from "../ui/agent-diff-view"
import type { ParsedDiffFile } from "../ui/agent-diff-view-shared"
import { lazyNamed } from "./lazy-named"

const AgentDiffView = lazyNamed(() => import("../ui/agent-diff-view").then((m) => m.AgentDiffView))

/**
 * The diff of the «Изменения» tab, taken out of DiffSidebarContent in diff-sidebar.tsx. The file list, the
 * header and the commit box moved to the tab itself; what stays here is the heavy part: AgentDiffView.
 * Mount it once and keep it (re-initialising the diff is expensive): hide it, do not unmount it.
 */
export interface DiffBodyProps {
  chatId: string
  worktreePath: string
  /** Passed through to AgentDiffView as the old sidebar did */
  repository?: unknown
  diffContent: string | null
  parsedFileDiffs: ParsedDiffFile[] | null
  prefetchedFileContents: Record<string, string> | undefined
  diffViewRef: React.Ref<AgentDiffViewRef>
  onStatsChange: (stats: { isLoading: boolean; hasChanges: boolean; fileCount: number; additions: number; deletions: number }) => void
  onSelectNextFile: (filePath: string) => void
  onViewedCountChange: (count: number) => void
  initialSelectedFile: string | null
}

export const DiffBody = memo(function DiffBody({
  chatId,
  worktreePath,
  repository,
  diffContent,
  parsedFileDiffs,
  prefetchedFileContents,
  diffViewRef,
  onStatsChange,
  onSelectNextFile,
  onViewedCountChange,
  initialSelectedFile,
}: DiffBodyProps) {
  return (
    <AgentDiffView
      ref={diffViewRef}
      chatId={chatId}
      worktreePath={worktreePath}
      {...({ repository } as object)}
      onStatsChange={onStatsChange}
      initialDiff={diffContent}
      initialParsedFiles={parsedFileDiffs}
      prefetchedFileContents={prefetchedFileContents}
      showFooter={false}
      onSelectNextFile={onSelectNextFile}
      onViewedCountChange={onViewedCountChange}
      initialSelectedFile={initialSelectedFile}
    />
  )
})

/** A file row of a commit. Static: the old History tab never opened a file from here either. */
const CommitFileRow = memo(function CommitFileRow({ file }: { file: { path: string; status: FileStatus } }) {
  const fileName = file.path.split("/").pop() || file.path
  const dirPath = file.path.includes("/") ? file.path.substring(0, file.path.lastIndexOf("/")) : ""
  return (
    <div className="flex h-7 items-center gap-2 px-3">
      <div className="flex min-w-0 flex-1 items-baseline gap-2 overflow-hidden">
        <span className="flex-shrink-0 whitespace-nowrap text-caption text-foreground">{fileName}</span>
        {dirPath && <span className="min-w-0 truncate text-meta text-muted-foreground">{dirPath}</span>}
      </div>
      <div className="shrink-0">{getStatusIndicator(file.status)}</div>
    </div>
  )
})

/**
 * The right half of «История»: the selected commit (message, hash, author, date) and the files it changed.
 * Taken out of the History branch of DiffSidebarContent.
 */
export const CommitDetails = memo(function CommitDetails({
  worktreePath,
  commit,
}: {
  worktreePath: string
  commit: NonNullable<SelectedCommit>
}) {
  const t = useT()
  const intlLocale = useIntlLocale()
  const { data: files } = trpc.changes.getCommitFiles.useQuery(
    { worktreePath, commitHash: commit.hash },
    { enabled: !!worktreePath, staleTime: 60000 },
  )

  return (
    <div className="h-full overflow-y-auto">
      <div className="border-b border-hairline px-3 py-3">
        <div className="flex items-start justify-between gap-2">
          <div className="flex-1 text-body text-foreground">{commit.message}</div>
          <button
            type="button"
            onClick={() => {
              navigator.clipboard.writeText(commit.hash)
              toast.success(t("chat.commit.shaCopied"))
            }}
            className="shrink-0 rounded-sm font-mono text-meta text-muted-foreground transition-colors hover:text-foreground"
            title={t("chat.commit.copySha")}
          >
            {commit.shortHash}
          </button>
        </div>
        {commit.description && (
          <div className="mt-2 whitespace-pre-wrap text-meta text-foreground">{commit.description}</div>
        )}
        <div className="mt-1 text-meta text-muted-foreground">
          {commit.author} · {commit.date ? new Date(commit.date).toLocaleString(intlLocale) : t("chat.commit.dateUnknown")}
        </div>
      </div>
      {!files ? (
        <div className="px-3 py-4 text-meta text-muted-foreground">{t("chat.commit.loadingFiles")}</div>
      ) : files.length === 0 ? (
        <div className="px-3 py-4 text-meta text-muted-foreground">{t("chat.commit.noChanges")}</div>
      ) : (
        <>
          <div className="flex h-7 items-center px-3 text-meta text-ink-secondary">{t("chat.commit.filesInCommit", { count: files.length })}</div>
          {files.map((file) => (
            <CommitFileRow key={file.path} file={file} />
          ))}
        </>
      )}
    </div>
  )
})
