export type RouteClass = "server" | "desktop-local" | "split"

/**
 * Explicit procedure ownership for add-server-runtime, plan §4.2 / slice S8.
 * Derived from createAppRouter's sources, including nested routers and spreads.
 * No namespace defaults: new/removed procedures must update this list and pass
 * the real-router coverage test. Split procedures run their desktop half on
 * the Mac (src/main/server-connection/split); the server publishes only the
 * ones listed in SPLIT_SERVER_HALVES below.
 */
export const ROUTE_MANIFEST: Record<string, RouteClass> = {
  "privateExecution.list": "server",
  "privateExecution.catalog": "server",
  "privateExecution.start": "server",
  "privateExecution.cancel": "server",
  "privateExecution.forget": "server",
  "privateExecution.output": "server",
  "privateExecution.changes": "server",
  // Private data stays encrypted on the server; unlock/owner controls are local.
  "vaultDisclosure.request": "server",
  "vaultDisclosure.begin": "server",
  "vaultDisclosure.chunk": "server",
  "vaultDisclosure.commit": "server",
  "vaultDisclosure.revoke": "server",
  "vaultStore.list": "server",
  "vaultStore.createVault": "server",
  "vaultStore.descriptor": "server",
  "vaultStore.envelope": "server",
  "vaultStore.putEnvelope": "server",
  "vaultStore.revokeEnvelope": "server",
  "vaultStore.markRecoveryVerified": "server",
  "vaultStore.beginUpload": "server",
  "vaultStore.putObject": "server",
  "vaultStore.uploadStatus": "server",
  "vaultStore.uploadObject": "server",
  "vaultStore.abortUpload": "server",
  "vaultStore.publishVersion": "server",
  "vaultStore.putManifest": "server",
  "vaultStore.object": "server",
  "vaultStore.version": "server",
  "vaultStore.root": "server",
  "vaultStore.roots": "server",
  "vaultStore.commitRoot": "server",
  "vaultStore.quota": "server",
  "vaultStore.backup": "server",
  "vaultStore.backupManifest": "server",
  "macExecutor.status": "server",
  "macExecutorLocal.status": "desktop-local",
  "finder.status": "desktop-local",
  "finder.mount": "desktop-local",
  "finder.setup": "desktop-local",
  "finder.unmount": "desktop-local",
  "finder.reconnect": "desktop-local",
  "finder.reveal": "desktop-local",
  "finder.privateStatus": "desktop-local",
  "finder.privateMount": "desktop-local",
  "finder.privateUnmount": "desktop-local",
  "finder.privateResume": "desktop-local",
  "finder.privateReveal": "desktop-local",
  "sharedFiles.list": "server",
  "sharedFiles.read": "server",
  "sharedFiles.write": "server",

  // projects
  "projects.getLaunchDirectory": "desktop-local", // CLI launch directory belongs to the desktop.
  "projects.list": "server",
  "projects.get": "server",
  "projects.openFolder": "split", // Native local picker or approved-root server directory browser.
  "projects.create": "server",
  "projects.ensureHome": "server",
  "projects.rename": "server",
  "projects.delete": "server",
  "projects.refreshGitInfo": "server",
  "projects.cloneFromGitHub": "server",
  "projects.locateAndAddProject": "split",
  "projects.pickCloneDestination": "split", // Local picker or future server directory browser.
  "projects.uploadIcon": "split", // Pick locally, then upload and set the server asset.
  "projects.removeIcon": "server",
  "projects.listServerDirectories": "server", // Directory browser over the approved roots (S16).

  // chats
  "chats.ensureMain": "server",
  "chats.list": "server",
  "chats.listArchived": "server",
  "chats.get": "server",
  "chats.create": "server",
  "chats.rename": "server",
  "chats.archive": "server",
  "chats.restore": "server",
  "chats.archiveBatch": "server",
  "chats.delete": "server",
  "chats.getSubChat": "server",
  "chats.createSubChat": "server",
  "chats.forkSubChat": "server",
  "chats.updateSubChatMessages": "server",
  "chats.rollbackToMessage": "server",
  "chats.updateSubChatSession": "server",
  "chats.updateSubChatMode": "server",
  "chats.renameSubChat": "server",
  "chats.deleteSubChat": "server",
  "chats.getDiff": "server",
  "chats.getParsedDiff": "server",
  "chats.generateCommitMessage": "server",
  "chats.generateSubChatName": "server",
  "chats.getPrContext": "server",
  "chats.updatePrInfo": "server",
  "chats.getPrStatus": "server",
  "chats.mergePr": "server",
  "chats.getFileStats": "server",
  "chats.getPendingPlanApprovals": "server",
  "chats.getWorktreeStatus": "server",
  "chats.exportChat": "split", // Server content plus desktop save.
  "chats.getChatStats": "server",

  // claude
  "claude.models": "server",
  "claude.chat": "server",
  "claude.getMcpConfig": "server",
  "claude.getAllMcpConfig": "server",
  "claude.refreshMcpConfig": "server",
  "claude.cancel": "server",
  "claude.isActive": "server",
  "claude.respondToolApproval": "server",
  "claude.startMcpOAuth": "split",
  "claude.getMcpAuthStatus": "split",
  "claude.beginMcpOAuth": "server", // S16: server half of startMcpOAuth (no browser here).
  "claude.completeMcpOAuth": "server", // S16: callback relayed from the Mac's listener.
  "claude.getMcpOAuthFlow": "server",
  "claude.addMcpServer": "server",
  "claude.updateMcpServer": "server",
  "claude.removeMcpServer": "server",
  "claude.setMcpBearerToken": "server",
  "claude.getPendingPluginMcpApprovals": "server",

  // claudeCode
  "claudeCode.hasExistingCliConfig": "server",
  "claudeCode.getIntegration": "server",
  "claudeCode.startAuth": "server",
  "claudeCode.pollStatus": "server",
  "claudeCode.submitCode": "server",
  "claudeCode.importToken": "server",
  "claudeCode.getSystemToken": "server", // Availability of this runtime's CLI credential, never its plaintext.
  "claudeCode.importSystemToken": "server",
  "claudeCode.getToken": "server", // See SERVER_SECRET_RETURNING below.
  "claudeCode.disconnect": "server",
  "claudeCode.openOAuthUrl": "desktop-local",

  // providerConnect
  "providerConnect.overview": "server",
  "providerConnect.startClaudeLogin": "server",
  "providerConnect.startCodexDeviceLogin": "server", // `codex login --device-auth` on the runtime that owns ~/.codex.
  "providerConnect.startKimiLogin": "server",
  "providerConnect.startAgentTerminalLogin": "server",
  "providerConnect.startInstall": "server",
  "providerConnect.getSession": "server",
  "providerConnect.latestSession": "server",
  "providerConnect.onSession": "server",
  "providerConnect.sendInput": "server",
  "providerConnect.cancelSession": "server",
  "providerConnect.openUrl": "split", // The session (and its URLs) lives where the CLI runs; the browser opens on the Mac.
  "providerConnect.probeAgent": "server",
  "providerConnect.authenticateAgent": "server",
  "providerConnect.setKimiApiKey": "server",
  "providerConnect.clearKimiApiKey": "server",
  "providerConnect.signOutKimi": "server",
  "providerConnect.refresh": "server",

  // claudeSettings
  "claudeSettings.getIncludeCoAuthoredBy": "server",
  "claudeSettings.setIncludeCoAuthoredBy": "server",
  "claudeSettings.getEnabledPlugins": "server",
  "claudeSettings.setPluginEnabled": "server",
  "claudeSettings.getApprovedPluginMcpServers": "server",
  "claudeSettings.approvePluginMcpServer": "server",
  "claudeSettings.revokePluginMcpServer": "server",
  "claudeSettings.approveAllPluginMcpServers": "server",
  "claudeSettings.revokeAllPluginMcpServers": "server",

  // anthropicAccounts
  "anthropicAccounts.list": "server",
  "anthropicAccounts.getActive": "server",
  "anthropicAccounts.getActiveToken": "server", // See SERVER_SECRET_RETURNING below.
  "anthropicAccounts.setActive": "server",
  "anthropicAccounts.add": "server",
  "anthropicAccounts.rename": "server",
  "anthropicAccounts.remove": "server",
  "anthropicAccounts.hasAccounts": "server",
  "anthropicAccounts.migrateLegacy": "server",

  // ollama
  "ollama.getStatus": "server",
  "ollama.isOfflineModeAvailable": "server",
  "ollama.getModels": "server",
  "ollama.generateChatName": "server",
  "ollama.generateCommitMessage": "server",

  // codex
  "codex.models": "server",
  "codex.getIntegration": "server",
  "codex.logout": "split",
  "codex.startLogin": "split",
  "codex.getLoginSession": "split",
  "codex.cancelLogin": "split",
  "codex.getAllMcpConfig": "server",
  "codex.refreshMcpConfig": "server",
  "codex.addMcpServer": "server",
  "codex.removeMcpServer": "server",
  "codex.startMcpOAuth": "server",
  "codex.logoutMcpServer": "server",
  "codex.chat": "server",
  "codex.cancel": "server",
  "codex.cleanup": "server",

  // terminal
  "terminal.createOrAttach": "server",
  "terminal.write": "server",
  "terminal.resize": "server",
  "terminal.signal": "server",
  "terminal.kill": "server",
  "terminal.detach": "server",
  "terminal.clearScrollback": "server",
  "terminal.getSession": "server",
  "terminal.getActiveSessionCount": "server",
  "terminal.listSessionsByScopeKey": "server",
  "terminal.getWorkspaceCwd": "server",
  "terminal.listDirectory": "server",
  "terminal.stream": "server",

  // external
  "external.openInFinder": "desktop-local",
  "external.openInApp": "desktop-local",
  "external.copyPath": "desktop-local",
  "external.openFileInEditor": "desktop-local",
  "external.openExternal": "desktop-local",

  // files
  "files.search": "server",
  "files.clearCache": "server",
  "files.readFile": "server",
  "files.readTextFile": "server",
  "files.readBinaryFile": "server",
  "files.watchChanges": "server",
  "files.writePastedText": "server",
  "files.renameFile": "server",
  "files.deleteFile": "server", // Runtime-owned trash has a server implementation.

  // debug
  "debug.getSystemInfo": "server",
  "debug.getDbStats": "server",
  "debug.clearChats": "server",
  "debug.clearAllData": "server",
  "debug.openUserDataFolder": "desktop-local",
  "debug.getOfflineSimulation": "server",
  "debug.setOfflineSimulation": "server",

  // skills
  "skills.list": "server",
  "skills.listEnabled": "server",
  "skills.create": "server",
  "skills.update": "server",
  "skills.delete": "server",

  // agents
  "agents.list": "server",
  "agents.listEnabled": "server",
  "agents.get": "server",
  "agents.create": "server",
  "agents.update": "server",
  "agents.delete": "server",

  // subagents
  "subagents.defaults": "server",
  "subagents.saveDefaults": "server",
  "subagents.catalog": "server",
  "subagents.list": "server",
  "subagents.activeRuns": "server",
  "subagents.cancel": "server",
  "subagents.run": "server",
  "subagents.runPlan": "server",
  "subagents.cancelPlan": "server",
  "subagents.activePlans": "server",

  // worktreeConfig
  "worktreeConfig.get": "server",
  "worktreeConfig.save": "server",
  "worktreeConfig.getAvailablePaths": "server",

  // sandboxImport
  "sandboxImport.importSandboxChat": "server",
  "sandboxImport.listRemoteSandboxChats": "server",
  "sandboxImport.cloneFromSandbox": "server",

  // commands
  "commands.list": "server",
  "commands.getContent": "server",
  "commands.create": "server",
  "commands.update": "server",
  "commands.delete": "server",

  // voice
  "voice.transcribe": "server",
  "voice.isAvailable": "server",
  "voice.setOpenAIKey": "server",
  "voice.hasOpenAIKey": "server",

  // plugins
  "plugins.list": "server",
  "plugins.clearCache": "server",

  // acpEngine
  "acpEngine.builtinMcpServers": "server",
  "acpEngine.cursorModels": "server",
  "acpEngine.chat": "server",
  "acpEngine.cancel": "server",
  "acpEngine.cleanup": "server",

  // superpowers
  "superpowers.status": "server",
  "superpowers.update": "server",

  // notes
  "notes.foldersList": "server",
  "notes.foldersCreate": "server",
  "notes.foldersUpdate": "server",
  "notes.foldersDelete": "server",
  "notes.list": "server",
  "notes.search": "server",
  "notes.get": "server",
  "notes.resolveWikilink": "server",
  "notes.create": "server",
  "notes.update": "server",
  "notes.delete": "server",
  "notes.restore": "server",
  "notes.templatesList": "server",
  "notes.templatesCreate": "server",
  "notes.templatesDelete": "server",
  "notes.createFromTemplate": "server",
  "notes.ensureDaily": "server",
  "notes.lifeOverview": "server",
  "notes.onThisDay": "server",
  "notes.generateTitle": "server",

  // diary
  "diary.organizationTrash": "server",
  "diary.rewriteLinks": "server",
  "diary.draftScope": "server",
  "diary.folderHistoryList": "server",
  "diary.folderHistoryRestore": "server",
  "diary.spaceHistoryList": "server",
  "diary.spaceHistoryRestore": "server",
  "diary.spacesList": "server",
  "diary.spacesCreate": "server",
  "diary.spacesUpdate": "server",
  "diary.spacesDelete": "server",
  "diary.historyList": "server",
  "diary.historyRestore": "server",
  "diary.draftGet": "server",
  "diary.draftSave": "server",
  "diary.draftDelete": "server",
  "diary.markdownImport": "split",
  "diary.markdownExport": "split",
  "diary.importMarkdownFiles": "server", // S16: server half of markdownImport (content + import uploads).
  "diary.exportMarkdownBundle": "server", // S16: server half of markdownExport (content + asset ids).
  "diary.foldersList": "server",
  "diary.foldersCreate": "server",
  "diary.foldersUpdate": "server",
  "diary.foldersDelete": "server",
  "diary.entriesList": "server",
  "diary.entriesGet": "server",
  "diary.entriesCreate": "server",
  "diary.entriesUpdate": "server",
  "diary.entriesDelete": "server",
  "diary.lifeOverview": "server",
  "diary.adviceToday": "server",
  "diary.adviceRefresh": "server",
  "diary.onThisDay": "server",
  "diary.generateTitle": "server",
  "diary.addAttachment": "split", // One procedure covers pick, Mac sourcePath and server base64 inputs.
  "diary.removeAttachment": "server",
  "diary.downloadYoutube": "server",

  // documentChat
  "documentChat.list": "server",
  "documentChat.get": "server",
  "documentChat.create": "server",
  "documentChat.rename": "server",
  "documentChat.archive": "server",
  "documentChat.restore": "server",
  "documentChat.trash": "server",

  // spaceLibrary
  "spaceLibrary.overview": "server",
  "spaceLibrary.visit": "server",
  "spaceLibrary.pageLocation": "server",
  "spaceLibrary.children": "server",
  "spaceLibrary.parentSet": "server",
  "spaceLibrary.childCreate": "server",
  "spaceLibrary.commentsList": "server",
  "spaceLibrary.commentAdd": "server",
  "spaceLibrary.commentResolve": "server",
  "spaceLibrary.commentRestore": "server",
  "spaceLibrary.commentDelete": "server",
  "spaceLibrary.sourcesList": "server",
  "spaceLibrary.sourcesImport": "split",
  "spaceLibrary.sourceLink": "server",
  "spaceLibrary.sourceRead": "server",
  "spaceLibrary.sourceOpen": "split",
  "spaceLibrary.sourceRestore": "server",
  "spaceLibrary.sourceDelete": "server",

  // videoDiary
  "videoDiary.save": "server",

  // assets (S15): metadata only; bytes travel over GET /assets/:id and gora-asset://
  "assets.get": "server",
  "assets.list": "server",
  "assets.remove": "server",

  // calendar
  "calendar.eventsList": "server",
  "calendar.entriesList": "server",
  "calendar.eventsCreate": "server",
  "calendar.eventsUpdate": "server",
  "calendar.eventsDelete": "server",

  // habits
  "habits.list": "server",
  "habits.create": "server",
  "habits.update": "server",
  "habits.delete": "server",
  "habits.logsList": "server",
  "habits.logToggle": "server",
  "habits.logCompletion": "server",
  "habits.undoCompletion": "server",
  "habits.relapsesList": "server",
  "habits.relapseAdd": "server",
  "habits.relapseDelete": "server",
  "habits.commentsList": "server",
  "habits.commentAdd": "server",
  "habits.commentDelete": "server",
  "habits.getGoodStatus": "server",
  "habits.getBadStats": "server",
  "habits.dueToday": "server",

  // goals
  "goals.list": "server",
  "goals.get": "server",
  "goals.create": "server",
  "goals.update": "server",
  "goals.delete": "server",

  // finance
  "finance.accountsList": "server",
  "finance.accountsCreate": "server",
  "finance.accountsUpdate": "server",
  "finance.accountsDelete": "server",
  "finance.transactionsList": "server",
  "finance.transactionsCreate": "server",
  "finance.transactionsUpdate": "server",
  "finance.transactionsDelete": "server",

  // boards
  "boards.list": "server",
  "boards.get": "server",
  "boards.remoteConnect": "server",
  "boards.remoteDisconnect": "server",
  "boards.remoteSyncPull": "server",
  "boards.remoteSyncPush": "server",
  "boards.remoteSyncNow": "server",
  "boards.remoteSyncStatus": "server",
  "boards.remoteConflictsList": "server",
  "boards.remoteResolveConflict": "server",
  "boards.create": "server",
  "boards.update": "server",
  "boards.delete": "server",
  "boards.columnsList": "server",
  "boards.columnsCreate": "server",
  "boards.columnsUpdate": "server",
  "boards.columnsDelete": "server",
  "boards.tasksList": "server",
  "boards.tasksCreate": "server",
  "boards.tasksUpdate": "server",
  "boards.tasksDelete": "server",
  "boards.tasksMove": "server",
  "boards.membersList": "server",
  "boards.membersCreate": "server",
  "boards.membersUpdate": "server",
  "boards.membersArchive": "server",

  // people
  "people.list": "server",
  "people.get": "server",
  "people.create": "server",
  "people.update": "server",
  "people.updateProfile": "server",
  "people.delete": "server",
  "people.followUpsDue": "server",
  "people.interactionsList": "server",
  "people.interactionAdd": "server",
  "people.interactionDelete": "server",
  "people.getDossier": "server",
  "people.ensureNode": "server",
  "people.linksList": "server",
  "people.linkCreate": "server",
  "people.linkUpdate": "server",
  "people.linkDelete": "server",
  "people.boardList": "server",
  "people.boardCreate": "server",
  "people.boardUpdate": "server",
  "people.boardDelete": "server",
  "people.createFact": "server",
  "people.boardLinkMemory": "server",

  // memory
  "memory.list": "server",
  "memory.graph": "server",
  "memory.get": "server",
  "memory.upsert": "server",
  "memory.search": "server",
  "memory.link": "server",
  "memory.linkMany": "server",
  "memory.neighborhood": "server",
  "memory.delete": "server",
  "memory.deleteEdge": "server",

  // chatModes
  "chatModes.list": "server",
  "chatModes.get": "server",
  "chatModes.getActive": "server",
  "chatModes.setActive": "server",
  "chatModes.create": "server",
  "chatModes.update": "server",
  "chatModes.delete": "server",

  // experiences
  "experiences.list": "server",
  "experiences.search": "server",
  "experiences.synthesizeContext": "server",
  "experiences.record": "server",
  "experiences.evolveAfterTurn": "server",
  "experiences.delete": "server",

  // workspaceIntelligence
  "workspaceIntelligence.overview": "server",
  "workspaceIntelligence.context": "server",
  "workspaceIntelligence.objects.list": "server",
  "workspaceIntelligence.objects.search": "server",
  "workspaceIntelligence.objects.get": "server",
  "workspaceIntelligence.objects.create": "server",
  "workspaceIntelligence.objects.update": "server",
  "workspaceIntelligence.objects.delete": "server",
  "workspaceIntelligence.suggestions.create": "server",
  "workspaceIntelligence.suggestions.list": "server",
  "workspaceIntelligence.suggestions.get": "server",
  "workspaceIntelligence.suggestions.accept": "server",
  "workspaceIntelligence.suggestions.edit": "server",
  "workspaceIntelligence.suggestions.dismiss": "server",
  "workspaceIntelligence.suggestions.bulkAccept": "server",
  "workspaceIntelligence.activity.list": "server",

  // workspaceBoards
  "workspaceBoards.list": "server",
  "workspaceBoards.get": "server",
  "workspaceBoards.create": "server",
  "workspaceBoards.ensureDefault": "server",
  "workspaceBoards.update": "server",
  "workspaceBoards.delete": "server",
  "workspaceBoards.viewport": "server",
  "workspaceBoards.columns.list": "server",
  "workspaceBoards.columns.create": "server",
  "workspaceBoards.columns.update": "server",
  "workspaceBoards.columns.delete": "server",
  "workspaceBoards.placements.add": "server",
  "workspaceBoards.placements.remove": "server",
  "workspaceBoards.placements.batchMove": "server",
  "workspaceBoards.placements.resize": "server",
  "workspaceBoards.placements.reorder": "server",
  "workspaceBoards.placements.group": "server",
  "workspaceBoards.placements.applyBatch": "server",
  "workspaceBoards.edges.create": "server",
  "workspaceBoards.edges.update": "server",
  "workspaceBoards.edges.delete": "server",
  "workspaceBoards.legacyImport.preview": "server",
  "workspaceBoards.legacyImport.confirm": "server",

  // autonomy
  "autonomy.engines": "server",
  "autonomy.create": "server",
  "autonomy.list": "server",
  "autonomy.get": "server",
  "autonomy.pause": "server",
  "autonomy.resume": "server",
  "autonomy.stop": "server",
  "autonomy.resolveApproval": "server",
  "autonomy.runOnce": "server",

  // providers
  "providers.status": "server",
  "providers.onChanged": "server",
  "providers.setCursorApiKey": "server",
  "providers.clearCursorApiKey": "server",
  "providers.setCodexApiKey": "server",
  "providers.clearCodexApiKey": "server",
  "providers.setCustomModel": "server",
  "providers.clearCustomModel": "server",
  "providers.migrateLegacy": "server",

  // openaiCompatible
  "openaiCompatible.list": "server",
  "openaiCompatible.save": "server",
  "openaiCompatible.remove": "server",
  "openaiCompatible.models": "server",
  "openaiCompatible.cancel": "server",
  "openaiCompatible.chat": "server",

  // projectOrchestrator
  "projectOrchestrator.overview": "server",
  "projectOrchestrator.ensure": "server",
  "projectOrchestrator.setEngine": "server",
  "projectOrchestrator.tasks": "server",
  "projectOrchestrator.chatRole": "server",
  "projectOrchestrator.taskForChat": "server",
  "projectOrchestrator.sendToTask": "server",
  "projectOrchestrator.cancelTask": "server",
  "projectOrchestrator.cancelAll": "server",
  "projectOrchestrator.headlessRuns": "server",
  "projectOrchestrator.onEvent": "server",

  // waiting (2.0.0-beta.41): «Что ждёт вас»
  "waiting.list": "server",
  "waiting.onChange": "server",
  "waiting.rework": "server",
  "waiting.answer": "server",
  "previewVersion.accept": "server",
  "previewVersion.reject": "server",
  "passport.resolve": "server",
  "passport.stubNeed": "server",
  "results.picture": "server",

  // acpAgents
  "acpAgents.list": "server",
  "acpAgents.templates": "server",
  "acpAgents.create": "server",
  "acpAgents.update": "server",
  "acpAgents.delete": "server",

  // tencentMemory
  "tencentMemory.status": "server", // Memory-service runtime, not the Mac companion control plane.
  "tencentMemory.prerequisites": "server",
  "tencentMemory.install": "server",
  "tencentMemory.start": "server",
  "tencentMemory.stop": "server",
  "tencentMemory.connectExisting": "server",
  "tencentMemory.saveCredentials": "server",
  "tencentMemory.listTeams": "server",
  "tencentMemory.createTeam": "server",
  "tencentMemory.listTasks": "server",
  "tencentMemory.createTask": "server",
  "tencentMemory.listAgents": "server",
  "tencentMemory.createAgent": "server",
  "tencentMemory.bindWorkspace": "server",
  "tencentMemory.getBinding": "server",
  "tencentMemory.outboxStatus": "server",
  "tencentMemory.cacheStatus": "server",
  "tencentMemory.markCacheStale": "server",
  "tencentMemory.listAudit": "server",

  // dbSync
  "dbSync.status": "desktop-local",
  "dbSync.connect": "desktop-local",
  "dbSync.setMode": "desktop-local",
  "dbSync.syncNow": "desktop-local",
  "dbSync.disconnect": "desktop-local",
  "dbSync.restart": "desktop-local",

  // runs
  "runs.start": "server",
  "runs.attach": "server",
  "runs.cancel": "server",
  "runs.get": "server",
  "runs.listActive": "server",
  "runs.latestForSubChat": "server",

  // changes
  "changes.getStatus": "server",
  "changes.getCommitFiles": "server",
  "changes.isWorktreeRegistered": "server",
  "changes.getCommitFileDiff": "server",
  "changes.stageFile": "server",
  "changes.unstageFile": "server",
  "changes.discardChanges": "server",
  "changes.stageAll": "server",
  "changes.unstageAll": "server",
  "changes.stageFiles": "server",
  "changes.unstageFiles": "server",
  "changes.deleteUntracked": "server",
  "changes.discardMultipleChanges": "server",
  "changes.deleteMultipleUntracked": "server",
  "changes.fetch": "server",
  "changes.checkout": "server",
  "changes.getHistory": "server",
  "changes.commit": "server",
  "changes.atomicCommit": "server",
  "changes.push": "server",
  "changes.pull": "server",
  "changes.sync": "server",
  "changes.forcePush": "server",
  "changes.mergeFromDefault": "server",
  "changes.abortRebase": "server",
  "changes.abortMerge": "server",
  "changes.getRepositoryState": "server",
  "changes.createPR": "split", // Git push/fetch plus native.openExternal; needs separate halves.
  "changes.getGitHubStatus": "server",
  "changes.getBranches": "server",
  "changes.switchBranch": "server",
  "changes.createBranch": "server",
  "changes.deleteBranch": "server",
  "changes.cleanupOrphanedBranches": "server",
  "changes.fetchRemote": "server",
  "changes.getFileContents": "server",
  "changes.saveFile": "server",
  "changes.readWorkingFile": "server",
  "changes.readMultipleWorkingFiles": "server",
}

