import { Suspense, lazy, type ComponentType } from "react"
import { registerPhoneScreen, registerPhoneTab } from "../../phone-registry"

/**
 * Area «spaces-services-settings»: Пространства, a space page, Сервисы, and the pages of Настройки. The Настройки list itself
 * is the phone branch of features/settings/settings-content.tsx (the «settings» view of the stack).
 *
 * The screens load on first use: they pull the tRPC client and the diary and settings trees, which the shell's registry
 * (read at startup, and in the shell's unit tests) must not drag in.
 */
function later<P extends object>(load: () => Promise<ComponentType<P>>): ComponentType<P> {
  const Lazy = lazy(async () => ({ default: await load() })) as unknown as ComponentType<P>
  return function Later(props: P) {
    return <Suspense fallback={null}><Lazy {...props} /></Suspense>
  }
}

registerPhoneTab("spaces", later(() => import("./spaces-screen").then((m) => m.SpacesScreen)))
registerPhoneTab("services", later(() => import("./services-screen").then((m) => m.ServicesScreen)))
registerPhoneScreen("space-page", { component: later(() => import("./space-page-screen").then((m) => m.SpacePageScreen)), fullscreen: true })
registerPhoneScreen("settings-section", { component: later(() => import("./settings-section-screen").then((m) => m.SettingsSectionScreen)) })
