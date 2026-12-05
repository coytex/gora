import { useState, useEffect, useCallback, useRef } from "react"
import { Input } from "../../ui/input"
import { Label } from "../../ui/label"
import { IconSpinner } from "../../../icons"
import { toast } from "sonner"
import { useT } from "../../../lib/i18n"
import { useSettingsFormDirty } from "../../../features/settings/settings-editing"
import { TeamSettingsSection } from "../../../features/onboarding/onboarding-settings"

// Hook to detect narrow screen
function useIsNarrowScreen(): boolean {
  const [isNarrow, setIsNarrow] = useState(false)

  useEffect(() => {
    const checkWidth = () => {
      setIsNarrow(window.innerWidth <= 768)
    }

    checkWidth()
    window.addEventListener("resize", checkWidth)
    return () => window.removeEventListener("resize", checkWidth)
  }, [])

  return isNarrow
}

interface DesktopUser {
  id: string
  email: string
  name: string | null
  imageUrl: string | null
  username: string | null
}

export function AgentsProfileTab({ embedded = false }: { embedded?: boolean } = {}) {
  const t = useT()
  const [user, setUser] = useState<DesktopUser | null>(null)
  const [fullName, setFullName] = useState("")
  const [isLoading, setIsLoading] = useState(true)
  const isNarrowScreen = useIsNarrowScreen()
  const savedNameRef = useRef("")
  useSettingsFormDirty("profile-name", !isLoading && fullName.trim() !== savedNameRef.current)

  // Fetch real user data from desktop API
  useEffect(() => {
    async function fetchUser() {
      if (window.desktopApi?.getUser) {
        const userData = await window.desktopApi.getUser()
        setUser(userData)
        setFullName(userData?.name || "")
        savedNameRef.current = userData?.name || ""
      }
      setIsLoading(false)
    }
    fetchUser()
  }, [])

  const handleBlurSave = useCallback(async () => {
    const trimmed = fullName.trim()
    if (trimmed === savedNameRef.current) return
    try {
      if (window.desktopApi?.updateUser) {
        const updatedUser = await window.desktopApi.updateUser({ name: trimmed })
        if (updatedUser) {
          setUser(updatedUser)
          savedNameRef.current = updatedUser.name || ""
          // A completed save may normalize its own input, but must not replace
          // a newer draft typed while the request was in flight.
          setFullName((current) => current === fullName ? updatedUser.name || "" : current)
        }
      }
    } catch (error) {
      console.error("Error updating profile:", error)
      toast.error(
        error instanceof Error ? error.message : t("settingsGeneral.profileTab.saveFailed")
      )
    }
  }, [fullName, t])

  if (isLoading) {
    return (
      <div className="flex items-center justify-center min-h-40">
        <IconSpinner className="h-6 w-6" />
      </div>
    )
  }

  return (
    <div className={embedded ? "settings-form space-y-6" : "settings-form mx-auto w-full max-w-[848px] p-6 space-y-6"}>
      {/* Profile Settings Card */}
      <div className="space-y-2">
        {/* Header - hidden on narrow screens since it's in the navigation bar */}
        {!embedded && !isNarrowScreen && (
          <div className="flex items-center justify-between pb-3 mb-4">
            <h3 className="text-caption font-medium text-foreground">{t("settingsGeneral.profileTab.title")}</h3>
          </div>
        )}
        <div className="settings-form-section divide-y divide-border">
          {/* Full Name Field */}
          <div className="settings-row flex flex-col items-start justify-between gap-3 py-4 sm:flex-row sm:items-center">
            <div className="flex-1">
              <Label htmlFor="settings-profile-name" className="text-caption font-medium">{t("settingsGeneral.profileTab.name")}</Label>
              <p className="text-meta text-muted-foreground">
                {t("settingsGeneral.profileTab.nameDescription")}
              </p>
            </div>
            <div className="w-full min-w-0 sm:w-72 sm:shrink-0">
              <Input
                id="settings-profile-name"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                onBlur={handleBlurSave}
                className="w-full"
                placeholder={t("settingsGeneral.profileTab.namePlaceholder")}
              />
            </div>
          </div>

          {/* Email Field (read-only) */}
          <div className="settings-row flex flex-col items-start justify-between gap-3 py-4 sm:flex-row sm:items-center border-t border-border">
            <div className="flex-1">
              <Label htmlFor="settings-profile-email" className="text-caption font-medium">{t("settingsGeneral.profileTab.email")}</Label>
              <p className="text-meta text-muted-foreground">
                {t("settingsGeneral.profileTab.emailDescription")}
              </p>
            </div>
            <div className="w-full min-w-0 sm:w-72 sm:shrink-0">
              <Input
                id="settings-profile-email"
                value={user?.email || ""}
                readOnly
                className="w-full text-ink-secondary"
              />
            </div>
          </div>

        </div>
      </div>

      <TeamSettingsSection />
    </div>
  )
}
