/** terminal-body only needs the default background from features/terminal/helpers; the rest pulls xterm in (web build). */
import { TERMINAL_THEME_DARK, TERMINAL_THEME_LIGHT } from "@/features/terminal/config"

export function getDefaultTerminalBg(isDark = true): string {
  const theme = isDark ? TERMINAL_THEME_DARK : TERMINAL_THEME_LIGHT
  return theme?.background ?? (isDark ? "#202226" : "#fafafa")
}
