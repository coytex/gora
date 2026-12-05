import { LucideProps } from "./gora"
import * as React from "react"
import * as GoraIcons from "./gora"
import type { LucideIcon } from "lucide-react"

// Preserve the legacy 16px default and SVG/ref contract while sharing Gora's drawings.
function legacyGlyph(Icon: LucideIcon): LucideIcon {
  return React.forwardRef<SVGSVGElement, LucideProps>(function LegacyGoraGlyph({ size = 16, ...props }, ref) {
    return <Icon ref={ref} size={size} {...props} />
  })
}

type IconProps = React.SVGProps<SVGSVGElement> & { className?: string }

// Spinner icon with animation
// size: "default" (strokeWidth 3) or "nano" (strokeWidth 4, for small displays)
export function IconSpinner(props: IconProps & { color?: string; size?: "default" | "nano" }) {
  const { className, style, color, size = "default", ...rest } = props
  const strokeWidth = size === "nano" ? 4 : 3
  return (
    <>
      <style>{`
        @keyframes spin {
          from { transform: rotate(0deg); }
          to { transform: rotate(360deg); }
        }
      `}</style>
      <svg
        viewBox="0 0 24 24"
        width="16"
        height="16"
        fill="none"
        className={className}
        style={{
          animation: "spin 1s linear infinite",
          ...style,
        }}
        {...rest}
      >
        <circle
          cx="12"
          cy="12"
          r="10"
          stroke={color || "currentColor"}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          fill="none"
          opacity={0.2}
        />
        <path
          d="M12 2C6.48 2 2 6.48 2 12"
          stroke={color || "currentColor"}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          fill="none"
        />
      </svg>
    </>
  )
}

// Loading indicator that transitions from spinner to dot
// Shows spinner when loading, animates to blue dot when done
export function LoadingDot({
  isLoading,
  className,
  dotClassName = "bg-[#307BD0]"
}: {
  isLoading: boolean
  className?: string
  dotClassName?: string
}) {
  return (
    <div className={`relative ${className || ""}`}>
      <style>{`
        @keyframes spin {
          from { transform: rotate(0deg); }
          to { transform: rotate(360deg); }
        }
      `}</style>
      {/* Spinner - visible when loading */}
      <svg
        viewBox="0 0 24 24"
        fill="none"
        className={`absolute inset-0 w-full h-full transition-[opacity,transform] duration-200 ease-out ${
          isLoading ? "opacity-100 scale-100" : "opacity-0 scale-50"
        }`}
        style={{
          animation: isLoading ? 'spin 1s linear infinite' : undefined,
        }}
      >
        <circle
          cx="12"
          cy="12"
          r="10"
          stroke="currentColor"
          strokeWidth={4}
          strokeLinecap="round"
          fill="none"
          opacity={0.2}
        />
        <path
          d="M12 2C6.48 2 2 6.48 2 12"
          stroke="currentColor"
          strokeWidth={4}
          strokeLinecap="round"
          fill="none"
        />
      </svg>
      {/* Dot - appears when not loading */}
      <div
        className={`absolute inset-0 m-auto w-[80%] h-[80%] rounded-full transition-[opacity,transform] duration-200 ease-out ${dotClassName} ${
          isLoading ? "opacity-0 scale-50" : "opacity-100 scale-100"
        }`}
      />
    </div>
  )
}

// Edit file icon
export const IconEditFile = legacyGlyph(GoraIcons.FileWrite)

// Globe icon
export const GlobeIcon = legacyGlyph(GoraIcons.Globe)

// Sparkles icon
export const SparklesIcon = legacyGlyph(GoraIcons.Sparkles)

// Terminal icon
export const CustomTerminalIcon = legacyGlyph(GoraIcons.Terminal)

// Write file icon
export const WriteFileIcon = legacyGlyph(GoraIcons.FileWrite)

// Planning icon
export const PlanningIcon = legacyGlyph(GoraIcons.ListTodo)

// Eye icon
export const EyeIcon = legacyGlyph(GoraIcons.Eye)

// Search icon
export const SearchIcon = legacyGlyph(GoraIcons.Search)

// Expand icon
export const ExpandIcon = legacyGlyph(GoraIcons.Maximize2)

// Collapse icon
export const CollapseIcon = legacyGlyph(GoraIcons.Minimize2)

// Double chevron icons
export const IconDoubleChevronRight = legacyGlyph(GoraIcons.ChevronsRight)

export const IconArrowRight = legacyGlyph(GoraIcons.ArrowRight)

