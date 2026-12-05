import { useEffect, useRef } from "react"
import { trpc } from "../../lib/trpc"

function toYmd(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
}

/**
 * Fires desktop notifications for habit reminders. Mount once in an
 * always-mounted component (layout) so reminders work outside the Habits view.
 */
export function useHabitReminders(enabled = true) {
  const { data: habits } = trpc.habits.list.useQuery(undefined, {
    staleTime: 60_000,
    enabled,
  })
  const habitsRef = useRef(habits)
  habitsRef.current = habits

  useEffect(() => {
    if (!enabled) return
    const id = setInterval(() => {
      const list = habitsRef.current
      if (!list?.length) return
      const now = new Date()
      const hhmm = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`
      const weekday = now.getDay()
      for (const h of list) {
        if (!h.isActive || !h.reminderTime) continue
        if (h.reminderTime !== hhmm) continue
        let schedule: number[] = [0, 1, 2, 3, 4, 5, 6]
        try {
          schedule = JSON.parse(h.schedule || "[]")
        } catch {
          // keep default
        }
        if (!schedule.includes(weekday)) continue
        const key = `habit-reminded:${h.id}:${toYmd(now)}:${hhmm}`
        try {
          if (sessionStorage.getItem(key)) continue
          sessionStorage.setItem(key, "1")
        } catch {
          // storage unavailable — still notify
        }
        void window.desktopApi?.showNotification?.({
          title: "Habit reminder",
          body: h.name,
        })
      }
    }, 30_000)
    return () => clearInterval(id)
  }, [enabled])
}
