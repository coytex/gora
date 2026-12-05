import type { AgentMode } from "../atoms"
import { AgentsSlashCommand } from "../commands"
import type { Composer } from "../hooks/use-composer"
import { AgentsFileMention } from "../mentions"

type ChangedFiles = NonNullable<Parameters<typeof AgentsFileMention>[0]["changedFiles"]>

interface ComposerPopoversProps {
  composer: Composer
  /** Local project for file search and command discovery. */
  projectPath?: string
  /** The sub-chat whose session's MCP servers the @-mention lists (none in a new chat). */
  subChatId?: string | null
  repository?: string
  /** Files changed in the current sub-chat (shown first in the file list). */
  changedFiles?: ChangedFiles
  /** Mentions render only while there is something to search. */
  mentionEnabled?: boolean
  /** Offer the owner's system agents (`@Архитектор`): not in a project task's chat, which has its own agent. */
  systemAgents?: boolean
  systemAgentsProject?: { id: string; mode: "off" | "auto" | "manual" } | null
  mode: AgentMode
  disabledCommands?: string[]
}

/** The @-mention and /slash dropdowns of a composer, driven by `useComposer`. */
export function ComposerPopovers({
  composer,
  projectPath,
  subChatId,
  repository,
  changedFiles,
  mentionEnabled = true,
  systemAgents = true,
  systemAgentsProject = null,
  mode,
  disabledCommands,
}: ComposerPopoversProps) {
  return (
    <>
      {/* File mention dropdown (desktop: projectPath for local file search) */}
      <AgentsFileMention
        isOpen={composer.showMentionDropdown && mentionEnabled}
        onClose={composer.closeMentionDropdown}
        onSelect={composer.handleMentionSelect}
        searchText={composer.mentionSearchText}
        position={composer.mentionPosition}
        repository={repository}
        projectPath={projectPath}
        subChatId={subChatId}
        systemAgents={systemAgents}
        systemAgentsProject={systemAgentsProject}
        changedFiles={changedFiles}
        showingFilesList={composer.showingFilesList}
        showingSkillsList={composer.showingSkillsList}
        showingAgentsList={composer.showingAgentsList}
        showingToolsList={composer.showingToolsList}
      />

      {/* Slash command dropdown */}
      <AgentsSlashCommand
        isOpen={composer.showSlashDropdown}
        onClose={composer.handleCloseSlashTrigger}
        onSelect={composer.handleSlashSelect}
        searchText={composer.slashSearchText}
        position={composer.slashPosition}
        projectPath={projectPath}
        mode={mode}
        disabledCommands={disabledCommands}
      />
    </>
  )
}
