# Gora translations

Gora's interface texts live in `src/shared/i18n/locales/{ru,en}/<namespace>.ts` (Russian is the source, English is
typed against it). Every other language is a flat JSON file the app loads on demand:

    src/shared/i18n/translations/<locale>.json     { "files.viewer.back": "Zurück", "chat.files": { "one": "...", "other": "..." } }

Locales: ru, en (code) and de, fr, es, it, pt (pt-PT), pl, nl, uk, cs, sv (JSON). The list, BCP 47 tags and native
names are in `LOCALE_META` (`src/shared/i18n/index.ts`). `released: false` keeps a language out of the Settings
picker and out of "System" until its translation is ready; flip it when `i18n-check` shows it complete.
A missing key falls back to English, then Russian. `GORA_UI_LANG=de` forces any locale for a run.

## Catalogue for translators

    npm run i18n:export                         # i18n/catalogue/ru.json + en.json (flat key -> text, plural keys are objects)
    node scripts/i18n-export.mjs --stub de      # list every untranslated key of de as "" in translations/de.json
    node scripts/i18n-export.mjs --stub de --ns shell,common,chat      # only some namespaces
    node scripts/i18n-export.mjs --merge de part.json                  # merge translated entries (validated, bad ones listed)

Work from `i18n/catalogue/en.json` (reference) and `ru.json` (tone). Rules: keep `{placeholders}` exactly, keep
product names (Gora, Claude, Codex, Kimi) and terms (worktree, MCP), short calm labels (the UI is dense; German
and Polish must not break layouts), plural keys need every form the language uses (`pl`/`cs`/`uk`: one few many other).
Mac wording (Finder, Mac, ⌘): add a `key@other` variant for Windows/Linux (`scripts/i18n-check.mjs` lists these as "platform").

## Checks

    npm run i18n:check                  # ru/en complete? coverage per language: missing, extra, placeholders, plurals, =en, platform
    node scripts/i18n-check.mjs --unused --keys    # also source keys no code uses; list offending keys
    node scripts/i18n-check.mjs --strict           # also fail on bad placeholders/plurals/unknown keys of other languages
    node scripts/i18n-scan.mjs src/renderer          # hard-coded Cyrillic (the test gates this at 0)
    node scripts/i18n-scan.mjs src/renderer --latin  # hard-coded English UI text (report)

Tests (`src/shared/i18n/__tests__`): ru and en must stay identical in keys and placeholders (failing); translation
files must only hold known keys with matching placeholders (failing); missing translations never fail.
A branch that adds UI text adds keys to ru and en only; translators catch up later.

## Layout check (web build on the QA rig)

`scripts/i18n-layout-shot.mjs <locale> <w> <h> [phone]` runs in the Playwright container of the web QA rig
(needs /qa/qa-device.json and /qa/i18n-data/<locale>.json), opens hub, settings (+ language select), task board and a project
with the changes panel, saves screenshots and a `report-<locale>.json` of text overflow, ellipsis, clipped buttons and wrapped buttons.
Compare a locale against `en`: only findings that are not in English are translation-caused.
