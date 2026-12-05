/**
 * A Russian translator for shared helpers called without one (tests, tools
 * with no interface language). UI code passes its own `t` (useT() / tm()).
 */
import { catalogs } from "./catalogs"
import { createTranslator, type Translate } from "./index"

const translateIn = createTranslator(catalogs)

export const translateRu: Translate = (key, params) => translateIn("ru", key, params)