/**
 * Split procedures whose server half is the procedure itself (S16): their
 * inputs already carry ids / committed `uploadId`s (never a Mac path — a
 * device's path input is refused by the procedure), and the native step
 * (picker, browser, Finder) degrades to a CapabilityError or an
 * `opened: false` answer on the server, which the desktop half performs on
 * the Mac. `pickServerProcedures` publishes these next to the "server"
 * entries. The other split procedures have dedicated server procedures
 * (`projects.create`/`listServerDirectories`, `diary.importMarkdownFiles`/
 * `exportMarkdownBundle`, `claude.beginMcpOAuth`/`completeMcpOAuth`).
 */
export const SPLIT_SERVER_HALVES: ReadonlySet<string> = new Set([
  "projects.locateAndAddProject", // with `path` (confined); the picker variant fails on the server
  "projects.uploadIcon", // with `uploadId`
  "chats.exportChat", // content only; the renderer saves the download itself
  "claude.getMcpAuthStatus", // reads the server's ~/.claude.json
  "codex.startLogin", // server-owned `codex login`; the Mac opens the URL the session reports
  "codex.getLoginSession",
  "codex.cancelLogin",
  "codex.logout",
  "diary.addAttachment", // with `uploadId` / `dataBase64`; `sourcePath` is refused for devices
  "spaceLibrary.sourcesImport", // with `uploadId`
  "spaceLibrary.sourceOpen", // answers `opened: false` plus the url / asset id
  "changes.createPR", // git push here; `opened: false` lets the Mac open the compare URL
])

/** True when the headless server publishes `path` under this manifest. */
export function isPublishedOnServer(path: string, manifest: Readonly<Record<string, RouteClass>> = ROUTE_MANIFEST): boolean {
  if (!Object.hasOwn(manifest, path)) return false
  const classification = manifest[path]
  return classification === "server" || (classification === "split" && SPLIT_SERVER_HALVES.has(path))
}

/**
 * Historical decrypted-secret return paths. Server mode must replace secret
 * results with {hasToken}; retain these audit flags even after a handler has
 * been hardened to return availability metadata. This list does not wrap or
 * change the procedures.
 */
export const SERVER_SECRET_RETURNING = [
  "claudeCode.getToken",
  "anthropicAccounts.getActiveToken",
] as const