export const IconDoubleChevronLeft = legacyGlyph(GoraIcons.ChevronsLeft)

// Check icon
export const CheckIcon = legacyGlyph(GoraIcons.Check)

// Plan icon (list style)
export const PlanIcon = legacyGlyph(GoraIcons.ListTodo)

// External link icon
export const ExternalLinkIcon = legacyGlyph(GoraIcons.ExternalLink)

// File icon
export const FileIcon = legacyGlyph(GoraIcons.FileText)

// Folder icon
export const FolderIcon = legacyGlyph(GoraIcons.Folder)

// Discord icon
export const DiscordIcon = (props: LucideProps) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 24 24"
    fill="currentColor"
    {...props}
  >
    <path d="M19.73 4.87a18.2 18.2 0 0 0-4.6-1.44c-.21.4-.4.8-.58 1.21-1.69-.25-3.4-.25-5.1 0-.18-.41-.37-.82-.59-1.2-1.6.27-3.14.75-4.6 1.43A19.04 19.04 0 0 0 .96 17.7a18.43 18.43 0 0 0 5.63 2.87c.46-.62.86-1.28 1.2-1.98-.65-.25-1.29-.55-1.9-.92.17-.12.32-.24.47-.37 3.58 1.7 7.7 1.7 11.28 0l.46.37c-.6.36-1.25.67-1.9.92.35.7.75 1.35 1.2 1.98 2.03-.63 3.94-1.6 5.64-2.87.47-4.87-.78-9.09-3.3-12.83ZM8.3 15.12c-1.1 0-2-1.02-2-2.27 0-1.24.88-2.26 2-2.26s2.02 1.02 2 2.26c0 1.25-.89 2.27-2 2.27Zm7.4 0c-1.1 0-2-1.02-2-2.27 0-1.24.88-2.26 2-2.26s2.02 1.02 2 2.26c0 1.25-.88 2.27-2 2.27Z" />
  </svg>
)

// Keyboard icon
export const KeyboardIcon = legacyGlyph(GoraIcons.KeyboardIcon)

// Settings icon
export const SettingsIcon = legacyGlyph(GoraIcons.Settings2)

// User icon
export const UserIcon = legacyGlyph(GoraIcons.UserRound)

// Palette icon
export const PaletteIcon = legacyGlyph(GoraIcons.AppearanceIcon)

// Users icon
export const UsersIcon = legacyGlyph(GoraIcons.Users)

// Credit card icon
export const CreditCardIcon = legacyGlyph(GoraIcons.CreditCard)

// Bug icon for debug
export const BugIcon = legacyGlyph(GoraIcons.Bug)

// Cmd icon (⌘)
export const CmdIcon = legacyGlyph(GoraIcons.Command)

// GitHub icon
export const GitHubIcon = (props: LucideProps) => (
  <svg viewBox="0 0 438.549 438.549" {...props}>
    <path
      fill="currentColor"
      d="M409.132 114.573c-19.608-33.596-46.205-60.194-79.798-79.8-33.598-19.607-70.277-29.408-110.063-29.408-39.781 0-76.472 9.804-110.063 29.408-33.596 19.605-60.192 46.204-79.8 79.8C9.803 148.168 0 184.854 0 224.63c0 47.78 13.94 90.745 41.827 128.906 27.884 38.164 63.906 64.572 108.063 79.227 5.14.954 8.945.283 11.419-1.996 2.475-2.282 3.711-5.14 3.711-8.562 0-.571-.049-5.708-.144-15.417a2549.81 2549.81 0 01-.144-25.406l-6.567 1.136c-4.187.767-9.469 1.092-15.846 1-6.374-.089-12.991-.757-19.842-1.999-6.854-1.231-13.229-4.086-19.13-8.559-5.898-4.473-10.085-10.328-12.56-17.556l-2.855-6.57c-1.903-4.374-4.899-9.233-8.992-14.559-4.093-5.331-8.232-8.945-12.419-10.848l-1.999-1.431c-1.332-.951-2.568-2.098-3.711-3.429-1.142-1.331-1.997-2.663-2.568-3.997-.572-1.335-.098-2.43 1.427-3.289 1.525-.859 4.281-1.276 8.28-1.276l5.708.853c3.807.763 8.516 3.042 14.133 6.851 5.614 3.806 10.229 8.754 13.846 14.9 4.38 7.806 9.657 13.754 15.846 17.847 6.184 4.093 12.419 6.136 18.699 6.136 6.28 0 11.704-.476 16.274-1.423 4.565-.952 8.848-2.383 12.847-4.285 1.713-12.758 6.377-22.559 13.988-29.41-10.848-1.14-20.601-2.857-29.264-5.14-8.658-2.286-17.605-5.996-26.835-11.14-9.235-5.137-16.896-11.516-22.985-19.126-6.09-7.614-11.088-17.61-14.987-29.979-3.901-12.374-5.852-26.648-5.852-42.826 0-23.035 7.52-42.637 22.557-58.817-7.044-17.318-6.379-36.732 1.997-58.24 5.52-1.715 13.706-.428 24.554 3.853 10.85 4.283 18.794 7.952 23.84 10.994 5.046 3.041 9.089 5.618 12.135 7.708 17.705-4.947 35.976-7.421 54.818-7.421s37.117 2.474 54.823 7.421l10.849-6.849c7.419-4.57 16.18-8.758 26.262-12.565 10.088-3.805 17.802-4.853 23.134-3.138 8.562 21.509 9.325 40.922 2.279 58.24 15.036 16.18 22.559 35.787 22.559 58.817 0 16.178-1.958 30.497-5.853 42.966-3.9 12.471-8.941 22.457-15.125 29.979-6.191 7.521-13.901 13.85-23.131 18.986-9.232 5.14-18.182 8.85-26.84 11.136-8.662 2.286-18.415 4.004-29.263 5.146 9.894 8.562 14.842 22.077 14.842 40.539v60.237c0 3.422 1.19 6.279 3.572 8.562 2.379 2.279 6.136 2.95 11.276 1.995 44.163-14.653 80.185-41.062 108.068-79.226 27.88-38.161 41.825-81.126 41.825-128.906-.01-39.771-9.818-76.454-29.414-110.049z"
    />
  </svg>
)

