"use client"

import { cn } from "../../../lib/utils"
import { useT } from "../../../lib/i18n"

const SCALE = [1, 2, 3, 4, 5] as const

type MoodWidgetProps = {
  mood: number | null
  energy: number | null
  stress: number | null
  onChange: (next: {
    mood: number | null
    energy: number | null
    stress: number | null
  }) => void
}

function Axis({
  label,
  value,
  onSelect,
}: {
  label: string
  value: number | null
  onSelect: (n: number | null) => void
}) {
  return (
    <div className="flex items-center gap-2">
      <span className="w-20 shrink-0 text-meta text-muted-foreground">{label}</span>
      <div className="flex gap-1">
        {SCALE.map((n) => (
          <button
            key={n}
            type="button"
            onClick={() => onSelect(value === n ? null : n)}
            className={cn(
              "flex h-7 w-7 items-center justify-center rounded-md text-meta transition-colors",
              value === n
                ? "bg-foreground text-background"
                : "bg-foreground/5 text-muted-foreground hover:bg-foreground/10",
            )}
          >
            {n}
          </button>
        ))}
      </div>
    </div>
  )
}

export function MoodWidget({ mood, energy, stress, onChange }: MoodWidgetProps) {
  const t = useT()
  return (
    <div className="space-y-2 rounded-lg border border-hairline p-3">
      <div className="text-meta font-medium text-muted-foreground">
        {t("life.mood.title")}
      </div>
      <Axis
        label={t("life.mood.mood")}
        value={mood}
        onSelect={(n) => onChange({ mood: n, energy, stress })}
      />
      <Axis
        label={t("life.mood.energy")}
        value={energy}
        onSelect={(n) => onChange({ mood, energy: n, stress })}
      />
      <Axis
        label={t("life.mood.stress")}
        value={stress}
        onSelect={(n) => onChange({ mood, energy, stress: n })}
      />
    </div>
  )
}
