import { useState, useCallback } from "react"
import { ProjectsIcon } from "../../icons/gora"
import { ProjectGlyph } from "./project-glyph"
import { useProjectIcon } from "../../lib/hooks/use-project-icon"
import { cn } from "../../lib/utils"

interface ProjectIconProps {
  project: {
    id: string
    iconAssetId?: string | null
    iconPath?: string | null
    updatedAt?: string | Date | null
    gitOwner?: string | null
    gitProvider?: string | null
  } | null | undefined
  className?: string
}

export function ProjectIcon({ project, className }: ProjectIconProps) {
  const { src, hasError } = useProjectIcon(project)
  const [imgError, setImgError] = useState(false)
  const handleError = useCallback(() => setImgError(true), [])

  if (!project) {
    return (
      <ProjectsIcon
        className={cn("text-muted-foreground flex-shrink-0", className)}
      />
    )
  }
  // A project with no icon of its own (or one that will not load) gets its generated glyph.
  if (hasError || !src || imgError) return <ProjectGlyph seed={project.id} className={className} />

  return (
    <img
      src={src}
      alt=""
      className={cn("rounded-sm flex-shrink-0 object-cover", className)}
      onError={handleError}
    />
  )
}