// Profile icon (filled)
export const ProfileIconFilled = legacyGlyph(GoraIcons.CircleUserRound)

// Eye open icon (filled)
export const EyeOpenFilledIcon = legacyGlyph(GoraIcons.Eye)

// Sliders/Preferences icon (filled) - horizontal sliders
export const SlidersFilledIcon = legacyGlyph(GoraIcons.PreferencesIcon)

// Team/Workspace icon
export const TeamIcon = legacyGlyph(GoraIcons.Users)

// Sandbox icon
export const SandboxIcon = legacyGlyph(GoraIcons.Box)

// Plus icon
export const PlusIcon = legacyGlyph(GoraIcons.Plus)

// Profile icon
export const ProfileIcon = legacyGlyph(GoraIcons.UserRound)

// GitHub logo
export const GitHubLogo = (props: IconProps) => (
  <svg
    fill="currentColor"
    viewBox="0 0 24 24"
    xmlns="http://www.w3.org/2000/svg"
    {...props}
  >
    <path d="M12 2A10 10 0 0 0 2 12a10 10 0 0 0 6.838 9.488c.5.087.687-.213.687-.476 0-.237-.013-1.024-.013-1.862-2.512.463-3.162-.612-3.362-1.175-.113-.288-.6-1.175-1.025-1.413-.35-.187-.85-.65-.013-.662.788-.013 1.35.725 1.538 1.025.9 1.512 2.338 1.087 2.912.825.088-.65.35-1.087.638-1.337-2.225-.25-4.55-1.113-4.55-4.938 0-1.088.387-1.987 1.025-2.688-.1-.25-.45-1.275.1-2.65 0 0 .837-.262 2.75 1.026a9.28 9.28 0 0 1 2.5-.338c.85 0 1.7.112 2.5.337 1.912-1.3 2.75-1.025 2.75-1.025.55 1.375.2 2.4.1 2.65.637.7 1.025 1.587 1.025 2.687 0 3.838-2.337 4.688-4.562 4.938.362.312.675.912.675 1.85 0 1.337-.013 2.412-.013 2.75 0 .262.188.574.688.474A10.016 10.016 0 0 0 22 12 10 10 0 0 0 12 2Z" />
  </svg>
)

// Blank project icon
export const BlankProjectIcon = legacyGlyph(GoraIcons.ProjectsIcon)

// Archive icon
export const ArchiveIcon = legacyGlyph(GoraIcons.Archive)

// Question circle icon
export const QuestionCircleIcon = legacyGlyph(GoraIcons.HelpCircle)

// Ticket icon
export const TicketIcon = legacyGlyph(GoraIcons.Flag)

// Roadmap icon
export const RoadmapIcon = legacyGlyph(GoraIcons.Map)

// Publisher studio icon
export const PublisherStudioIcon = legacyGlyph(GoraIcons.Rocket)
