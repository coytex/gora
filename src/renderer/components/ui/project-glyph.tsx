import { memo } from "react"
import { GLYPH_BOX, GLYPH_CORNER, projectGlyph } from "../../../shared/project-glyph"

interface ProjectGlyphProps {
  /** The project id: stays the same when the project is renamed. */
  seed: string
  /** Pixels; leave out to size it with `className` (h-4 w-4). */
  size?: number
  className?: string
}

/** A project's generated mark (abstract shapes on a rounded square); the fallback when a project has no icon of its own. */
export const ProjectGlyph = memo(function ProjectGlyph({ seed, size, className }: ProjectGlyphProps) {
  const glyph = projectGlyph(seed)
  return (
    <svg
      viewBox={`0 0 ${GLYPH_BOX} ${GLYPH_BOX}`}
      width={size}
      height={size}
      aria-hidden="true"
      data-project-glyph=""
      className={className ? `shrink-0 ${className}` : "shrink-0"}
      style={{ borderRadius: `${GLYPH_CORNER}%`, overflow: "hidden", display: "block" }}
    >
      <rect width={GLYPH_BOX} height={GLYPH_BOX} fill={glyph.background} />
      {glyph.shapes.map((shape, index) =>
        shape.kind === "circle" ? (
          <circle key={index} cx={shape.cx} cy={shape.cy} r={shape.r} fill={shape.fill} />
        ) : (
          <path key={index} d={shape.d} fill={shape.fill} />
        ),
      )}
    </svg>
  )
})
