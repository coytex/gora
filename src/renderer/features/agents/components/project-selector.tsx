import { useT } from "../../../lib/i18n"
import { openNewProjectDialog, type NewProjectTab } from "../../../components/new-project-dialog"
import { useState, useMemo } from "react"
import { useAtom } from "jotai"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "../../../components/ui/popover"
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "../../../components/ui/command"
import { IconChevronDown, CheckIcon, FolderPlusIcon, GitHubIcon } from "../../../components/ui/icons"
import { ProjectIcon } from "../../../components/ui/project-icon"
import { trpc } from "../../../lib/trpc"
import { selectedProjectAtom } from "../atoms"
import { SkeletonRows } from "../../../components/ui/skeleton-list"
import { LIST_QUERY_OPTIONS } from "../../../lib/list-cache"
import { Lock } from "../../../icons/gora"
import { splitByVisibility } from "../../project-orchestrator/project-visibility"

export function ProjectSelector() {
  const t = useT()
  const [selectedProject, setSelectedProject] = useAtom(selectedProjectAtom)
  const [open, setOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState("")

  // Fetch projects from DB
  const { data: projects, isLoading: isLoadingProjects } = trpc.projects.list.useQuery(undefined, LIST_QUERY_OPTIONS)

  // Filter projects by search query
  const filteredProjects = useMemo(() => {
    if (!projects) return []
    if (!searchQuery.trim()) return projects
    const query = searchQuery.toLowerCase()
    return projects.filter(
      (p) =>
        p.name.toLowerCase().includes(query) ||
        p.path.toLowerCase().includes(query),
    )
  }, [projects, searchQuery])

  const { normal: normalProjects, private: privateProjects } = useMemo(() => splitByVisibility(filteredProjects, (project) => project.visibility), [filteredProjects])

  // «Новый проект» handles empty / git / Mac / server folders, toasts its errors and opens the main chat.
  const openDialog = (tab: NewProjectTab) => {
    setOpen(false)
    openNewProjectDialog(tab)
  }

  const handleSelectProject = (projectId: string) => {
    const project = projects?.find((p) => p.id === projectId)
    if (project) {
      setSelectedProject({
        id: project.id,
        name: project.name,
        path: project.path,
        gitRemoteUrl: project.gitRemoteUrl,
        gitProvider: project.gitProvider as
          | "github"
          | "gitlab"
          | "bitbucket"
          | null,
        gitOwner: project.gitOwner,
        gitRepo: project.gitRepo,
      })
      setOpen(false)
    }
  }

  // Validate selected project still exists and use latest DB data (e.g. renamed project)
  // While loading, trust localStorage value to prevent showing "Select repo" on app restart
  const validSelection = useMemo(() => {
    if (!selectedProject) return null
    // While loading, trust localStorage value
    if (isLoadingProjects) return selectedProject
    // After loading, validate against DB and use fresh data
    if (!projects) return null
    const dbProject = projects.find((p) => p.id === selectedProject.id)
    if (!dbProject) return null
    return {
      ...selectedProject,
      name: dbProject.name,
    }
  }, [selectedProject, projects, isLoadingProjects])

  // If no projects exist and none selected - show direct "Add repository" button
  if (!validSelection && (!projects || projects.length === 0) && !isLoadingProjects) {
    return (
      <button
        type="button"
        onClick={() => openDialog("empty")}
        className="flex items-center gap-2 px-2 py-1 text-body text-muted-foreground hover:text-foreground transition-colors duration-150 ease-out rounded-md hover:bg-muted/50 outline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring/70"
      >
        <FolderPlusIcon className="h-4 w-4" />
        <span>{t("chat.projectSelector.newProject")}</span>
      </button>
    )
  }

  return (
    <>
    <Popover
      open={open}
      onOpenChange={(isOpen) => {
        setOpen(isOpen)
        if (!isOpen) setSearchQuery("")
      }}
    >
      <PopoverTrigger asChild>
        <button
          className="flex items-center gap-2 px-2 py-1 text-body text-muted-foreground hover:text-foreground transition-colors duration-150 ease-out rounded-md hover:bg-muted/50 outline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring/70"
          type="button"
        >
          <ProjectIcon
            project={validSelection}
            className="h-4 w-4"
          />
          <span className="truncate max-w-[120px]">
            {validSelection?.name || t("chat.projectSelector.pickRepo")}
          </span>
          <IconChevronDown className="h-3 w-3 shrink-0 text-muted-foreground" />
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-64 p-0" align="start">
        <Command shouldFilter={false}>
          <CommandInput
            placeholder={t("chat.projectSelector.searchRepos")}
            value={searchQuery}
            onValueChange={setSearchQuery}
          />
          <CommandList className="max-h-[300px] overflow-y-auto">
            {isLoadingProjects ? (
              <SkeletonRows rows={4} variant="line" label={t("chat.projectSelector.loading")} className="p-1" />
            ) : filteredProjects.length > 0 ? (
              <>
                {[normalProjects, privateProjects].map((list, groupIndex) => list.length > 0 && (
                  // Private projects are grouped under their own header, never mixed into the normal list
                  <CommandGroup key={groupIndex}>
                    {groupIndex === 1 && <div className="flex items-center gap-1.5 px-2 pb-1 pt-1.5 text-meta text-muted-foreground"><Lock className="h-3 w-3" />{t("macDock.projects.private.sectionLabel")}</div>}
                    {list.map((project) => {
                  const isSelected = validSelection?.id === project.id
                  return (
                    <CommandItem
                      key={project.id}
                      value={`${project.name} ${project.path}`}
                      onSelect={() => handleSelectProject(project.id)}
                      className="gap-2"
                    >
                      <ProjectIcon
                        project={project}
                        className="h-4 w-4"
                      />
                      <span className="truncate flex-1">{project.name}</span>
                      {isSelected && (
                        <CheckIcon className="h-4 w-4 shrink-0" />
                      )}
                    </CommandItem>
                  )
                })}
                  </CommandGroup>
                ))}
              </>
            ) : (
              <CommandEmpty>{t("chat.projectSelector.none")}</CommandEmpty>
            )}
          </CommandList>
          <div className="border-t border-hairline py-1">
            <button
              type="button"
              onClick={() => openDialog("empty")}
              className="flex items-center gap-2 h-8 px-2 mx-1 w-[calc(100%-8px)] rounded-md text-body cursor-default select-none outline-none hover:bg-muted hover:text-foreground transition-colors"
            >
              <FolderPlusIcon className="h-4 w-4 text-muted-foreground" />
              <span>{t("chat.projectSelector.newProject")}</span>
            </button>
            <button
              type="button"
              onClick={() => openDialog("git")}
              className="flex items-center gap-2 h-8 px-2 mx-1 w-[calc(100%-8px)] rounded-md text-body cursor-default select-none outline-none hover:bg-muted hover:text-foreground transition-colors"
            >
              <GitHubIcon className="h-4 w-4 text-muted-foreground" />
              <span>{t("chat.projectSelector.cloneFromGit")}</span>
            </button>
          </div>
        </Command>
      </PopoverContent>
    </Popover>

    </>
  )
}
