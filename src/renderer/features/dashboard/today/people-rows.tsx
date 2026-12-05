"use client"

import { cn } from "../../../lib/utils"
import { useT } from "../../../lib/i18n"
import { MoreHorizontal } from "../../../icons/gora"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../../../components/ui/dropdown-menu"
import { TextLink, TodaySection } from "./section"
import { initials, peopleFact } from "./today-helpers"
import type { TodaySuggestedPerson } from "./today-types"

type Props = {
  people: TodaySuggestedPerson[]
  loading: boolean
  busy: boolean
  onOpenPerson: (id: string) => void
  onLogContact: (id: string) => void
  onHidePerson: (id: string, name: string) => void
  onOpenPeople: () => void
}

/**
 * Up to three people worth contacting: someone waiting for a reply, a birthday
 * coming, the longest silence. Hidden when there is nobody.
 */
export function PeopleRows({ people, loading, busy, onOpenPerson, onLogContact, onHidePerson, onOpenPeople }: Props) {
  const t = useT()
  if (loading || people.length === 0) return null
  return (
    <TodaySection title={t("hub.peopleRows.title")} onOpen={onOpenPeople}>
      <ul className="today-rows">
        {people.slice(0, 3).map((p) => {
          const today = p.reason === "birthday" && (p.days ?? 0) <= 0
          return (
            <li key={p.id} className="today-person">
              <button type="button" className="today-person-open" onClick={() => onOpenPerson(p.id)}>
                <Avatar name={p.name} photoUrl={p.photoUrl} />
                <span className="today-person-text">
                  <span className="today-person-name">{p.name}</span>
                  <span className={cn("today-person-fact", today && "today-person-fact--today")}>
                    {peopleFact(p.reason, p.days)}
                  </span>
                </span>
              </button>
              <TextLink className="today-link--ghost" disabled={busy} onClick={() => onLogContact(p.id)}>
                {t("hub.peopleRows.logContact")}
              </TextLink>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button type="button" className="today-person-more" aria-label={t("hub.peopleRows.actions", { name: p.name })}>
                    <MoreHorizontal />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onSelect={() => onOpenPerson(p.id)}>{t("hub.peopleRows.openDossier")}</DropdownMenuItem>
                  <DropdownMenuItem disabled={busy} onSelect={() => onHidePerson(p.id, p.name)}>{t("hub.peopleRows.dontSuggest")}</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </li>
          )
        })}
      </ul>
    </TodaySection>
  )
}

function Avatar({ name, photoUrl }: { name: string; photoUrl: string | null }) {
  return (
    <span className="today-avatar" aria-hidden="true">
      {photoUrl ? <img src={photoUrl} alt="" /> : initials(name)}
    </span>
  )
}
