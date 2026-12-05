import { forwardRef, type ReactNode } from "react"
import type { LucideIcon, LucideProps } from "lucide-react"

/** Gora's shared optical grid: 24px viewBox, 1.75 stroke. Glyphs stay monochrome and inherit the current theme. */
export function createGoraIcon(name: string, drawing: ReactNode): LucideIcon {
  const Icon = forwardRef<SVGSVGElement, LucideProps>(function GoraIcon(
    { size = 24, color = "currentColor", strokeWidth = 1.75, absoluteStrokeWidth, children, ...props },
    ref,
  ) {
    return (
      <svg
        ref={ref}
        xmlns="http://www.w3.org/2000/svg"
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke={color}
        strokeWidth={absoluteStrokeWidth ? Number(strokeWidth) * 24 / Number(size) : strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden={props["aria-label"] || props["aria-labelledby"] ? undefined : true}
        focusable="false"
        data-gora-icon={name}
        {...props}
      >
        {drawing}
        {children}
      </svg>
    )
  })
  Icon.displayName = `Gora${name}`
  return Icon
}
