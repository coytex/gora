# Gora — Glossar Deutsch (de)

Quelle: i18n/catalogue/en.json (Bedeutung und Ton gegen ru.json geprüft). Anrede: „du“, kurz, ruhig, präzise.
Anführungszeichen: „…“ (deutsche Typografie). Auslassungspunkte: „ …“ mit Leerzeichen davor („Lädt …“). Zahlen mit Dezimalkomma, Prozent mit Leerzeichen (50 %).
Produktnamen bleiben: Gora, Claude, Codex, Kimi, Hub, Studio, Spaces, Hugging Face, OpenRouter, Tailscale, Figma, Telegram, WhatsApp.

| Begriff (en / ru) | Deutsch | Anmerkung |
|---|---|---|
| agent / агент | Agent (Pl. Agents) | Anglizismus, kompakt; nie „Bot“ |
| task / задача | Aufgabe | Boardaufgabe: „Board-Aufgabe“ |
| project / проект | Projekt | |
| chat / чат | Chat | Hauptchat = „Hauptchat“, Unterchat = „Unterchat“ |
| worktree / рабочая копия | Worktree | Erklärend: „eigene Kopie“ (Einstellungen), Git-Begriff bleibt |
| undo «Отменить» | Rückgängig | Schaltfläche/Toast; „Rückgängig machen“ im Fließtext |
| approve / одобрить | Genehmigen (Plan, Marke, Bildschirm); Erlauben (Zugriff, Anfrage, Dienst) | „Abnehmen“ nur für Bildschirmabnahme (accepted) |
| decline / deny | Ablehnen | |
| Space / Спейс | Space (Pl. Spaces) | Produktfunktion, nicht übersetzen |
| Code | Code | Modus der Seitenleiste |
| helper / subagent / помощник | Helfer; Subagent (technisch) | |
| limit / лимит | Limit | „Nutzungslimit“ im Fließtext |
| run / запуск | Lauf (Pl. Läufe); „ausführen“ als Verb | |
| preview / предпросмотр | Vorschau | |
| structure «Схема» / Blueprint | Bauplan | Tab „Bauplan“; „Backend-Bauplan“ |
| plugin / плагин | Plugin | |
| skill / навык | Skill | |
| provider / провайдер | Anbieter | |
| connection / подключение | Verbindung | |
| secret / секрет | Geheimnis | „Als Geheimnis speichern“ |
| passport / паспорт | Projektpass | Fakten über das Geschäft |
| persona / персона | Persona | |
| memory / память | Gedächtnis | |
| diary / дневник | Tagebuch | |
| habit / привычка | Gewohnheit | |
| goal / цель | Ziel | |
| board / доска | Board | |
| owner / владелец | Inhaber | |
| device / устройство | Gerät | |
| pair / pairing | koppeln / Kopplung | |
| trash / корзина | Papierkorb | |
| archive / архив | Archiv; „archivieren“ | |
| pin / unpin | Anheften / Lösen | |
| starred / избранное (Dateien, Seiten) | Mit Stern; Favoriten (Studio) | |
| server | Server | |
| token | Token | |
| queue / очередь | Warteschlange | |
| orchestrator | Orchestrator | |
| dossier / досье | Profil | Personenprofil |
| passport (Marke) / brand | Marke | |
| timestamps | Zeitstempel / „Zeiten im Text“ | |
| transcribe | Transkribieren | |

## Kurzformen (Layout)

Abkürzungen für dichte Stellen: Min. (Minuten), Std. (Stunden), T. (Tage), Sek., Mon. In der Seitenleiste ohne Punkt (5 Min, 2 Std, 3 T, 1 Wo, 4 Mon, 1 J).

## Plural

Deutsch kennt one/other. Im Katalog stehen für de nur diese zwei Formen (en/ru-Katalog hat teils few/many, die für de nicht gebraucht werden).

## Hinweise für Folgearbeit

- Die 329 Schlüssel, die der Check als „platform“ meldet (Mac, Finder, ⌘), brauchen @other-Varianten für Windows/Linux **in en und ru zuerst**
  (de-only-Variantenschlüssel ließen den Test „unbekannte Schlüssel“ scheitern). Vorlage für de: ⌘ → Strg (⌘⇧Z → Strg+Umschalt+Z, ⌥ → Alt),
  Finder → Dateimanager. Eine fertige Liste der 40 allgemeinen Fälle steht in den Hinweisen zur Übergabe.
- serverInstaller.common.numberLocale ist „de-DE“ (Zahlenformat, nicht übersetzen im Sinne von Text).
- Agenten-Prompts (structure.*Prompt, chat.goal.*Prompt, structure.designBrand.prompts.*) sind übersetzt; Werkzeug-, Aktions- und Feldnamen (set_groups, propose_plan, flowKey …) bleiben unverändert.
