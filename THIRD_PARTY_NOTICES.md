# Third-party notices

Components bundled into Gora that are distributed under their own licences.

## elkjs 0.9.3

- Purpose: layered layout with compound nodes and orthogonal edge routing for the Structure map and data views (lazy-loaded, renderer only).
- Licence: Eclipse Public License 2.0 (EPL-2.0), https://www.eclipse.org/legal/epl-2.0/
- Source: https://github.com/kieler/elkjs (the Eclipse Layout Kernel, https://github.com/eclipse/elk)
- Used unmodified. The licence text is shipped with the package in `node_modules/elkjs/LICENSE.md`. Source code of the library is available at the URLs above.

## Open Design (nexu-io/open-design), ideas and formats only

- Purpose: the design layer of the Design section (docs/design-contract.md) adapts three ideas: the brand direction fields (six OKLch colours, fonts, mood, references, 3-5 observable rules, a one-sentence summary), the token layers (`identity`, `structure`, `default`, `slot` with an alias) and the five-state coverage of a screen (loading, empty, error, populated, edge).
- Licence: Apache License 2.0, https://www.apache.org/licenses/LICENSE-2.0
- Source: https://github.com/nexu-io/open-design (read at commit 829d4c6, version 0.27.3).
- Nothing was copied verbatim: the field names, types and rules in `src/shared/design.ts` are written anew for Gora's own contract, with this reference as the source of the ideas. No file of that repository is bundled or modified. If a file is ever copied verbatim, its licence text and copyright notice must be kept with it and listed here.
- Not used: the `design-systems/` catalogue (third-party brand descriptions without confirmed brand rights) and the skills with their own licences.

- Craft rules and lint: `src/shared/design-craft.ts` restates the six craft rule files (typography, colour, states, accessibility, motion, anti-AI-slop) in Gora's own words from the upstream `craft/` files (anti-ai-slop upstream is itself adapted from an MIT-licensed source); the lint rules in `src/shared/design-lint.ts` are written anew from the idea of their artifact linter and the CSS token inventory in `src/shared/design-css.ts` from the idea of their component manifest; nothing is copied verbatim.

- Later phases of the design layer (code scan and drift in `src/main/lib/design/scan/`, the layout pipeline in `src/main/lib/design/pipeline/`, the views in `src/renderer/features/structure/design/`, the unique-brand rules in `src/main/lib/design/brand-rules.ts` and `src/shared/design-brand-rules.ts`) are written for Gora and copy nothing from that repository; the ideas they take from it are the ones the paragraphs above list (the craft and anti-slop rules, the five-state coverage, the brand fields). The scan reads the user's own project; its test fixtures (`src/main/lib/design/scan/__fixtures__/`) are small invented projects.
- Fonts: the brand sample page names the font a brand chooses and shows it only if the system has it; no font file is bundled or fetched for it.

## PT Sans (Regular, Bold; latin and cyrillic subsets)

- Purpose: the font of the presentation preview and the PDF export (embedded as base64 in the page, never fetched).
- Licence: SIL Open Font License 1.1, copyright 2009 ParaType Ltd. The licence text is in `src/main/lib/presentations/fonts/OFL.txt`.
- Source: https://fonts.google.com/specimen/PT+Sans (subsets as packaged by https://fontsource.org/fonts/pt-sans). Used unmodified.

## pptxgenjs 4.0.1

- Purpose: writing .pptx files (presentation export, main process; bundled into the server).
- Licence: MIT, https://github.com/gitbrent/PptxGenJS. Its dependency jszip is used under its MIT option (jszip is dual-licensed MIT OR GPL-3.0-or-later); pako is MIT AND Zlib; image-size and queue are MIT.
- Presenton (Apache 2.0, https://github.com/presenton/presenton) was studied for the idea of a model-written outline, layout choice and content pipeline; no code or prompts were copied.

## @figma/rest-api-spec 0.47.0 (development only)

- Purpose: the TypeScript types of the Figma REST API. The canvas importer reads Figma files loosely and does not depend on it at run time; the test fixtures (`src/shared/design-canvas/__tests__/fixtures`) and `figma-source.ts` use its types, so the shape of the fixtures is checked against Figma's own definitions. `import type` only: it is not bundled into the app.
- Licence: MIT (Copyright (c) 2023 Figma), https://github.com/figma/rest-api-spec/blob/main/LICENSE (the file was read in the published package, `node_modules/@figma/rest-api-spec/LICENSE`).
- Source: https://github.com/figma/rest-api-spec

## Juice agent plugin (test fixture only)

- Purpose: `src/main/lib/gora-plugins/ext/__tests__/fixtures/juice-plugin.zip` is a copy of the published Juice agent plugin package, used only by the plugin-install tests. It is not bundled into the app.
- Licence: MIT (declared in the package `plugin.json`).
- Source: https://tryjuice.ai
